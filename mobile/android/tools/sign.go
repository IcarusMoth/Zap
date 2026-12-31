// Publish only the Android update envelope. Verify the APK signature separately with apksigner.
package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"regexp"
	"time"
)

// Same offline app key as dns/release_keys.go. The daily filter key cannot publish code.
const appPublicKey = "6a7eb6b42e541334a48d4826345b0588c2c4a13cff496128cf52d98acb78d934"

type asset struct {
	Size   int64
	SHA256 string
}

type release struct {
	Schema                                int
	Repository, Channel, Package, Version string
	VersionCode, Published                int64
	Files                                 map[string]asset
}

type envelope struct{ Payload, Signature []byte }

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func require(ok bool, reason string) {
	if !ok {
		fmt.Fprintln(os.Stderr, reason)
		os.Exit(1)
	}
}

func main() {
	apk := flag.String("apk", "", "path of the signed Android APK")
	code := flag.Int64("code", 0, "Android versionCode")
	version := flag.String("version", "", "Android versionName (x.y.z)")
	out := flag.String("out", "", "new Zap-android.json path")
	seed := flag.String("seed", "", "path of the offline app.seed")
	flag.Parse()
	require(*apk != "" && *out != "" && *seed != "" && flag.NArg() == 0, "Specify -apk, -code, -version, -out and -seed")
	require(*code > 0 && *code <= 2100000000, "Invalid Android version code")
	require(regexp.MustCompile("^(0|[1-9][0-9]{0,3})([.](0|[1-9][0-9]{0,3})){2}$").MatchString(*version), "Invalid version name")

	info, err := os.Lstat(*seed)
	check(err)
	require(info.Mode().IsRegular() && info.Mode().Perm()&0077 == 0 && info.Size() <= 128, "Expected a private release seed file")
	encoded, err := os.ReadFile(*seed)
	check(err)
	raw, err := base64.StdEncoding.DecodeString(string(encoded))
	require(err == nil && len(raw) == ed25519.SeedSize, "Invalid app seed")
	key := ed25519.NewKeyFromSeed(raw)
	require(hex.EncodeToString(key.Public().(ed25519.PublicKey)) == appPublicKey, "Unexpected release key")

	info, err = os.Lstat(*apk)
	check(err)
	require(info.Mode().IsRegular() && info.Size() > 0 && info.Size() <= 64<<20, "Invalid APK size or type")
	f, err := os.Open(*apk)
	check(err)
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(f, info.Size()+1))
	check(err)
	check(f.Close())
	require(n == info.Size(), "APK changed while signing")

	doc := release{1, "IcarusMoth/Zap", "android", "app.zap.mobile", *version, *code, time.Now().Unix(),
		map[string]asset{"Zap-Android.apk": {n, hex.EncodeToString(h.Sum(nil))}}}
	payload, err := json.Marshal(doc)
	check(err)
	data, err := json.Marshal(envelope{payload, ed25519.Sign(key, payload)})
	check(err)
	dst, err := os.OpenFile(*out, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	check(err)
	_, err = dst.Write(append(data, '\n'))
	check(err)
	check(dst.Close())
	fmt.Printf("Signed Zap-android.json for %s (%d)\n", *version, *code)
}
