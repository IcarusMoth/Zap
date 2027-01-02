// Release signing tool. This file deliberately uses only Go's standard library.
// The installer signing seed stays on the release Mac. CI gets only the filter seed.
package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

type asset struct {
	Size   int64
	SHA256 string
}
type release struct {
	Schema                       int
	Repository, Channel, Version string
	Published                    int64
	Files                        map[string]asset
}
type envelope struct{ Payload, Signature []byte }

func fatal(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func require(ok bool, msg string) {
	if !ok {
		fatal(errors.New(msg))
	}
}
func writeNew(name string, data []byte, mode os.FileMode) {
	out, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	fatal(err)
	_, err = out.Write(data)
	fatal(err)
	fatal(out.Close())
}
func seedFor(dir, channel string, init bool) ed25519.PrivateKey {
	var raw []byte
	if dir == "" {
		require(channel == "filters", "App signing requires a local key directory")
		raw = []byte(os.Getenv("ZAP_FILTER_SEED"))
	} else {
		name := filepath.Join(dir, channel+".seed")
		if _, err := os.Lstat(name); os.IsNotExist(err) && init {
			seed := make([]byte, ed25519.SeedSize)
			_, err = rand.Read(seed)
			fatal(err)
			writeNew(name, []byte(base64.StdEncoding.EncodeToString(seed)), 0600)
		}
		info, err := os.Lstat(name)
		fatal(err)
		require(info.Mode().IsRegular() && info.Mode().Perm()&0077 == 0, "Signing seed must be a private, regular file")
		raw, err = os.ReadFile(name)
		fatal(err)
	}
	seed, err := base64.StdEncoding.DecodeString(string(raw))
	fatal(err)
	require(len(seed) == ed25519.SeedSize, "Missing or invalid release key")
	return ed25519.NewKeyFromSeed(seed)
}
func pub(key ed25519.PrivateKey) string { return hex.EncodeToString(key.Public().(ed25519.PublicKey)) }

type webInput struct {
	Hosts, Markers []string
	Notice         string
}

func signWeb(folder string, key ed25519.PrivateKey) {
	path := filepath.Join(folder, "Zap-web-input.json")
	info, err := os.Lstat(path)
	fatal(err)
	require(info.Mode().IsRegular() && info.Size() > 0 && info.Size() <= 245000, "Invalid browser policy input")
	raw, err := os.ReadFile(path)
	fatal(err)
	var input webInput
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	fatal(decoder.Decode(&input))
	require(decoder.Decode(new(any)) == io.EOF, "Unexpected trailing browser data")
	require(len(input.Hosts) >= 1000 && len(input.Hosts) <= 8000 && len(input.Markers) > 0 && len(input.Markers) <= 48 &&
		len(input.Notice) > 100 && len(input.Notice) <= 4096, "Invalid browser policy shape")
	host := regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)
	marker := regexp.MustCompile(`^[a-z0-9][a-z0-9-]{4,62}[a-z0-9]$`)
	for i, name := range input.Hosts {
		require(len(name) <= 253 && host.MatchString(name) && (i == 0 || name > input.Hosts[i-1]), "Invalid browser host")
	}
	for i, token := range input.Markers {
		require(marker.MatchString(token) && (i == 0 || token > input.Markers[i-1]), "Invalid reader token")
	}
	now := time.Now().Unix()
	// Always construct the signed object ourselves. Never sign arbitrary
	// upstream bytes or accept an input-supplied channel or timestamp.
	payload, err := json.Marshal(struct {
		Schema                       int
		Repository, Channel, Version string
		Published                    int64
		webInput
	}{1, "IcarusMoth/Zap", "web", fmt.Sprint(now), now, input})
	fatal(err)
	require(len(payload) <= 245000, "Browser policy is too large")
	out, err := json.Marshal(envelope{payload, ed25519.Sign(key, payload)})
	fatal(err)
	writeNew(filepath.Join(folder, "Zap-web.json"), append(out, '\n'), 0644)
	fmt.Println("Signed Zap-web.json")
}
func main() {
	dir := flag.String("keys", "", "directory for local release keys")
	mode := flag.String("mode", "", "init, app, filters or web")
	version := flag.String("version", "", "stable app version")
	folder := flag.String("assets", "", "directory containing release files")
	config := flag.String("config", "dns/release_keys.go", "public trust anchors")
	flag.Parse()
	if *mode == "init" {
		require(*dir != "", "Specify -keys")
		fatal(os.MkdirAll(*dir, 0700))
		info, err := os.Lstat(*dir)
		fatal(err)
		require(info.IsDir() && info.Mode().Perm()&0077 == 0, "Select a private directory with mode 0700")
		a := pub(seedFor(*dir, "app", true))
		f := pub(seedFor(*dir, "filters", true))
		require(a != f, "Use separate signing keys")
		code := fmt.Sprintf("// Public release verification keys. No private material belongs here.\npackage main\n\nconst appPublicKey = %q\nconst filtersPublicKey = %q\n", a, f)
		if old, err := os.ReadFile(*config); err == nil {
			require(string(old) == code, "Refusing to replace existing trust anchors")
			return
		}
		writeNew(*config, []byte(code), 0644)
		return
	}
	require((*mode == "app" || *mode == "filters" || *mode == "web") && *folder != "", "Specify -mode and -assets")
	channel := *mode
	if channel == "web" {
		channel = "filters"
	}
	key := seedFor(*dir, channel, false)
	pins, err := os.ReadFile(*config)
	fatal(err)
	pat := regexp.MustCompile("(?m)^const " + channel + "PublicKey = \"" + pub(key) + "\"$")
	require(pat.Match(pins), "Key does not match the published trust anchor")
	if *mode == "web" {
		signWeb(*folder, key)
		return
	}
	doc := release{1, "IcarusMoth/Zap", *mode, *version, time.Now().Unix(), map[string]asset{}}
	names := []string{"Zap-filters.zip"}
	limit := int64(4000000)
	if *mode == "app" {
		require(regexp.MustCompile(`^(0|[1-9][0-9]{0,3})(\.(0|[1-9][0-9]{0,3})){2}$`).MatchString(*version), "Expected a stable version")
		names = []string{"Zap-" + *version + "-macOS-Universal.pkg", "Zap-" + *version + "-Windows-x64-Setup.exe"}
		limit = 128 << 20
	} else {
		doc.Version = fmt.Sprint(doc.Published)
	}
	for _, name := range names {
		path := filepath.Join(*folder, name)
		info, err := os.Lstat(path)
		fatal(err)
		require(info.Mode().IsRegular() && info.Size() > 0 && info.Size() <= limit, "Invalid release file")
		file, err := os.Open(path)
		fatal(err)
		h := sha256.New()
		n, err := io.Copy(h, file)
		fatal(err)
		fatal(file.Close())
		require(n == info.Size(), "Release file changed while signing")
		doc.Files[name] = asset{n, hex.EncodeToString(h.Sum(nil))}
	}
	payload, err := json.Marshal(doc)
	fatal(err)
	out, err := json.Marshal(envelope{payload, ed25519.Sign(key, payload)})
	fatal(err)
	path := filepath.Join(*folder, "Zap-"+*mode+".json")
	writeNew(path, append(out, '\n'), 0644)
	fmt.Println("Signed", filepath.Base(path))
}
