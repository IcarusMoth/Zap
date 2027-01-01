package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/miekg/dns"
)

func testPair(t *testing.T, handler dns.Handler) string {
	t.Helper()
	return testPairOn(t, handler, false)
}

// Port 0 gives us a free UDP port, but its TCP counterpart (or the
// other address family) can already be in use or reserved by Windows.
// Retry only ephemeral test listeners, never a requested production port.
func retryTestPort(err error) bool {
	var op *net.OpError
	if !errors.As(err, &op) || op.Op != "listen" {
		return false
	}
	if runtime.GOOS == "windows" {
		// Winsock reports WSAEACCES or WSAEADDRINUSE, not POSIX errno.
		return errors.Is(err, syscall.Errno(10013)) || errors.Is(err, syscall.Errno(10048))
	}
	return errors.Is(err, syscall.EADDRINUSE)
}

func testPairOn(t *testing.T, handler dns.Handler, ipv6 bool) string {
	t.Helper()
	u, s, e := loopbackPair(0, nil, ipv6)
	for i := 1; i < 8 && retryTestPort(e); i++ {
		u, s, e = loopbackPair(0, nil, ipv6)
	}
	if e != nil {
		t.Fatal(e)
	}
	u.Handler = handler
	s.Handler = handler
	wait := make(chan bool, 2)
	start := func() { wait <- true }
	u.NotifyStartedFunc = start
	s.NotifyStartedFunc = start
	go u.ActivateAndServe()
	go s.ActivateAndServe()
	<-wait
	<-wait
	t.Cleanup(func() { u.Shutdown(); s.Shutdown() })
	return u.PacketConn.LocalAddr().String()
}
func TestProxy(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "ads")
	f, e := load(path)
	if e != nil {
		t.Fatal(e)
	}
	var sent atomic.Int32
	mock := testPair(t, dns.HandlerFunc(func(w dns.ResponseWriter, q *dns.Msg) {
		sent.Add(1)
		r := reply(q, dns.RcodeSuccess)
		n := q.Question[0].Name
		rr := func(s string) {
			a, err := dns.NewRR(s)
			if err != nil {
				t.Error(err)
			}
			r.Answer = append(r.Answer, a)
		}
		switch n {
		case "picture.publisher.org.":
			rr(n + " 60 IN CNAME other.publisher.org.")
			rr("other.publisher.org. 60 IN CNAME auction99.openx.net.")
		case "image.publisher.org.":
			rr(n + " 60 IN HTTPS 0 next-auction.pubmatic.com.")
		case "unrelated.publisher.org.":
			rr("notmine.domain.org. 60 IN CNAME auction99.openx.net.")
			rr(n + " 40 IN A 192.0.2.45")
		case "large.publisher.org.":
			if w.RemoteAddr().Network() == "udp" {
				r.Truncated = true
			} else {
				rr(n + " 40 IN A 192.0.2.45")
			}
		default:
			rr(n + " 40 IN A 192.0.2.45")
		}
		w.WriteMsg(r)
	}))
	p := &proxy{filter: f, upstream: []string{mock}, slots: make(chan struct{}, 10), health: "unique.example.org"}
	server := testPair(t, p)
	ask := func(proto, n, value string, typ uint16) {
		t.Helper()
		q := new(dns.Msg).SetQuestion(dns.Fqdn(n), typ)
		c := new(dns.Client)
		c.Net = proto
		c.Timeout = 2 * time.Second
		r, _, err := c.Exchange(q, server)
		if err != nil || r.Rcode != 0 || len(r.Answer) == 0 || r.Id != q.Id || !strings.HasSuffix(r.Answer[len(r.Answer)-1].String(), "\t"+value) {
			t.Fatalf("%s wanted %s got %v (%v)", n, value, r, err)
		}
	}
	ask("udp", "unique.example.org", "127.0.0.42", dns.TypeA)
	ask("tcp", "health.zap.invalid", "127.0.0.42", dns.TypeA)
	for _, proto := range []string{"udp", "tcp"} {
		for _, host := range []string{"overwolf-d.openx.net", "web-banner.ads.aps.amazon-adsystem.com", "ads.somepublisher.com", "new1.new2.pubmatic.com", "Fresh.GET.DoubleClick.NET"} {
			ask(proto, host, "0.0.0.0", dns.TypeA)
			ask(proto, host, "::", dns.TypeAAAA)
		}
	}
	if sent.Load() != 0 {
		t.Fatal("blocked host leaked to upstream")
	}
	ask("udp", "picture.publisher.org", "0.0.0.0", dns.TypeA)
	ask("tcp", "image.publisher.org", "0.0.0.0", dns.TypeA)
	ask("udp", "picture.publisher.org", "0.0.0.0", dns.TypeA)
	if sent.Load() != 2 {
		t.Fatal("aliases not learned")
	}
	for _, h := range []string{"content.overwolf.com", "www.curseforge.com", "files.forgecdn.net", "login.pubmatic.com", "notdoubleclick.net", "unrelated.publisher.org", "large.publisher.org", "ads.local", "dl.example.org"} {
		ask("udp", h, "192.0.2.45", dns.TypeA)
	}
	if sent.Load() != 12 {
		t.Fatalf("expected UDP fallback, got %d", sent.Load())
	}
	if e = f.save(); e != nil {
		t.Fatal(e)
	}
	b, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	if strings.Contains(string(b), "overwolf") || strings.Contains(string(b), "forgecdn") || strings.Contains(string(b), "login") || strings.Contains(string(b), "unrelated") || strings.Contains(string(b), "dl.example") {
		t.Fatal("saved ordinary names")
	}
	reloaded, e := load(path)
	if e != nil || !reloaded.blocked("picture.publisher.org") || !reloaded.blocked("image.publisher.org") {
		t.Fatal("persistence")
	}
	if err := os.WriteFile(path, []byte("not a URL"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, e = load(path); e == nil {
		t.Fatal("accepted invalid rules")
	}
}
func TestEndpoints(t *testing.T) {
	for _, name := range []string{"127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost", "192.0.2.1:53", "", "0.0.0.0", "255.255.255.255", "224.0.0.9"} {
		for _, dual := range []bool{false, true} {
			if _, _, err := endpoints(name, dual); err == nil {
				t.Errorf("invalid upstream %s (dual %t)", name, dual)
			}
		}
	}
	list, alternate, err := endpoints("192.168.1.1,2001:db8::1", false)
	if err != nil || alternate != nil || list[0] != net.JoinHostPort("192.168.1.1", "53") || list[1] != "[2001:db8::1]:53" {
		t.Fatal("upstream conversion")
	}
}

func TestDualStackEndpoints(t *testing.T) {
	v4, v6, err := endpoints("192.0.2.1,192.0.2.2,2001:db8::1,fd00::1,fe80::1%11", true)
	if err != nil || !slices.Equal(v4, []string{"192.0.2.1:53", "[2001:db8::1]:53", "192.0.2.2:53", "[fd00::1]:53", "[fe80::1%11]:53"}) ||
		!slices.Equal(v6, []string{"[2001:db8::1]:53", "192.0.2.1:53", "[fd00::1]:53", "192.0.2.2:53", "[fe80::1%11]:53"}) {
		t.Fatalf("resolver preference or failover order: %v, %v, %v", v4, v6, err)
	}
	if _, _, err := endpoints("fe80::1%11", false); err == nil {
		t.Fatal("accepted scoped address outside dual-stack mode")
	}
	for _, bad := range []string{"::", "::2", "::ffff:192.0.2.1", "::ffff:169.254.1.1%11", "fec0::1", "ff02::1%11", "2001:db8::1%11",
		"fe80::1", "fe80::1%0", "fe80::1%01", "fe80::1%4294967296", "fe80::1%eth0", "fe80::1%11;whoami", "0.0.0.1", "240.1.2.3"} {
		if _, _, err := endpoints(bad, true); err == nil {
			t.Errorf("invalid dual-stack upstream %q", bad)
		}
	}
	var addresses []string
	for i := 1; i <= 8; i++ {
		addresses = append(addresses, fmt.Sprintf("192.0.2.%d", i), fmt.Sprintf("2001:db8::%d", i))
	}
	full := strings.Join(addresses, ",")
	if _, _, err := endpoints(full, true); err != nil {
		t.Fatal(err)
	}
	for _, extra := range []string{",192.0.2.9", ",2001:db8::9"} {
		if _, _, err := endpoints(full+extra, true); err == nil {
			t.Fatal("accepted a ninth address in one family")
		}
	}
}

func TestDualStackWorker(t *testing.T) {
	f, err := load("")
	if err != nil {
		t.Fatal(err)
	}
	var forwarded atomic.Int32
	upstream := func(ipv6 bool) string {
		return testPairOn(t, dns.HandlerFunc(func(w dns.ResponseWriter, q *dns.Msg) {
			forwarded.Add(1)
			if ipv6 && q.Question[0].Name == "fallback.example.org." {
				w.WriteMsg(reply(q, dns.RcodeServerFailure))
				return
			}
			r := reply(q, dns.RcodeSuccess)
			last := byte(4)
			if ipv6 {
				last = 6
			}
			r.Answer = []dns.RR{&dns.A{
				Hdr: dns.RR_Header{Name: q.Question[0].Name, Rrtype: dns.TypeA, Class: dns.ClassINET},
				A:   net.IPv4(192, 0, 2, last),
			}}
			w.WriteMsg(r)
		}), ipv6)
	}
	v4, v6 := upstream(false), upstream(true)
	p := &proxy{filter: f, upstream: []string{v4, v6}, upstream6: []string{v6, v4}, slots: make(chan struct{}, 8)}
	l, err := startListeners(0, p, true)
	for i := 1; i < 8 && retryTestPort(err); i++ {
		l, err = startListeners(0, p, true)
	}
	if err != nil {
		t.Fatal(err)
	}
	defer l.stop()
	for _, host := range []string{"127.0.0.1", "::1"} {
		want := "192.0.2.4"
		if host == "::1" {
			want = "192.0.2.6"
		}
		endpoint := net.JoinHostPort(host, fmt.Sprint(l.port))
		for _, protocol := range []string{"udp", "tcp"} {
			client := dns.Client{Net: protocol, Timeout: 2 * time.Second}
			ask := func(name string, typ uint16, expected string) {
				t.Helper()
				q := new(dns.Msg).SetQuestion(dns.Fqdn(name), typ)
				r, _, err := client.Exchange(q, endpoint)
				if err != nil || r == nil || r.Id != q.Id || r.Rcode != dns.RcodeSuccess || len(r.Answer) != 1 ||
					!strings.HasSuffix(r.Answer[0].String(), "\t"+expected) {
					t.Fatalf("%s %s %s got %v (%v), expected %s", protocol, endpoint, name, r, err, expected)
				}
			}
			before := forwarded.Load()
			ask("health.zap.invalid", dns.TypeA, "127.0.0.42")
			ask(blockedCanary, dns.TypeA, "0.0.0.0")
			ask(blockedCanary, dns.TypeAAAA, "::")
			if forwarded.Load() != before {
				t.Fatal("synthetic query escaped to upstream")
			}
			ask("ordinary.example.org", dns.TypeA, want)
			ask("fallback.example.org", dns.TypeA, "192.0.2.4")
		}
	}
}

func TestDualStackConflictReleasesAllSockets(t *testing.T) {
	// Force the fourth bind to fail. No UDP or IPv4 listener may remain.
	busy, err := net.ListenTCP("tcp6", &net.TCPAddr{IP: net.IPv6loopback})
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	port := busy.Addr().(*net.TCPAddr).Port
	if l, err := startListeners(port, &proxy{}, true); err == nil {
		l.stop()
		t.Fatal("accepted a conflicting IPv6 listener")
	}
	v6, err := net.ListenUDP("udp6", &net.UDPAddr{IP: net.IPv6loopback, Port: port})
	if err != nil {
		t.Fatal("IPv6 UDP was not released:", err)
	}
	defer v6.Close()
	l, err := startListeners(port, &proxy{}, false)
	if err != nil {
		t.Fatal("IPv4 listeners were not released:", err)
	}
	l.stop()
	if len(l.servers) != 2 {
		t.Fatal("single-stack default changed")
	}
}

func TestRecoverySignal(t *testing.T) {
	f, err := load("")
	if err != nil {
		t.Fatal(err)
	}
	mock := testPair(t, dns.HandlerFunc(func(w dns.ResponseWriter, q *dns.Msg) {
		if q.Question[0].Name == "available.example.org." {
			w.WriteMsg(reply(q, dns.RcodeSuccess))
			return
		}
		w.WriteMsg(reply(q, dns.RcodeServerFailure))
	}))
	p := &proxy{filter: f, upstream: []string{mock}, slots: make(chan struct{}, 1)}
	server := testPair(t, p)
	for i := 0; i < 6; i++ {
		host := "unavailable.example.org."
		if i == 5 {
			host = "available.example.org."
		}
		_, _, e := new(dns.Client).Exchange(new(dns.Msg).SetQuestion(host, dns.TypeA), server)
		if e != nil {
			t.Fatal(e)
		}
		if i == 4 && len(f.wake) != 1 {
			t.Fatal("failure threshold did not schedule recovery")
		}
		if p.failures.Load() != uint32((i+1)%6) {
			t.Fatal("unexpected failure counter")
		}
	}
}

func TestIndexMatchesEveryRule(t *testing.T) {
	f, err := load("")
	if err != nil {
		t.Fatal(err)
	}
	roots := set(suffixes)
	count := 0
	for host := range strings.FieldsSeq(maximum) {
		count++
		entry := f.index.lookup(host)
		if entry == 0 || (entry&suffixBit != 0) != roots[host] || !f.blocked(host) {
			t.Fatalf("wrong rule for %s", host)
		}
		if roots[host] && !f.blocked("fresh-test-node."+host) {
			t.Fatalf("missed subdomain of %s", host)
		}
		// Unequal strings sharing a hash slot must never match, even for
		// hosts differing by a single label or character.
		if f.index.lookup(host+".invalid") != 0 || f.index.lookup("not-"+host+".invalid") != 0 {
			t.Fatalf("bad collision for %s", host)
		}
	}
	if count != strings.Count(maximum, "\n") {
		t.Fatal("unexpected line count")
	}
	for _, bad := range []struct{ raw, roots string }{
		{maximum[:len(maximum)-1], suffixes},
		{maximum, "bad"},
		{maximum, suffixes + "zzz.no-such-suffix.invalid\n"},
		{maximum + "duplicate\n", suffixes},
	} {
		if _, err := indexRules(bad.raw, bad.roots); err == nil {
			t.Fatal("invalid pack accepted")
		}
	}
}

func TestLabelBoundaries(t *testing.T) {
	f, err := load("")
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []string{"a.1", "one", "x.1a-", ".com", "a..com", "a.-org", "a.org.", "a.b--.org", "a.org:5", "a.123", "xn--.org", "x_1.org", "a.Å", "x." + strings.Repeat("c", 64), strings.Repeat("a.", 126) + "com"} {
		if valid(n) {
			t.Errorf("invalid hostname allowed %s", n)
		}
	}
	for _, n := range []string{"a.co", "a.b--1.com", "x.xn--p1ai", strings.Repeat("a.", 125) + "org"} {
		if !valid(n) {
			t.Errorf("valid hostname rejected %s", n)
		}
	}
	for _, n := range []string{"ads19.publisher.org", "img.adserver-22.publisher.org", "openrtb.publisher.org", "ad-server.publisher.org", "pagead12.publisher.org", "ad-unit.publisher.org", "audio-ads.publisher.org", "inappads.publisher.org", "unityads.unity3d.com", "serve.adtilt.com", "fresh.mopub.com"} {
		if !f.blocked(n) {
			t.Errorf("missed %s", n)
		}
	}
	for _, n := range []string{"login.ads19.publisher.org", "api.ad-server.publisher.org", "downloads.publisher.org", "mail.adserver22.publisher.org", "adserver12.local", "ads.internal", "ads.home.arpa", "img.ads.publisher.test", "ads19.org", "ads19a.publisher.org", "course-header.adsafe.publisher.org", "ad-blocker.publisher.org", "roads.publisher.org", "x.adservertools.publisher.org", "x.openx.net.clean.org", "images.googlevideo.com", "cdn.forgecdn.net", "api.github.com", "developer.apple.com", "store.steampowered.com", "delivery.publisher.org"} {
		if f.blocked(n) {
			t.Errorf("false positive %s", n)
		}
	}
}

func TestServiceModeAndAliases(t *testing.T) {
	f, err := load("")
	if err != nil {
		t.Fatal(err)
	}
	const host = "video.publisher.org"
	const secure = "video.publisher.org. 80 IN HTTPS 1 dynamic.openx.net. ipv4hint=192.0.2.11"
	const clean = "video.publisher.org. 80 IN HTTPS 2 video-cdn.publisher.org."
	for _, tc := range []struct {
		rr    []string
		typ   uint16
		block bool
	}{
		{[]string{secure}, dns.TypeHTTPS, true},
		{[]string{secure, "video.publisher.org. 80 IN HTTPS 3 dynamic2.openx.net."}, dns.TypeHTTPS, true},
		{[]string{"video.publisher.org. 80 IN SVCB 1 dynamic.openx.net."}, dns.TypeSVCB, true},
		{[]string{"video.publisher.org. 80 IN CNAME alt.publisher.org.", "alt.publisher.org. 80 IN HTTPS 4 dynamic.openx.net."}, dns.TypeHTTPS, true},
		{[]string{secure, clean}, dns.TypeHTTPS, false},
		{[]string{clean, secure}, dns.TypeHTTPS, false},
		{[]string{secure, "video.publisher.org. 80 IN HTTPS 3 ."}, dns.TypeHTTPS, false},
		{[]string{secure}, dns.TypeA, false},
		{[]string{"others.publisher.org. 80 IN HTTPS 1 dynamic.openx.net."}, dns.TypeHTTPS, false},
		{[]string{"video.publisher.org. 80 IN CNAME alt.publisher.org.", "alt.publisher.org. 80 IN CNAME video.publisher.org."}, dns.TypeA, false},
	} {
		resp := reply(new(dns.Msg).SetQuestion(host+".", tc.typ), dns.RcodeSuccess)
		for _, line := range tc.rr {
			rr, err := dns.NewRR(line)
			if err != nil {
				t.Fatal(err)
			}
			resp.Answer = append(resp.Answer, rr)
		}
		if f.alias(host, resp) != tc.block {
			t.Errorf("ServiceMode or alias mismatch %v", tc.rr)
		}
		if f.blocked(host) {
			t.Fatal("learned a ServiceMode owner")
		}
	}
}

func TestWakeOnChangeAndConcurrentSave(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rules")
	f, err := load(path)
	if err != nil {
		t.Fatal(err)
	}
	if f.blocked("images.publisher.org") || len(f.wake) != 0 {
		t.Fatal("ordinary lookup wakes disk writer")
	}
	for i := range 10 {
		f.blocked(fmt.Sprintf("ads%d.publisher.org", i))
	}
	if len(f.wake) != 1 {
		t.Fatal("expected one coalesced wake")
	}
	<-f.wake
	if err := f.save(); err != nil {
		t.Fatal(err)
	}
	f.blocked("ads1.publisher.org")
	if len(f.wake) != 0 {
		t.Fatal("unchanged rule wakes disk writer")
	}
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Go(func() {
			for n := range 150 {
				f.blocked(fmt.Sprintf("cdn%d.adserver%d.publisher.org", n, i))
			}
		})
		wg.Go(func() {
			if err := f.save(); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if err := f.save(); err != nil {
		t.Fatal(err)
	}
	copy, err := load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(copy.learned) != 610 {
		t.Fatalf("missing rules after concurrent save: %d", len(copy.learned))
	}
	f.path = filepath.Join(path, "missing", "rules")
	f.blocked("ads999.publisher.org")
	if err := f.save(); err == nil || !f.dirty {
		t.Fatal("write failure lost pending rules")
	}
	f.path = path
	if err := f.save(); err != nil || f.dirty {
		t.Fatal("could not retry save")
	}
}
func BenchmarkFilterLoad(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		if _, err := load(""); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkLookup(b *testing.B) {
	f, err := load("")
	if err != nil {
		b.Fatal(err)
	}
	for _, tc := range []struct {
		name, host string
		block      bool
	}{
		{"ordinary", "images.publisher.org", false},
		{"ordinaryDeep", "static.img-a.cdn.publisher.co.uk", false},
		{"essential", "login.publisher.org", false},
		{"exact", "overwolf-d.openx.net", true},
		{"learned", "randomnew.openx.net", true},
		{"private", "printer.local", false},
	} {
		b.Run(tc.name, func(b *testing.B) {
			if f.blocked(tc.host) != tc.block {
				b.Fatal(tc.name)
			}
			b.ReportAllocs()
			for b.Loop() {
				f.blocked(tc.host)
			}
		})
	}
}

func BenchmarkAlias(b *testing.B) {
	f, err := load("")
	if err != nil {
		b.Fatal(err)
	}
	const name = "images.publisher.org"
	for _, tc := range []struct{ label, record string }{
		{"ordinary", "images.publisher.org. 30 IN A 192.0.2.4"},
		{"clean", "images.publisher.org. 30 IN CNAME static.publisher.org."},
		{"ad", "images.publisher.org. 30 IN CNAME randomnew.openx.net."},
	} {
		b.Run(tc.label, func(b *testing.B) {
			rr, err := dns.NewRR(tc.record)
			if err != nil {
				b.Fatal(err)
			}
			answer := &dns.Msg{Answer: []dns.RR{rr}}
			b.ReportAllocs()
			for b.Loop() {
				f.alias(name, answer)
			}
		})
	}
}

func TestManagementAndRegisteredSites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "learned")
	old := []string{"ads.co.uk", "img.ads.com.au", "ads.github.io", "ads.google.com", "ads.microsoft.com", "ads.apple.com", "ads.amazon.com", "ads.tiktok.com", "ads.linkedin.com", "ads.reddit.com", "ads.snapchat.com", "ads.pinterest.com", "license.pubmatic.com", "licensing.openx.net", "activation.ads.publisher.org", "update.downloads2.publisher.org", "cdn.auth.ads.publisher.org", "cdn.updates.ads.publisher.org", "adserver.license.publisher.org", "checkout.prebid.publisher.org"}
	var stored []string
	for _, host := range old {
		if !sensitive(host) {
			stored = append(stored, host)
		}
	}
	stored = append(stored, "banner.publisher.org")
	if err := os.WriteFile(path, []byte(strings.Join(stored, "\n")+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := load(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, host := range old {
		if f.blocked(host) {
			t.Errorf("blocked portal, registrable site or service %s", host)
		}
	}
	if !f.blocked("banner.publisher.org") {
		t.Fatal("lost a valid learned alias")
	}
	if err := f.save(); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "banner.publisher.org\n" {
		t.Fatalf("rewrite %q %v", b, err)
	}
	for _, host := range []string{"ads.host.co.uk", "img.ads.host.com.au", "ads.host.github.io", "real.adserver89.publisher.org", "ads.tiktok.com.other-adnetwork.org"} {
		if !f.blocked(host) {
			t.Errorf("missed separate delivery host %s", host)
		}
	}
}
