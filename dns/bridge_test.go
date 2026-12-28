package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func frame(data []byte) []byte {
	return append(binary.LittleEndian.AppendUint32(nil, uint32(len(data))), data...)
}
func encodeMessage(t *testing.T, edits ...string) []byte {
	t.Helper()
	raw, err := json.Marshal(exchange{Version: 1, Edits: edits})
	if err != nil {
		t.Fatal(err)
	}
	return frame(raw)
}
func readMessage(t *testing.T, data []byte) snapshot {
	t.Helper()
	if len(data) < 4 || len(data) > maxMessage+4 || int(binary.LittleEndian.Uint32(data)) != len(data)-4 {
		t.Fatalf("unexpected response frame of %d bytes", len(data))
	}
	var reply snapshot
	if err := json.Unmarshal(data[4:], &reply); err != nil {
		t.Fatal(err)
	}
	return reply
}

// Exercise real binary stdin/stdout, environment-specific storage paths,
// and the native dispatch in a child test process isolated from user state.
func TestNativeStdio(t *testing.T) {
	if os.Getenv("ZAP_TEST_NATIVE_STDIO") == "1" {
		for i, arg := range os.Args {
			if arg == "--" {
				os.Args = os.Args[i:]
				if runNative() {
					os.Exit(0)
				}
				break
			}
		}
		os.Exit(1)
	}
	tmp := t.TempDir()
	t.Setenv("ZAP_TEST_NATIVE_STDIO", "1")
	t.Setenv("HOME", tmp)
	t.Setenv("XDG_CONFIG_HOME", tmp)
	t.Setenv("LOCALAPPDATA", tmp)
	home, err := os.UserConfigDir()
	state := "learned-dns.txt"
	dir := filepath.Join(home, "Zap")
	if runtime.GOOS == "windows" {
		home, err = os.UserCacheDir()
		state = "learned-hosts.txt"
		dir = filepath.Join(home, "Zap", "DNS")
	}
	if err != nil || !strings.HasPrefix(dir, tmp+string(filepath.Separator)) {
		t.Fatal("test would not be isolated", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	call := func(args []string, edits ...string) snapshot {
		t.Helper()
		executable, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		proc := exec.CommandContext(ctx, executable, append([]string{"-test.run=^TestNativeStdio$", "--"}, args...)...)
		proc.Stdin = bytes.NewReader(encodeMessage(t, edits...))
		out, err := proc.Output()
		if err != nil {
			t.Fatal(err)
		}
		response := readMessage(t, out)
		if !response.OK {
			t.Fatal("valid frame rejected")
		}
		return response
	}
	const slot = "block\tpublisher.org\thttps\tadverts.publisher.org\timage\t"
	const style = "hide\tpublisher.org\tdiv#advertisement > img.small"
	chrome := []string{chromeOrigin, "--parent-window=0"}
	firefox := []string{filepath.Join(tmp, "extension support", "com.zap.desktop.json"), firefoxID}
	if got := call(chrome, slot); !slices.Equal(got.Rows, []string{slot}) || !slices.Equal(got.Blocked, []string{"adverts.publisher.org"}) {
		t.Fatal("Chromium exchange did not persist exact host")
	}
	f, err := load(filepath.Join(dir, state))
	if err != nil || !f.blocked("adverts.publisher.org") {
		t.Fatal("browser host did not reach worker", err)
	}
	expectControl(t, f, "ZAP adserver.publisher.org", "BLOCKED adserver.publisher.org")
	if err := os.WriteFile(filepath.Join(dir, "sponsor-mode.txt"), []byte("selfpromo\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := call(firefox, style); got.SponsorMode != "selfpromo" || !slices.Equal(got.Rows, []string{slot, style}) || !slices.Contains(got.Blocked, "adserver.publisher.org") {
		t.Fatal("Firefox exchange missed Chrome or desktop rule")
	}
	if got := call(chrome); got.SponsorMode != "selfpromo" || !slices.Contains(got.Rows, style) {
		t.Fatal("Chrome did not receive Firefox rule")
	}
}

func TestInvalidNativeFrames(t *testing.T) {
	dir := t.TempDir()
	read := func(data []byte) []byte {
		var out bytes.Buffer
		nativeMessage(bytes.NewReader(data), &out, dir, "learned-dns.txt")
		return out.Bytes()
	}
	for _, truncated := range [][]byte{nil, {1}, frame(nil), {10, 0, 0, 0, 'a'}, binary.LittleEndian.AppendUint32(nil, maxMessage+1)} {
		if len(read(truncated)) != 0 {
			t.Error("accepted an incomplete or oversized frame")
		}
	}
	for _, payload := range [][]byte{frame([]byte("{")), frame([]byte("{\"v\":2}")), encodeMessage(t, make([]string, 4097)...)} {
		if readMessage(t, read(payload)).OK {
			t.Error("accepted malformed or oversized message")
		}
	}
	for _, entry := range []string{
		"hide\tbad/site\tdiv.name", "hide\tsite.org\tdiv.name{display:grid}", "hide\tsite.org\tdiv#name,iframe",
		"hide\tsite.org\tdiv:has(a)", "hide\tsite.org\t*",
		"hide\tsite.org\tbody.main", "hide\tsite.org\tdiv > img.small",
		"hide\tsite.org\tdiv.Ads-token", "remove\tsite.org\tdiv.ad123456",
		"hide\tcheckout.site.org\tdiv.public", "hide\tsite.intranet\tdiv.public",
		"block\tsite.org\thttps\thttps://ads.site.org/\timage\t",
		"block\tsite.org\thttps\tlogo.site.org\timage\t",
		"block\tads.site.org\thttps\tads.site.org\timage\t",
		"block\timg.ads.site.org\thttps\tads.site.org\timage\t",
		"block\tsite.org\thttps\tads.site.org\timage\t/user/files/",
		"block\tsite.org\thttps\tads.auth.site.org\timage\t",
		"block\tsite.org\thttps\tads.site.local\timage\t",
		"block\tsite.org\thttps\tads.site.org\tother\t",
		"block\tsite.org\thttps\tads.site.org\timage\t/ads/?user=4",
		"block\tsite.org\tftp\tads.site.org\timage\t",
		"block\tsite.org\thttps\tads.site.org\timage\t\t",
		"hide\tsite.org\tdiv." + strings.Repeat("a", 1000),
		"allow\tsite.org\tads.site.org",
	} {
		if readMessage(t, read(encodeMessage(t, "hide\tsite.org\timg.advertisement", entry))).OK {
			t.Errorf("invalid row accepted %q", entry)
		}
	}
	for _, name := range []string{"browser-rules.json", "shared-hosts.txt", "exceptions.txt"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Error("invalid frame partially committed", name)
		}
	}
	for _, args := range [][]string{nil, {"chrome-extension://other/"}, {chromeOrigin + "?query"}, {"com.zap.desktop.json", "other@extension"}, {"wrong.json", firefoxID}} {
		if nativeClient(args) {
			t.Errorf("wrong client accepted: %q", args)
		}
	}
}

func TestSponsorPreference(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "sponsor-mode.txt")
	check := func(mode string) {
		t.Helper()
		for _, body := range []string{`{"v":1,"edits":[]}`, `{"v":1,"sponsorOnly":true}`} {
			var out bytes.Buffer
			nativeMessage(bytes.NewReader(frame([]byte(body))), &out, dir, "learned-dns.txt")
			got := readMessage(t, out.Bytes())
			if !got.OK || got.SponsorMode != mode {
				t.Errorf("%s expected %q, got %s", body, mode, out.Bytes()[4:])
			}
		}
	}
	check("unset")
	for _, tc := range []struct{ raw, want string }{
		{"on\n", "on"}, {"off\n", "off"}, {"selfpromo\n", "selfpromo"}, {"both\n", "both"},
		{"", "off"}, {"on", "off"}, {"ON\n", "off"}, {" on\n", "off"}, {"on\r\n", "off"},
		{"\ufeffboth\n", "off"}, {"on\nselfpromo\n", "off"}, {"selfpromo\n\x00", "off"},
		{"both\n" + strings.Repeat(" ", 1000), "off"}, {"unset\n", "off"},
	} {
		if err := os.WriteFile(file, []byte(tc.raw), 0600); err != nil {
			t.Fatal(err)
		}
		check(tc.want)
	}
	target := filepath.Join(dir, "other.txt")
	if err := os.WriteFile(target, []byte("both\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, file); err == nil {
		check("off")
		if err := os.Remove(file); err != nil {
			t.Fatal(err)
		}
	} else if runtime.GOOS != "windows" {
		t.Fatal(err)
	}
	if err := os.Mkdir(file, 0700); err != nil {
		t.Fatal(err)
	}
	check("off")
}

func TestReadOnlySponsorStatus(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Zap")
	call := func(body string) []byte {
		t.Helper()
		var out bytes.Buffer
		nativeMessage(bytes.NewReader(frame([]byte(body))), &out, dir, "learned-dns.txt")
		readMessage(t, out.Bytes())
		return out.Bytes()[4:]
	}
	const query = `{"v":1,"sponsorOnly":true}`
	if body := call(query); string(body) != `{"ok":true,"sponsorMode":"unset"}` {
		t.Fatalf("unexpected response %s", body)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("checking missing preference created a directory")
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "sponsor-mode.txt")
	if err := os.WriteFile(file, []byte("off\n"), 0600); err != nil {
		t.Fatal(err)
	}
	// A broken rules file must neither stop the query nor be repaired by it.
	broken := filepath.Join(dir, "browser-rules.json")
	if err := os.WriteFile(broken, []byte("!"), 0600); err != nil {
		t.Fatal(err)
	}
	if body := call(`{"v":1,"sponsorOnly":true,"sponsorMode":"both"}`); string(body) != `{"ok":true,"sponsorMode":"off"}` {
		t.Fatalf("unexpected response %s", body)
	}
	if body := call(`{"v":1,"sponsorOnly":true,"edits":["hide\tsite.org\tdiv.advert"]}`); string(body) != `{"ok":false}` {
		t.Fatalf("read-only request with edits accepted: %s", body)
	}
	if items, err := os.ReadDir(dir); err != nil || len(items) != 2 {
		t.Fatal("unexpected files during status check", items, err)
	}
	if raw, err := os.ReadFile(broken); err != nil || string(raw) != "!" {
		t.Fatal("rule file modified", err)
	}
	if err := os.Remove(broken); err != nil {
		t.Fatal(err)
	}
	if body := call(`{"v":1,"edits":[],"sponsorMode":"on"}`); !bytes.Contains(body, []byte(`"sponsorMode":"off"`)) {
		t.Fatalf("sync accepted browser-supplied preference: %s", body)
	}
	if raw, err := os.ReadFile(file); err != nil || string(raw) != "off\n" {
		t.Fatal("browser modified the desktop preference", err)
	}
}

func TestConcurrentBrowserProfiles(t *testing.T) {
	dir := t.TempDir()
	var wg sync.WaitGroup
	const count = 12
	for i := range count {
		wg.Go(func() {
			row := fmt.Sprintf("hide\tpublisher.org\tdiv.advertisement%d", i)
			if _, err := reconcile(dir, "learned-dns.txt", []string{row}); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	payload, err := reconcile(dir, "learned-dns.txt", nil)
	var out snapshot
	if err != nil || json.Unmarshal(payload, &out) != nil || !out.OK || len(out.Rows) != count {
		t.Error("concurrent browser updates lost rows", err)
	}
}

func TestBrowserGrammarParity(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node required to compare browser and Go validation")
	}
	var rows []string
	for _, tag := range strings.Fields("div section aside figure picture img span a li article ins iframe footer video object embed canvas ytd-ad-slot-renderer amp-ad p body html script") {
		for _, sel := range []string{".promo", ".ad-unit#creative > div > img", ".promo > img.ad > div > img > a", "#ad-slot-10000", "#my-Session", ".promo-token-a", ".one.two.three", ".lowercase_deadbeef9", ". ad"} {
			rows = append(rows, "hide\tpublisher.org\t"+tag+sel)
		}
	}
	for _, site := range strings.Fields("publisher.org auth.publisher.org ad-login.site.org site.local internal.intranet site.home site.lan site.onion a.co ads.publisher.org a.ads.publisher.org abcdef0011223344.site.org") {
		for _, role := range []string{"image", "sub_frame", "script", "media", "font", "main_frame"} {
			rows = append(rows, "block\t"+site+"\thttps\tads.publisher.org\t"+role+"\t")
		}
	}
	for _, name := range strings.Fields("ad ads adserver adservers adservice adservices adserving advert adverts advertisement advertisements advertising adtech ad-delivery adnetwork adexchange adcreative adsdk adcdn adtag adunit adsystem adbanner pagead prebid headerbid headerbidding bidder bidding openrtb adroll admanager doubleclick ad-blocker editorial delivery advertting adservicesite") {
		for _, tail := range []string{".org", "-eu1.deliverysite.org", "99.publisher.org", ".login.site.org", ".localhost", ".photo-site.org"} {
			rows = append(rows, "block\tpublisher.org\thttp\t"+name+tail+"\tscript\t")
		}
	}
	for path := range sourcePaths {
		rows = append(rows, "ignore\tpublisher.org\thttps\tpublisher.org\tmedia\t"+path)
	}
	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	script := `
		const fs = require('node:fs');
		const path = '../browser/src/policy.js';
		require(path);
		const p = globalThis.ZapPolicy;
		const rows = JSON.parse(fs.readFileSync(0,'utf8'));
		// Also compare all JS prefixes so additions fail the fixture until
		// the companion's list is updated in both directions.
		const source = fs.readFileSync(path,'utf8');
		const paths = source.match(/const paths = \[([^\]]+)\]/)[1].match(/'[^']+'/g).map(x => x.slice(1,-1));
		for (const prefix of paths) rows.push(['block','publisher.org','https','publisher.org','image',prefix].join('\t'));
		console.log(JSON.stringify(rows.map(row=>{
			const [kind,site,scheme,host,role,prefix]=row.split('\t');
			if (!p.learnableSite(site) || site.endsWith('.intranet')) return [row,false];
			return [row, kind==='hide' ? p.validSelector(scheme) : p.validSource(site,{scheme,host,role,prefix})];
		})));
	`
	cmd := exec.Command(node, "-e", script)
	cmd.Stdin = bytes.NewReader(raw)
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	var cases [][]any
	if err = json.Unmarshal(out, &cases); err != nil || len(cases) <= len(rows) {
		t.Fatal("bad browser fixtures", err)
	}
	for _, tc := range cases {
		row := tc[0].(string)
		if (rowKey(row) != "") != tc[1].(bool) {
			t.Errorf("native/browser rule mismatch %q", row)
		}
	}
	t.Logf("compared %d native and browser validations", len(cases))
}

func TestDesktopExportScope(t *testing.T) {
	f := stateFilter(t)
	writePolicy(t, f, "desktop-hosts.txt", "ads.publisher.org\nlogo.publisher.org\nlogin.publisher.org\n")
	writePolicy(t, f, "learned-dns.txt", "verified-alias.publisher.org\n")
	data, err := reconcile(filepath.Dir(f.path), filepath.Base(f.path), nil)
	var out snapshot
	if err != nil || json.Unmarshal(data, &out) != nil || !slices.Equal(out.Blocked, []string{"ads.publisher.org", "verified-alias.publisher.org"}) {
		t.Fatal("desktop export included a non-delivery host or dropped verified DNS evidence", err)
	}
	if raw, err := os.ReadFile(filepath.Join(filepath.Dir(f.path), "shared-hosts.txt")); !os.IsNotExist(err) && (err != nil || len(raw) != 0) {
		t.Fatal("desktop data leaked back into browser imports")
	}
}
