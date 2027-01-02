package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestWebPolicy(t *testing.T) {
	app, appKey := testKey(t)
	filters, filterKey := testKey(t)
	const now int64 = 1800000000
	doc := webDocument{1, repository, "web", fmt.Sprint(now), now,
		[]string{"first-demo.com", "second-demo.org"}, []string{"paywall-modal", "subscribe-gate"}, strings.Repeat("notice ", 20)}
	signed := func(doc any, key ed25519.PrivateKey) []byte {
		payload, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(releaseEnvelope{payload, ed25519.Sign(key, payload)})
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	base := filepath.Join(t.TempDir(), "Zap")
	raw := signed(doc, filterKey)
	u := updater{filepath.Join(base, "Updates"), updateTrust{app, filters}, now,
		func(url string, limit int64, w io.Writer) error {
			if url != "https://github.com/IcarusMoth/Zap/releases/download/zap-filters/Zap-web.json" || limit != webLimit {
				t.Fatal("unexpected request")
			}
			_, err := w.Write(raw)
			return err
		}}
	if err := os.MkdirAll(u.dir, 0700); err != nil {
		t.Fatal(err)
	}
	if u.webPolicy() != nil || u.refreshWeb() != nil {
		t.Fatal("initial refresh failed")
	}
	got := u.webPolicy()
	if got == nil || got.Version != doc.Version || len(got.Hosts) != 2 || len(got.Markers) != 2 {
		t.Fatal("missing data")
	}
	if u.refreshWeb() != nil {
		t.Fatal("same feed should be a no-op")
	}
	if runtime.GOOS == "darwin" {
		safe, _ := json.Marshal(got)
		export := filepath.Join(base, "browser-web.json")
		disk, err := os.ReadFile(export)
		if err != nil || !bytes.Equal(safe, disk) {
			t.Fatal("incorrect Safari export")
		}
		if os.WriteFile(export, []byte("bad"), 0600) != nil || u.refreshWeb() != nil {
			t.Fatal("export repair failed")
		}
		disk, _ = os.ReadFile(export)
		if !bytes.Equal(disk, safe) {
			t.Fatal("stale Safari projection")
		}
	}
	bad := func(data []byte) {
		t.Helper()
		if u.verifyWeb(data) != nil {
			t.Fatal("invalid browser data accepted")
		}
	}
	bad(signed(doc, appKey))
	bad(append(make([]byte, webLimit), raw...))
	bad(signed(struct {
		webDocument
		JS string
	}{doc, "script"}, filterKey))
	for _, name := range []string{"127.0.0.1", "foo.corp", "local", "site.local", "foo.invalid", "co.uk", "ads.github.io",
		"www.github.com", "a.microsoftonline.com", "mailto:user@site.org", "https://name.org", "UPPER.org", "*.org",
		"example.net", "bad.org/path", "app.unknown-tld", "host.onion", "unknown.localhost", "foo..com"} {
		d := doc
		d.Hosts = []string{name}
		if u.verifyWeb(signed(d, filterKey)) != nil {
			t.Errorf("invalid host accepted: %q", name)
		}
	}
	for _, tokens := range [][]string{nil, {"#paywall"}, {"short"}, {"div.class"}, {"paywall{display:none}"}, {"gate-a", "gate-a"},
		{"zzzzzz", "aaaaaa"}, {strings.Repeat("a", 65)}, make([]string, 49)} {
		d := doc
		d.Markers = tokens
		bad(signed(d, filterKey))
	}
	for _, mutate := range []func(*webDocument){
		func(d *webDocument) { d.Channel = "app" }, func(d *webDocument) { d.Repository = "other" },
		func(d *webDocument) { d.Schema = 2 }, func(d *webDocument) { d.Version = "1" },
		func(d *webDocument) { d.Published = now + 3601; d.Version = fmt.Sprint(d.Published) },
		func(d *webDocument) { d.Hosts = []string{"foo.com", "foo.com"} },
		func(d *webDocument) { d.Hosts = make([]string, 8001) },
		func(d *webDocument) { d.Hosts = nil }, func(d *webDocument) { d.Notice = "" },
	} {
		d := doc
		mutate(&d)
		bad(signed(d, filterKey))
	}
	older := doc
	older.Published--
	older.Version = fmt.Sprint(older.Published)
	raw = signed(older, filterKey)
	if u.refreshWeb() == nil || u.webPolicy().Version != doc.Version {
		t.Fatal("rollback")
	}
	conflict := doc
	conflict.Hosts = []string{"different-host.org"}
	raw = signed(conflict, filterKey)
	if u.refreshWeb() == nil || len(u.webPolicy().Hosts) != 2 {
		t.Fatal("same-version conflict")
	}
	raw[40] ^= 1
	if u.refreshWeb() == nil || u.webPolicy() == nil {
		t.Fatal("damaged download replaced trusted data")
	}
	u.now += 10*86400 + 1
	if u.webPolicy() != nil {
		t.Fatal("expired policy returned")
	}
	u.now = now
	if err := os.WriteFile(filepath.Join(u.dir, "web.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	if u.webPolicy() != nil {
		t.Fatal("damaged cache trusted")
	}
}

// Optional packaging gate. Only a public key is ever given to tests.
func TestWebPublished(t *testing.T) {
	path := os.Getenv("ZAP_WEB_VERIFY_FILE")
	if path == "" {
		t.Skip("no signed artifact provided")
	}
	keys := trustedReleases
	if override := os.Getenv("ZAP_WEB_TEST_PUBLIC"); override != "" {
		keys.filters = override
	}
	raw, err := bounded(path, webLimit)
	if err != nil {
		t.Fatal(err)
	}
	u := updater{keys: keys, now: time.Now().Unix()}
	got := u.verifyWeb(raw)
	if got == nil || len(got.Hosts) < 1000 {
		t.Fatal("web release rejected")
	}
	data, _ := json.Marshal(got)
	t.Logf("verified %d hosts, %d markers, %d native bytes", len(got.Hosts), len(got.Markers), len(data))
}
