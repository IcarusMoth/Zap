// Private, opt-in sync. Only the unelevated desktop CLI starts network work.
// No token, key or path is accepted from an extension. GitHub sees ciphertext.
package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
)

const prefsFile = "browser-preferences.json"
const cloudFile = "sync-config.json"
const cloudKey = "sync-key.bin"
const backupFile = "browser-backup.json"

var prefsAllowed = set("annoyances cookies sponsored layout compatibility cleanLinks pixels gpc fingerprinting autoplay banners newsletters floating prompts social skipIntros skipOutros skipRecaps skipReminders hideEndScreens hidePromos muteCommercials threats")

type preferences map[string]bool

func (p preferences) valid() bool {
	for k := range p {
		if !prefsAllowed[k] {
			return false
		}
	}
	return true
}
func prefsAt(dir string) (preferences, error) {
	raw, e := readLocal(filepath.Join(dir, prefsFile))
	p := preferences{}
	if e != nil || raw != nil && (len(raw) > 4096 || json.Unmarshal(raw, &p) != nil || p == nil || !p.valid()) {
		return nil, badExchange
	}
	return p, nil
}
func writeJSON(path string, value any) error {
	b, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return replaceLocal(path, b)
}
func changePrefs(dir string, changes preferences) ([]byte, error) {
	if !changes.valid() || os.MkdirAll(dir, 0700) != nil {
		return nil, badExchange
	}
	l, e := lockBridge(filepath.Join(dir, ".share.lock"))
	if e != nil {
		return nil, e
	}
	defer l.Close()
	p, e := prefsAt(dir)
	if e != nil {
		return nil, e
	}
	maps.Copy(p, changes)
	if e = writeJSON(filepath.Join(dir, prefsFile), p); e != nil {
		return nil, e
	}
	return json.Marshal(map[string]any{"ok": true, "preferences": p})
}

type vault struct {
	Version     int
	Rows        []string
	Preferences preferences
}

func (v vault) valid() bool {
	if v.Version != 1 || v.Rows == nil || len(v.Rows) > 4096 || v.Preferences == nil || !v.Preferences.valid() {
		return false
	}
	seen := map[string]bool{}
	for _, r := range v.Rows {
		k := rowKey(r)
		if k == "" || seen[k] || strings.HasPrefix(r, "remove\t") {
			return false
		}
		seen[k] = true
	}
	return true
}
func newVault() vault { return vault{1, []string{}, preferences{}} }
func rawVault(dir string) (vault, error) {
	v := newVault()
	raw, e := readLocal(filepath.Join(dir, "browser-rules.json"))
	if e != nil || raw != nil && json.Unmarshal(raw, &v.Rows) != nil {
		return v, badExchange
	}
	v.Preferences, e = prefsAt(dir)
	if e != nil || !v.valid() {
		return v, badExchange
	}
	slices.Sort(v.Rows)
	return v, nil
}
func restoreVault(dir string, v vault) error {
	if !v.valid() {
		return badExchange
	}
	if err := writeJSON(filepath.Join(dir, prefsFile), v.Preferences); err != nil {
		return err
	}
	return writeJSON(filepath.Join(dir, "browser-rules.json"), v.Rows)
}
func readVault(path string) (vault, error) {
	var v vault
	b, e := readLocal(path)
	if b == nil && e == nil {
		return newVault(), nil
	}
	if e != nil || json.Unmarshal(b, &v) != nil || !v.valid() {
		return v, badExchange
	}
	return v, nil
}
func snapshotBackup(dir string, restore bool) error {
	l, e := lockBridge(filepath.Join(dir, ".share.lock"))
	if e != nil {
		return e
	}
	defer l.Close()
	path := filepath.Join(dir, backupFile)
	if restore {
		var v vault
		data, err := readLocal(path)
		if err != nil || data == nil || json.Unmarshal(data, &v) != nil || !v.valid() {
			return badExchange
		}

		if old, err := rawVault(dir); err == nil {
			if e = writeJSON(filepath.Join(dir, "browser-before-restore.json"), old); e != nil {
				return e
			}
		}
		return restoreVault(dir, v)
	}
	v, e := rawVault(dir)
	if e != nil {
		return e
	}
	return writeJSON(path, v)
}
func rowMap(v vault) map[string]string {
	m := map[string]string{}
	for _, r := range v.Rows {
		m[rowKey(r)] = r
	}
	return m
}

// Apply just the local changes since the previous successful exchange.
// Deletions propagate. Unmodified records follow the remote copy.
func mergeChanges[T comparable](dst, base, local map[string]T) {
	for k := range base {
		if _, ok := local[k]; !ok {
			delete(dst, k)
		}
	}
	for k, v := range local {
		if b, ok := base[k]; !ok || v != b {
			dst[k] = v
		}
	}
}
func mergeVault(base, local, remote vault) vault {
	v := newVault()
	maps.Copy(v.Preferences, remote.Preferences)
	mergeChanges(v.Preferences, base.Preferences, local.Preferences)
	rows := rowMap(remote)
	mergeChanges(rows, rowMap(base), rowMap(local))
	v.Rows = slices.Sorted(maps.Values(rows))
	if v.Rows == nil {
		v.Rows = []string{}
	}
	return v
}
func sameVault(a, b vault) bool {
	return maps.Equal(a.Preferences, b.Preferences) && slices.Equal(a.Rows, b.Rows)
}
func cipherFor(key []byte) (cipher.AEAD, error) {
	if len(key) != 32 {
		return nil, badExchange
	}
	c, e := aes.NewCipher(key)
	if e != nil {
		return nil, e
	}
	return cipher.NewGCMWithRandomNonce(c)
}
func sealVault(key []byte, repo string, v vault) ([]byte, error) {
	if !v.valid() {
		return nil, badExchange
	}
	c, e := cipherFor(key)
	if e != nil {
		return nil, e
	}
	b, e := json.Marshal(v)
	if e != nil || len(b) > 700000 {
		return nil, badExchange
	}
	return c.Seal(nil, nil, b, []byte("Zap v1 "+repo)), nil
}
func openVault(key []byte, repo string, b []byte) (v vault, err error) {
	c, e := cipherFor(key)
	if e != nil || len(b) > 701000 {
		return v, badExchange
	}
	msg, e := c.Open(nil, nil, b, []byte("Zap v1 "+repo))
	if e != nil || json.Unmarshal(msg, &v) != nil || !v.valid() {
		return vault{}, badExchange
	}
	return v, nil
}

type cloudConfig struct{ Repo, CLI, Config string }

var repoPattern = regexp.MustCompile("^[a-zA-Z0-9-]{1,39}/Zap-Sync$")

func (c cloudConfig) api(ctx context.Context, path string, request, result any) error {
	if !slices.Contains([]string{"gh", "gh.exe"}, strings.ToLower(filepath.Base(c.CLI))) || !repoPattern.MatchString(c.Repo) || !filepath.IsAbs(c.CLI) || (c.Config != "" && !filepath.IsAbs(c.Config)) {
		return badExchange
	}
	args := []string{"api", "--hostname", "github.com", path}
	if request != nil {
		args = append(args, "--method", "PUT", "--input", "-")
	}
	cmd := exec.CommandContext(ctx, c.CLI, args...)
	cmd.Env = []string{"GH_HOST=github.com", "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1"}
	for _, name := range []string{"HOME", "PATH", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "TEMP", "TMPDIR", "USER", "LANG"} {
		if val := os.Getenv(name); val != "" {
			cmd.Env = append(cmd.Env, name+"="+val)
		}
	}
	if c.Config != "" {
		cmd.Env = append(cmd.Env, "GH_CONFIG_DIR="+c.Config)
	}
	if request != nil {
		b, e := json.Marshal(request)
		if e != nil {
			return e
		}
		cmd.Stdin = bytes.NewReader(b)
	}
	pipe, e := cmd.StdoutPipe()
	if e != nil {
		return e
	}
	if e = cmd.Start(); e != nil {
		return e
	}
	b, e := io.ReadAll(io.LimitReader(pipe, 2<<20))
	pipe.Close()
	if cmd.Wait() != nil || e != nil || len(b) >= 2<<20 || json.Unmarshal(b, result) != nil {
		return errors.New("private GitHub exchange failed")
	}
	return nil
}
func (c cloudConfig) guard(ctx context.Context) error {
	var user struct {
		Login string
		ID    int64
	}
	var repo struct {
		Private, Fork, Archived bool
		Visibility, Full_name   string
		Owner                   struct{ ID int64 }
	}
	if c.api(ctx, "user", nil, &user) != nil || c.api(ctx, "repos/"+c.Repo, nil, &repo) != nil ||
		!repo.Private || repo.Fork || repo.Archived || repo.Visibility != "private" || repo.Full_name != c.Repo || user.ID < 1 || repo.Owner.ID != user.ID || user.Login+"/Zap-Sync" != c.Repo {
		return errors.New("private repository owner check failed")
	}
	return nil
}
func (c cloudConfig) download(ctx context.Context, key []byte) (vault, string, error) {
	var doc struct{ Content, SHA, Encoding string }
	e := c.api(ctx, "repos/"+c.Repo+"/contents/vault.zap", nil, &doc)
	if e != nil || doc.Encoding != "base64" || len(doc.SHA) < 40 {
		return vault{}, "", badExchange
	}
	raw, e := base64.StdEncoding.DecodeString(doc.Content)
	if e != nil {
		return vault{}, "", badExchange
	}
	v, e := openVault(key, c.Repo, raw)
	return v, doc.SHA, e
}
func (c cloudConfig) upload(ctx context.Context, key []byte, v vault, sha string) error {
	b, e := sealVault(key, c.Repo, v)
	if e != nil {
		return e
	}
	person := map[string]string{"name": "Zap", "email": "zap@users.noreply.github.com"}
	req := map[string]any{"message": "Update encrypted settings", "author": person, "committer": person, "content": base64.StdEncoding.EncodeToString(b)}
	if sha != "" {
		req["sha"] = sha
	}
	var result struct{ Content struct{ SHA string } }
	if c.api(ctx, "repos/"+c.Repo+"/contents/vault.zap", req, &result) != nil || result.Content.SHA == "" {
		return errors.New("sync write failed or another device changed the file")
	}
	check, _, e := c.download(ctx, key)
	if e != nil || !sameVault(v, check) {
		return errors.New("encrypted read-back failed")
	}
	return nil
}
func profileDir() (string, error) {
	if runtime.GOOS == "windows" {
		d, e := os.UserCacheDir()
		return filepath.Join(d, "Zap", "DNS"), e
	}
	d, e := os.UserConfigDir()
	return filepath.Join(d, "Zap"), e
}
func syncCommand(args []string) error {
	dir, e := profileDir()
	if e != nil || !filepath.IsAbs(dir) || os.MkdirAll(dir, 0700) != nil || !realDir(dir) {
		return badExchange
	}
	gate, e := lockBridge(filepath.Join(dir, ".cloud.lock"))
	if e != nil {
		return e
	}
	defer gate.Close()
	conf := filepath.Join(dir, cloudFile)
	if args[0] == "--sync-off" {
		return os.Remove(conf)
	}
	if args[0] == "--rules-backup" || args[0] == "--rules-restore" {
		return snapshotBackup(dir, args[0] == "--rules-restore")
	}
	keyPath := filepath.Join(dir, cloudKey)
	c := cloudConfig{}
	init := args[0] == "--sync-init"
	if init {
		if len(args) != 2 && len(args) != 3 {
			return badExchange
		}
		c.Repo = args[1]
		if len(args) == 3 {
			c.Config = args[2]
		}
		c.CLI, e = exec.LookPath("gh")
		if e != nil {
			return e
		}
	} else {
		b, err := readLocal(conf)
		if err != nil || json.Unmarshal(b, &c) != nil {
			return badExchange
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	if e = c.guard(ctx); e != nil {
		return e
	}
	key, e := readLocal(keyPath)
	if e != nil {
		return e
	}
	fresh := key == nil
	if fresh && init {
		var existing struct{ Size *int64 }
		if c.api(ctx, "repos/"+c.Repo, nil, &existing) != nil || existing.Size == nil || *existing.Size != 0 {
			return errors.New("copy the key from the first device before connecting")
		}
		key = make([]byte, 32)
		if _, e = rand.Read(key); e != nil {
			return e
		}
		f, err := os.OpenFile(keyPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, e = f.Write(key)
		ce := f.Close()
		if e != nil || ce != nil {
			return badExchange
		}
	}
	if len(key) != 32 {
		return badExchange
	}
	if info, e := os.Lstat(keyPath); e != nil || !info.Mode().IsRegular() || runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		return badExchange
	}
	last := filepath.Join(dir, "sync-last.json")
	base, e := readVault(last)
	if e != nil {
		return e
	}
	remote := newVault()
	sha := ""
	if !fresh {
		remote, sha, e = c.download(ctx, key)
		if e != nil {
			// A failed initial PUT may have left a key but no configuration.
			// A create-only PUT can't overwrite a vault that already exists.
			var repo struct{ Size *int64 }
			_, absent := os.Lstat(conf)
			if !init || !os.IsNotExist(absent) || c.api(ctx, "repos/"+c.Repo, nil, &repo) != nil || repo.Size == nil || *repo.Size != 0 {
				return errors.New("unable to authenticate the remote vault")
			}
			fresh = true
			remote = newVault()
			sha = ""
		}
	}
	// Never hold the shared browser lock during network activity.
	readCurrent := func() (vault, error) {
		l, e := lockBridge(filepath.Join(dir, ".share.lock"))
		if e != nil {
			return vault{}, e
		}
		defer l.Close()
		return rawVault(dir)
	}
	local, e := readCurrent()
	if e != nil {
		return e
	}
	merged := mergeVault(base, local, remote)
	if !merged.valid() {
		return badExchange
	}
	if fresh || !sameVault(merged, remote) {
		if e = c.upload(ctx, key, merged, sha); e != nil {
			return e
		}
	}
	l, e := lockBridge(filepath.Join(dir, ".share.lock"))
	if e != nil {
		return e
	}
	defer l.Close()
	current, e := rawVault(dir)
	if e != nil {
		return e
	}
	next := mergeVault(local, current, merged)
	if !sameVault(next, current) {
		if e = writeJSON(filepath.Join(dir, "browser-before-sync.json"), current); e != nil {
			return e
		}
		if e = restoreVault(dir, next); e != nil {
			return e
		}
	}
	if !sameVault(base, merged) || init {
		if e = writeJSON(last, merged); e != nil {
			return e
		}
	}
	if init {
		if e = writeJSON(conf, c); e != nil {
			return e
		}
	}
	return replaceLocal(filepath.Join(dir, "sync-ok"), []byte(fmt.Sprint(time.Now().Unix())))
}
func runCloud() bool {
	if len(os.Args) < 2 || !slices.Contains([]string{"--sync-init", "--sync-now", "--sync-off", "--rules-backup", "--rules-restore"}, os.Args[1]) {
		return false
	}
	if err := syncCommand(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "Zap sync or backup failed. Check your private login, repository and key.")
		os.Exit(1)
	}
	fmt.Println("Zap settings operation verified.")
	return true
}
