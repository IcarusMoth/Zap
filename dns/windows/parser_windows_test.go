package main

import (
	"bytes"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// Syntax only. Never execute the settings command in a test.
func TestPowerShellParser(t *testing.T) {
	command, err := fixture().guard(111, 222)
	if err != nil {
		t.Fatal(err)
	}
	dualCommand, err := dualFixture().guard(111, 222)
	if err != nil {
		t.Fatal(err)
	}
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		t.Fatal(err)
	}
	sid := "S-1-5-21-1111111111-2222222222-3333333333-1001"
	worker, manager := strings.Repeat("a", 64), strings.Repeat("b", 64)
	task, err := automaticCommand(sid, worker, manager)
	if err != nil {
		t.Fatal(err)
	}
	setup, err := enrollmentCommand(sid, worker, manager, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{command, dualCommand, task, setup} {
		parser := exec.Command(filepath.Join(dir, `WindowsPowerShell\v1.0\powershell.exe`),
			"-NoProfile", "-NonInteractive", "-Command",
			`$t=$null;$e=$null;$null=[System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(),[ref]$t,[ref]$e);if($e){$e;exit 1}`)
		parser.Stdin = bytes.NewBufferString(source)
		if msg, err := parser.CombinedOutput(); err != nil {
			t.Fatalf("PowerShell parser: %v %s", err, msg)
		}
	}
}
