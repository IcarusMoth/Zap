// Run from dns/ so CI uses the same pinned public suffix data as the client.
// This step has network access to feed publishers, never a signing key.
package main

import (
	"bufio"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"

	"personal.zap/resolver/webpolicy"
)

type feed struct {
	name, url string
	min, max  int
}

var feeds = []feed{
	{"active", "https://phish.co.za/latest/phishing-domains-ACTIVE.txt", 10000, 1000000},
	{"phishing", "https://raw.githubusercontent.com/blocklistproject/Lists/master/alt-version/phishing-nl.txt", 10000, 1000000},
	{"malware", "https://raw.githubusercontent.com/blocklistproject/Lists/master/alt-version/malware-nl.txt", 100000, 5000000},
}

//go:embed markers.txt
var markers string

const attribution = `The Block List Project • Malware and Phishing domain lists
https://github.com/blocklistproject/Lists
Copyright The Block List Project contributors

Phishing.Database • ACTIVE domain list
https://github.com/Phishing-Database/Phishing.Database
Copyright (c) 2018-2026 Mitchell Krog, Nissar Chababy and Phishing.Database Contributors

Zap selects a bounded intersection, removes shared services and deduplicates exact hosts.
MIT License
`

// Neither malformed input nor errors can cause a request to a listed host.
func fetch(source feed) (io.ReadCloser, error) {
	client := &http.Client{Timeout: 90 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return errors.New("feed redirects disabled")
	}}
	res, err := client.Get(source.url)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK || res.ContentLength > maxBytes {
		res.Body.Close()
		return nil, errors.New("invalid upstream response")
	}
	return res.Body, nil
}

const maxBytes = 80_000_000

func read(source feed, r io.Reader, apply func(string)) error {
	limited := &io.LimitedReader{R: r, N: maxBytes + 1}
	scan := bufio.NewScanner(limited)
	scan.Buffer(make([]byte, 4096), 4096)
	count := 0
	for scan.Scan() {
		line := strings.TrimSpace(scan.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		count++
		if count > source.max {
			return errors.New("too many feed rows")
		}
		if len(line) <= 253 && strings.Contains(line, ".") {
			apply(strings.ToLower(line))
		}
	}
	if err := scan.Err(); err != nil {
		return err
	}
	if limited.N == 0 || count < source.min {
		return errors.New("unexpected feed size")
	}
	fmt.Println(source.name, count, "rows")
	return nil
}

func candidates(open func(feed) (io.ReadCloser, error)) (map[string]byte, error) {
	// Keep just the active-domain index. Stream both corroborating lists,
	// avoiding a multi-million-entry in-memory malware table.
	scores := map[string]byte{}
	for index, source := range feeds {
		r, err := open(source)
		if err != nil {
			return nil, err
		}
		err = read(source, r, func(host string) {
			if index == 0 || scores[host] != 0 {
				scores[host] |= 1 << index
			}
		})
		r.Close()
		if err != nil {
			return nil, err
		}
	}
	return scores, nil
}

func selectHosts(scores map[string]byte, tokens []string) webpolicy.Data {
	type match struct {
		host  string
		all   bool
		order [32]byte
	}
	var candidates []match
	for host, bits := range scores {
		if bits&1 == 0 || bits&6 == 0 || !webpolicy.ValidHost(host) {
			continue
		}
		candidates = append(candidates, match{host, bits == 7, sha256.Sum256([]byte(host))})
	}
	// Strongest agreement first, then stable sampling without alphabetic
	// bias or needless churn in a browser's dynamic rules.
	sort.Slice(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		if a.all != b.all {
			return a.all
		}
		return string(a.order[:]) < string(b.order[:])
	})
	sort.Strings(tokens)
	d := webpolicy.Data{Version: "0000000000", Markers: tokens}
	overhead, _ := json.Marshal(d)
	size := len(overhead)
	for _, candidate := range candidates {
		if len(d.Hosts) == webpolicy.MaxHosts {
			break
		}
		cost := len(candidate.host) + 3
		if size+cost > webpolicy.MaxBytes {
			continue
		}
		d.Hosts = append(d.Hosts, candidate.host)
		size += cost
	}
	sort.Strings(d.Hosts)
	return d
}

func prepare(path string) error {
	scores, err := candidates(fetch)
	if err != nil {
		return err
	}
	d := selectHosts(scores, strings.Fields(markers))
	if !d.Valid() || len(d.Hosts) < 1000 {
		return errors.New("invalid browser policy or insufficient agreement")
	}
	// The MIT grant is already included with the project's filter sources.
	notice, err := os.ReadFile("../shared/NOTICE.txt")
	if err != nil {
		return err
	}
	const start = "Permission is hereby granted,"
	_, grant, ok := strings.Cut(string(notice), start)
	grant, _, end := strings.Cut(grant, "\n\n\n")
	if !ok || !end || !strings.Contains(grant, "THE SOFTWARE IS PROVIDED") {
		return errors.New("missing license")
	}
	data, err := json.Marshal(struct {
		Hosts, Markers []string
		Notice         string
	}{d.Hosts, d.Markers, attribution + start + grant + "\n"})
	if err != nil {
		return err
	}
	fmt.Println(len(d.Hosts), "corroborated public hosts,", len(d.Markers), "reader tokens")
	return os.WriteFile(path, data, 0600)
}
func main() {
	output := flag.String("output", "", "unsigned data path")
	flag.Parse()
	if err := prepare(*output); err != nil {
		fmt.Fprintln(os.Stderr, "Browser feed:", err)
		os.Exit(1)
	}
}
