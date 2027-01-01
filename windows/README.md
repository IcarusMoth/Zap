# Zap 0.7.7 for Windows

Run **Zap.exe** from the extracted Windows ZIP as a regular user on Windows 10 or 11 x64. It is a portable, unsigned development build. The lightning icon appears in the notification area, sometimes under the hidden icons arrow. Zap does not install a driver, add a certificate, change startup settings or block any hosts on first launch.

Right-click the tray icon and choose **Open Zap**. **Automatic protection** shows the status of the bundled host rules. **Window covers** and **Blocked hosts** count saved covers and individual host rules. The circular **Arm Zap** button or a single left click on the tray icon starts the picker.

Zap uses black panels, white actions and silver details in both Windows light and dark modes. Use Tab and Shift+Tab to move between controls, arrow keys to change a color, Space to activate the focused control, or Escape to cancel. Confirmation panels start with Cancel focused. Drag a panel by its background. Windows controls the tray menu, elevation prompts and system window frames.

## Updates

Right-click the tray icon and open **Updates**. **Automatic updates** is on by default. Zap checks the GitHub releases at launch and every 12 hours while running. Recent successful checks are reused. Turn the setting off to stop future background checks or choose **Check for updates…** for a manual check. The menu shows the last successful check and the downloaded Live DNS filter date.

Zap checks the app and filter signatures separately. Live DNS uses verified filter updates. Saved exceptions and learned rules stay in place. Changes to the Windows hosts file still require your approval. A failed download leaves the last verified data available.

The installed version prepares verified upgrades in the background, exits to let Live DNS restore the previous settings, then restarts. Authorize the updated DNS helper when prompted if you previously used automatic Live DNS. After an unsuccessful installation, use **Updates → Install update…** to retry. Automatic installation runs at most once per version. A portable copy offers the regular installer and leaves the portable folder intact. Reload updated add-ons in Chromium browsers and approve the Firefox Developer Edition package if needed.

## Article popups

The Zap add-ons for Chrome, Edge and Firefox Developer Edition automatically hide recognized subscription prompts over articles that have already loaded. Allow website access and reload the page after updating the add-on. Zap cannot retrieve text the publisher has withheld.

## YouTube skips

Use **Skip YouTube sponsors** for paid sponsorships and **Skip creator promotions** for a creator’s own products or services. Both switches appear in the tray menu and in **Open Zap**. Each starts off and applies to connected browser profiles for this Windows account. Use the matching Zap extension in each browser, allow website access and approve any additional permission it requests. Reload YouTube tabs after upgrading the extension.

When either switch is on, the extension checks community timestamps with [SponsorBlock](https://sponsor.ajay.app/). SponsorBlock receives your IP address and the first four characters of a video ID hash. Unmarked segments may play through. The desktop preference in `%LOCALAPPDATA%\Zap\DNS\sponsor-mode.txt` stores only the two settings. Turn both off to stop lookups after browser sync.

## Startup and live DNS

1. Keep **Zap.exe**, **ZapDNSManager.exe** and **ZapDNS.exe** together in a stable folder on a fixed local drive. Use one physical adapter on a personal network with IPv4 DNS. Live DNS also supports IPv6 resolvers on that adapter. Avoid managed networks, VPNs and custom DNS configurations.
2. Right-click the lightning icon and choose **Startup… → Enable both…**. Approve the Windows prompt once to authorize the DNS settings task. Cancelling this first approval leaves sign-in disabled. Separate controls allow either feature alone.
3. Open **Startup…** again to check status. **Launch at sign-in** starts Zap for your Windows account. **Live DNS with Zap** starts the resolver when you open Zap manually or at sign-in. **Running** confirms the DNS session. **Connecting** can mean the network is unavailable or incompatible. Windows may delay sign-in apps. Check Windows Startup Apps if Zap does not start.
4. **Quit Zap** ends this DNS session and requests restoration of the previous settings. **Disable live DNS with Zap** also stops automatic DNS on future launches. **Disable launch at sign-in** removes only the matching Zap startup entry. Turn off both before moving the folder. Run `.\ZapDNSManager.exe remove` in the extracted folder and approve Windows elevation to remove the dormant DNS settings task before uninstalling.

The [Windows Run entry](https://learn.microsoft.com/en-us/windows/win32/setupapi/run-and-runonce-registry-keys) is named **Zap Desktop** under `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run`. Zap leaves conflicting registrations intact. Use a shorter path if sign-in is unavailable. The command, including quotes and arguments, must fit within 260 characters. The DNS preference is stored under `HKEY_CURRENT_USER\Software\Zap\DNS`. After installing a new DNS build, use **Reauthorize live DNS…** to approve its updated files.

Live DNS filters system DNS for all users on the adapter while active. It can recognize new subdomains of ad networks and aliases pointing to blocked hosts. Applications with independent DNS can bypass it. Stopping it leaves persistent hosts rules in place. For a single session, run **ZapDNSManager.exe** separately, follow its prompts and press Enter to stop.

## Shared learning and recovery

Launch Zap from its permanent folder after extracting all three applications. Zap uses the verified DNS manager once at launch to register a [Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging) and [Firefox](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_manifests) native messaging host for your Windows account. Install the matching Zap extension in each browser. **Startup → Browser bridge** reports registration status. Use **Repair browser registration** after replacing or moving files. The registration check cannot verify that your browser has enabled the extension.

Each browser exchanges eligible rules with the other installed Zap extensions through local files in `%LOCALAPPDATA%\Zap\DNS`. Browser rules stay scoped to their sites. Only qualifying exact ad domains are candidates for Live DNS. The desktop also publishes learned and manual host rules. Removing a rule from one source leaves independent matches in other layers in effect. The tray app and browser host use the same Windows account. A different computer has separate rules.

Live DNS checks a normal synthetic answer and a blocked one via UDP and TCP. An unhealthy session requests restoration before trying again. While automatic DNS remains enabled and approved, the tray app also checks every 15 seconds for a crashed manager. It skips deliberate session stops, disabled or unapproved builds. Automatic recovery never asks for elevation.

## Exceptions

Open **Exceptions…** from the tray. Choose a learned domain or enter one exact hostname. You can allow it for 15 minutes, one hour or until removed. Temporary allowances are available when there is no Windows hosts entry. A host already mapped by Zap needs a permanent exception and Windows approval to release that mapping. Permanent exceptions for hosts from a packaged list also reserve them against later profile changes. An external mapping is preserved. A temporary exception that conflicts with a new list must expire or be removed before applying that list.

Selecting an exception removes it after confirmation. Zap restores the earlier individual rule or honors the current automatic list. Windows file changes affect all accounts and stay in effect when Zap quits. Live DNS checks for updates within 12 seconds. Connected extensions pick up changes on their next sync. Restart an app or reload an affected page to avoid cached results. An exact-domain exception leaves subdomains, page layout rules, window covers and unrelated extensions alone.

Before uninstalling, remove unwanted permanent exceptions while Zap is still available. Disable automatic protection and remove any individual mappings you no longer want. Quit Zap and run `.\ZapDNSManager.exe unbridge` as your normal user to remove the matching native host registrations. Launching Zap again restores registration.

## Automatic protection

1. Right-click the tray icon and choose **Automatic protection**. The default **Maximum** list includes 62,749 exact hosts. Select **Review hosts** to inspect the proposed list. Zap skips names with an existing learned, manual or external mapping.
2. Choose **Enable protection…** or, if the earlier list is active, **Switch to maximum…**. Approve Windows elevation and confirm the batch. Zap writes IPv4 and IPv6 mappings in one marked section of the Windows hosts file. The rules apply to all users, including when Zap is closed. They can affect other software using the same servers.
3. Fully quit and reopen the target application, such as CurseForge. Check that its normal tasks still work. Windows can block connections to recognized hosts before ad content loads. Cached ads, independent DNS, existing connections, embedded promotions and ads from the app’s main service can still appear. Empty ad slots may remain.
4. If apps break or name resolution becomes slow, select **Choose list…** and preview **Expanded** (13,332 hosts) or **Standard** (1,032 hosts). Confirm the switch to replace just the automatic section in a single update. **Review active hosts** shows the currently installed rules when they differ from the preview.
5. To undo, choose **Automatic protection → Disable protection…** and confirm. Only the intact automatic section is removed. Changes to that section outside Zap can prevent automatic removal. Disable protection before uninstalling.

The three lists, ad network suffixes and the license notice are embedded in the executable. **Sources and licenses** shows attribution for EasyList, AdAway and AdGuard. This layer requires no network requests to download lists, browser extension, traffic logging, screen access or always-running resolver.

## Select a desktop item

1. Click the tray icon or right-click it and choose **Arm Zap**. An aiming reticle appears during selection and drawing. Right-click the item within 15 seconds. Escape or a left click cancels initial selection.
2. If the selected link or image exposes a recognized ad host, Windows may prompt for administrator approval immediately. Approving it saves the host block for all apps and users. Canceling the subsequent cover preview leaves that approved block in place.
3. Review the application, accessible control type, identifier and dimensions, when available. A recognized provider name is a clue only. If the app exposes only a canvas or a large group, choose **Draw cover**.
4. Choose **Cover element** to preview an identified control or **Draw cover** to drag a rectangle inside the app. Choose Ink, Slate or Light and review the placement. **Redraw area** changes it. **Save cover** commits it. Cancel leaves it unsaved.
5. Right-click the tray icon and choose **Saved covers** to remove a rule or **Pause covers** to hide all of them. Pausing covers leaves independently approved host rules in place.

The one-time **Dismiss ad** option requires an accessible, enabled button named exactly Close ad, Dismiss ad, Close advertisement or Dismiss advertisement. The confirmation invokes that control once. Zap never replays a click after a restart.

## Learned hosts

An explicit Zap can add an exact hostname to a separate managed section of the Windows hosts file. The clicked image or link must expose an HTTP or HTTPS URL through UI Automation. Zap checks the hostname against the embedded ad list, advertising network domains and specific delivery labels such as `adserver` and `video-ads`. A label can also match a legitimate service. Zap excludes common shared destinations and account, update and consent labels. It keeps no URL path, query, identifier or app name for a learned rule. The helper checks the host again and accepts only the current selection from the running picker.

The picker recognizes numbered delivery hosts and common edge or regional variants when the clicked link provides matching evidence. After a host edit, Zap verifies the saved record and checks both IPv4 and IPv6 answers in the local Windows DNS client without issuing a network lookup. A saved rule with no matching answer yet is reported as unverified.

The selected link might point to an ad network without revealing the source of the visible creative. A provider hint alone never saves a rule. No additional mapping is added for a host already present in the file. Unknown items still offer an element or area cover.

**Learned hosts** in the tray menu lists these individual blocks. Select **Remove** to undo one. Learned rules persist independently of the automatic list, the DNS manager and covers. Disable automatic protection and remove unwanted learned and manual rules before uninstalling.

## How covers behave

A cover hides and blocks clicks in its rectangle. Downloads, playback and audio can continue. A cover may hide other content if the person changes views inside the same app. Zap does not read screen images, track scrolling or analyze other controls to follow the item. The optional **Follow resizing** setting keeps a constant pixel distance from the nearest corner. By default, returning to the original client size restores the cover.

Rules are under `HKEY_CURRENT_USER\Software\Zap`. Each records executable path, executable modification time, window class, client size, scale, area, color and resize preference. There is no screenshot or persistent accessibility log. Covers require one matching visible standard window in front. They can be suppressed after app updates, changes in display scale, ambiguous windows or occlusion. Elevated, secure, topmost, shell and tool windows are excluded. Exclusive full-screen apps may prevent selection.

The only UI Automation lookup happens after the selection. It runs on a worker with a bounded wait for the result. Saved covers use Windows foreground and window geometry events. They stay hidden during dragging and reposition when the drag ends. Controls scrolling within a window do not trigger cover repositioning. With no active covers, Zap removes the window hooks. There are no background mouse hooks or repeated accessibility checks.

## Optional exact host rules

**Blocked hosts** allows manual review of seven specific ad hostnames. When learned rules exist, select **Manual blocks** to see the seven entries. Select only a verified hostname. Confirm the all-app scope, approve Windows elevation, then confirm the change in the helper. The helper accepts only the built-in actions and hostname list. It preserves other entries and declines a pre-existing mapping.

These rules persist after exit, across users and across all applications using system name resolution. **Blocked hosts → Unblock** removes a matching manual entry. **External** indicates a rule managed outside Zap. **Automatic** indicates a host in the automatic section. Undo unwanted blocks before deleting Zap. No live traffic tracing or HTTPS inspection is built into this version.

## Offline Windows smoke test

- Cancel the first YouTube skip prompt and check that both switches remain off. Enable each separately and together from the tray and the home window. Verify that changing one preserves the other, then restart Zap and confirm the settings. Check the keyboard and screen reader states. Turn both switches off.
- In a disposable Windows VM, verify **Startup → Browser bridge** after first launch. Move the entire folder, reopen Zap, then check that the three native registrations refer to this build. Verify cross-browser sharing in empty test profiles.
- Add a temporary exception for an unmapped host. Verify expiry in Live DNS and in an active browser. On Maximum, choose a mapped domain, cancel elevation, then repeat and approve. Verify the host alone is released, switch lists, remove the exception and check that the current list applies again.
- Check that a deliberately terminated DNS manager recovers only when enabled and that a clean stop stays off. Confirm that an incompatible network or new unapproved build cannot trigger automatic elevation.

- Open **Startup…** and cancel. Verify no sign-in entry, DNS preference or settings task was created. For a full Windows test in a disposable VM, also check cancelled UAC, both individual switches, sign-out and sign-in, rapid restarts, changed companion files, DNS restoration on quit and complete removal.
- Right-click the tray icon and choose **Open test window**. The separate test process has no network dependency.
- Open Zap from the tray. Check both rule lists and verify that the counts match. Start the picker from the circular button and cancel it.
- Open **Automatic protection**, inspect **Review hosts** and **Sources and licenses**, then preview the Standard, Expanded and Maximum lists. Cancel before elevation. No changes should occur.
- In Windows light mode, check that the panel backgrounds stay black and the buttons, icons and reticle stay monochrome. Move a panel between monitors with different scale factors and verify that text fits. Test Tab, arrow keys, Space and Escape. Open Blocked hosts, choose a host, then cancel before elevation.
- Arm Zap and right-click the Sponsored placement. Preview a cover, cancel, then repeat and save. Confirm both adjacent labels remain readable and that clicking the cover does not activate the underlying item.
- Move, minimize, switch apps and restore. Check the size guard or optional resize behavior. Restart Zap without changing the executable and verify persistence. Open two test windows to check ambiguity protection.
- Remove the cover, then arm and select the Dismiss ad button. Confirm dismissal once. The banner should return on a fresh launch. No host edits are needed for these checks.

## Windows upgrade checks

On a disposable Windows profile, test from an installed older version with a signed test release. Check that disabling automatic updates prevents automatic downloads, manual updates still require confirmation and a portable copy never replaces itself silently. Confirm a modified worker, mismatched installer digest or different release during confirmation cannot start setup.

Run one update with Live DNS active. Verify that setup waits for restoration before switching folders, Zap relaunches once, unchanged user data survives and a changed helper requires approval. Repeat with the target folder locked and check that the old app returns. Verify automatic installation of that version does not loop. These checks require Windows.

## Build

### Windows dual-stack development build

From an x64 Visual Studio Developer PowerShell with Go 1.27.4 installed, run `pwsh -NoProfile -File .\tools\windows-installer\build-live-dns.ps1` in the repository root. The script builds all three executables together, checks their embedded hashes and runs the tests. The resulting `dist/Zap-Windows-x64-Live-DNS.zip` is an unsigned development build.

Quit Zap and verify DNS restoration before replacing the three executables together. Keep a backup of the matching originals. Leave the installed Add-ons folder in place. Open Zap, choose **Startup → Reauthorize live DNS** and approve the new helper once. Reopen Startup to check for **Running**. Replacing the files alone does not authorize the new task.

### Tray application

On Windows, run `build.cmd` in a Visual Studio x64 Native Tools prompt with current C++ Desktop tools and the Windows SDK. This also runs the portable policy tests. Both build methods require the repository's `shared/automatic.txt`, `shared/expanded.txt`, `shared/maximum.txt`, `shared/suffixes.txt` and `shared/NOTICE.txt` at compile time.

Zap checks the DNS manager against the SHA-256 digest compiled from `windows/manager.sha256`. The manager checks the worker separately. Both tray build scripts generate `build/worker.sha256` from `.build/dns/ZapDNS.exe` for use by the update client. Build the worker first and the manager second. Review both executables and regenerate the digest from the trusted manager before rebuilding Zap. From the project root on macOS, run `shasum -a 256 .build/dns/ZapDNSManager.exe | cut -d ' ' -f 1 > windows/manager.sha256`. Package all three matching executables.

The seven icon sizes are bundled in `Zap.ico`. To regenerate them, compile `icon.cpp` as a C++17 console application, then run it from this directory.

On macOS or Linux, point `MINGW_BIN` at the bin directory of [LLVM-MinGW](https://github.com/mstorsjo/llvm-mingw/releases) and run `./cross-build.sh`. The development build used the 20261215 UCRT release. The executable statically links its C++ runtime. To run the isolated logic tests on the build machine, use the following from this directory.

```sh
mkdir -p build
clang++ -std=c++17 -Wall -Wextra -Werror -fsanitize=address,undefined policy_test.cpp -o build/policy_test
./build/policy_test
```

The Windows executable was cross-compiled on macOS. Portable tests cover startup commands, opt-in and cancellation logic, digest parsing, geometry, dialog placement at different display scales, monochrome controls and cursor rendering, source hints, dismissal names, all bundled lists, domain suffix matching, upgrades and downgrades, mixed learned, automatic and manual rules, exact and timed exception handling, restoration across profile changes, adaptive picker labels, damaged sections and reversible hosts-file edits in memory. Windows sign-in, registry, process launch, GUI, UI Automation, UAC, picker handoff, DNS switching, actual hosts changes and live CurseForge blocking still need a Windows runtime test.
