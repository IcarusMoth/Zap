package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"debug/pe"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func fixture() network {
	return network{ID: "{0123abcd-1234-a12d-ffee-7fedcba01234}", Index: 7,
		Gateway: "192.168.8.1", Servers: "192.168.8.2,192.168.8.1", DHCP: "192.168.8.2,192.168.8.1"}
}

func dualFixture() network {
	n := fixture()
	n.Servers6 = "2001:db8::53,fd00::a,fe80::1%7"
	return n
}

func TestValidation(t *testing.T) {
	for _, bad := range []string{"", "localhost", "127.0.0.1", "127.0.0.2", "0.0.0.0", "::1", "169.254.10.20",
		"224.0.0.251", "255.255.255.255", "10.0.0.9:53", "10.0.0.1'; exit 0", "$(Get-Date)",
		"10.0.0.1, 10.0.0.2", "10.0.0.1,", strings.Repeat("10.0.0.1,", 8) + "10.0.0.1"} {
		n := fixture()
		n.Servers, n.Static = bad, true
		if _, err := n.guard(1, 2); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	n := fixture()
	n.DHCP = "10.0.0.2"
	if n.validate() == nil {
		t.Fatal("DHCP mismatch accepted")
	}
	n.Static = true
	if n.validate() != nil {
		t.Fatal("static configuration refused")
	}
	n.ID += "; nonsense"
	if _, err := n.guard(1, 2); err == nil {
		t.Fatal("malformed GUID accepted")
	}
	n = fixture()
	n.Gateway += "; nonsense"
	if _, err := n.guard(1, 2); err == nil {
		t.Fatal("malformed gateway accepted")
	}
}

func TestDualStackValidation(t *testing.T) {
	n := dualFixture()
	if err := n.validate(); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(n.workerArgs(53), " "); got != "-port 53 -control -upstream "+n.Servers+","+n.Servers6+" -dual-stack" {
		t.Fatalf("wrong dual-stack worker parameters: %s", got)
	}
	if got := strings.Join(fixture().workerArgs(53), " "); got != "-port 53 -control -upstream "+n.Servers {
		t.Fatalf("IPv4 launch changed: %s", got)
	}
	for _, bad := range []string{
		"127.0.0.1", "::", "::1", "::ffff:192.0.2.1", "::ffff:c000:201", "2001:db8::192.0.2.1",
		"fec0:0:0:ffff::1", "ff02::1%7", "fe80::53", "fe80::1%8", "fe80::1%07", "fe80::1%Wi-Fi",
		"2001:db8::53%7", "fd00::a%7", "[2001:db8::53]:53", "2001:db8::53,", "fd00::1, ::1",
		"fe80::1%7'; exit 0", "fe80::1%7\n", "fe80::1%$(Get-Date)", strings.Repeat("fd00::1,", 8) + "fd00::2",
	} {
		n.Servers6 = bad
		if _, err := n.settingsArgs(111, 222); err == nil {
			t.Fatalf("accepted invalid IPv6 servers %q", bad)
		}
	}
	n.Static6, n.Servers6 = true, ""
	if n.validate() == nil {
		t.Fatal("accepted static IPv6 with no servers to restore")
	}
}

func TestDualStackSettings(t *testing.T) {
	n := dualFixture()
	for _, static4 := range []bool{true, false} {
		for _, static6 := range []bool{true, false} {
			n.Static, n.Static6 = static4, static6
			raw, err := n.settingsArgs(111, 222)
			if err != nil {
				t.Fatal(err)
			}
			args := strings.Fields(raw)
			code, err := settingsCommand(args)
			want, _ := n.guard(111, 222)
			if err != nil || code != want {
				t.Fatalf("dual-stack settings mismatch: %v", err)
			}
			config := fmt.Sprintf("$original6 = '%s'; $wasStatic6 = $%t;", n.Servers6, static6)
			if !strings.Contains(code, config) || !strings.Contains(code, strings.ReplaceAll(config, "'", "''")) {
				t.Fatal("missing IPv6 state in guard or crash recovery")
			}
			for i := range args {
				tampered := strings.Fields(raw)
				tampered[i] += ";exit"
				if _, err := settingsCommand(tampered); err == nil {
					t.Fatalf("accepted malformed dual-stack argument %d", i)
				}
			}
		}
	}
}

func TestLongestSettingsCommand(t *testing.T) {
	n := fixture()
	n.Index, n.Static, n.Static6 = 4294967295, true, true
	var v4, v6 []string
	for i := 0; i < 8; i++ {
		v4 = append(v4, fmt.Sprintf("192.168.100.%d", 200+i))
		v6 = append(v6, fmt.Sprintf("fe80:1234:abcd:ffff:abcd:ffff:aaaa:aaa%d%%4294967295", i))
	}
	n.Servers, n.Servers6 = strings.Join(v4, ","), strings.Join(v6, ",")
	args, err := n.settingsArgs(111, 222)
	if err != nil || len(args) > 1024 {
		t.Fatalf("maximal settings arguments: %d bytes, %v", len(args), err)
	}
	if _, err := settingsCommand(strings.Fields(args)); err != nil {
		t.Fatal(err)
	}
}

func TestSafetyOrder(t *testing.T) {
	for _, isStatic := range []bool{false, true} {
		n := fixture()
		n.Static = isStatic
		code, err := n.guard(111, 222)
		if err != nil {
			t.Fatal(err)
		}
		for _, forbidden := range []string{"-executionpolicy", "invoke-expression", "-encodedcommand", "-bypass", "-file ", "zapdns.exe", "-force"} {
			if strings.Contains(strings.ToLower(code), forbidden) {
				t.Fatalf("unexpected %s", forbidden)
			}
		}
		for _, required := range []string{"-ResetServerAddresses", "Get-DnsClientNrptPolicy", "Get-DnsClientDohServerAddress",
			"RegisterTaskDefinition($taskName, $definition, 2, 'SYSTEM'", "D:P(A;;GA;;;SY)(A;;GA;;;BA)",
			"$definition.Triggers.Create(8)", "$saved -eq '127.0.0.1'", "$restore.ToString()",
			"Restore-ZapFamily IPv6 Tcpip6 '::1' $original6 $wasStatic6", "$now.Servers6 -ne $expect6",
			fmt.Sprintf("$wasStatic = $%t;", isStatic), "Unregister-ScheduledTask", "$owner.HasExited",
			"$worker.HasExited", "$workerID = 222", "$ownerID = 111", "$guard.StartTime.ToFileTimeUtc()"} {
			if !strings.Contains(code, required) {
				t.Fatalf("missing safeguard %q", required)
			}
		}
		for _, step := range []string{"Test-ZapNetwork $false", "Test-ZapListeners", "Register-ZapRecovery", "$armed = $true",
			"Set-DnsClientServerAddress -ServerAddresses '127.0.0.1'", "Set-DnsClientServerAddress -ServerAddresses '::1'",
			"Test-ZapNetwork $true", "Test-ZapListeners", "$ready.Set()", "finally", "& $restore"} {
			i := strings.Index(code, step)
			if i < 0 {
				t.Fatalf("missing or out of order: %q", step)
			}
			code = code[i+len(step):]
		}
	}
}

func TestPinnedWorker(t *testing.T) {
	sample := []byte("fixture-worker")
	sum := sha256.Sum256(sample)
	want := hex.EncodeToString(sum[:])
	if verifyWorker(bytes.NewReader(sample), want) != nil {
		t.Fatal("valid hash rejected")
	}
	if verifyWorker(bytes.NewReader(sample), "") == nil || verifyWorker(bytes.NewReader(sample[1:]), want) == nil {
		t.Fatal("unpinned or modified worker accepted")
	}
}

func TestPackagedPair(t *testing.T) {
	dir := os.Getenv("ZAP_DNS_BIN")
	if dir == "" {
		t.Skip("set ZAP_DNS_BIN to test built pair")
	}
	path := filepath.Join(dir, "ZapDNS.exe")
	worker, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(worker)
	manager, err := os.ReadFile(filepath.Join(dir, "ZapDNSManager.exe"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(manager, []byte(hex.EncodeToString(sum[:]))) {
		t.Fatal("wrong worker hash embedded in manager")
	}
	for _, image := range [][]byte{worker, manager} {
		file, err := pe.NewFile(bytes.NewReader(image))
		if err != nil {
			t.Fatal(err)
		}
		if file.Machine != pe.IMAGE_FILE_MACHINE_AMD64 {
			t.Fatal("wrong PE architecture")
		}
		_ = file.Close()
	}
}

// Use only the synthetic health name on an ephemeral loopback port.
// No real upstream DNS queries, adapter changes, tasks or administrator access.
func TestLoopbackWorker(t *testing.T) {
	dir := os.Getenv("ZAP_DNS_BIN")
	if dir == "" {
		t.Skip("set ZAP_DNS_BIN to test local worker")
	}
	t.Run("IPv4", func(t *testing.T) { testLoopbackWorker(t, dir, fixture()) })
	t.Run("DualStack", func(t *testing.T) { testLoopbackWorker(t, dir, dualFixture()) })
}

func testLoopbackWorker(t *testing.T, dir string, n network) {
	t.Helper()
	name := "ZapDNS"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(dir, name), n.workerArgs(0)...)
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = input.Close()
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	line, err := bufio.NewReader(output).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	var port int
	if _, err := fmt.Sscanf(line, "READY %d", &port); err != nil || port < 1 || port > 65535 {
		t.Fatalf("startup %q", line)
	}
	if !n.healthy(port) {
		t.Fatal("loopback UDP/TCP health failed")
	}
	if _, err := io.WriteString(input, "STOP\n"); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
}

func TestShortElevationArguments(t *testing.T) {
	n := fixture()
	for _, v := range []bool{true, false} {
		n.Static = v
		raw, err := n.settingsArgs(100, 101)
		if err != nil || len(raw) > 512 || strings.ContainsAny(raw, "\"'\n\t;\\") {
			t.Fatalf("unexpected elevation args %q: %v", raw, err)
		}
		want, _ := n.guard(100, 101)
		script, err := settingsCommand(strings.Fields(raw))
		if err != nil || script != want {
			t.Fatal("elevated settings do not match request")
		}
		for i := 0; i < 8; i++ {
			args := strings.Fields(raw)
			args[i] += ";exit"
			if _, err := settingsCommand(args); err == nil {
				t.Fatalf("accepted malformed parameter %d", i)
			}
		}
		if _, err := settingsCommand(strings.Fields(raw + " extra")); err == nil {
			t.Fatal("accepted extra args")
		}
	}
}

func TestAutomaticEnrollment(t *testing.T) {
	sid := "S-1-5-21-1111111111-2222222222-3333333333-1001"
	worker, manager := strings.Repeat("a", 64), strings.Repeat("b", 64)
	action, err := automaticCommand(sid, worker, manager)
	if err != nil {
		t.Fatal(err)
	}
	script, err := enrollmentCommand(sid, worker, manager, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range []string{sid, worker, manager, "GetOwnerSid", "Get-FileHash", "ParentProcessId",
		"Automatic mode is off", "Get-ZapNetwork $false", "$pulse.Set()", "$closed.Set()", "$stop.WaitOne(0)", "Test-ZapListeners",
		"$prior.Servers6", "$prior.Static6", " -dual-stack", "$workerInfo.CommandLine"} {
		if !strings.Contains(action, item) {
			t.Fatalf("missing automatic validation %q", item)
		}
	}
	for _, item := range []string{"$definition.Settings.AllowDemandStart = $true", "(A;;GRGX;;;", "(A;;GA;;;BA)", "(A;;GA;;;SY)",
		"RegisterTaskDefinition($name, $definition, 2, 'SYSTEM'", "$action.Path = $PSHOME", "$actual.Arguments.Replace"} {
		if !strings.Contains(script, item) {
			t.Fatalf("missing task safeguard %q", item)
		}
	}
	for _, item := range []string{"-encodedcommand", "-executionpolicy", "invoke-expression", "$(arg", "-file ", "start-process"} {
		if strings.Contains(strings.ToLower(script), item) {
			t.Fatalf("unexpected %s", item)
		}
	}
	remove, err := enrollmentCommand(sid, worker, manager, true)
	if err != nil || !strings.Contains(remove, "$removeOnly = $true; $body = '';") || strings.Contains(remove, "Get-NetUDPEndpoint") {
		t.Fatal("removal did not suppress the network command")
	}
	for _, bad := range []string{"S-1-5-18", "S-1-5-32-544", sid + ";exit", "", sid + "\n"} {
		if _, err := automaticCommand(bad, worker, manager); err == nil {
			t.Fatalf("bad SID accepted: %q", bad)
		}
	}
	if _, err := automaticCommand(sid, worker+"0", manager); err == nil {
		t.Fatal("invalid worker digest accepted")
	}
	if _, err := automaticCommand(sid, worker, ""); err == nil {
		t.Fatal("empty manager digest accepted")
	}
}
