package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"

	"github.com/miekg/dns"
)

const (
	ima             = "imasdk.googleapis.com"
	pubads          = "pubads.g.doubleclick.net"
	playbackRequest = `{"v":1,"playback":true}`
)

func sendPlayback(t *testing.T, f *filter, payload string, wantOK bool) int64 {
	t.Helper()
	var out bytes.Buffer
	nativeMessage(bytes.NewReader(frame([]byte(payload))), &out, filepath.Dir(f.path), filepath.Base(f.path))
	var reply struct {
		OK    bool  `json:"ok"`
		Until int64 `json:"playbackUntil"`
	}
	if out.Len() < 4 || int(binary.LittleEndian.Uint32(out.Next(4))) != out.Len() ||
		json.Unmarshal(out.Bytes(), &reply) != nil || reply.OK != wantOK || (reply.Until > 0) != wantOK {
		t.Fatalf("unexpected native reply for %q: %s", payload, out.Bytes())
	}
	return reply.Until
}

func TestPlaybackBridge(t *testing.T) {
	f := stateFilter(t)
	dir := filepath.Dir(f.path)
	path := filepath.Join(dir, playbackFile)
	sendPlayback(t, f, playbackRequest, false)
	writePolicy(t, f, "playback-enabled.txt", "1")
	for _, req := range []string{
		`{"v":1,"playback":true,"url":"https://example.org"}`,
		`{"v":1,"playback":true,"edits":["imasdk.googleapis.com"]}`,
		`{"v":1,"playback":true,"sponsorOnly":false}`,
		`{"v":1,"playback":true,"filterVersion":""}`,
		`{"v":1,"playback":true,"playback":true}`,
		`{"v":1,"PLAYBACK":true}`,
		`{"v":1,"playback":null}`,
		`{"v":1,"playback":false}`,
		`{"v":1,"playback":"true"}`,
		`{"v":2,"playback":true}`,
	} {
		sendPlayback(t, f, req, false)
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 1 || files[0].Name() != "playback-enabled.txt" {
		t.Fatal("invalid message altered private state", files, err)
	}
	before := time.Now().Unix()
	until := sendPlayback(t, f, `{ "playback": true, "v": 1 }`, true)
	data, err := os.ReadFile(path)
	if err != nil || string(data) != strconv.FormatInt(until, 10) || until < before+100 || until > time.Now().Unix()+100 {
		t.Fatal("unexpected playback expiry", string(data), until, err)
	}
	if fi, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0600 {
		t.Fatal("expiry is not private", err)
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 2 {
		t.Fatal("playback created excess files", files, err)
	}
	if runtime.GOOS != "windows" {
		if err := os.Rename(path, path+".real"); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(path+".real", path); err != nil {
			t.Fatal(err)
		}
		sendPlayback(t, f, playbackRequest, false)
		if !f.blocked(ima) {
			t.Fatal("symlink lease was honored")
		}
	}
}

func TestPlaybackPolicy(t *testing.T) {
	f := stateFilter(t)
	writePolicy(t, f, "playback-enabled.txt", "1")
	f.learned[ima] = true
	if !f.blocked(ima) || !f.blocked(pubads) {
		t.Fatal("playback hosts already allowed")
	}
	until := sendPlayback(t, f, playbackRequest, true)
	if f.blocked(ima) || f.blocked(pubads) || !f.blocked("securepubads.g.doubleclick.net") ||
		!f.blocked("child."+pubads) || !f.blocked("g.doubleclick.net") || !f.learned[ima] {
		t.Fatal("permission not scoped to exactly two hosts or changed learned rules")
	}
	expectControl(t, f, "CHECK "+ima, "ALLOWED "+ima)
	for _, file := range []string{"shared-hosts.txt", "desktop-hosts.txt"} {
		writePolicy(t, f, file, ima+"\n")
		expectControl(t, f, "CHECK "+ima, "BLOCKED "+ima)
		if !f.blocked(ima) || f.blocked(pubads) {
			t.Fatal("explicit block overridden", file)
		}
		writePolicy(t, f, file, "")
		expectControl(t, f, "CHECK "+ima, "ALLOWED "+ima)
	}
	for _, marker := range []string{"", "0", "1\n", "true"} {
		writePolicy(t, f, "playback-enabled.txt", marker)
		sendPlayback(t, f, playbackRequest, false)
		if !f.blocked(pubads) {
			t.Fatal("invalid permission marker accepted")
		}
	}
	writePolicy(t, f, "playback-enabled.txt", "1")
	for _, value := range []string{"", "0", "bad", "99999999999999999999", strconv.FormatInt(until+60, 10),
		strconv.FormatInt(time.Now().Unix(), 10), strconv.FormatInt(until, 10) + "\n"} {
		writePolicy(t, f, playbackFile, value)
		if !f.blocked(pubads) || !f.blocked(ima) {
			t.Fatalf("invalid expiry accepted: %q", value)
		}
	}
	expectControl(t, f, "CHECK "+ima, "BLOCKED "+ima)
}

func TestPlaybackResolver(t *testing.T) {
	f := stateFilter(t)
	writePolicy(t, f, "playback-enabled.txt", "1")
	upstream := testPair(t, dns.HandlerFunc(func(w dns.ResponseWriter, q *dns.Msg) {
		r := reply(q, dns.RcodeSuccess)
		target := "edge.g.doubleclick.net."
		if q.Question[0].Name == "other.publisher.org." {
			target = ima + "."
		}
		r.Answer = []dns.RR{
			&dns.CNAME{Hdr: dns.RR_Header{Name: q.Question[0].Name, Rrtype: dns.TypeCNAME, Class: dns.ClassINET, Ttl: 3600}, Target: target},
			&dns.A{Hdr: dns.RR_Header{Name: target, Rrtype: dns.TypeA, Class: dns.ClassINET, Ttl: 3600}, A: net.IPv4(192, 0, 2, 1)},
		}
		w.WriteMsg(r)
	}))
	server := testPair(t, &proxy{filter: f, upstream: []string{upstream}, slots: make(chan struct{}, 3)})
	ask := func(name string, allow bool, ttl uint32) {
		t.Helper()
		q := new(dns.Msg).SetQuestion(dns.Fqdn(name), dns.TypeA)
		r, _, err := new(dns.Client).Exchange(q, server)
		if err != nil || len(r.Answer) == 0 {
			t.Fatal("no response", name, err)
		}
		for _, rr := range r.Answer {
			if rr.Header().Ttl != ttl {
				t.Fatalf("unexpected TTL %v", rr)
			}
		}
		a, ok := r.Answer[len(r.Answer)-1].(*dns.A)
		if !ok || a.A.IsUnspecified() == allow {
			t.Fatalf("unexpected DNS result for %s: %v", name, r.Answer)
		}
	}
	ask(pubads, false, 0)
	sendPlayback(t, f, playbackRequest, true)
	ask(pubads, true, 0)
	ask("IMAsdk.googleapis.com", true, 0)
	ask("other.publisher.org", false, 30)
	writePolicy(t, f, "desktop-hosts.txt", "edge.g.doubleclick.net\n")
	expectControl(t, f, "CHECK edge.g.doubleclick.net", "BLOCKED edge.g.doubleclick.net")
	ask(pubads, false, 0)
	writePolicy(t, f, playbackFile, "0")
	ask(pubads, false, 0)
}
