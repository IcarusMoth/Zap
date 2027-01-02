package main

import (
	"bytes"
	"crypto/rand"
	"os"
	"path/filepath"
	"testing"
)

func TestPrivateVault(t *testing.T) {
	key := make([]byte, 32)
	rand.Read(key)
	v := vault{1, []string{"hide\tsite.example.org\tdiv.banner"}, preferences{"cookies": true, "autoplay": false}}
	repo := "fixture/Zap-Sync"
	a, e := sealVault(key, repo, v)
	if e != nil {
		t.Fatal(e)
	}
	b, _ := sealVault(key, repo, v)
	if bytes.Equal(a, b) || bytes.Contains(a, []byte("example.org")) || bytes.Contains(a, key) {
		t.Fatal("encrypted contents")
	}
	got, e := openVault(key, repo, a)
	if e != nil || !sameVault(v, got) {
		t.Fatal("round trip")
	}
	if _, e := openVault(key, repo+"2", a); e == nil {
		t.Fatal("changed repo")
	}
	if _, e := openVault(make([]byte, 32), repo, a); e == nil {
		t.Fatal("wrong key")
	}
	a[len(a)/2] ^= 1
	if _, e := openVault(key, repo, a); e == nil {
		t.Fatal("tamper")
	}
	if _, e := openVault(key, repo, nil); e == nil {
		t.Fatal("truncation")
	}
	v.Preferences["url"] = true
	if _, e := sealVault(key, repo, v); e == nil {
		t.Fatal("unknown setting")
	}
	delete(v.Preferences, "url")
	v.Rows = []string{"https://site.example.org/request"}
	if _, e := sealVault(key, repo, v); e == nil {
		t.Fatal("invalid rule")
	}
}
func TestCloudMergeAndRestore(t *testing.T) {
	a, b, c := "hide\tsite.example.org\tdiv.banner", "hide\tsite.example.org\tdiv.frame", "hide\tsite.example.org\tdiv.slot"
	base := vault{1, []string{a}, preferences{"gpc": true, "pixels": true}}
	local := vault{1, []string{b}, preferences{"gpc": false, "pixels": true}}
	remote := vault{1, []string{a, c}, preferences{"gpc": true, "pixels": false}}
	result := mergeVault(base, local, remote)
	if !sameVault(result, vault{1, []string{b, c}, preferences{"gpc": false, "pixels": false}}) {
		t.Fatal("merge")
	}
	if !sameVault(mergeVault(local, local, remote), remote) {
		t.Fatal("idle override")
	}
	dir := t.TempDir()
	if restoreVault(dir, result) != nil || snapshotBackup(dir, false) != nil || restoreVault(dir, remote) != nil || snapshotBackup(dir, true) != nil {
		t.Fatal("restore failed")
	}
	got, e := rawVault(dir)
	if e != nil || !sameVault(got, result) {
		t.Fatal("wrong restore")
	}
	if _, e = changePrefs(dir, preferences{"url": true}); e == nil {
		t.Fatal("invalid changes")
	}
	if _, e = changePrefs(dir, preferences{"autoplay": true}); e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(filepath.Join(dir, backupFile), []byte("{}"), 0600); e != nil || snapshotBackup(dir, true) == nil {
		t.Fatal("corrupt backup")
	}
	got, e = rawVault(dir)
	if e != nil || !got.Preferences["autoplay"] {
		t.Fatal("corrupt backup overwrote current settings")
	}
}
