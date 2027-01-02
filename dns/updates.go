// A one-shot, unprivileged update client. Only the explicit desktop CLI checks
// GitHub. No updater, URL, command or credential is exposed to web content.
package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	currentRelease = "0.8.3"
	repository     = "IcarusMoth/Zap"
	releases       = "https://github.com/" + repository + "/releases/"
	maxInstaller   = 128 << 20
	maxFeed        = 4_000_000
	maxManifest    = 16384
)

//go:embed data/expanded.txt
var baselineExpanded string
var badUpdate = errors.New("invalid Zap release")
var noNetwork = errors.New("release unavailable")

type releaseAsset struct {
	Size   int64
	SHA256 string
}
type releaseDoc struct {
	Schema                       int
	Repository, Channel, Version string
	Published                    int64
	Files                        map[string]releaseAsset
}
type releaseEnvelope struct{ Payload, Signature []byte }
type updateTrust struct{ app, filters string }

var trustedReleases = updateTrust{appPublicKey, filtersPublicKey}

func digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }
func semver(s string) int64 {
	parts := strings.Split(s, ".")
	if len(parts) != 3 {
		return -1
	}
	var n int64
	for _, p := range parts {
		v, e := strconv.ParseUint(p, 10, 16)
		if e != nil || v > 9999 || strconv.FormatUint(v, 10) != p {
			return -1
		}
		n = n*10000 + int64(v)
	}
	return n
}
func installerName(ver, platform string) string {
	if platform == "windows" {
		return "Zap-" + ver + "-Windows-x64-Setup.exe"
	}
	return "Zap-" + ver + "-macOS-Universal.pkg"
}
func (keys updateTrust) verify(raw []byte, kind string, now int64) (releaseDoc, error) {
	var envelope releaseEnvelope
	var doc releaseDoc
	key := keys.app
	if kind == "filters" {
		key = keys.filters
	} else if kind != "app" {
		return doc, badUpdate
	}
	pin, err := hex.DecodeString(key)
	if len(raw) > maxManifest || err != nil || len(pin) != ed25519.PublicKeySize || keys.app == keys.filters ||
		json.Unmarshal(raw, &envelope) != nil || !ed25519.Verify(pin, envelope.Payload, envelope.Signature) ||
		json.Unmarshal(envelope.Payload, &doc) != nil || doc.Schema != 1 || doc.Repository != repository ||
		doc.Channel != kind || doc.Published < 1700000000 || doc.Published > now+3600 {
		return releaseDoc{}, badUpdate
	}
	names := []string{"Zap-filters.zip"}
	limit := int64(maxFeed)
	if kind == "app" {
		if semver(doc.Version) < 0 {
			return releaseDoc{}, badUpdate
		}
		names = []string{installerName(doc.Version, "darwin"), installerName(doc.Version, "windows")}
		limit = maxInstaller
	} else if doc.Version != strconv.FormatInt(doc.Published, 10) {
		return releaseDoc{}, badUpdate
	}
	if len(doc.Files) != len(names) {
		return releaseDoc{}, badUpdate
	}
	for _, name := range names {
		f := doc.Files[name]
		b, err := hex.DecodeString(f.SHA256)
		if err != nil || len(b) != 32 || f.Size < 1 || f.Size > limit {
			return releaseDoc{}, badUpdate
		}
	}
	return doc, nil
}

func regular(path string, limit int64) (*os.File, error) {
	info, e := os.Lstat(path)
	if e != nil {
		return nil, e
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, badUpdate
	}
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	fi, e := f.Stat()
	if e != nil || !os.SameFile(info, fi) {
		f.Close()
		return nil, badUpdate
	}
	return f, nil
}
func bounded(path string, limit int64) ([]byte, error) {
	f, e := regular(path, limit)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, limit+1))
	if e != nil || int64(len(b)) > limit {
		return nil, badUpdate
	}
	return b, nil
}
func realDir(path string) bool {
	i, e := os.Lstat(path)
	return e == nil && i.IsDir() && i.Mode()&os.ModeSymlink == 0
}
func matches(path string, want releaseAsset) bool {
	f, e := regular(path, want.Size)
	if e != nil {
		return false
	}
	defer f.Close()
	h := sha256.New()
	n, e := io.Copy(h, io.LimitReader(f, want.Size+1))
	return e == nil && n == want.Size && hex.EncodeToString(h.Sum(nil)) == want.SHA256
}
func assetOf(data []byte) releaseAsset { return releaseAsset{int64(len(data)), digest(data)} }

var feedNames = [...]string{"automatic.txt", "expanded.txt", "maximum.txt", "suffixes.txt", "NOTICE.txt"}

type feedData [5][]byte

func (d *feedData) validate() error {
	if len(d[4]) == 0 || len(d[4]) >= 65536 {
		return badUpdate
	}
	lo := [...]int{700, 10000, 50000, 40000}
	hi := [...]int{20000, 19500, 100000, 100000}
	for i := 0; i < 4; i++ {
		n := bytes.Count(d[i], []byte("\n"))
		if n < lo[i] || n > hi[i] || d[i][len(d[i])-1] != '\n' {
			return badUpdate
		}
		last := ""
		for line := range strings.Lines(string(d[i])) {
			h := line[:len(line)-1]
			if !valid(h) || h <= last || exempt[h[strings.LastIndexByte(h, '.')+1:]] {
				return badUpdate
			}
			last = h
		}
	}
	// Match each host to a complete label before accepting a replacement.
	for _, host := range []string{"github.com", "githubusercontent.com", "githubassets.com", "github.io", "github.dev", "githubapp.com", "windowsupdate.com", "mozilla.org", "mozilla.com", "chrome.com", "ajay.app"} {
		if bytes.Contains(d[2], []byte("."+host+"\n")) || bytes.Contains(d[2], []byte("\n"+host+"\n")) || bytes.HasPrefix(d[2], []byte(host+"\n")) {
			return badUpdate
		}
	}
	idx, err := indexRules(string(d[2]), string(d[3]))
	if err != nil || idx.lookup("overwolf-d.openx.net") == 0 || idx.lookup("securepubads.g.doubleclick.net") == 0 {
		return badUpdate
	}
	expanded := set(string(d[1]))
	for line := range strings.Lines(string(d[0])) {
		if !expanded[line[:len(line)-1]] {
			return badUpdate
		}
	}
	// Validate that Maximum is exactly the union of Expanded and the suffixes.
	count := bytes.Count(d[3], []byte("\n"))
	for line := range strings.Lines(string(d[1])) {
		entry := idx.lookup(line[:len(line)-1])
		if entry == 0 {
			return badUpdate
		}
		if entry&suffixBit == 0 {
			count++
		}
	}
	if count != bytes.Count(d[2], []byte("\n")) {
		return badUpdate
	}
	return nil
}
func unpackFeed(data []byte, asset releaseAsset) (*feedData, error) {
	if len(data) > maxFeed || assetOf(data) != asset {
		return nil, badUpdate
	}
	a, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(a.File) != len(feedNames) {
		return nil, badUpdate
	}
	out := new(feedData)
	total := 0
	for i, entry := range a.File {
		if entry.Name != feedNames[i] || !entry.Mode().IsRegular() || entry.UncompressedSize64 > 2_000_000 {
			return nil, badUpdate
		}
		r, err := entry.Open()
		if err != nil {
			return nil, err
		}
		b, err := io.ReadAll(io.LimitReader(r, 2_000_001))
		r.Close()
		total += len(b)
		if err != nil || len(b) > 2_000_000 || total > 6_000_000 {
			return nil, badUpdate
		}
		out[i] = b
	}
	if err = out.validate(); err != nil {
		return nil, err
	}
	return out, nil
}

type updater struct {
	dir   string
	keys  updateTrust
	now   int64
	fetch func(string, int64, io.Writer) error
}

func (u updater) read(kind string) (releaseDoc, error) {
	raw, err := bounded(filepath.Join(u.dir, kind+".json"), maxManifest)
	if err != nil {
		return releaseDoc{}, err
	}
	return u.keys.verify(raw, kind, u.now)
}
func (u updater) filterDir(doc releaseDoc) string {
	return filepath.Join(u.dir, "filters-"+doc.Version)
}
func (u updater) loadPack(doc releaseDoc) (*feedData, error) {
	base := u.filterDir(doc)
	if !realDir(u.dir) || !realDir(base) {
		return nil, badUpdate
	}
	raw, err := bounded(filepath.Join(base, "Zap-filters.zip"), maxFeed)
	if err != nil {
		return nil, err
	}
	return unpackFeed(raw, doc.Files["Zap-filters.zip"])
}

// The active manifest remains the anti-replay watermark. Save exactly one
// verified predecessor for cold starts and offline recovery.
func (u updater) previousFeed() (releaseDoc, error) {
	b, err := bounded(filepath.Join(u.dir, "filters-previous.json"), maxManifest)
	if err != nil {
		return releaseDoc{}, err
	}
	return u.keys.verify(b, "filters", u.now)
}
func (u updater) availablePack() (releaseDoc, *feedData, error) {
	d, e := u.read("filters")
	if e == nil {
		if pack, err := u.loadPack(d); err == nil {
			return d, pack, nil
		}
	}
	old, err := u.previousFeed()
	if err != nil || (e == nil && old.Published >= d.Published) {
		return releaseDoc{}, nil, badUpdate
	}
	pack, err := u.loadPack(old)
	return old, pack, err
}

func (u updater) installer(doc releaseDoc) (string, releaseAsset) {
	name := installerName(doc.Version, runtime.GOOS)
	return filepath.Join(u.dir, name), doc.Files[name]
}

func (u updater) refresh(kind string) error {
	var buf bytes.Buffer
	prefix := "download/zap-filters/"
	if kind == "app" {
		prefix = "latest/download/"
	}
	if err := u.fetch(releases+prefix+"Zap-"+kind+".json", maxManifest, &buf); err != nil {
		return err
	}
	doc, err := u.keys.verify(buf.Bytes(), kind, u.now)
	if err != nil {
		return err
	}
	old, oldErr := u.read(kind)
	if kind == "filters" && oldErr != nil {
		if known, e := u.previousFeed(); e == nil && (doc.Published < known.Published || doc.Version == known.Version && !sameAssets(doc, known)) {
			return badUpdate
		}
	}
	if oldErr == nil {
		if doc.Published < old.Published || (kind == "app" && semver(doc.Version) < semver(old.Version)) {
			return badUpdate
		}
		if doc.Version == old.Version && !sameAssets(doc, old) {
			return badUpdate
		}
	}
	if kind == "filters" {
		if u.now-doc.Published > 10*86400 {
			return badUpdate
		}
		if oldErr != nil || old.Version != doc.Version || !u.completeFeed(old) {
			if err = u.stageFeed(doc, old); err != nil {
				return err
			}
		} else {
			return nil
		}
	} else {
		if semver(doc.Version) < semver(currentRelease) {
			return badUpdate
		}
		if semver(doc.Version) > semver(currentRelease) {
			path, asset := u.installer(doc)
			if !matches(path, asset) {
				if err = u.stageInstaller(doc, path, asset); err != nil {
					return err
				}
			}
		}
	}
	var retired releaseDoc
	if kind == "filters" && oldErr == nil && doc.Version != old.Version && u.completeFeed(old) {
		path := filepath.Join(u.dir, "filters-previous.json")
		retired, _ = u.previousFeed()
		raw, e := bounded(filepath.Join(u.dir, "filters.json"), maxManifest)
		if e != nil {
			return e
		}
		known, e := u.keys.verify(raw, "filters", u.now)
		if e != nil || known.Version != old.Version || !sameAssets(known, old) {
			return badUpdate
		}
		if e = replaceLocal(path, raw); e != nil {
			return e
		}
	}
	if err := replaceLocal(filepath.Join(u.dir, kind+".json"), buf.Bytes()); err != nil {
		return err
	}
	if oldErr == nil && doc.Version != old.Version {
		if kind == "filters" {
			if retired.Version != "" && retired.Version != old.Version && retired.Version != doc.Version {
				u.removePack(retired)
			}
			if keep, e := u.previousFeed(); e == nil && keep.Version != old.Version {
				u.removePack(old)
			}
		} else {
			path, asset := u.installer(old)
			if matches(path, asset) {
				_ = os.Remove(path)
			}
		}
	}
	return nil
}
func sameAssets(a, b releaseDoc) bool {
	if len(a.Files) != len(b.Files) {
		return false
	}
	for name, file := range a.Files {
		if b.Files[name] != file {
			return false
		}
	}
	return true
}
func (u updater) removePack(doc releaseDoc) {
	folder := u.filterDir(doc)
	if !realDir(folder) {
		return
	}
	for _, name := range feedNames {
		_ = os.Remove(filepath.Join(folder, name))
	}
	_ = os.Remove(filepath.Join(folder, "Zap-filters.zip"))
	_ = os.Remove(folder)
}
func (u updater) completeFeed(doc releaseDoc) bool {
	d, e := u.loadPack(doc)
	if e != nil {
		return false
	}
	for i, name := range feedNames {
		if !matches(filepath.Join(u.filterDir(doc), name), assetOf(d[i])) {
			return false
		}
	}
	return true
}
func (u updater) stageFeed(doc, old releaseDoc) error {
	var buf bytes.Buffer
	asset := doc.Files["Zap-filters.zip"]
	if old.Version != "" && old.Files["Zap-filters.zip"] == asset && realDir(u.filterDir(old)) {
		if raw, err := bounded(filepath.Join(u.filterDir(old), "Zap-filters.zip"), maxFeed); err == nil && assetOf(raw) == asset {
			buf.Write(raw)
		}
	}
	if buf.Len() == 0 {
		if err := u.fetch(releases+"download/zap-filters/Zap-filters.zip", asset.Size, &buf); err != nil {
			return err
		}
	}
	d, err := unpackFeed(buf.Bytes(), asset)
	if err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(u.dir, ".filters-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err = os.WriteFile(filepath.Join(tmp, "Zap-filters.zip"), buf.Bytes(), 0600); err != nil {
		return err
	}
	for i, name := range feedNames {
		if err = os.WriteFile(filepath.Join(tmp, name), d[i], 0600); err != nil {
			return err
		}
	}
	// A previously interrupted publish can leave only this named, verified version.
	if realDir(u.filterDir(doc)) {
		u.removePack(doc)
	}
	return os.Rename(tmp, u.filterDir(doc))
}
func (u updater) stageInstaller(doc releaseDoc, path string, asset releaseAsset) error {
	tmp, err := os.CreateTemp(u.dir, ".installer-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	url := releases + "download/v" + doc.Version + "/" + filepath.Base(path)
	err = u.fetch(url, asset.Size, tmp)
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if !matches(tmp.Name(), asset) {
		return badUpdate
	}
	return os.Rename(tmp.Name(), path)
}

func download(ctx context.Context) func(string, int64, io.Writer) error {
	client := &http.Client{CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 5 || req.URL.Scheme != "https" || req.URL.User != nil ||
			!slices.Contains([]string{"github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"}, req.URL.Host) {
			return badUpdate
		}
		return nil
	}}
	return func(url string, limit int64, w io.Writer) error {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", "Zap-Update")
		req.Header.Set("Accept-Encoding", "identity")
		res, err := client.Do(req)
		if err != nil {
			return noNetwork
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK || res.ContentLength > limit {
			return noNetwork
		}
		n, err := io.Copy(w, io.LimitReader(res.Body, limit+1))
		if err != nil || n == 0 || n > limit {
			return badUpdate
		}
		return nil
	}
}

func (u updater) last() int64 {
	data, _ := bounded(filepath.Join(u.dir, "last-check"), 16)
	when, _ := strconv.ParseInt(string(data), 10, 64)
	if when > 0 && when <= u.now {
		return when
	}
	return 0
}
func (u updater) report(state string) string {
	values := []string{state, "-", "-", "-", "-", "-", "-", "-", "-"}
	if realDir(u.dir) {
		if when := u.last(); when > 0 {
			values[8] = fmt.Sprint(when)
		}
		if doc, pack, err := u.availablePack(); err == nil {
			values[1] = doc.Version
			for i := 0; i < 4; i++ {
				values[4+i] = digest(pack[i])
			}
		}
		if doc, err := u.read("app"); err == nil && semver(doc.Version) > semver(currentRelease) {
			path, file := u.installer(doc)
			if matches(path, file) {
				values[2], values[3] = doc.Version, file.SHA256
			}
		}
	}
	return strings.Join(values, "\t")
}
func (u updater) check(mode string) string {
	if mode == "status" {
		return u.report("ok")
	}
	if mode != "check" && mode != "auto" {
		return u.report("error")
	}
	if os.MkdirAll(u.dir, 0700) != nil || !realDir(u.dir) {
		return u.report("error")
	}
	lock, err := lockBridge(filepath.Join(u.dir, ".check-lock"))
	if err != nil {
		return u.report("error")
	}
	defer lock.Close()
	if mode == "auto" && u.now-u.last() < 12*3600-120 {
		return u.report("ok")
	}
	f := u.refresh("filters")
	a := u.refresh("app")
	// A separate, optional release asset. Its absence or rejection never
	// interferes with app updates or the primary desktop filter channel.
	_ = u.refreshWeb()
	if a == nil && f != nil {
		// A missing filter release must not prevent a separately signed
		// update that can repair the filter client. Keep retrying both.
		if doc, err := u.read("app"); err == nil && semver(doc.Version) > semver(currentRelease) {
			return u.report("ok")
		}
	}
	if f != nil || a != nil {
		if (f == nil || errors.Is(f, noNetwork)) && (a == nil || errors.Is(a, noNetwork)) {
			return u.report("offline")
		}
		return u.report("error")
	}
	if replaceLocal(filepath.Join(u.dir, "last-check"), []byte(fmt.Sprint(u.now))) != nil {
		return u.report("error")
	}
	return u.report("ok")
}
func runUpdates() bool {
	if len(os.Args) != 3 || os.Args[1] != "--updates" {
		return false
	}
	dir, err := os.UserConfigDir()
	if runtime.GOOS == "windows" {
		dir, err = os.UserCacheDir()
		dir = filepath.Join(dir, "Zap", "DNS")
	} else {
		dir = filepath.Join(dir, "Zap")
	}
	if err != nil || !filepath.IsAbs(dir) {
		fmt.Println("error\t-\t-\t-\t-\t-\t-\t-\t-")
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	defer cancel()
	u := updater{filepath.Join(dir, "Updates"), trustedReleases, time.Now().Unix(), download(ctx)}
	fmt.Println(u.check(os.Args[2]))
	return true
}
