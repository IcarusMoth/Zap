package main

import (
	"encoding/json"
	"errors"
	"strings"
)

const nativeName = "com.zap.desktop"
const nativeOrigin = "chrome-extension://ifclpfiecmlbgiiedlnekcppeilhlnaj/"
const firefoxExtension = "companion@zap.desktop"

type nativeManifest struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Path        string   `json:"path"`
	Type        string   `json:"type"`
	Origins     []string `json:"allowed_origins,omitempty"`
	Extensions  []string `json:"allowed_extensions,omitempty"`
}

type nativeRegistration struct {
	registry, file string
	firefox        bool
}

var browserHosts = []nativeRegistration{
	{`Software\Google\Chrome\NativeMessagingHosts\` + nativeName, "zap-chromium.json", false},
	{`Software\Microsoft\Edge\NativeMessagingHosts\` + nativeName, "zap-chromium.json", false},
	{`Software\Mozilla\NativeMessagingHosts\` + nativeName, "com.zap.desktop.json", true},
}

// Restrict the native channel to the packaged extension IDs. Never write
// executable paths or extension IDs provided by a browser or a caller.
func manifestFor(worker string, firefox bool) ([]byte, error) {
	if len(worker) < 4 || worker[1:3] != `:\` || !strings.HasSuffix(worker, `\ZapDNS.exe`) ||
		!strings.ContainsRune("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", rune(worker[0])) ||
		strings.ContainsAny(worker[2:], ":\"\x00\n\r/") {
		return nil, errors.New("expected an absolute path to ZapDNS.exe")
	}
	m := nativeManifest{Name: nativeName, Description: "Zap shared host rules", Path: worker, Type: "stdio"}
	if firefox {
		m.Extensions = []string{firefoxExtension}
	} else {
		m.Origins = []string{nativeOrigin}
	}
	return json.Marshal(m)
}
