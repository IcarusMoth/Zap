package main

import (
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Only the existing off-path policy reload does disk I/O. A single atomic
// pointer publishes a validated index. Invalid updates leave it undisturbed.
func (f *filter) rules() *ruleIndex {
	if v := f.live.Load(); v != nil {
		return v
	}
	return &f.index
}
func localUpdates(dir string) updater {
	return updater{dir: filepath.Join(dir, "Updates"), keys: trustedReleases, now: time.Now().Unix()}
}
func (f *filter) refreshPack(u updater) bool {
	info, err := os.Lstat(filepath.Join(u.dir, "filters.json"))
	if err != nil {
		if f.packTime > 0 {
			return false
		}
		info, err = os.Lstat(filepath.Join(u.dir, "filters-previous.json"))
	}
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	if old := f.packStamp; old != nil && os.SameFile(old, info) && info.ModTime().Equal(old.ModTime()) && info.Size() == old.Size() {
		return false
	}
	doc, pack, e := u.availablePack()
	if e != nil || doc.Published <= f.packTime {
		return false
	}
	idx, e := indexRules(string(pack[2]), string(pack[3]))
	if e != nil {
		return false
	}
	f.live.Store(&idx)
	f.packStamp, f.packTime = info, doc.Published
	return true
}

type browserDelta struct {
	Version       string   `json:"version"`
	Unchanged     bool     `json:"unchanged,omitempty"`
	Exact         []string `json:"exact"`
	Suffix        []string `json:"suffix"`
	RemovedExact  []string `json:"removedExact"`
	RemovedSuffix []string `json:"removedSuffix"`
}

func listDelta(old, new string) ([]string, []string) {
	current, previous := set(new), set(old)
	added, removed := []string{}, []string{}
	for name := range current {
		if !previous[name] {
			added = append(added, name)
		}
	}
	for name := range previous {
		if !current[name] {
			removed = append(removed, name)
		}
	}
	slices.Sort(added)
	slices.Sort(removed)
	return added, removed
}
func (u updater) changes(last string) (*browserDelta, *ruleIndex) {
	if current, e := u.read("filters"); e == nil && current.Version == last {
		return &browserDelta{Version: last, Unchanged: true}, nil
	}
	doc, pack, e := u.availablePack()
	if e != nil {
		return nil, nil
	}
	idx, e := indexRules(string(pack[2]), string(pack[3]))
	if e != nil {
		return nil, nil
	}
	delta := &browserDelta{Version: doc.Version}
	delta.Exact, delta.RemovedExact = listDelta(baselineExpanded, string(pack[1]))
	delta.Suffix, delta.RemovedSuffix = listDelta(suffixes, string(pack[3]))
	// Only whole deltas are useful. Live DNS remains active if an older browser
	// baseline is too far behind to apply a bounded set of changes.
	n := 0
	size := 0
	for _, names := range [][]string{delta.Exact, delta.RemovedExact, delta.Suffix, delta.RemovedSuffix} {
		n += len(names)
		for _, name := range names {
			size += len(name) + 3
		}
	}
	if n > 4096 || size > 350000 {
		return nil, &idx
	}
	return delta, &idx
}
