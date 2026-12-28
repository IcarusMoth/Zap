package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const prefs = `Software\Zap\DNS`

func currentSID() (string, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", err
	}
	sid := user.User.Sid.String()
	if !sidPattern.MatchString(sid) {
		return "", errors.New("unsupported user account")
	}
	return sid, nil
}

func enabled() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, prefs, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	val, kind, err := k.GetIntegerValue("Enabled")
	return err == nil && kind == registry.DWORD && val == 1
}

func managerDigest() (string, error) {
	path, err := os.Executable()
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}

func approved() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, prefs, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	digest, kind, err := k.GetStringValue("ApprovedManagerSHA256")
	if err != nil || kind != registry.SZ {
		return false
	}
	current, err := managerDigest()
	return err == nil && current == digest
}

func setEnabled(on bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, prefs, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	var val uint32
	if on {
		digest, err := managerDigest()
		if err != nil {
			return err
		}
		if err = k.SetStringValue("ApprovedManagerSHA256", digest); err != nil {
			return err
		}
		val = 1
	}
	return k.SetDWordValue("Enabled", val)
}

func requestStop() error {
	h, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, utf(stopName))
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	return windows.SetEvent(h)
}

// Reuse the running manager's digest, not a second executable selected by
// the task caller. Neither the manager nor worker is run by Task Scheduler.
func enrollment(args []string) (string, error) {
	if len(args) != 2 || (args[0] != "register" && args[0] != "unregister") {
		return "", errors.New("invalid request")
	}
	digest, err := managerDigest()
	if err != nil {
		return "", err
	}
	return enrollmentCommand(args[1], workerSHA, digest, args[0] == "unregister")
}

func register(remove bool) error {
	sid, err := currentSID()
	if err != nil {
		return err
	}
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	operation := "register"
	if remove {
		operation = "unregister"
	}
	h, err := elevate(dir, operation+" "+sid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	wait, err := windows.WaitForSingleObject(h, windows.INFINITE)
	if err != nil {
		return err
	}
	var status uint32
	if wait != windows.WAIT_OBJECT_0 || windows.GetExitCodeProcess(h, &status) != nil || status != 0 {
		return errors.New("could not update Zap DNS automatic settings. Wait for any active DNS session to stop and check Task Scheduler")
	}
	return nil
}

// Only the authenticated user can run this fixed task. It receives no
// arguments, and independently checks the user's opt-in and process hashes.
func startTask(path, dir string) error {
	sid, err := currentSID()
	if err != nil {
		return err
	}
	script := `$ErrorActionPreference = 'Stop'
$env:PSModulePath = $PSHOME + '\Modules'
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$folder = $service.GetFolder('\')
$name = 'Zap DNS Automatic ` + sid + `'
$task = $folder.GetTask($name)
if ($task.State -ne 3) { exit 1 }
$null = $task.Run($null)
`
	_, err = queryCommand(path, dir, script)
	return err
}

// A session-zero SYSTEM guard cannot see the interactive session's Local
// namespace. Use PID-specific events with explicit user/SYSTEM rights.
func guardEvent(kind string) (windows.Handle, error) {
	sid, err := currentSID()
	if err != nil {
		return 0, err
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;GA;;;SY)(A;;GA;;;" + sid + ")")
	if err != nil {
		return 0, err
	}
	attr := windows.SecurityAttributes{SecurityDescriptor: sd}
	attr.Length = uint32(unsafe.Sizeof(attr))
	name := fmt.Sprintf(`Global\Zap.DNS.%d.%s.v1`, os.Getpid(), kind)
	manual := uint32(1)
	if kind == "Pulse" {
		manual = 0
	}
	h, err := windows.CreateEvent(&attr, manual, 0, utf(name))
	if err != nil {
		if h != 0 {
			windows.CloseHandle(h)
		}
		return 0, err
	}
	return h, nil
}

func zapProcess(id string) (windows.Handle, error) {
	pid, err := strconv.ParseUint(id, 10, 32)
	if err != nil || pid == 0 {
		return 0, errors.New("expected Zap process ID")
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return 0, err
	}
	buf := make([]uint16, 32768)
	size := uint32(len(buf))
	self, err := os.Executable()
	if err != nil || windows.QueryFullProcessImageName(h, 0, &buf[0], &size) != nil ||
		!strings.EqualFold(filepath.Join(filepath.Dir(self), "Zap.exe"), windows.UTF16ToString(buf[:size])) {
		windows.CloseHandle(h)
		return 0, errors.New("expected Zap.exe beside the DNS manager")
	}
	return h, nil
}

func automatic(args []string) error {
	if windows.GetCurrentProcessToken().IsElevated() {
		return errors.New("launch Zap as an ordinary user")
	}
	switch args[0] {
	case "disable", "remove":
		if len(args) != 1 {
			return errors.New("unexpected arguments")
		}
		if err := setEnabled(false); err != nil {
			return err
		}
		_ = requestStop()
		if args[0] == "remove" {
			for i := 0; i < 30; i++ {
				h, err := windows.OpenEvent(windows.SYNCHRONIZE, false, utf(stopName))
				if err != nil {
					break
				}
				windows.CloseHandle(h)
				time.Sleep(time.Second)
			}
			return register(true)
		}
		return nil
	}
	if len(args) != 2 {
		return errors.New("expected Zap PID")
	}
	if args[0] == "auto" && !enabled() {
		return nil
	}
	if args[0] == "auto" && !approved() {
		return errors.New("re-authorize the current Zap DNS build")
	}
	zap, err := zapProcess(args[1])
	if err != nil {
		return err
	}
	defer windows.CloseHandle(zap)
	if args[0] == "enable" {
		if err := register(false); err != nil {
			return err
		}
		if err := setEnabled(true); err != nil {
			return err
		}
	}
	delay := 3 * time.Second
	for enabled() && !signaled(zap) {
		err := run(true, nil, zap)
		if err == nil {
			return nil
		}
		// A prior guard may still own the session after a crash. Keep
		// waiting with bounded backoff, never start a second live worker.
		// Give DHCP and Task Scheduler time to come up after login. Sleep
		// between attempts and observe opt-out and Zap exit during backoff.
		for i := time.Duration(0); i < delay; i += time.Second {
			wait, e := windows.WaitForSingleObject(zap, 1000)
			if e != nil || wait != uint32(windows.WAIT_TIMEOUT) || !enabled() {
				return nil
			}
		}
		delay = min(2*delay, time.Minute)
	}
	return nil
}
