package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

const (
	playbackFile    = "playback-until.txt"
	playbackSeconds = 100
)

// Live DNS has no site context. Limit temporary access to the two exact
// endpoints whose request paths the browser's playback rules filter.
func playbackHost(name string) bool {
	return name == "imasdk.googleapis.com" || name == "pubads.g.doubleclick.net"
}

func playbackEnabled(dir string) bool {
	data, err := bounded(filepath.Join(dir, "playback-enabled.txt"), 1)
	return err == nil && string(data) == "1"
}

func grantPlayback(dir string, data []byte) (int64, error) {
	// Reject unknown fields, duplicate keys and combined operations. Neither
	// the domain list nor the duration can be chosen by a browser message.
	var compact bytes.Buffer
	if len(data) > 128 || json.Compact(&compact, data) != nil ||
		(compact.String() != `{"v":1,"playback":true}` && compact.String() != `{"playback":true,"v":1}`) {
		return 0, badExchange
	}
	if !realDir(dir) || !playbackEnabled(dir) {
		return 0, badExchange
	}
	path := filepath.Join(dir, playbackFile)
	if info, err := os.Lstat(path); !os.IsNotExist(err) && (err != nil || !info.Mode().IsRegular()) {
		return 0, badExchange
	}
	until := time.Now().Unix() + playbackSeconds
	return until, replaceLocal(path, strconv.AppendInt(nil, until, 10))
}

func (f *filter) playback(name string) bool {
	if !playbackHost(name) || f.path == "" || f.imported(name) {
		return false
	}
	// Read on demand so an arriving player request sees the new lease
	// immediately. Unrelated lookups and the reload timer do no extra I/O.
	dir := filepath.Dir(f.path)
	data, err := bounded(filepath.Join(dir, playbackFile), 19)
	if err != nil || len(data) == 0 || data[0] == '0' {
		return false
	}
	until, err := strconv.ParseUint(string(data), 10, 63)
	now := time.Now().Unix()
	return err == nil && now < int64(until) && int64(until) <= now+playbackSeconds && playbackEnabled(dir)
}
