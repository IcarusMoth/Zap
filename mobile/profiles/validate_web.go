// Validate a signed browser payload after build.py checks its identity and age.
// Run from dns so the exact same webpolicy module is used by each publisher.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"

	"personal.zap/resolver/webpolicy"
)

func valid(raw []byte) bool {
	var doc struct {
		Schema                       int
		Repository, Channel, Version string
		Published                    int64
		Hosts, Markers               []string
		Notice                       string
	}
	if len(raw) > 245_000 || json.Unmarshal(raw, &doc) != nil ||
		len(doc.Notice) < 100 || len(doc.Notice) > 4096 {
		return false
	}
	// Reject duplicate, noncanonical and unexpected fields before trusting data.
	canonical, err := json.Marshal(doc)
	data := webpolicy.Data{Version: doc.Version, Hosts: doc.Hosts, Markers: doc.Markers}
	return err == nil && bytes.Equal(raw, canonical) && data.Valid()
}

func main() {
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 245_001))
	if err != nil || !valid(raw) {
		fmt.Fprintln(os.Stderr, "Invalid browser threat data")
		os.Exit(1)
	}
}
