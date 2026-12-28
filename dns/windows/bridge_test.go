package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestBridgeManifests(t *testing.T) {
	path := `C:\Users\Nombre É\Apps & Utilities\Zap\ZapDNS.exe`
	if len(browserHosts) != 3 {
		t.Fatal("missing browser registration")
	}
	for i, browser := range []string{`Google\Chrome`, `Microsoft\Edge`, `Mozilla`} {
		host := browserHosts[i]
		if host.registry != `Software\`+browser+`\NativeMessagingHosts\com.zap.desktop` || host.firefox != (i == 2) {
			t.Fatal(host)
		}
		data, err := manifestFor(path, host.firefox)
		var m nativeManifest
		if err != nil || json.Unmarshal(data, &m) != nil || m.Path != path || m.Type != "stdio" || m.Name != "com.zap.desktop" ||
			strings.Contains(string(data), "*") {
			t.Fatalf("manifest %q %v", data, err)
		}
		if host.firefox {
			if host.file != "com.zap.desktop.json" || len(m.Extensions) != 1 || m.Extensions[0] != "companion@zap.desktop" || m.Origins != nil {
				t.Fatal(m)
			}
		} else if len(m.Origins) != 1 || m.Origins[0] != "chrome-extension://ifclpfiecmlbgiiedlnekcppeilhlnaj/" || m.Extensions != nil {
			t.Fatal(m)
		}
	}
	for _, bad := range []string{"", `ZapDNS.exe`, `C:\ZapDNSManager.exe`, `\\server\ZapDNS.exe`, path + " --args", path + "\x00"} {
		if _, err := manifestFor(bad, false); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
}
