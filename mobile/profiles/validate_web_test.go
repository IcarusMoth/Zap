package main

import (
	"strings"
	"testing"
)

func TestThreatScope(t *testing.T) {
	const host = "sample-fixture.com"
	raw := `{"Schema":1,"Repository":"IcarusMoth/Zap","Channel":"web","Version":"1800000000",` +
		`"Published":1800000000,"Hosts":["` + host + `"],"Markers":["article-dialog"],"Notice":"` +
		strings.Repeat("notice ", 20) + `"}`
	if !valid([]byte(raw)) {
		t.Fatal("refused a valid threat document")
	}
	for _, bad := range []string{
		"apple.com", "raw.githubusercontent.com", "co.uk", "tenant.github.io",
		"192.0.2.1", "localhost", "*.sample-fixture.com", "sample-fixture.com/path",
		`sample-fixture.com","sample-fixture.com`,
	} {
		if valid([]byte(strings.Replace(raw, host, bad, 1))) {
			t.Errorf("accepted invalid threat %q", bad)
		}
	}
	for _, extra := range []string{`"Suffix":["example.org"],`, `"Hosts":[],`} {
		if valid([]byte("{" + extra + raw[1:])) {
			t.Error("accepted an unexpected or duplicate field")
		}
	}
}
