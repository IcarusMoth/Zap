package main

import (
	"net"
	"strings"
	"testing"

	"github.com/miekg/dns"
)

// Call the real DNS handler for every rule. A fallthrough to forwarding
// cannot succeed because there are no upstreams in this fixture.
type coverageSink struct {
	dns.ResponseWriter
	msg *dns.Msg
}

func (s *coverageSink) RemoteAddr() net.Addr      { return &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)} }
func (s *coverageSink) WriteMsg(m *dns.Msg) error { s.msg = m; return nil }

func TestAllSyntheticAnswers(t *testing.T) {
	f, err := load("")
	if err != nil {
		t.Fatal(err)
	}
	p := &proxy{filter: f, slots: make(chan struct{}, 1)}
	var sink coverageSink
	total := 0
	verify := func(name string) {
		for _, typ := range []uint16{dns.TypeA, dns.TypeAAAA, dns.TypeHTTPS, dns.TypeSVCB} {
			sink.msg = nil
			q := new(dns.Msg).SetQuestion(name+".", typ)
			p.ServeDNS(&sink, q)
			r := sink.msg
			if r == nil || !r.Response || r.Id != q.Id || r.Rcode != dns.RcodeSuccess || len(r.Question) != 1 || r.Question[0] != q.Question[0] {
				t.Fatalf("Bad response for %q type %d", name, typ)
			}
			if typ == dns.TypeA || typ == dns.TypeAAAA {
				if len(r.Answer) != 1 {
					t.Fatal("Missing address", name)
				}
				switch record := r.Answer[0].(type) {
				case *dns.A:
					if typ != dns.TypeA || !record.A.Equal(net.IPv4zero) {
						t.Fatal("Bad IPv4 reply", name)
					}
				case *dns.AAAA:
					if typ != dns.TypeAAAA || !record.AAAA.Equal(net.IPv6zero) {
						t.Fatal("Bad IPv6 reply", name)
					}
				default:
					t.Fatal("Unexpected address record", name)
				}
			} else if len(r.Answer) != 0 {
				t.Fatal("Unexpected alternate endpoint", name)
			}
			total++
		}
	}
	for name := range strings.FieldsSeq(maximum) {
		verify(name)
	}
	for root := range strings.FieldsSeq(suffixes) {
		verify("sample." + root)
	}
	t.Logf("verified %d synthetic A, AAAA, HTTPS and SVCB responses", total)
}
