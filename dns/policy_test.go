package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/miekg/dns"
)

func stateFilter(t *testing.T) *filter {
	t.Helper()
	f, err := load(filepath.Join(t.TempDir(), "learned-dns.txt"))
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func writePolicy(t *testing.T, f *filter, name, text string) {
	t.Helper()
	if err := replaceLocal(filepath.Join(filepath.Dir(f.path), name), []byte(text)); err != nil {
		t.Fatal(err)
	}
}

func expectControl(t *testing.T, f *filter, command, expected string) {
	t.Helper()
	if got := f.command(command); got != expected {
		t.Fatalf("%s: expected %q, got %q", command, expected, got)
	}
}

func TestVerifiedControl(t *testing.T) {
	f := stateFilter(t)
	const host = "adserver123.publisher.org"
	expectControl(t, f, "CHECK "+host, "UNKNOWN "+host)
	expectControl(t, f, "ZAP login.publisher.org", "REJECTED login.publisher.org")
	expectControl(t, f, "ZAP logo.publisher.org", "REJECTED logo.publisher.org")
	expectControl(t, f, "ZAP https://ads.publisher.org", "")
	expectControl(t, f, "ZAP adserver.publisher.org extra", "")
	if len(f.learned) != 0 {
		t.Fatal("a check or rejected Zap learned a new name")
	}
	expectControl(t, f, "ZAP "+host, "BLOCKED "+host)
	expectControl(t, f, "CHECK "+host, "BLOCKED "+host)
	expectControl(t, f, "ZAP overwolf-d.openx.net", "BLOCKED overwolf-d.openx.net")
	b, err := os.ReadFile(f.path)
	if err != nil || string(b) != host+"\n" {
		t.Fatal("confirmation before durable save", err, string(b))
	}
	if err := os.Remove(f.path); err != nil {
		t.Fatal(err)
	}
	expectControl(t, f, "CHECK "+host, "UNKNOWN "+host)
	if err := os.Mkdir(f.path, 0700); err != nil {
		t.Fatal(err)
	}
	expectControl(t, f, "ZAP ads500.publisher.org", "REJECTED ads500.publisher.org")
	if !f.dirty {
		t.Fatal("failed write dropped pending rules")
	}
	f = stateFilter(t)
	for i := range maxPolicyHosts {
		f.learned[fmt.Sprintf("images%d.publisher.org", i)] = true
	}
	if !f.blocked(host) {
		t.Fatal("a full table disabled filtering")
	}
	expectControl(t, f, "ZAP "+host, "REJECTED "+host)
}

func TestLiveExceptionPolicy(t *testing.T) {
	f := stateFilter(t)
	const host = "adserver.publisher.org"
	const pinned = "overwolf-d.openx.net"
	const child = "cdn.adserver.publisher.org"
	expectControl(t, f, "ZAP "+host, "BLOCKED "+host)
	expires := strconv.FormatInt(time.Now().Unix()+3600, 10)
	writePolicy(t, f, "exceptions.txt", host+" "+expires+"\r\n"+pinned+"\r\n"+child+" 1\r\n")
	expectControl(t, f, "CHECK "+host, "ALLOWED "+host)
	expectControl(t, f, "CHECK "+pinned, "ALLOWED "+pinned)
	expectControl(t, f, "ZAP "+host, "REJECTED "+host)
	if f.blocked(host) || f.blocked(pinned) || !f.blocked(child) {
		t.Fatal("temporary, permanent or exact-name override failed")
	}
	// Malformed input must not partially replace the live exception list.
	for _, raw := range []string{"not a domain", "one.example.org 1a", "one.example.org -1",
		"one.example.org 1\none.example.org", "one.example.org  99", "*.publisher.org",
		strings.Repeat("x.yz\n", maxPolicyHosts+1)} {
		writePolicy(t, f, "exceptions.txt", raw)
		expectControl(t, f, "RELOAD", "RELOAD_ERROR")
		if f.blocked(host) || f.blocked(pinned) {
			t.Fatal("damaged input replaced live exception")
		}
	}
	writePolicy(t, f, "exceptions.txt", host+" 1\n")
	expectControl(t, f, "RELOAD", "RELOADED")
	expectControl(t, f, "CHECK "+host, "BLOCKED "+host)
	expectControl(t, f, "CHECK "+pinned, "BLOCKED "+pinned)
	writePolicy(t, f, "exceptions.txt", pinned+"\n")
	if err := f.reloadPolicy(false); err != nil || f.blocked(pinned) {
		t.Fatal("metadata change was missed")
	}
	if err := os.Remove(filepath.Join(filepath.Dir(f.path), "exceptions.txt")); err != nil {
		t.Fatal(err)
	}
	if err := f.reloadPolicy(false); err != nil || !f.blocked(pinned) {
		t.Fatal("deleted exception file was missed")
	}
}

func aliasReply(t *testing.T, owner, target string) *dns.Msg {
	t.Helper()
	q := new(dns.Msg).SetQuestion(owner+".", dns.TypeA)
	r := reply(q, dns.RcodeSuccess)
	rr, err := dns.NewRR(owner + ". 60 IN CNAME " + target + ".")
	if err != nil {
		t.Fatal(err)
	}
	r.Answer = []dns.RR{rr}
	return r
}

func TestLivePolicyWire(t *testing.T) {
	f := stateFilter(t)
	const owner = "sponsor.publisher.org"
	const pinned = "overwolf-d.openx.net"
	mock := testPair(t, dns.HandlerFunc(func(w dns.ResponseWriter, q *dns.Msg) {
		r := aliasReply(t, canonical(q.Question[0].Name), "dynamic.openx.net")
		r.Id = q.Id
		w.WriteMsg(r)
	}))
	server := testPair(t, &proxy{filter: f, upstream: []string{mock}, slots: make(chan struct{}, 10)})
	query := func(host, proto, want string) {
		t.Helper()
		c := dns.Client{Net: proto, Timeout: 2 * time.Second}
		r, _, err := c.Exchange(new(dns.Msg).SetQuestion(host+".", dns.TypeA), server)
		if err != nil || r.Rcode != dns.RcodeSuccess || len(r.Answer) != 1 ||
			!strings.HasSuffix(r.Answer[0].String(), "\t"+want) {
			t.Fatalf("%s %s expected %s, got %v %v", proto, host, want, r, err)
		}
	}
	query(owner, "udp", "0.0.0.0")
	writePolicy(t, f, "exceptions.txt", owner+"\n"+pinned+"\n"+blockedCanary+"\nhealth.zap.invalid\n")
	expectControl(t, f, "RELOAD", "RELOADED")
	for _, proto := range []string{"udp", "tcp"} {
		query(owner, proto, "dynamic.openx.net.")
		query(pinned, proto, "dynamic.openx.net.")
		query(blockedCanary, proto, "0.0.0.0")
		query("health.zap.invalid", proto, "127.0.0.42")
	}
	writePolicy(t, f, "exceptions.txt", "dynamic.openx.net\n")
	expectControl(t, f, "RELOAD", "RELOADED")
	query("fresh.publisher.org", "tcp", "dynamic.openx.net.")
	query(pinned, "udp", "0.0.0.0")
}

func TestScopedAdaptiveFamilies(t *testing.T) {
	f := stateFilter(t)
	for _, n := range []string{"ads-us-east-1.publisher.org", "edge-adservice2.publisher.org", "ad-delivery-cdn01.publisher.org",
		"static.adserver-eu3.publisher.org", "cdn-ads.apac.publisher.org"} {
		if !f.blocked(n) {
			t.Errorf("missed ad delivery edge: %s", n)
		}
	}
	for _, n := range []string{"ads-eu.co.uk", "edge-ads.github.io", "cdn-administrator.publisher.org",
		"ads-portal.publisher.org", "my-ads.publisher.org", "cdn-ads.license.publisher.org", "login.ads-us-east-1.publisher.org",
		"header-ads-eu.publisher.org", "ads-us-east-1.publisher.internal", "cdn-ads00000.publisher.org"} {
		if f.blocked(n) {
			t.Errorf("overbroad ad delivery edge: %s", n)
		}
	}
	const family = "auction-03.publisher.org"
	link := func(src, dst string) {
		t.Helper()
		if !f.alias(src, aliasReply(t, src, dst)) {
			t.Fatalf("expected recognized ad target %s via %s", dst, src)
		}
	}
	link("auction-01.publisher.org", "a.openx.net")
	link("auction-1.publisher.org", "b.openx.net")
	link("auction-04.publisher.org", "adserver.publisher.org")
	link("auction-02.another.org", "a.openx.net")
	if f.blocked(family) {
		t.Fatal("one known ad source, duplicate shard or inferred target established a family")
	}
	link("auction-02.publisher.org", "b.openx.net")
	if !f.blocked(family) {
		t.Fatal("two independent ad aliases did not establish a family")
	}
	for _, host := range []string{"auction-abc.publisher.org", "auction03.publisher.org", "auction-03.another.org",
		"auction-10000.publisher.org", "cdn-03.publisher.org", "auction-03.sub.publisher.org"} {
		if f.blocked(host) {
			t.Errorf("family exceeded narrow scope: %s", host)
		}
	}
	writePolicy(t, f, "exceptions.txt", "auction-99.publisher.org\n")
	expectControl(t, f, "RELOAD", "RELOADED")
	if f.blocked("auction-99.publisher.org") {
		t.Fatal("adaptive inference ignored exact exception")
	}
	reloaded, err := load(f.path)
	if err != nil || !reloaded.blocked(family) || reloaded.blocked("auction-98.publisher.org") {
		t.Fatal("concrete host should persist, inferred pattern should not", err)
	}
}

func TestPolicyConcurrency(t *testing.T) {
	f := stateFilter(t)
	var wg sync.WaitGroup
	for i := range 4 {
		wg.Go(func() {
			for j := range 100 {
				f.blocked(fmt.Sprintf("ads%d.publisher.org", i))
				f.observe(fmt.Sprintf("bidder-%d.publisher.org", j), "cdn.openx.net")
				f.blocked("bidder-20.publisher.org")
				if err := f.reloadPolicy(false); err != nil {
					t.Error(err)
				}
			}
		})
	}
	for j := range 20 {
		writePolicy(t, f, "exceptions.txt", fmt.Sprintf("ads%d.publisher.org\n", j))
		expectControl(t, f, "RELOAD", "RELOADED")
	}
	wg.Wait()
}

func TestSharedImportsAndUndo(t *testing.T) {
	f := stateFilter(t)
	const browser = "adverts42.publisher.org"
	const desktop = "adsystem.publisher.org"
	const alias = "alias.publisher.org"
	const permanent = "headerbid.publisher.org"
	for _, host := range []string{browser, desktop, permanent} {
		if !f.index.shareable(host) || f.blocked(host) {
			t.Fatal("browser evidence wasn't required for", host)
		}
	}
	for _, invalid := range []string{"www.publisher.org", "ads.github.io", "headerbid.co.uk", "adsystem.github.io", "adverts.auth.publisher.org", "adverts.publisher.local", "login.adsystem.publisher.org", "headerbid-admin.publisher.org", "adsystem.publisher.org:80", "headerbid999999.publisher.org"} {
		if f.index.shareable(invalid) {
			t.Fatalf("unsafe input accepted %q", invalid)
		}
	}
	writePolicy(t, f, "shared-hosts.txt", browser+"\n"+permanent+"\nlogo.publisher.org\nheaderbid.co.uk\n")
	writePolicy(t, f, "desktop-hosts.txt", desktop+"\r\n")
	if err := f.reloadPolicy(false); err != nil {
		t.Fatal(err)
	}
	expectControl(t, f, "CHECK "+browser, "BLOCKED "+browser)
	expectControl(t, f, "CHECK "+desktop, "BLOCKED "+desktop)
	expectControl(t, f, "CHECK logo.publisher.org", "UNKNOWN logo.publisher.org")
	if !f.blocked(browser) || !f.blocked(desktop) || f.blocked("logo.publisher.org") || f.blocked("headerbid.co.uk") || f.blocked("cdn."+browser) {
		t.Fatal("incorrect import scope")
	}
	if !f.alias(alias, aliasReply(t, alias, browser)) || len(f.learned) != 0 {
		t.Fatal("shared source or alias escaped its removable scope")
	}
	expectControl(t, f, "ZAP "+permanent, "BLOCKED "+permanent)
	writePolicy(t, f, "exceptions.txt", browser+"\n")
	expectControl(t, f, "CHECK "+browser, "ALLOWED "+browser)
	expectControl(t, f, "ZAP "+browser, "REJECTED "+browser)
	writePolicy(t, f, "exceptions.txt", "")
	writePolicy(t, f, "shared-hosts.txt", "")
	writePolicy(t, f, "desktop-hosts.txt", "")
	expectControl(t, f, "RELOAD", "RELOADED")
	if f.blocked(browser) || f.blocked(alias) || f.blocked(desktop) || !f.blocked(permanent) {
		t.Fatal("Undo retained an imported rule or removed a desktop Zap")
	}
	if b, err := os.ReadFile(f.path); err != nil || string(b) != permanent+"\n" {
		t.Fatal("desktop Zap did not independently persist")
	}
	expectControl(t, f, "CHECK "+browser, "UNKNOWN "+browser)
}

func TestImmutableCanaryExercisesIndex(t *testing.T) {
	f := stateFilter(t)
	if !f.blocked(blockedCanary) {
		t.Fatal("canary did not reach the filtering engine")
	}
	clear(f.index.slots)
	if f.blocked(blockedCanary) {
		t.Fatal("canary still succeeds with an empty ad index")
	}
	p := &proxy{filter: f, slots: make(chan struct{}, 1)}
	sink := &coverageSink{}
	p.ServeDNS(sink, new(dns.Msg).SetQuestion(blockedCanary+".", dns.TypeA))
	if sink.msg.Rcode != dns.RcodeServerFailure || p.failures.Load() != 0 {
		t.Fatal("immutable canary was forwarded upstream")
	}
}

func TestBrowserWorkerRoundTrip(t *testing.T) {
	f := stateFilter(t)
	sync := func(edits ...string) snapshot {
		t.Helper()
		payload, err := reconcile(filepath.Dir(f.path), filepath.Base(f.path), edits)
		if err != nil {
			t.Fatal(err)
		}
		var data snapshot
		if err := json.Unmarshal(payload, &data); err != nil || !data.OK {
			t.Fatal("browser exchange failed", err)
		}
		if err := f.reloadPolicy(false); err != nil {
			t.Fatal(err)
		}
		return data
	}
	const browser = "adverts.publisher.org"
	const native = "adserver123.publisher.org"
	const slot = "\tpublisher.org\thttps\t" + browser + "\timage\t"
	if f.blocked(browser) {
		t.Fatal("this name needs corroborating browser evidence")
	}
	data := sync("block"+slot, "block\tpublisher.org\thttps\tstatic.publisher.org\timage\t/ads/")
	if !f.blocked(browser) || f.blocked("static.publisher.org") || !slices.Contains(data.Blocked, browser) {
		t.Fatal("failed to promote exact browser host or expanded path-only rule")
	}
	expectControl(t, f, "ZAP "+native, "BLOCKED "+native)
	if !slices.Contains(sync().Blocked, native) {
		t.Fatal("desktop Zap did not return through native messaging")
	}
	until := time.Now().Unix() + 1800
	writePolicy(t, f, "exceptions.txt", fmt.Sprintf("%s %d\n", native, until))
	data = sync("ignore" + slot)
	if f.blocked(native) || f.blocked(browser) || slices.Contains(data.Blocked, native) ||
		slices.Contains(data.Blocked, browser) || data.Allowed[native] != until {
		t.Fatal("temporary desktop exception or browser Undo missing from a layer")
	}
	writePolicy(t, f, "exceptions.txt", native+" 1\n")
	data = sync()
	if !f.blocked(native) || !slices.Contains(data.Blocked, native) || len(data.Allowed) != 0 {
		t.Fatal("expiry failed to restore both layers")
	}
}
