package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	stopName     = `Local\Zap.DNS.Stop.v1`
	readyName    = `Local\Zap.DNS.Ready.v1`
	restoredName = `Local\Zap.DNS.Restored.v1`
)

type executeInfo struct {
	size, mask                       uint32
	hwnd                             windows.Handle
	verb, file, arguments, directory *uint16
	show                             int32
	instance                         windows.Handle
	idList                           uintptr
	class                            *uint16
	classKey                         windows.Handle
	hotKey                           uint32
	icon, process                    windows.Handle
}

func utf(s string) *uint16 { return windows.StringToUTF16Ptr(s) }

// ShellExecuteEx is used only for the explicit UAC prompt with a short
// argument list. No task or service runs this executable unattended.
func elevate(dir, params string) (windows.Handle, error) {
	self, err := os.Executable()
	if err != nil {
		return 0, err
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED|windows.COINIT_DISABLE_OLE1DDE); err != nil && err != syscall.Errno(1) {
		return 0, err
	}
	defer windows.CoUninitialize()
	info := executeInfo{
		mask: 0x40 | 0x100, verb: utf("runas"), file: utf(self), directory: utf(dir),
		arguments: utf(params), show: windows.SW_HIDE,
	}
	info.size = uint32(unsafe.Sizeof(info))
	shell := windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW")
	ok, _, err := shell.Call(uintptr(unsafe.Pointer(&info)))
	runtime.KeepAlive(info)
	if ok == 0 {
		return 0, err
	}
	if info.process == 0 {
		return 0, errors.New("could not monitor DNS settings helper")
	}
	return info.process, nil
}

// This entry point never loads a worker or reads user-controlled scripts.
// CreateProcess accepts the embedded command without a shell command-line
// length limit. The guard independently verifies the adapter and listeners.
func settings(args []string) error {
	if !windows.GetCurrentProcessToken().IsElevated() {
		return errors.New("settings helper requires the manager's UAC approval")
	}
	var command string
	var err error
	if args[0] == "settings" {
		command, err = settingsCommand(args)
	} else {
		command, err = enrollment(args)
	}
	if err != nil {
		return err
	}
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	path := filepath.Join(dir, `WindowsPowerShell\v1.0\powershell.exe`)
	cmd := exec.Command(path, "-NoProfile", "-NonInteractive", "-Command", command)
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	return cmd.Run()
}

func event(name string) (windows.Handle, error) {
	h, err := windows.CreateEvent(nil, 1, 0, utf(name))
	if err != nil {
		if h != 0 {
			windows.CloseHandle(h)
		}
		return 0, fmt.Errorf("another session may be running: %w", err)
	}
	return h, nil
}

func signaled(h windows.Handle) bool {
	value, err := windows.WaitForSingleObject(h, 0)
	return err == nil && value == windows.WAIT_OBJECT_0
}

func trustedWorker() (*os.File, string, error) {
	self, err := os.Executable()
	if err != nil {
		return nil, "", err
	}
	path := filepath.Join(filepath.Dir(self), "ZapDNS.exe")
	file, err := windows.CreateFile(utf(path), windows.GENERIC_READ, windows.FILE_SHARE_READ, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, "", err
	}
	reader := os.NewFile(uintptr(file), path)
	if stat, err := reader.Stat(); err != nil || !stat.Mode().IsRegular() {
		reader.Close()
		return nil, "", errors.New("expected local ZapDNS.exe")
	}
	if err := verifyWorker(reader, workerSHA); err != nil {
		reader.Close()
		return nil, "", err
	}
	return reader, path, nil
}

func startResolver(n network) (*resolver, error) {
	file, path, err := trustedWorker()
	if err != nil {
		return nil, err
	}
	defer file.Close()
	local, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(local, "Zap", "DNS")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	args := append(n.workerArgs(53), "-state", filepath.Join(dir, "learned-hosts.txt"))
	cmd := exec.Command(path, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	cmd.Dir = dir
	return n.startWorker(cmd)
}

func queryCommand(path, dir, script string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "-NoProfile", "-NonInteractive", "-Command", script)
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	return cmd.Output()
}

func setup(path, dir string) (n network, err error) {
	raw, err := queryCommand(path, dir, inspectScript+"\nGet-ZapNetwork $false | ConvertTo-Json -Compress")
	if err != nil {
		var ex *exec.ExitError
		if errors.As(err, &ex) {
			first := strings.TrimSpace(strings.SplitN(string(ex.Stderr), "\n", 2)[0])
			if len(first) > 0 && len(first) < 180 {
				return n, errors.New(first)
			}
		}
		return n, errors.New("could not verify network and DNS settings")
	}
	if err := json.Unmarshal(raw, &n); err != nil {
		return n, errors.New("invalid network settings response")
	}
	return n, n.validate()
}

// An unexpectedly killed settings helper cannot execute its finally block.
// Keep forwarding while the already scheduled recovery action restores DNS.
func waitForRecovery(path, dir string, n network) {
	script := fmt.Sprintf(`$ErrorActionPreference = 'Stop'
$env:PSModulePath = $PSHOME + '\Modules'
$adapter = @(Get-NetAdapter -IncludeHidden | Where-Object { ([guid]$_.InterfaceGuid) -eq [guid]'%s' })
if ($adapter.Count -ne 1) { exit 1 }
$dns = Get-DnsClientServerAddress -InterfaceIndex $adapter[0].ifIndex -AddressFamily IPv4
if ('127.0.0.1' -in $dns.ServerAddresses) { exit 1 }
if ($%t) {
    $dns6 = Get-DnsClientServerAddress -InterfaceIndex $adapter[0].ifIndex -AddressFamily IPv6
    if ('::1' -in $dns6.ServerAddresses) { exit 1 }
}
'clear'`, n.ID, n.Servers6 != "")
	for attempt := 0; ; attempt++ {
		raw, err := queryCommand(path, dir, script)
		if err == nil && strings.TrimSpace(string(raw)) == "clear" {
			return
		}
		if attempt == 0 {
			fmt.Println("Waiting for Windows to restore DNS. Keep this window open.")
		}
		if attempt == 24 {
			fmt.Println("Could not confirm DNS restoration. Reconnect the original adapter or see DNS-README.md for recovery.")
		}
		time.Sleep(4 * time.Second)
	}
}

func run(start bool, lines <-chan string, zap windows.Handle) error {
	if windows.GetCurrentProcessToken().IsElevated() {
		return errors.New("start as an ordinary user so the DNS worker stays unprivileged")
	}
	stop, err := event(stopName)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(stop)
	ready, err := event(readyName)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(ready)
	restored, err := event(restoredName)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(restored)
	guardStop, guardReady, guardDone := stop, ready, restored
	var guardPulse, guardClosed windows.Handle
	if zap != 0 {
		if guardStop, err = guardEvent("Stop"); err != nil {
			return err
		}
		defer windows.CloseHandle(guardStop)
		if guardReady, err = guardEvent("Ready"); err != nil {
			return err
		}
		defer windows.CloseHandle(guardReady)
		if guardDone, err = guardEvent("Restored"); err != nil {
			return err
		}
		defer windows.CloseHandle(guardDone)
		if guardPulse, err = guardEvent("Pulse"); err != nil {
			return err
		}
		defer windows.CloseHandle(guardPulse)
		if guardClosed, err = guardEvent("Closed"); err != nil {
			return err
		}
		defer windows.CloseHandle(guardClosed)
	}
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	path := filepath.Join(dir, `WindowsPowerShell\v1.0\powershell.exe`)
	fmt.Println("Zap DNS forwards to your existing DNS servers. It temporarily uses 127.0.0.1 and, for dual-stack DNS, ::1.")
	fmt.Println("Windows will ask once to change DNS and schedule automatic recovery.")
	if !start {
		fmt.Print("Press Enter to enable, or close this window to cancel. ")
		line, ok := <-lines
		if !ok || strings.TrimSpace(line) != "" {
			return nil
		}
	}
	fmt.Println("Checking this connection...")
	n, err := setup(path, dir)
	if err != nil {
		return err
	}
	worker, err := startResolver(n)
	if err != nil {
		return err
	}
	defer worker.close()
	params, err := n.settingsArgs(os.Getpid(), worker.cmd.Process.Pid)
	if err != nil {
		return err
	}
	interrupts := make(chan os.Signal, 1)
	signal.Notify(interrupts, os.Interrupt)
	defer signal.Stop(interrupts)
	if signaled(stop) || (zap != 0 && (!enabled() || signaled(zap))) {
		return nil
	}
	var helper windows.Handle
	if zap != 0 {
		err = startTask(path, dir)
		if err != nil {
			_ = windows.SetEvent(guardStop)
			waitForRecovery(path, dir, n)
			return err
		}
		helper = guardClosed
	} else {
		helper, err = elevate(dir, params)
	}
	if err != nil {
		return err
	}
	if zap == 0 {
		defer windows.CloseHandle(helper)
	}
	fmt.Println("Press Enter or Ctrl+C to restore DNS and stop.")
	live, stopping := false, false
	started, nextProbe, lastPulse := time.Now(), time.Now(), time.Now()
	for {
		result, err := windows.WaitForSingleObject(helper, 250)
		if err != nil {
			windows.SetEvent(guardStop)
			break
		}
		if result == windows.WAIT_OBJECT_0 {
			break
		}
		if zap != 0 {
			if signaled(guardPulse) {
				lastPulse = time.Now()
			}
			if time.Since(lastPulse) > 55*time.Second {
				break
			}
		}
		if !live && !stopping && signaled(guardReady) {
			if zap != 0 {
				_ = windows.SetEvent(ready)
			}
			live = true
			fmt.Println("Zap DNS is active.")
		}
		if stopping {
			continue
		}
		request := signaled(stop) || (zap != 0 && (!enabled() || signaled(zap)))
		select {
		case <-lines:
			request = true
		case <-interrupts:
			request = true
		case <-worker.exited:
			request = true
		default:
		}
		if !live && time.Since(started) > 40*time.Second {
			request = true
		}
		if !request && time.Now().After(nextProbe) {
			request = !n.healthy(53)
			nextProbe = time.Now().Add(5 * time.Second)
		}
		if request {
			stopping = true
			_ = windows.ResetEvent(ready)
			fmt.Println("Restoring DNS...")
			_ = windows.SetEvent(guardStop)
		}
	}
	_ = windows.ResetEvent(ready)
	var status uint32
	failed := zap == 0 && (windows.GetExitCodeProcess(helper, &status) != nil || status != 0)
	if failed || !signaled(guardDone) || (zap != 0 && !signaled(stop) && enabled() && !signaled(zap)) {
		_ = windows.SetEvent(guardStop)
		if !signaled(guardDone) {
			waitForRecovery(path, dir, n)
		}
		return errors.New("DNS protection stopped or could not start. The adapter is no longer using Zap DNS")
	}
	fmt.Println("Zap DNS is off.")
	return nil
}

func main() {
	args := os.Args[1:]
	lines := make(chan string)
	var err error
	if len(args) == 1 && (args[0] == "bridge" || args[0] == "unbridge") {
		err = browserBridge(args[0] == "unbridge")
	} else if len(args) > 0 && (args[0] == "auto" || args[0] == "enable" || args[0] == "disable" || args[0] == "remove") {
		err = automatic(args)
		if err != nil && args[0] != "auto" {
			_, _ = windows.MessageBox(0, utf(err.Error()), utf("Zap DNS"), windows.MB_ICONWARNING)
		}
	} else if len(args) > 0 && (args[0] == "settings" || args[0] == "register" || args[0] == "unregister") {
		err = settings(args)
	} else if len(args) == 1 && strings.EqualFold(args[0], "stop") {
		err = requestStop()
		if err == nil {
			fmt.Println("Requested DNS restoration.")
		} else {
			err = errors.New("no DNS session found for this user")
		}
	} else if len(args) == 0 || (len(args) == 1 && strings.EqualFold(args[0], "start")) {
		go func() {
			defer close(lines)
			input := bufio.NewScanner(os.Stdin)
			for input.Scan() {
				lines <- input.Text()
			}
		}()
		err = run(len(args) > 0, lines, 0)
	} else {
		err = errors.New("usage: ZapDNSManager.exe [start|stop|enable PID|auto PID|disable|remove|bridge|unbridge]")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		if len(args) == 0 {
			fmt.Print("Press Enter to exit. ")
			<-lines
		}
		os.Exit(1)
	}
}
