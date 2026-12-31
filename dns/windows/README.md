# Zap DNS for Windows 10 and 11 x64

## Start automatically

1. Keep `Zap.exe`, `ZapDNSManager.exe` and `ZapDNS.exe` together in a stable local folder on a fixed drive. Avoid drive mappings, cloud redirects, junctions and symlinks.
2. In Zap’s tray menu choose **Startup… → Enable both…**. Approve the Windows administrator prompt once. To keep sign-in launch off and start DNS only when you open Zap, choose **Enable live DNS with Zap…** instead.
3. Check **Startup…** for **Running**. While Zap is open, the manager retries quietly if the network is still connecting. A new DNS build requires **Reauthorize live DNS…** to approve the changed files.
4. **Quit Zap** restores DNS for this session. **Disable live DNS with Zap** stops automatic filtering and prevents future starts. Use **Disable launch at sign-in** separately to stop Zap opening at login. To delete the dormant settings task, run `.\ZapDNSManager.exe remove` and approve removal before deleting the folder.

The manager records its opt-in and approved build digest under `HKCU\Software\Zap\DNS`. One-time setup registers an on-demand task named **Zap DNS Automatic** followed by your Windows account SID. Its only action is an embedded settings command run by Windows PowerShell in its system directory. Administrators and SYSTEM can change the task. The enrolled account can read and run it. It has no startup trigger of its own. [Task Scheduler runs the action](https://learn.microsoft.com/en-us/windows/win32/taskschd/registeredtask-run) only when requested. The action verifies the account opt-in, current network, executable digests, process owners, parent relationship and local DNS listener before applying settings. The packet-handling worker always runs as the regular user. A disabled preference leaves the task inactive.

## Start a single session

1. Extract the ZIP to a local folder. Keep `ZapDNSManager.exe` and `ZapDNS.exe` together. The manager checks the worker against the exact SHA-256 digest embedded at build time.
2. Open `ZapDNSManager.exe` as a regular user. Press Enter to enable. Approve one administrator prompt for the settings mode of ZapDNSManager.exe. It uses Windows PowerShell to change DNS and schedule automatic restoration. Only the settings helper runs elevated.
3. Wait for “Zap DNS is active.” Keep this window open. Press Enter or Ctrl+C in the window to restore DNS and stop. A second terminal in the same session can run `.\ZapDNSManager.exe stop`. Wait for “Zap DNS is off” in the original window.

From a regular interactive terminal, `.\ZapDNSManager.exe start` skips the initial Enter prompt. Closing input requests shutdown. Use this standalone mode only when automatic DNS is off. The worker listens on 127.0.0.1 port 53 over UDP and TCP. With IPv6 DNS on the same adapter it also listens on ::1. Unblocked queries prefer the existing resolvers of the incoming address family and can fall back to the other family. This temporarily affects every account using that adapter. Apps with their own DNS, cached ads and ads served from a content host can bypass it. Broad rules can block legitimate services. Stop the DNS manager if that happens. Separate hosts-file rules and browser extensions retain their own switches.

The tray uses the separate, unprivileged `bridge` command at launch. It checks the packaged worker digest, writes browser manifests in `%LOCALAPPDATA%\Zap\DNS` and registers them for this user under each browser’s `NativeMessagingHosts\com.zap.desktop` registry key. `unbridge` removes the matching registrations and manifests. Both commands leave adapter settings and the automatic task alone.

The worker reads exact exceptions from `exceptions.txt` and eligible hostnames from `desktop-hosts.txt` and `shared-hosts.txt` in the same directory. Use the tray’s **Exceptions** panel to edit allowances. The browser bridge also saves site-specific filters in `browser-rules.json`. These local files can contain domains and selectors that identify websites.

The worker stores learned names under `%LOCALAPPDATA%\Zap\DNS\learned-hosts.txt`. Stop the manager before moving or deleting this file to clear learned names.

## Compatibility

The manager requires Windows PowerShell 5.1, working Windows DNS and networking cmdlets, Task Scheduler, one connected physical adapter with a single IPv4 default route and at least one IPv4 DNS server. The dual-stack build accepts up to eight DNS servers per family. It supports global and unique-local IPv6 addresses and link-local servers scoped to the active adapter. IPv6-only networks and split IPv6 default routes remain unsupported. It checks for domain membership, DNS policy, active tunnels, other interfaces, encrypted DNS settings and conflicting local listeners. It declines ambiguous configurations, including addresses with a registered DoH template on systems that report them. These checks cannot identify every custom network client. Leave the manager off on managed networks and stop it before switching networks or connecting a VPN. The manager checks for changes about every 15 seconds. It never disables an encryption setting or changes PowerShell execution policy.

## Recovery

Before applying loopback DNS, the helper registers a temporary **Zap DNS Recovery** task in the Task Scheduler Library. Only Administrators and SYSTEM are granted control. The action runs Windows' own PowerShell from its system directory. Its arguments contain the original adapter GUID, each family’s automatic or static selection and the original DNS addresses. The guard registers recovery before either family changes. It restores both independently if the second write fails. No program or script from the extracted folder is executed by the task.

A clean stop restores the saved static list in order or returns the adapter to automatic DNS, then removes the task before ending the worker. A replacement DNS configuration is left untouched. The helper also checks for a vanished manager or worker. If the helper dies, the recovery task checks once a minute and on startup. DNS can be briefly unavailable after a crash. Reconnect a missing adapter so recovery can find its GUID. A user-initiated stop is preferable to forcing processes closed.

During a session, the manager checks `health.zap.invalid` and `blocked.zap.invalid` over both UDP and TCP every five seconds on each active loopback address. Neither canary leaves the resolver. A missed check requests restoration. A manager crash triggers a tray restart attempt while automatic mode remains enabled and approved. A previous guard may still be restoring DNS, so retries wait with increasing delays of up to one minute.

If DNS is still unavailable after reconnecting and allowing two minutes for recovery, close the manager, open Task Scheduler as administrator, select **Zap DNS Recovery** and choose **Run**. If the task cannot run, inspect its action arguments for `$adapterID`, `$wasStatic` and `$original`. In the adapter's IPv4 properties, change DNS only if it still reads 127.0.0.1. Choose automatic DNS for `$wasStatic = $false`, otherwise restore the listed addresses in order using Advanced DNS settings. For dual-stack sessions, also check `$original6` and `$wasStatic6`. Only restore the IPv6 settings when Zap had active IPv6 resolvers and the current IPv6 list is still just ::1. Use automatic DNS if `$wasStatic6` was false. Otherwise restore those IPv6 addresses in order. Confirm connectivity before removing a leftover recovery task. Do not replace the addresses with an unrelated public DNS provider.

## Build and verification

On Windows run `pwsh -NoProfile -File .\dns\windows\test-network.ps1` from the project root for simulated adapter, listener, partial-write and recovery tests. The [Windows build instructions](../../windows/README.md#windows-dual-stack-development-build) cover the complete native build.

From the project root in Bash, build the worker first and the manager second. Rebuild the manager whenever the worker changes. After reviewing its digest, update the tray client’s pinned manager digest and rebuild Zap as described in the Windows README.

```sh
bash dns/build.sh
bash dns/windows/build.sh
cd dns
source env.sh
ZAP_DNS_BIN="$PWD/../.build/dns" go test -count=1 ./windows
GOOS=windows GOARCH=amd64 go vet ./windows
```

The portable tests cover configuration validation, fixed task and guard construction, SID and digest checks, executable pinning, x64 PE format and the native host manifest paths and extension IDs, plus synthetic healthy and blocked responses on an ephemeral loopback port. On Windows, `go test ./windows` also parses the embedded setup, automatic and single-session commands without executing them. No automated test changes adapter settings. Test sign-in, delayed network startup, rapid restarts, DHCP, static addresses, declined UAC, existing DNS listeners, stop, forced exits, changed builds, opt-out, task removal, network changes and reboot in a disposable Windows VM before relying on automatic recovery. Cross-compiling on macOS does not verify those Windows paths.

The settings helper uses [Windows DNS server address configuration](https://learn.microsoft.com/en-us/powershell/module/dnsclient/set-dnsclientserveraddress), [effective name resolution policy](https://learn.microsoft.com/en-us/powershell/module/dnsclient/get-dnsclientnrptpolicy), [DoH server configuration](https://learn.microsoft.com/en-us/powershell/module/dnsclient/get-dnsclientdohserveraddress) and [Task Scheduler registration](https://learn.microsoft.com/en-us/windows/win32/taskschd/taskfolder-registertaskdefinition).
