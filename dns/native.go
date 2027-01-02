// Native messaging runs on demand as the same user as the browser. Each
// invocation exchanges a single bounded message and never starts a DNS server.
// No local HTTP endpoint, browser profile access, arbitrary filenames or URLs.
package main

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
)

const chromeOrigin = "chrome-extension://ifclpfiecmlbgiiedlnekcppeilhlnaj/"

func legacyMacOrigin() string {
	home, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	path := filepath.Join(home, "Zap", "Chrome")
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	sum := sha256.Sum256([]byte(path))
	id := []byte(hex.EncodeToString(sum[:16]))
	for i, c := range id {
		id[i] = 'a' + byte(strings.IndexByte("0123456789abcdef", c))
	}
	return "chrome-extension://" + string(id) + "/"
}

const firefoxID = "companion@zap.desktop"

func nativeClient(args []string) bool {
	if len(args) == 0 {
		return false
	}
	if args[0] == chromeOrigin || (runtime.GOOS == "darwin" && args[0] != "" && args[0] == legacyMacOrigin()) {
		return true
	}
	return len(args) >= 2 && filepath.Base(args[0]) == "com.zap.desktop.json" && args[1] == firefoxID
}

func runNative() bool {
	if !nativeClient(os.Args[1:]) {
		return false
	}
	dir, err := os.UserConfigDir()
	state := "learned-dns.txt"
	if runtime.GOOS == "windows" {
		dir, err = os.UserCacheDir()
		state = "learned-hosts.txt"
		dir = filepath.Join(dir, "Zap", "DNS")
	} else {
		dir = filepath.Join(dir, "Zap")
	}
	if err == nil && filepath.IsAbs(dir) {
		nativeMessage(os.Stdin, os.Stdout, dir, state)
	}
	return true
}

type exchange struct {
	WebVersion    string          `json:"webVersion,omitempty"`
	Preferences   preferences     `json:"preferences,omitempty"`
	Backup        string          `json:"backup,omitempty"`
	Playback      json.RawMessage `json:"playback,omitempty"`
	FilterVersion string          `json:"filterVersion,omitempty"`
	Version       int             `json:"v"`
	Edits         []string        `json:"edits"`
	SponsorOnly   bool            `json:"sponsorOnly,omitempty"`
}

type sponsorStatus struct {
	OK          bool   `json:"ok"`
	SponsorMode string `json:"sponsorMode"`
}

type snapshot struct {
	Web            *webData      `json:"web,omitempty"`
	Preferences    preferences   `json:"preferences,omitempty"`
	DesktopVersion string        `json:"desktopVersion"`
	CloudEnabled   bool          `json:"cloudEnabled,omitempty"`
	LastSync       int64         `json:"lastSync,omitempty"`
	Filters        *browserDelta `json:"filters,omitempty"`
	sponsorStatus
	Rows    []string         `json:"rows"`
	Blocked []string         `json:"blocked"`
	Allowed map[string]int64 `json:"allowed"`
	Partial bool             `json:"partial,omitempty"`
}

var badExchange = errors.New("invalid or oversized rules")

const maxMessage = 1000000

func nativeMessage(r io.Reader, w io.Writer, dir, state string) {
	var size uint32
	if binary.Read(r, binary.LittleEndian, &size) != nil || size > maxMessage || size == 0 {
		return
	}
	data := make([]byte, size)
	if _, err := io.ReadFull(r, data); err != nil {
		return
	}
	var req exchange
	reply := []byte(`{"ok":false}`)
	if json.Unmarshal(data, &req) == nil && req.Version == 1 && len(req.Edits) <= 4096 {
		if req.Playback != nil {
			if until, err := grantPlayback(dir, data); err == nil {
				reply, _ = json.Marshal(struct {
					OK    bool  `json:"ok"`
					Until int64 `json:"playbackUntil"`
				}{true, until})
			}
		} else if req.SponsorOnly {
			// Never create or lock rule files for a player or popup check.
			if len(req.Edits) == 0 {
				reply, _ = json.Marshal(sponsorStatus{OK: true, SponsorMode: readSponsorMode(dir)})
			}
		} else if req.Preferences != nil {
			if len(req.Edits) == 0 && req.Backup == "" {
				if b, e := changePrefs(dir, req.Preferences); e == nil {
					reply = b
				}
			}
		} else if req.Backup != "" {
			if len(req.Edits) == 0 && (req.Backup == "save" || req.Backup == "restore") && snapshotBackup(dir, req.Backup == "restore") == nil {
				reply = []byte(`{"ok":true}`)
			}
		} else if result, err := reconcile(dir, state, req.Edits, req.FilterVersion, req.WebVersion); err == nil {
			reply = result
		}
	}
	if binary.Write(w, binary.LittleEndian, uint32(len(reply))) == nil {
		_, _ = w.Write(reply)
	}
}

// Only the desktop app writes this preference. Missing means the user has
// never set it here. A damaged or unreadable preference cannot enable lookups.
func readSponsorMode(dir string) string {
	const maxBytes = int64(len("selfpromo\n"))
	path := filepath.Join(dir, "sponsor-mode.txt")
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return "unset"
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxBytes {
		return "off"
	}
	f, err := os.Open(path)
	if err != nil {
		return "off"
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return "off"
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err == nil {
		switch string(data) {
		case "on\n", "off\n", "selfpromo\n", "both\n":
			return string(data[:len(data)-1])
		}
	}
	return "off"
}

func readLocal(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 5<<20 {
		return nil, badExchange
	}
	return os.ReadFile(path)
}

func replaceLocal(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".zap-share-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	if closed := tmp.Close(); err == nil {
		err = closed
	}
	if err != nil {
		return err
	}
	return replaceSnapshot(tmp.Name(), path)
}

// Accepted inputs must also be usable by all receiving profiles. Mirror the
// bounded source and selector grammar in browser/src/policy.js. The bridge
// tests compare this parser to the browser policy using the same fixtures.
var sourcePaths = set(`/ads/ /ad/ /adserver/ /adverts/ /ad-service/
    /advertising/ /advertisement/ /advertisements/ /api/ads/
    /api/v1/ads/ /api/v2/ads/ /assets/ads/ /images/ads/
    /static/ads/ /pagead/ /ad-serving/ /ad-banners/ /prebid/
    /libs/ads/ /ad-delivery/ /video-ads/ /adservice/ /gampad/
    /api/v3/ads/ /api/ad/ /api/adserver/ /api/advertisements/
    /adserve/ /ad-serving-api/ /ad-assets/ /native-ads/ /banner-ads/
    /display-ads/ /static/advertisements/ /assets/advertisements/`)
var sourceRoles = set("image sub_frame script media")
var sourceService = regexp.MustCompile(`^(?:(?:ads?|adserver|adservers|adservice|adservices|adserving|adverts?|advertisements?|advertising|adtech|ad-delivery|adnetwork|adexchange|adcreative|adsdk|adcdn|adtag|adunit|adsystem|adbanner|pagead|prebid|headerbid|headerbidding|bidder|bidding|openrtb|adroll|admanager|doubleclick)\d*)(?:[.-])`)
var publicSuffix = regexp.MustCompile(`\.[a-z]{2,63}$`)
var privateNames = set("local localhost localdomain corp home lan internal invalid onion")
var privateHost = regexp.MustCompile(`(?:^|[.-])(?:token|session|secret|email|password|auth|login|checkout|accounts|pay|sso|updates?|downloads?)(?:[.-]|$)|[a-f0-9]{16}|\d{10}`)
var cssTag = regexp.MustCompile(`^(?:div|section|aside|figure|picture|img|span|a|li|article|ins|iframe|footer|video|object|embed|canvas|[a-z][a-z0-9]{0,24}-[a-z0-9-]{1,28})$`)
var cssSegment = regexp.MustCompile(`^([a-z0-9-]+)(?:[.#]([A-Za-z_][A-Za-z0-9_-]{1,48}))?(?:[.#]([A-Za-z_][A-Za-z0-9_-]{1,48}))?$`)
var privateToken = regexp.MustCompile(`(?i)\d{5}|[a-f0-9]{9}|(?:^|[-_])(?:token|secret|email|password|session)(?:[-_]|$)`)

func publicHost(host string) bool {
	return valid(host) && publicSuffix.MatchString(host) &&
		!privateNames[host[strings.LastIndexByte(host, '.')+1:]] && !privateHost.MatchString(host)
}

func validSelector(s string) bool {
	if len(s) > 244 {
		return false
	}
	parts := strings.Split(s, " > ")
	if len(parts) > 4 {
		return false
	}
	for i, segment := range parts {
		m := cssSegment.FindStringSubmatch(segment)
		if m == nil || !cssTag.MatchString(m[1]) || (i == 0 && m[2] == "") ||
			privateToken.MatchString(m[2]) || privateToken.MatchString(m[3]) {
			return false
		}
	}
	return true
}

func rowKey(row string) string {
	if len(row) > 620 {
		return ""
	}
	p := strings.Split(row, "\t")
	if len(p) < 3 || !publicHost(p[1]) || strings.HasSuffix(p[1], ".intranet") {
		return ""
	}
	switch p[0] {
	case "hide", "remove":
		if len(p) != 3 || !validSelector(p[2]) {
			return ""
		}
		return "css" + row[len(p[0]):]
	case "block", "ignore":
		if len(p) != 6 || !publicHost(p[3]) || (p[2] != "https" && p[2] != "http") || !sourceRoles[p[4]] {
			return ""
		}
		if p[5] == "" {
			if p[3] == p[1] || strings.HasSuffix(p[1], "."+p[3]) || !sourceService.MatchString(p[3]) {
				return ""
			}
		} else if !sourcePaths[p[5]] {
			return ""
		}
		return "net" + row[len(p[0]):]
	}
	return ""
}

// Serialize the read/merge/rename sequence across browser processes. Updates
// carry only changed keys, so an idle profile cannot overwrite a newer edit.
func reconcile(dir, state string, edits []string, versions ...string) ([]byte, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := lockBridge(filepath.Join(dir, ".share.lock"))
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	path := filepath.Join(dir, "browser-rules.json")
	data, err := readLocal(path)
	if err != nil {
		return nil, err
	}
	var current []string
	if data != nil && json.Unmarshal(data, &current) != nil {
		return nil, badExchange
	}
	records := make(map[string]string)
	for _, batch := range [][]string{current, edits} {
		for _, row := range batch {
			k := rowKey(row)
			if k == "" {
				return nil, badExchange
			}
			if strings.HasPrefix(row, "remove\t") {
				delete(records, k)
			} else {
				records[k] = row
			}
		}
	}
	if len(records) > 4096 {
		return nil, badExchange
	}
	allowed, err := readExceptions(filepath.Join(dir, "exceptions.txt"))
	if err != nil {
		return nil, err
	}
	now := time.Now().Unix()
	if allowed == nil {
		allowed = map[string]int64{}
	}
	for name, t := range allowed {
		if t != 0 && t <= now {
			delete(allowed, name)
		}
	}
	out := snapshot{
		sponsorStatus: sponsorStatus{OK: true, SponsorMode: readSponsorMode(dir)},
		Rows:          []string{}, Blocked: []string{}, Allowed: allowed,
	}
	out.DesktopVersion = currentRelease
	out.Preferences, _ = prefsAt(dir)
	if st, err := os.Lstat(filepath.Join(dir, cloudFile)); err == nil && st.Mode().IsRegular() {
		out.CloudEnabled = true
		if ok, err := os.Lstat(filepath.Join(dir, "sync-ok")); err == nil && ok.Mode().IsRegular() {
			out.LastSync = ok.ModTime().Unix()
		}
	}
	for _, row := range records {
		out.Rows = append(out.Rows, row)
	}
	slices.Sort(out.Rows)
	inputs := names{}
	var idx ruleIndex
	client := localUpdates(dir)
	last := ""
	if len(versions) > 0 {
		last = versions[0]
	}
	delta, currentIdx := client.changes(last)
	out.Filters = delta
	if web := client.webPolicy(); web != nil && (len(versions) < 2 || web.Version != versions[1]) {
		out.Web = web
	}
	if currentIdx != nil {
		idx = *currentIdx
	}
	// A desktop-hosts entry is a candidate from the picker and must pass
	// the same endpoint policy as a browser import. Only the resolver's
	// private learned file can additionally contain observed ad aliases.
	share := func(host string) error {
		if idx.slots == nil {
			if delta != nil && delta.Unchanged {
				if _, fresh := client.changes(""); fresh != nil {
					idx = *fresh
				}
			}
			if idx.slots == nil {
				idx, err = indexRules(maximum, suffixes)
			}
			if err != nil {
				return err
			}
		}
		if idx.shareable(host) {
			inputs[host] = true
		}
		return nil
	}
	for _, row := range out.Rows {
		if !strings.HasPrefix(row, "block\t") || !strings.HasSuffix(row, "\t") {
			continue
		}
		if err := share(strings.Split(row, "\t")[3]); err != nil {
			return nil, err
		}
	}
	shared := make([]string, 0, len(inputs)+1)
	for name := range inputs {
		shared = append(shared, name)
	}
	slices.Sort(shared)
	if err := visitHosts(filepath.Join(dir, "desktop-hosts.txt"), share); err != nil {
		return nil, err
	}
	if err := visitHosts(filepath.Join(dir, state), func(host string) error {
		if !sensitive(host) && !protectedService(host) {
			inputs[host] = true
		}
		return nil
	}); err != nil {
		return nil, err
	}
	for name := range inputs {
		if _, ok := allowed[name]; !ok {
			out.Blocked = append(out.Blocked, name)
		}
	}
	slices.Sort(out.Blocked)
	// DNS remains authoritative if a browser runs out of dynamic rule space.
	if len(out.Blocked) > 4096 {
		out.Blocked = out.Blocked[:4096]
		out.Partial = true
	}
	result, err := json.Marshal(out)
	if len(result) > maxMessage && out.Web != nil {
		out.Web = nil
		out.Partial = true
		result, err = json.Marshal(out)
	}
	if len(result) > maxMessage && out.Filters != nil {
		out.Filters = nil
		out.Partial = true
		result, err = json.Marshal(out)
	}
	for len(result) > maxMessage && len(out.Blocked) > 0 {
		out.Blocked = out.Blocked[:len(out.Blocked)/2]
		out.Partial = true
		result, err = json.Marshal(out)
	}
	if err != nil || len(result) > maxMessage {
		return nil, badExchange
	}
	if !slices.Equal(current, out.Rows) {
		encoded, _ := json.Marshal(out.Rows)
		if err := replaceLocal(path, encoded); err != nil {
			return nil, err
		}
	}
	// Regenerate the derived DNS input on any later sync after a partial write.
	dest := filepath.Join(dir, "shared-hosts.txt")
	prior, err := readLocal(dest)
	if err != nil {
		return nil, err
	}
	next := strings.Join(append(shared, ""), "\n")
	if string(prior) != next {
		if err := replaceLocal(dest, []byte(next)); err != nil {
			return nil, err
		}
	}
	return result, nil
}
