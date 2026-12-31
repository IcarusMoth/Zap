// Zap's loopback resolver. Runs as the interactive user. Network settings
// and privilege requests belong to the independent platform controllers.
package main

import (
	"bufio"
	"context"
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"hash/maphash"
	"net"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/miekg/dns"
	"golang.org/x/net/publicsuffix"
)

//go:embed data/maximum.txt
var maximum string

//go:embed data/suffixes.txt
var suffixes string

type names map[string]bool

func set(raw string) names {
	m := make(names)
	for s := range strings.FieldsSeq(raw) {
		m[s] = true
	}
	return m
}
func canonical(host string) string {
	return strings.TrimSuffix(strings.ToLower(host), ".")
}
func valid(host string) bool {
	if len(host) < 4 || len(host) > 253 {
		return false
	}
	start, alpha := 0, false
	for i := 0; i < len(host); i++ {
		c := host[i]
		switch {
		case c == '.':
			if i == start || i-start > 63 || host[i-1] == '-' {
				return false
			}
			start, alpha = i+1, false
		case c >= 'a' && c <= 'z':
			alpha = true
		case c >= '0' && c <= '9':
		case c == '-' && i > start:
		default:
			return false
		}
	}
	return start > 0 && alpha && len(host)-start >= 2 && len(host)-start <= 63 && host[len(host)-1] != '-'
}

// The two sorted, immutable packs overlap. Store just one byte offset per
// host, plus a bit indicating whether it also blocks descendants. The
// embedded string remains the source of truth for every equality check.
const suffixBit uint32 = 1 << 31

type ruleIndex struct {
	seed  maphash.Seed
	slots []uint32
	raw   string
}

func indexRules(raw, roots string) (ruleIndex, error) {
	count, rootCount := strings.Count(raw, "\n"), strings.Count(roots, "\n")
	if count < 50000 || rootCount < 40000 || count > 100000 || len(raw) > 2_000_000 ||
		!strings.HasSuffix(raw, "\n") || !strings.HasSuffix(roots, "\n") {
		return ruleIndex{}, errors.New("missing or invalid rule data")
	}
	// At least one quarter of the table is empty, bounding normal probe costs.
	size := 1
	for size*3 < count*4 {
		size *= 2
	}
	idx := ruleIndex{seed: maphash.MakeSeed(), slots: make([]uint32, size), raw: raw}
	root, rest, _ := strings.Cut(roots, "\n")
	last, offset := "", 0
	for line := range strings.Lines(raw) {
		host := line[:len(line)-1]
		if host <= last {
			return ruleIndex{}, errors.New("invalid rule order")
		}
		last = host
		slot := uint32(offset + 1) // zero is the empty slot
		if host == root {
			slot |= suffixBit
			root, rest, _ = strings.Cut(rest, "\n")
		}
		i := int(maphash.String(idx.seed, host)) & (size - 1)
		for idx.slots[i] != 0 {
			i = (i + 1) & (size - 1)
		}
		idx.slots[i] = slot
		offset += len(line)
	}
	if root != "" || rest != "" {
		return ruleIndex{}, errors.New("suffix missing from rule data")
	}
	return idx, nil
}
func (idx *ruleIndex) lookup(host string) uint32 {
	mask := len(idx.slots) - 1
	for i := int(maphash.String(idx.seed, host)) & mask; ; i = (i + 1) & mask {
		entry := idx.slots[i]
		if entry == 0 {
			return 0
		}
		start := int(entry&^suffixBit) - 1
		end := start + len(host)
		if end < len(idx.raw) && idx.raw[end] == '\n' && idx.raw[start:end] == host {
			return entry
		}
	}
}

var dedicated = set("doubleclick.net googlesyndication.com googletagservices.com googleadservices.com adsrvr.org nitropay.com adnxs.com openx.net smartadserver.com pubmatic.com rubiconproject.com amazon-adsystem.com applovin.com applvn.com admob.com inmobi.com vungle.com adcolony.com unityads.unity3d.com criteo.net prebid.org advertising.com adform.net ad-delivery.net yieldmo.com adviverse.com adsjumbo.com mopub.com adtilt.com")
var exempt = set("local localhost localdomain lan internal intranet corp home private invalid onion arpa test example")
var essential = set("www oauth auth login account accounts billing consent update updates install download downloads mail support developer help docs payments status identity api sso settings")
var portals = set("ads.microsoft.com ads.google.com ads.apple.com ads.amazon.com ads.tiktok.com ads.facebook.com ads.linkedin.com ads.pinterest.com ads.reddit.com ads.snapchat.com ads.spotify.com ads.twitter.com ads.x.com ads.yahoo.com")
var services = set("license licenses licensing licence licences licencing activation activate validation registration register signin sign-in signon sign-on accounts account auth authentication login oauth sso identity password passwords billing checkout payment payments purchase purchases subscriptions install installer download downloads update updates updater upgrade upgrades patches support admin dashboard portal console management")
var patterns = set("adserver adservers ad-serving adserving adservice adservices adexchange adnetwork ad-delivery adservercdn ad-bidder ad-bid adtag bannerads banner-ads googleads mobileads videoads video-ads adsdk prebid adsrv adslot adslots adassets ad-banner adrender adclick ads ad-server ad-servers ad-service ad-services adcdn ad-cdn adscdn adimages ad-assets adcreative adcreatives ad-banners audioads audio-ads instreamads inappads adunit adunits ad-unit ad-units ad-render pagead headerbidding openrtb")

func sensitive(s string) bool {
	label, _, _ := strings.Cut(s, ".")
	return essential[label] || exempt[s[strings.LastIndexByte(s, '.')+1:]]
}

// Match complete delivery labels, optionally sharded by a decimal number.
// Never match arbitrary words containing "ad" or dotted names in URLs.
func adLabel(label string) bool {
	n := len(label)
	for n > 0 && label[n-1] >= '0' && label[n-1] <= '9' {
		n--
	}
	if n == 0 || len(label)-n > 4 {
		return false
	}
	if n < len(label) && label[n-1] == '-' {
		n--
	}
	stem := label[:n]
	if patterns[stem] {
		return true
	}
	// A deployment shard before or after a full delivery label. Never
	// tokenize arbitrary words, management sites or shared CDN names.
	first, tail, more := strings.Cut(stem, "-")
	if !more {
		return false
	}
	if edgeLabels[first] && patterns[tail] {
		return true
	}
	if patterns[first] && edgeLabels[tail] {
		return true
	}
	last := strings.LastIndexByte(stem, '-')
	return edgeLabels[stem[last+1:]] && patterns[stem[:last]]
}

var edgeLabels = set("edge cdn delivery serve serving static render media secure banner video audio mobile native display interstitial preroll midroll us eu apac na emea asia us-east us-west eu-west eu-central ap-south ap-southeast")

// Apply exceptions before learning, including on loading legacy learned
// entries. Keep the public suffix lookup out of ordinary DNS traffic.
func protectedService(host string) bool {
	if portals[host] {
		return true
	}
	foundAd := false
	for {
		label, parent, more := strings.Cut(host, ".")
		if !more {
			return false
		}
		if services[label] {
			return true
		}
		if !foundAd && strings.Contains(parent, ".") && adLabel(label) {
			if suffix, _ := publicsuffix.PublicSuffix(parent); suffix == parent {
				return true // ads.co.uk and ads.github.io are registrable sites
			}
			foundAd = true
		}
		host = parent
	}
}

func (idx *ruleIndex) delivery(s string) bool {
	// A bare two-label site is never blocked by a heuristic. Check only
	// subdomain labels and parent suffixes, e.g. img.adserver42.site.net.
	child, parent, _ := strings.Cut(s, ".")
	if strings.Contains(parent, ".") && dedicated[s] {
		return true
	}
	for strings.Contains(parent, ".") {
		if adLabel(child) || idx.lookup(parent)&suffixBit != 0 || dedicated[parent] {
			return true
		}
		child, parent, _ = strings.Cut(parent, ".")
	}
	return false
}

type filter struct {
	index     ruleIndex
	live      atomic.Pointer[ruleIndex]
	packTime  int64
	packStamp os.FileInfo
	wake      chan struct{}
	saveMu    sync.Mutex
	mu        sync.RWMutex
	learned   names
	dirty     bool
	path      string
	policy    policyFiles
	proofs    map[shard]int
}

func load(path string) (*filter, error) {
	idx, err := indexRules(maximum, suffixes)
	if err != nil {
		return nil, err
	}
	f := &filter{index: idx, wake: make(chan struct{}, 1), learned: names{}, path: path}
	if path != "" {
		err = visitHosts(path, func(s string) error {
			if sensitive(s) {
				return errors.New("invalid learned domain")
			}
			if protectedService(s) {
				f.dirty = true
				f.notify()
				return nil
			}
			f.learned[s] = true
			return nil
		})
		if err != nil {
			return nil, err
		}
		if err = f.reloadPolicy(true); err != nil {
			return nil, err
		}
	}
	return f, nil
}
func (f *filter) notify() {
	select {
	case f.wake <- struct{}{}:
	default:
	}
}
func (f *filter) learn(s string) bool {
	if !valid(s) || sensitive(s) || protectedService(s) || f.allowed(s) {
		return false
	}
	if f.rules().lookup(s) != 0 {
		return true
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.learned[s] && len(f.learned) < maxPolicyHosts {
		f.learned[s] = true
		if !f.dirty && f.path != "" {
			f.dirty = true
			f.notify()
		}
	}
	return true
}
func (f *filter) save() (err error) {
	// Keep disk latency and sorting off the request path. Concurrent
	// learning marks the next snapshot dirty, even while this one writes.
	f.saveMu.Lock()
	defer f.saveMu.Unlock()
	f.mu.Lock()
	if !f.dirty || f.path == "" {
		f.mu.Unlock()
		return nil
	}
	sorted := make([]string, 0, len(f.learned)+1)
	for s := range f.learned {
		sorted = append(sorted, s)
	}
	f.dirty = false
	f.mu.Unlock()
	defer func() {
		if err != nil {
			f.mu.Lock()
			f.dirty = true
			f.mu.Unlock()
			f.notify()
		}
	}()
	sort.Strings(sorted)
	tmp, err := os.CreateTemp(filepath.Dir(f.path), ".zap-ad-rules-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.WriteString(strings.Join(append(sorted, ""), "\n"))
	if err == nil {
		err = tmp.Sync()
	}
	if err != nil {
		tmp.Close()
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	if err = os.Rename(tmp.Name(), f.path); err != nil {
		return err
	}
	return nil
}
func (f *filter) blocked(s string) bool {
	return !f.playback(s) && f.blockedWithoutPlayback(s)
}

func (f *filter) blockedWithoutPlayback(s string) bool {
	if s == blockedCanary {
		// Exercise the real immutable lookup path without overriding any
		// exception on the checkpoint hostname or querying it upstream.
		return f.rules().lookup("overwolf-d.openx.net") != 0
	}
	if policy := f.policy.current.Load(); policy != nil {
		if policy.allowed(s) {
			return false
		}
		if policy.imported[s] {
			return true
		}
	}
	if f.rules().lookup(s) != 0 {
		return true
	}
	if !valid(s) || sensitive(s) {
		return false
	}
	f.mu.RLock()
	seen := f.learned[s]
	f.mu.RUnlock()
	if seen {
		return true
	}
	if f.rules().delivery(s) || f.inferred(s) {
		return f.learn(s)
	}
	return false
}

// A lease applies only to answers for its exact question. It never enables
// another domain that aliases one of the two hosts, or a user-blocked target.
func (f *filter) blockedTarget(target string, playback bool) bool {
	if playback {
		return f.imported(target) && !f.allowed(target)
	}
	return f.blockedWithoutPlayback(target)
}

// HTTPS and SVCB ServiceMode records can carry addresses that a client can
// use without resolving the target again. Suppress this answer only when all
// the queried owner's alternatives lead to ads. Never learn the owner of a
// ServiceMode record: it can still provide a legitimate fallback over A/AAAA.
func (f *filter) adServices(owner string, answer *dns.Msg, playback bool) bool {
	if len(answer.Question) != 1 {
		return false
	}
	typ := answer.Question[0].Qtype
	matched := false
	for _, rr := range answer.Answer {
		hdr := rr.Header()
		if hdr.Class != dns.ClassINET || hdr.Rrtype != typ || canonical(hdr.Name) != owner {
			continue
		}
		var target string
		switch a := rr.(type) {
		case *dns.HTTPS:
			target = a.Target
		case *dns.SVCB:
			target = a.Target
		default:
			return false
		}
		if target == "." || !f.blockedTarget(canonical(target), playback) {
			return false
		}
		matched = true
	}
	return matched
}

// Follow only the queried owner's alias chain, never unrelated answer data.
func (f *filter) alias(s string, answer *dns.Msg) bool {
	if answer.Rcode != dns.RcodeSuccess || f.allowed(s) {
		return false
	}
	playback := f.playback(s)
	if playbackHost(s) && !playback && f.blockedWithoutPlayback(s) {
		// The permission may have expired during the upstream request.
		return true
	}
	links := map[string]string{}
	services := false
	for _, rr := range answer.Answer {
		if rr.Header().Class != dns.ClassINET {
			continue
		}
		switch a := rr.(type) {
		case *dns.CNAME:
			links[canonical(a.Hdr.Name)] = canonical(a.Target)
		case *dns.HTTPS:
			if a.Priority == 0 && a.Target != "." {
				links[canonical(a.Hdr.Name)] = canonical(a.Target)
			} else if a.Priority != 0 {
				services = true
			}
		case *dns.SVCB:
			if a.Priority == 0 && a.Target != "." {
				links[canonical(a.Hdr.Name)] = canonical(a.Target)
			} else if a.Priority != 0 {
				services = true
			}
		}
	}
	cur := s
	for i := 0; i < 16; i++ {
		next, ok := links[cur]
		if !ok {
			return services && f.adServices(cur, answer, playback) && !protectedService(s)
		}
		if next == cur || f.allowed(next) {
			return false
		}
		if f.blockedTarget(next, playback) {
			if protectedService(s) {
				return false
			}
			// Remember only the alias, not the site, path or referring app.
			if strings.Count(s, ".") >= 2 && !f.imported(next) {
				if f.learn(s) {
					f.observe(s, next)
				}
			}
			return true
		}
		cur = next
	}
	return false
}

type proxy struct {
	filter    *filter
	upstream  []string
	upstream6 []string
	slots     chan struct{}
	health    string
	failures  atomic.Uint32
}

func reply(q *dns.Msg, code int) *dns.Msg {
	r := new(dns.Msg).SetRcode(q, code)
	r.RecursionAvailable = true
	return r
}
func synthetic(q *dns.Msg, health bool) *dns.Msg {
	r := reply(q, dns.RcodeSuccess)
	x := q.Question[0]
	hdr := dns.RR_Header{Name: x.Name, Rrtype: x.Qtype, Class: dns.ClassINET, Ttl: 30}
	if health || playbackHost(canonical(x.Name)) {
		hdr.Ttl = 0
	}
	switch x.Qtype {
	case dns.TypeA:
		addr := net.IPv4zero
		if health {
			addr = net.IPv4(127, 0, 0, 42)
		}
		r.Answer = []dns.RR{&dns.A{Hdr: hdr, A: addr}}
	case dns.TypeAAAA:
		r.Answer = []dns.RR{&dns.AAAA{Hdr: hdr, AAAA: net.IPv6zero}}
	}
	return r
}
func (p *proxy) ServeDNS(w dns.ResponseWriter, q *dns.Msg) {
	if len(q.Question) != 1 || q.Response || q.Opcode != dns.OpcodeQuery || q.Question[0].Qclass != dns.ClassINET || q.IsTsig() != nil {
		w.WriteMsg(reply(q, dns.RcodeRefused))
		return
	}
	x := q.Question[0]
	name := canonical(x.Name)
	if name == p.health || name == "health.zap.invalid" {
		w.WriteMsg(synthetic(q, true))
		return
	}
	if p.filter.blocked(name) {
		w.WriteMsg(synthetic(q, false))
		return
	}
	if name == blockedCanary {
		w.WriteMsg(reply(q, dns.RcodeServerFailure))
		return
	}
	if x.Qtype == dns.TypeAXFR || x.Qtype == dns.TypeIXFR {
		w.WriteMsg(reply(q, dns.RcodeRefused))
		return
	}
	select {
	case p.slots <- struct{}{}:
		defer func() { <-p.slots }()
	default:
		w.WriteMsg(reply(q, dns.RcodeServerFailure))
		return
	}
	peer := w.RemoteAddr()
	tcp := peer.Network() == "tcp"
	upstream := p.upstream
	if len(p.upstream6) != 0 {
		// Prefer the resolvers of the incoming transport, independent of
		// question type. An AAAA lookup can arrive over IPv4 and vice versa.
		if ap, ok := peer.(interface{ AddrPort() netip.AddrPort }); ok && ap.AddrPort().Addr().Unmap().Is6() {
			upstream = p.upstream6
		}
	}
	timeout, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	// The common one-question request needs only a fresh header ID. Packing
	// EDNS may touch the option record, so copy extended requests once.
	req := *q
	if len(q.Extra) > 0 {
		req = *q.Copy()
		if opt := req.IsEdns0(); opt != nil && opt.UDPSize() > 4096 {
			opt.SetUDPSize(4096)
		}
	}
	for _, up := range upstream {
		req.Id = dns.Id()
		client := dns.Client{Net: "udp", Timeout: 1400 * time.Millisecond, UDPSize: 4096}
		if tcp {
			client.Net = "tcp"
		}
		r, _, err := client.ExchangeContext(timeout, &req, up)
		if err == nil && r.Truncated && !tcp {
			client.Net = "tcp"
			r, _, err = client.ExchangeContext(timeout, &req, up)
		}
		if err != nil || r == nil || !r.Response || len(r.Question) != 1 || r.Question[0].Qtype != x.Qtype || r.Question[0].Qclass != x.Qclass || !strings.EqualFold(r.Question[0].Name, x.Name) ||
			r.Rcode == dns.RcodeServerFailure || r.Rcode == dns.RcodeRefused {
			continue
		}
		p.failures.Store(0)
		if p.filter.alias(name, r) {
			w.WriteMsg(synthetic(q, false))
			return
		}
		if playbackHost(name) {
			// Neither successful lookups nor sinkhole answers should be
			// cached by a resolver across a change in permission.
			for _, rr := range r.Answer {
				rr.Header().Ttl = 0
			}
		}
		r.Id = q.Id
		if !tcp {
			size := 512
			if opt := q.IsEdns0(); opt != nil {
				size = min(4096, int(opt.UDPSize()))
			}
			r.Truncate(size)
		}
		w.WriteMsg(r)
		return
	}
	if p.failures.Add(1) == 5 {
		p.filter.notify()
	}
	w.WriteMsg(reply(q, dns.RcodeServerFailure))
}
func loopbackPair(port int, p *proxy, ipv6 bool) (*dns.Server, *dns.Server, error) {
	family, ip := "4", net.IPv4(127, 0, 0, 1)
	if ipv6 {
		family, ip = "6", net.IPv6loopback
	}
	udp, err := net.ListenUDP("udp"+family, &net.UDPAddr{IP: ip, Port: port})
	if err != nil {
		return nil, nil, err
	}
	tcp, err := net.ListenTCP("tcp"+family, &net.TCPAddr{IP: ip, Port: udp.LocalAddr().(*net.UDPAddr).Port})
	if err != nil {
		udp.Close()
		return nil, nil, err
	}
	return &dns.Server{PacketConn: udp, Handler: p, UDPSize: 4096}, &dns.Server{Listener: tcp, Handler: p, ReadTimeout: 3 * time.Second, WriteTimeout: 6 * time.Second}, nil
}

// Bind all requested sockets before starting any of the servers. Never
// fall back to a wildcard listener or silently omit one address family.
type listeners struct {
	port    int
	servers []*dns.Server
	done    chan error
}

func startListeners(port int, p *proxy, dual bool) (*listeners, error) {
	u, t, err := loopbackPair(port, p, false)
	if err != nil {
		return nil, err
	}
	l := &listeners{port: u.PacketConn.LocalAddr().(*net.UDPAddr).Port, servers: []*dns.Server{u, t}}
	if dual {
		u6, t6, err := loopbackPair(l.port, p, true)
		if err != nil {
			u.PacketConn.Close()
			t.Listener.Close()
			return nil, err
		}
		l.servers = append(l.servers, u6, t6)
	}
	l.done = make(chan error, len(l.servers))
	ready := make(chan struct{}, len(l.servers))
	for _, server := range l.servers {
		server.NotifyStartedFunc = func() { ready <- struct{}{} }
		go func() { l.done <- server.ActivateAndServe() }()
		select {
		case <-ready:
		case err := <-l.done:
			l.stop()
			if err == nil {
				err = errors.New("DNS listener exited during startup")
			}
			return nil, err
		}
	}
	return l, nil
}

func (l *listeners) stop() {
	var wg sync.WaitGroup
	for _, server := range l.servers {
		wg.Go(func() {
			if server.Shutdown() != nil {
				// A server can have bound its socket but failed to activate.
				if server.PacketConn != nil {
					server.PacketConn.Close()
				} else {
					server.Listener.Close()
				}
			}
		})
	}
	wg.Wait()
}

func eligibleUpstream(ip netip.Addr, dual bool) bool {
	if !dual {
		return ip.Zone() == "" && ip.Unmap().IsGlobalUnicast() && !ip.Unmap().IsLoopback()
	}
	if ip.Is4() {
		return ip.IsGlobalUnicast() && ip.As4()[0] != 0 && ip.As4()[0] < 224
	}
	if !ip.Is6() || ip.Is4In6() {
		return false
	}
	if ip.IsLinkLocalUnicast() {
		// The Windows manager checks that the zone is the adapter index.
		// Only a canonical numeric scope may reach the socket API.
		zone, err := strconv.ParseUint(ip.Zone(), 10, 32)
		return err == nil && zone != 0 && strconv.FormatUint(zone, 10) == ip.Zone()
	}
	first := ip.As16()[0]
	return ip.Zone() == "" && (first&0xe0 == 0x20 || first&0xfe == 0xfc)
}

func endpoints(raw string, dual bool) ([]string, []string, error) {
	var ordered, v4, v6 []string
	for _, s := range strings.Split(raw, ",") {
		ip, err := netip.ParseAddr(s)
		if err != nil || !eligibleUpstream(ip, dual) || (dual && ip.Is6() && strings.Contains(s, ".")) {
			return nil, nil, errors.New("unsupported upstream")
		}
		addr := net.JoinHostPort(ip.String(), "53")
		ordered = append(ordered, addr)
		if ip.Is4() {
			v4 = append(v4, addr)
		} else {
			v6 = append(v6, addr)
		}
		if len(v4) > 8 || len(v6) > 8 || (!dual && len(ordered) > 8) {
			return nil, nil, errors.New("too many upstreams")
		}
	}
	if !dual {
		return ordered, nil, nil
	}
	// Alternate families so a timeout on the preferred resolver still
	// leaves time for the other family within the four-second deadline.
	interleave := func(first, second []string) []string {
		out := make([]string, 0, len(ordered))
		for i := range max(len(first), len(second)) {
			if i < len(first) {
				out = append(out, first[i])
			}
			if i < len(second) {
				out = append(out, second[i])
			}
		}
		return out
	}
	return interleave(v4, v6), interleave(v6, v4), nil
}

func run() (err error) {
	port := flag.Int("port", 53, "local UDP and TCP port")
	dual := flag.Bool("dual-stack", false, "also serve UDP and TCP on IPv6 loopback")
	raw := flag.String("upstream", "", "existing unicast DNS servers")
	path := flag.String("state", "", "path for learned ad rules")
	health := flag.String("health", "health.zap.invalid", "local health check name")
	input := flag.Bool("control", false, "stop on EOF and accept explicit Zap hosts via stdin")
	flag.Parse()
	upstream, upstream6, err := endpoints(*raw, *dual)
	if err != nil {
		return err
	}
	if *port < 0 || *port > 65535 || !valid(*health) || *health == blockedCanary {
		return errors.New("invalid options")
	}
	f, err := load(*path)
	if err != nil {
		return err
	}
	p := &proxy{filter: f, upstream: upstream, upstream6: upstream6, slots: make(chan struct{}, 192), health: *health}
	active, err := startListeners(*port, p, *dual)
	if err != nil {
		return err
	}
	defer func() {
		active.stop()
		if saveErr := f.save(); err == nil {
			err = saveErr
		}
	}()
	stop := make(chan struct{})
	if *input {
		fmt.Println("READY", strconv.Itoa(active.port))
		go func() {
			scanner := bufio.NewScanner(os.Stdin)
			for scanner.Scan() {
				if scanner.Text() == "STOP" {
					break
				}
				if result := f.command(scanner.Text()); result != "" {
					fmt.Println(result)
				}
			}
			close(stop)
		}()
	}
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt)
	defer signal.Stop(sig)
	// Check file metadata only. DNS lookups never wait for these file reads.
	var changes <-chan time.Time
	if *path != "" {
		ticker := time.NewTicker(12 * time.Second)
		defer ticker.Stop()
		changes = ticker.C
	}
	// Batch a burst of changes into one disk write.
	var persist <-chan time.Time
	for {
		select {
		case <-changes:
			_ = f.reloadPolicy(false) // retain the last complete policy on errors
		case <-sig:
			return nil
		case <-stop:
			return nil
		case <-f.wake:
			if persist == nil {
				persist = time.After(time.Second)
			}
		case <-persist:
			persist = nil
			// If none of the existing upstreams can answer consecutive queries,
			// end this session so the platform controller can restore DNS.
			if p.failures.Load() >= 5 {
				return errors.New("resolvers unavailable")
			}
			if err := f.save(); err != nil {
				return err
			}
		case err := <-active.done:
			return err
		}
	}
}
func main() {
	if runUpdates() || runNative() {
		return
	}
	if run() != nil {
		fmt.Fprintln(os.Stderr, "Zap DNS could not start or continue. Check the local port, upstream and rule storage.")
		os.Exit(1)
	}
}
