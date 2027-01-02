package main

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func testKey(t *testing.T) (string, ed25519.PrivateKey) {
	t.Helper()
	p, s, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	return hex.EncodeToString(p), s
}
func signedDoc(t *testing.T, key ed25519.PrivateKey, doc releaseDoc) []byte {
	t.Helper()
	payload, e := json.Marshal(doc)
	if e != nil {
		t.Fatal(e)
	}
	b, e := json.Marshal(releaseEnvelope{payload, ed25519.Sign(key, payload)})
	if e != nil {
		t.Fatal(e)
	}
	return b
}

func TestSignedUpdates(t *testing.T) {
	// Build a simulated new feed with an exact domain absent in the embedded snapshot.
	base, e := os.ReadFile("../shared/automatic.txt")
	if e != nil {
		t.Fatal(e)
	}
	extra := "deliveryfixture.publisher.org"
	with := func(raw string) []byte {
		items := append(strings.Fields(raw), extra)
		slices.Sort(items)
		return []byte(strings.Join(items, "\n") + "\n")
	}
	pack := feedData{base, with(baselineExpanded), with(maximum), []byte(suffixes), []byte("Attribution")}
	makeZIP := func(first string) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		for i, name := range feedNames {
			if i == 0 {
				name = first
			}
			w, err := z.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = w.Write(pack[i]); err != nil {
				t.Fatal(err)
			}
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	archive := makeZIP("automatic.txt")
	unsafe := makeZIP("../automatic.txt")
	if _, err := unpackFeed(unsafe, assetOf(unsafe)); err == nil {
		t.Fatal("path escape accepted")
	}
	if _, err := unpackFeed(archive, assetOf(archive)); err != nil {
		t.Fatal("valid feed rejected", err)
	}
	a, appKey := testKey(t)
	f, feedKey := testKey(t)
	now := time.Now().Unix()
	versions := []string{"0.7.1", "0.10.0", "1.0.0"}
	for _, v := range versions {
		if semver(v) <= semver("0.7.0") {
			t.Fatal(v)
		}
	}
	for _, v := range []string{"00.7.1", "0.7.0-rc", "1.0", "1.0.12345", "1.0.1/../", "1.0.+2"} {
		if semver(v) >= 0 {
			t.Fatal(v)
		}
	}
	installer := []byte("synthetic installer bytes")
	app := releaseDoc{1, repository, "app", "0.8.4", now, map[string]releaseAsset{}}
	for _, platform := range []string{"darwin", "windows"} {
		app.Files[installerName(app.Version, platform)] = assetOf(installer)
	}
	filters := releaseDoc{1, repository, "filters", fmt.Sprint(now), now, map[string]releaseAsset{"Zap-filters.zip": assetOf(archive)}}
	home := t.TempDir()
	name := installerName(app.Version, runtime.GOOS)
	web := map[string][]byte{
		releases + "latest/download/Zap-app.json":          signedDoc(t, appKey, app),
		releases + "download/v" + app.Version + "/" + name: installer,
		releases + "download/zap-filters/Zap-filters.json": signedDoc(t, feedKey, filters),
		releases + "download/zap-filters/Zap-filters.zip":  archive,
	}
	calls := 0
	u := updater{filepath.Join(home, "Updates"), updateTrust{a, f}, now, func(url string, limit int64, w io.Writer) error {
		calls++
		data, ok := web[url]
		if !ok {
			return noNetwork
		}
		if int64(len(data)) > limit {
			return badUpdate
		}
		_, e := w.Write(data)
		return e
	}}
	if _, e := u.keys.verify(signedDoc(t, feedKey, app), "app", now); e == nil {
		t.Fatal("filter key authorized a program")
	}
	if _, e := u.keys.verify(signedDoc(t, appKey, filters), "filters", now); e == nil {
		t.Fatal("channel confusion")
	}
	if _, e := u.keys.verify(signedDoc(t, appKey, app), "app", now-4000); e == nil {
		t.Fatal("future release accepted")
	}
	r := strings.Split(u.check("auto"), "\t")
	if len(r) != 9 || r[0] != "ok" || r[1] != filters.Version || r[2] != app.Version || r[3] != digest(installer) || r[4] != digest(base) || r[8] != fmt.Sprint(now) {
		t.Fatal(r)
	}
	if calls != 5 || u.check("auto") != u.check("status") || calls != 5 {
		t.Fatal("network throttle or offline status")
	}
	idx, err := load("")
	if err != nil || idx.blocked(extra) || !idx.refreshPack(u) || !idx.blocked(extra) || idx.refreshPack(u) {
		t.Fatal("live feed not applied")
	}
	delta, _ := u.changes("")
	if delta == nil || !slices.Equal(delta.Exact, []string{extra}) || len(delta.RemovedExact) != 0 {
		t.Fatal(delta)
	}
	same, _ := u.changes(delta.Version)
	if !same.Unchanged {
		t.Fatal("unexpected full delta")
	}
	older := filters
	older.Published--
	older.Version = fmt.Sprint(older.Published)
	web[releases+"download/zap-filters/Zap-filters.json"] = signedDoc(t, feedKey, older)
	if u.refresh("filters") == nil {
		t.Fatal("accepted a replay")
	}
	// An invalid new archive never advances the active manifest.
	newer := filters
	newer.Published++
	newer.Version = fmt.Sprint(newer.Published)
	newer.Files = map[string]releaseAsset{"Zap-filters.zip": assetOf(unsafe)}
	web[releases+"download/zap-filters/Zap-filters.json"] = signedDoc(t, feedKey, newer)
	web[releases+"download/zap-filters/Zap-filters.zip"] = unsafe
	if u.refresh("filters") == nil {
		t.Fatal("accepted malformed archive")
	}
	if live, err := u.read("filters"); err != nil || live.Version != filters.Version {
		t.Fatal("lost last good feed")
	}
	damaged := signedDoc(t, appKey, app)
	damaged[len(damaged)-5] ^= 1
	web[releases+"latest/download/Zap-app.json"] = damaged
	if u.refresh("app") == nil {
		t.Fatal("tampered metadata")
	}
	if e = os.WriteFile(filepath.Join(u.dir, name), []byte("replaced"), 0600); e != nil {
		t.Fatal(e)
	}
	if strings.Split(u.check("status"), "\t")[2] != "-" {
		t.Fatal("modified installer offered")
	}
	if e = os.WriteFile(filepath.Join(u.filterDir(filters), "Zap-filters.zip"), []byte("replaced"), 0600); e != nil {
		t.Fatal(e)
	}
	if strings.Split(u.check("status"), "\t")[1] != "-" || !idx.blocked(extra) {
		t.Fatal("tamper response")
	}
	// Repair the current pack, advance, then corrupt only the latest archive.
	web[releases+"download/zap-filters/Zap-filters.zip"] = archive
	web[releases+"download/zap-filters/Zap-filters.json"] = signedDoc(t, feedKey, filters)
	if u.refresh("filters") != nil {
		t.Fatal("could not recover")
	}
	newer.Files = filters.Files
	web[releases+"download/zap-filters/Zap-filters.json"] = signedDoc(t, feedKey, newer)
	if u.refresh("filters") != nil {
		t.Fatal("could not advance")
	}
	if os.WriteFile(filepath.Join(u.filterDir(newer), "Zap-filters.zip"), []byte("bad"), 0600) != nil {
		t.Fatal("fixture")
	}
	fallback, body, e := u.availablePack()
	if e != nil || body == nil || fallback.Version != filters.Version {
		t.Fatal("no fallback")
	}
	cold, e := load("")
	if e != nil || !cold.refreshPack(u) || !cold.blocked(extra) {
		t.Fatal("cold recovery failed")
	}
	web[releases+"download/zap-filters/Zap-filters.json"] = signedDoc(t, feedKey, filters)
	if u.refresh("filters") == nil {
		t.Fatal("remote downgrade after fallback")
	}
	u.fetch = func(string, int64, io.Writer) error { return noNetwork }
	if !strings.HasPrefix(u.check("check"), "offline\t") {
		t.Fatal("no offline state")
	}
}
