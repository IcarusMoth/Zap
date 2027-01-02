package main

import (
	"fmt"
	"io"
	"reflect"
	"strings"
	"testing"

	"personal.zap/resolver/webpolicy"
)

func TestCrossCheckedWebHosts(t *testing.T) {
	original := feeds
	defer func() { feeds = original }()
	feeds = []feed{{"active", "", 1, 20}, {"phishing", "", 1, 20}, {"malware", "", 1, 20}}
	raw := map[string]string{
		"active":   "# header\nAlpha-demo.org\nbeta-demo.net\nsolo-demo.com\nwww.github.com\nprivate.local\nbad.com/path\n",
		"phishing": "alpha-demo.org\nalpha-demo.org\nold-demo.com\nwww.github.com\nprivate.local\nbad.com/path\n",
		"malware":  "alpha-demo.org\nbeta-demo.net\nold-demo.com\n",
	}
	open := func(f feed) (io.ReadCloser, error) { return io.NopCloser(strings.NewReader(raw[f.name])), nil }
	scores, err := candidates(open)
	if err != nil {
		t.Fatal(err)
	}
	d := selectHosts(scores, strings.Fields(markers))
	if !d.Valid() || !reflect.DeepEqual(d.Hosts, []string{"alpha-demo.org", "beta-demo.net"}) {
		t.Fatal("corroboration failed")
	}
	raw["malware"] = ""
	if _, err := candidates(open); err == nil {
		t.Fatal("missing source accepted")
	}
	raw["malware"] = strings.Repeat("long", 2048)
	if _, err := candidates(open); err == nil {
		t.Fatal("oversized line accepted")
	}
	raw["malware"] = strings.Repeat("alpha-demo.org\n", 21)
	if _, err := candidates(open); err == nil {
		t.Fatal("too many rows accepted")
	}
}

func TestWebBudgets(t *testing.T) {
	scores := map[string]byte{"best-agreement.com": 7}
	for i := 0; i < 10000; i++ {
		scores[fmt.Sprintf("demo-domain-%04d.com", i)] = 3
	}
	d := selectHosts(scores, strings.Fields(markers))
	if !d.Valid() || len(d.Hosts) != webpolicy.MaxHosts || d.Hosts[0] != "best-agreement.com" {
		t.Fatal("host quota")
	}
	if !reflect.DeepEqual(d, selectHosts(scores, strings.Fields(markers))) {
		t.Fatal("sampling should be stable")
	}
	long := map[string]byte{}
	for host, n := range scores {
		long[strings.Repeat("ax.", 15)+host] = n
	}
	d = selectHosts(long, strings.Fields(markers))
	if !d.Valid() || len(d.Hosts) >= webpolicy.MaxHosts {
		t.Fatal("native message size quota")
	}
}
