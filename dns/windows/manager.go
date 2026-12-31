// Zap DNS manager. The interactive process owns the non-admin DNS worker.
package main

import (
	"bufio"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/miekg/dns"
)

//go:embed inspect.ps1
var inspectScript string

//go:embed guard.ps1
var guardScript string

// The release build pins the exact sibling executable. No fallback to PATH.
var workerSHA string
var guid = regexp.MustCompile(`^\{[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\}$`)

type network struct {
	ID                     string
	Index                  uint32
	Static, Static6        bool
	Servers, Gateway, DHCP string
	Servers6               string
}

func allowedIPv4(value string) bool {
	a, err := netip.ParseAddr(value)
	return err == nil && a.Is4() && a.IsGlobalUnicast() && a.As4()[0] != 0 && a.As4()[0] < 224
}

// Keep the inspected spelling for the settings guard. ParseAddr permits
// arbitrary zone strings, so only permit our own decimal adapter index.
func allowedIPv6(value string, index uint32) bool {
	a, err := netip.ParseAddr(value)
	if err != nil || !a.Is6() || a.Is4In6() || strings.Contains(value, ".") {
		return false
	}
	if a.IsLinkLocalUnicast() {
		return index != 0 && a.Zone() == strconv.FormatUint(uint64(index), 10)
	}
	first := a.As16()[0]
	return a.Zone() == "" && (first&0xe0 == 0x20 || first&0xfe == 0xfc)
}

func (n network) validate() error {
	if n.Index == 0 || !guid.MatchString(n.ID) || !allowedIPv4(n.Gateway) {
		return errors.New("unsupported adapter or gateway")
	}
	if !n.Static && n.DHCP != n.Servers {
		return errors.New("cannot confirm DHCP resolver settings")
	}
	servers := strings.Split(n.Servers, ",")
	if len(servers) > 8 {
		return errors.New("too many DNS servers")
	}
	for _, server := range servers {
		if !allowedIPv4(server) {
			return errors.New("requires existing unicast IPv4 DNS servers")
		}
	}
	if n.Servers6 == "" && !n.Static6 {
		return nil
	}
	servers6 := strings.Split(n.Servers6, ",")
	if len(servers6) > 8 {
		return errors.New("too many IPv6 DNS servers")
	}
	for _, server := range servers6 {
		if !allowedIPv6(server, n.Index) {
			return errors.New("requires unicast IPv6 DNS servers on the selected adapter")
		}
	}
	return nil
}

func (n network) workerArgs(port int) []string {
	upstream := n.Servers
	if n.Servers6 != "" {
		upstream += "," + n.Servers6
	}
	args := []string{"-port", strconv.Itoa(port), "-control", "-upstream", upstream}
	if n.Servers6 != "" {
		args = append(args, "-dual-stack")
	}
	return args
}

// The one interactive elevation carries only fixed-format configuration data.
// The elevated settings mode reconstructs its own trusted command and compares
// the proposed network with a fresh read before making any changes.
func (n network) settingsArgs(owner, worker int) (string, error) {
	if _, err := n.guard(owner, worker); err != nil {
		return "", err
	}
	args := fmt.Sprintf("settings %s %d %s %t %s %d %d",
		n.ID, n.Index, n.Gateway, n.Static, n.Servers, owner, worker)
	if n.Servers6 != "" {
		args += fmt.Sprintf(" %t %s", n.Static6, n.Servers6)
	}
	return args, nil
}

func settingsCommand(args []string) (string, error) {
	if (len(args) != 8 && len(args) != 10) || args[0] != "settings" {
		return "", errors.New("invalid settings operation")
	}
	idx, e1 := strconv.ParseUint(args[2], 10, 32)
	static, e2 := strconv.ParseBool(args[4])
	owner, e3 := strconv.ParseUint(args[6], 10, 32)
	worker, e4 := strconv.ParseUint(args[7], 10, 32)
	if e1 != nil || e2 != nil || e3 != nil || e4 != nil {
		return "", errors.New("invalid settings parameters")
	}
	n := network{ID: args[1], Index: uint32(idx), Gateway: args[3], Static: static, Servers: args[5], DHCP: args[5]}
	if len(args) == 10 {
		static6, err := strconv.ParseBool(args[8])
		if err != nil || args[9] == "" {
			return "", errors.New("invalid IPv6 settings parameters")
		}
		n.Static6, n.Servers6 = static6, args[9]
	}
	return n.guard(int(owner), int(worker))
}

// Only validated numeric values and a GUID cross the elevation boundary.
// No user-provided paths, command lines, URLs, usernames or adapter names.
func (n network) guard(owner, worker int) (string, error) {
	if err := n.validate(); err != nil {
		return "", err
	}
	if owner <= 0 || worker <= 0 {
		return "", errors.New("missing process")
	}
	config := fmt.Sprintf("$adapterID = '%s'; $original = '%s'; $wasStatic = $%t; ", n.ID, n.Servers, n.Static)
	config += fmt.Sprintf("$original6 = '%s'; $wasStatic6 = $%t; ", n.Servers6, n.Static6)
	code := inspectScript + "\n" + config +
		fmt.Sprintf("$savedConfig = '%s'; $ownerID = %d; $workerID = %d; $adapterIndex = %d; $gateway = '%s';\n",
			strings.ReplaceAll(config, "'", "''"), owner, worker, n.Index, n.Gateway) + guardScript
	if len(code) > 28000 || strings.ContainsAny(code, "\x00\"") {
		return "", errors.New("invalid settings command")
	}
	return code, nil
}

func verifyWorker(r io.Reader, want string) error {
	sum := sha256.New()
	count, err := io.Copy(sum, io.LimitReader(r, 32<<20+1))
	if err != nil || count == 0 || count > 32<<20 || hex.EncodeToString(sum.Sum(nil)) != want {
		return errors.New("ZapDNS.exe does not match this manager build")
	}
	return nil
}

// Probe a normal reply and a synthetic sinkhole without trusting any
// real advertising hostname that can be intentionally excepted.
func health(endpoint string) bool {
	for _, protocol := range []string{"udp", "tcp"} {
		for _, probe := range []struct{ name, ip string }{{"health.zap.invalid.", "127.0.0.42"}, {"blocked.zap.invalid.", "0.0.0.0"}} {
			msg := new(dns.Msg)
			msg.SetQuestion(probe.name, dns.TypeA)
			client := dns.Client{Net: protocol, Timeout: time.Second}
			answer, _, err := client.Exchange(msg, endpoint)
			if err != nil || answer == nil || answer.Rcode != dns.RcodeSuccess || !answer.Response || len(answer.Answer) != 1 ||
				len(answer.Question) != 1 || answer.Question[0] != msg.Question[0] {
				return false
			}
			a, ok := answer.Answer[0].(*dns.A)
			if !ok || a.A.String() != probe.ip || a.Hdr.Class != dns.ClassINET || !strings.EqualFold(a.Hdr.Name, probe.name) {
				return false
			}
		}
	}
	return true
}

func (n network) healthy(port int) bool {
	return health(fmt.Sprintf("127.0.0.1:%d", port)) &&
		(n.Servers6 == "" || health(fmt.Sprintf("[::1]:%d", port)))
}

type resolver struct {
	cmd    *exec.Cmd
	input  io.WriteCloser
	exited chan struct{}
}

func (n network) startWorker(cmd *exec.Cmd) (*resolver, error) {
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		input.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	r := &resolver{cmd, input, make(chan struct{})}
	ready := make(chan bool, 1)
	go func() {
		rd := bufio.NewReader(output)
		line, err := rd.ReadString('\n')
		ready <- err == nil && strings.TrimSpace(line) == "READY 53"
		_, _ = io.Copy(io.Discard, rd)
		_ = cmd.Wait()
		close(r.exited)
	}()
	select {
	case ok := <-ready:
		if ok && n.healthy(53) {
			return r, nil
		}
	case <-time.After(10 * time.Second):
	}
	r.close()
	return nil, errors.New("local DNS failed its UDP/TCP health test or port 53 is in use")
}

func (r *resolver) close() {
	_, _ = io.WriteString(r.input, "STOP\n")
	_ = r.input.Close()
	select {
	case <-r.exited:
	case <-time.After(5 * time.Second):
		_ = r.cmd.Process.Kill()
	}
}
