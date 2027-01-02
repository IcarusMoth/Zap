package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"runtime"
	"strconv"

	"personal.zap/resolver/webpolicy"
)

// The browser receives only these three fields. A publisher cannot provide
// executable rules, selectors, match patterns, URLs, or alternate endpoints.
type webData = webpolicy.Data

const (
	webURL   = releases + "download/zap-filters/Zap-web.json"
	webLimit = 330_000
)

type webDocument struct {
	Schema                       int
	Repository, Channel, Version string
	Published                    int64
	Hosts, Markers               []string
	Notice                       string
}

func (u updater) verifyWeb(raw []byte) *webData {
	var envelope releaseEnvelope
	var doc webDocument
	pin, err := hex.DecodeString(u.keys.filters)
	if err != nil || len(pin) != ed25519.PublicKeySize || u.keys.app == u.keys.filters ||
		len(raw) > webLimit || json.Unmarshal(raw, &envelope) != nil || len(envelope.Payload) > 245000 ||
		!ed25519.Verify(pin, envelope.Payload, envelope.Signature) || json.Unmarshal(envelope.Payload, &doc) != nil ||
		doc.Schema != 1 || doc.Repository != repository || doc.Channel != "web" || doc.Published < 1700000000 ||
		doc.Published > u.now+3600 || doc.Published < u.now-10*86400 || doc.Version != strconv.FormatInt(doc.Published, 10) ||
		len(doc.Notice) < 100 || len(doc.Notice) > 4096 {
		return nil
	}
	// Reject unknown or duplicate fields even in correctly signed documents.
	canonical, err := json.Marshal(doc)
	if err != nil || !bytes.Equal(canonical, envelope.Payload) {
		return nil
	}
	data := webData{Version: doc.Version, Hosts: doc.Hosts, Markers: doc.Markers}
	if !data.Valid() {
		return nil
	}
	return &data
}

func (u updater) webPolicy() *webData {
	if !realDir(u.dir) {
		return nil
	}
	raw, err := bounded(filepath.Join(u.dir, "web.json"), webLimit)
	if err != nil {
		return nil
	}
	return u.verifyWeb(raw)
}

func (u updater) refreshWeb() error {
	if !realDir(u.dir) || u.fetch == nil {
		return badUpdate
	}
	var buf bytes.Buffer
	if err := u.fetch(webURL, webLimit, &buf); err != nil {
		return err
	}
	fresh := u.verifyWeb(buf.Bytes())
	if fresh == nil {
		return badUpdate
	}
	path := filepath.Join(u.dir, "web.json")
	old, _ := bounded(path, webLimit)
	if !bytes.Equal(old, buf.Bytes()) {
		if previous := u.verifyWeb(old); previous != nil {
			oldTime, _ := strconv.ParseInt(previous.Version, 10, 64)
			newTime, _ := strconv.ParseInt(fresh.Version, 10, 64)
			if oldTime >= newTime {
				return badUpdate
			}
		}
		if err := replaceLocal(path, buf.Bytes()); err != nil {
			return err
		}
	}
	// Safari has read-only access to this one sanitized projection. Other
	// browsers always use the verified envelope through native messaging.
	base := filepath.Dir(u.dir)
	if runtime.GOOS == "darwin" && filepath.IsAbs(u.dir) && filepath.Base(u.dir) == "Updates" &&
		filepath.Base(base) == "Zap" && realDir(base) {
		safe, err := json.Marshal(fresh)
		if err != nil {
			return err
		}
		export := filepath.Join(base, "browser-web.json")
		if data, err := bounded(export, webpolicy.MaxBytes); err != nil || !bytes.Equal(safe, data) {
			return replaceLocal(export, safe)
		}
	}
	return nil
}
