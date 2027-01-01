package main

import (
	"bufio"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/net/publicsuffix"
)

const (
	blockedCanary  = "blocked.zap.invalid"
	maxPolicyHosts = 16_384
	maxPolicyBytes = 5 << 20
)

var badPolicy = errors.New("invalid local policy file")

// Every input is a bounded local file of hostnames. Missing files represent
// an empty list. Reject symlinks, non-regular files and malformed snapshots.
func visitLines(path string, visit func(string) error) error {
	in, err := policyRead(path, openPolicySnapshot)
	if err != nil || in == nil {
		return err
	}
	defer in.Close()
	r := &io.LimitedReader{R: in, N: maxPolicyBytes + 1}
	rows := bufio.NewScanner(r)
	count := 0
	for rows.Scan() {
		if len(rows.Bytes()) == 0 {
			continue
		}
		count++
		if count > maxPolicyHosts || len(rows.Bytes()) > 280 {
			return badPolicy
		}
		if err := visit(rows.Text()); err != nil {
			return err
		}
	}
	if r.N == 0 {
		return badPolicy
	}
	return rows.Err()
}

// A writer can publish a fresh file between Lstat and Open. Revalidate
// before scanning so callbacks never see a mix of two generations.
func openPolicySnapshot(path string) (*os.File, error) {
	for range 4 {
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() || info.Size() > maxPolicyBytes {
			return nil, badPolicy
		}
		in, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		opened, err := in.Stat()
		if err == nil && os.SameFile(info, opened) && opened.Mode().IsRegular() && opened.Size() <= maxPolicyBytes {
			return in, nil
		}
		in.Close()
		if err != nil {
			return nil, err
		}
	}
	return nil, badPolicy
}

func visitHosts(path string, visit func(string) error) error {
	return visitLines(path, func(name string) error {
		if !valid(name) {
			return badPolicy
		}
		return visit(name)
	})
}

// Zero means permanent. Keep expired entries in the snapshot for consistent
// semantics across processes, but check expiry on each matching query.
func readExceptions(path string) (map[string]int64, error) {
	out := make(map[string]int64)
	err := visitLines(path, func(row string) error {
		name, raw, hasExpiry := strings.Cut(row, " ")
		if !valid(name) {
			return badPolicy
		}
		var expires int64
		if hasExpiry {
			v, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || v < 0 || strconv.FormatInt(v, 10) != raw {
				return badPolicy
			}
			expires = v
		}
		if _, exists := out[name]; exists {
			return badPolicy
		}
		if name != blockedCanary && name != "health.zap.invalid" {
			out[name] = expires
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

type policyFiles struct {
	mu      sync.Mutex // serialize the ticker with explicit control requests
	stamps  [3]os.FileInfo
	current atomic.Pointer[localPolicy]
}

type localPolicy struct {
	allow    map[string]int64
	imported names
}

func (p *localPolicy) allowed(s string) bool {
	if p == nil {
		return false
	}
	until, ok := p.allow[s]
	return ok && (until == 0 || until > time.Now().Unix())
}

func (f *filter) allowed(s string) bool { return f.policy.current.Load().allowed(s) }

func (f *filter) imported(s string) bool {
	p := f.policy.current.Load()
	return p != nil && p.imported[s]
}

// These labels can also serve normal content. Require an exact host from
// a recognized browser ad slot or explicit picker, never infer siblings.
var corroborated = set("adverts advertisements adsystem adbanner adroll doubleclick headerbid")

// Browser input is a hint, never permission to block an arbitrary hostname.
func (idx *ruleIndex) shareable(host string) bool {
	if !valid(host) || sensitive(host) || protectedService(host) {
		return false
	}
	if idx.lookup(host) != 0 || idx.delivery(host) {
		return true
	}
	label, parent, _ := strings.Cut(host, ".")
	stem := strings.TrimRight(label, "0123456789")
	if len(label)-len(stem) > 4 || !corroborated[stem] || !strings.Contains(parent, ".") {
		return false
	}
	suffix, _ := publicsuffix.PublicSuffix(parent)
	return suffix != parent
}

func (f *filter) reloadPolicy(force bool) error {
	if f.path == "" {
		return nil
	}
	files := &f.policy
	files.mu.Lock()
	defer files.mu.Unlock()
	dir := filepath.Dir(f.path)
	var stamps [3]os.FileInfo
	changed := f.refreshPack(localUpdates(dir)) || force
	for i, name := range [...]string{"exceptions.txt", "shared-hosts.txt", "desktop-hosts.txt"} {
		info, err := policyRead(filepath.Join(dir, name), os.Lstat)
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		stamps[i] = info
		old := files.stamps[i]
		if info == nil || old == nil {
			changed = changed || info != nil || old != nil
		} else if info.Size() != old.Size() || !info.ModTime().Equal(old.ModTime()) || !os.SameFile(old, info) {
			changed = true
		}
	}
	if !changed {
		return nil
	}
	allow, err := readExceptions(filepath.Join(dir, "exceptions.txt"))
	if err != nil {
		return err
	}
	imported := names{}
	for _, name := range [...]string{"shared-hosts.txt", "desktop-hosts.txt"} {
		err := visitHosts(filepath.Join(dir, name), func(host string) error {
			if f.rules().shareable(host) {
				imported[host] = true
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	// Install both lists together. An imported browser rule is durable in
	// its source file, but must disappear on Undo unless independently
	// learned from DNS or explicitly promoted by a desktop Zap.
	if len(allow) == 0 && len(imported) == 0 {
		files.current.Store(nil)
	} else {
		files.current.Store(&localPolicy{allow, imported})
	}
	files.stamps = stamps
	return nil
}

// A persisted learned entry must be present in both the live filter and
// the on-disk copy. Checking the disk on explicit Zap prevents a full table,
// missing state, or failed save from being reported as a permanent block.
func (f *filter) confirmed(name string) bool {
	if f.allowed(name) {
		return false
	}
	if f.rules().lookup(name) != 0 {
		return true
	}
	f.mu.RLock()
	known := f.learned[name]
	f.mu.RUnlock()
	if !known || f.path == "" {
		return false
	}
	found := false
	err := visitHosts(f.path, func(s string) error {
		found = found || s == name
		return nil
	})
	return err == nil && found && !f.allowed(name)
}

func (f *filter) command(line string) string {
	if line == "RELOAD" {
		if f.reloadPolicy(true) != nil || f.save() != nil {
			return "RELOAD_ERROR"
		}
		return "RELOADED"
	}
	op, host, ok := strings.Cut(line, " ")
	if !ok || !valid(host) || (op != "CHECK" && op != "ZAP") {
		return ""
	}
	if op == "CHECK" {
		if f.reloadPolicy(true) == nil {
			if f.allowed(host) || f.playback(host) {
				return "ALLOWED " + host
			}
			if f.imported(host) || f.confirmed(host) {
				return "BLOCKED " + host
			}
		}
		return "UNKNOWN " + host
	}
	if f.reloadPolicy(true) == nil && f.blocked(host) &&
		(f.rules().lookup(host) != 0 || f.learn(host)) && f.save() == nil && f.confirmed(host) {
		return "BLOCKED " + host
	}
	return "REJECTED " + host
}

// Learn numbered deployment families only after seeing two distinct
// numbered owners alias directly into known ad infrastructure. Keep just
// one number per family until corroborated, in memory for this session.
// Neither a generic CDN label nor a single alias establishes a family.
type shard struct{ stem, parent string }

var shardLabels = set("auction adauction bidder rtb vast vpaid bidstream preroll midroll adbroker adtech adx")

func numberedShard(name string) (shard, int, bool) {
	label, parent, _ := strings.Cut(name, ".")
	n := len(label)
	for n > 0 && label[n-1] >= '0' && label[n-1] <= '9' {
		n--
	}
	if n == 0 || n == len(label) || len(label)-n > 4 || !shardLabels[strings.TrimSuffix(label[:n], "-")] || !strings.Contains(parent, ".") {
		return shard{}, 0, false
	}
	number, _ := strconv.Atoi(label[n:])
	return shard{label[:n], parent}, number, true
}

func (f *filter) observe(owner, target string) {
	key, number, ok := numberedShard(owner)
	if !ok {
		return
	}
	if suffix, _ := publicsuffix.PublicSuffix(key.parent); suffix == key.parent {
		return
	}
	// No circular inference from a previous prediction or a generic ad label.
	known := f.rules().lookup(target) != 0 || dedicated[target]
	for !known {
		_, parent, more := strings.Cut(target, ".")
		if !more {
			return
		}
		known = f.rules().lookup(parent)&suffixBit != 0 || dedicated[parent]
		target = parent
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.proofs == nil {
		f.proofs = make(map[shard]int)
	}
	if first, found := f.proofs[key]; found {
		if first != number {
			f.proofs[key] = -1
		}
	} else if len(f.proofs) < 2048 {
		f.proofs[key] = number
	}
}

func (f *filter) inferred(owner string) bool {
	key, _, ok := numberedShard(owner)
	if !ok {
		return false
	}
	f.mu.RLock()
	defer f.mu.RUnlock()
	return f.proofs[key] == -1
}
