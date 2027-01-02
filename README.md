# Zap 0.8.1

Zap blocks ad requests in desktop apps and browsers. It includes Live DNS, manual element selection, browser filtering and optional YouTube sponsorship skipping.

On permitted websites, Zap checks for requests to disable blocking, including late overlays without standard dialog labels. It also hides labeled inline ad frames and matching fallback banners. Page cleanup does not click an allow button or change your blocking settings. Unlabeled ads that look like ordinary content may remain.

[Universal Mac installer](https://github.com/IcarusMoth/Zap/releases/download/v0.8.1/Zap-0.8.1-macOS-Universal.pkg) · [Windows x64 installer](https://github.com/IcarusMoth/Zap/releases/download/v0.8.1/Zap-0.8.1-Windows-x64-Setup.exe) · [All releases](https://github.com/IcarusMoth/Zap/releases)

Both installers include the desktop app and add-ons for Chrome, Edge and Firefox Developer Edition. The Mac package also includes Zap for Safari. Neither installer has a commercial platform signature. The Mac desktop app uses a dedicated self-signed Zap certificate. It has no Apple notarization. Enable protection and grant browser permissions after installation.

| System | Open the setup guide |
|---|---|
| macOS 14.8.9 or later on Apple Silicon or Intel | `~/Applications/Zap Setup/Browser-Setup.html` |
| Windows 10 or 11 x64 | Start → Zap → Zap Browser Setup |

## Android

[Download Zap for Android 13 or later](https://github.com/IcarusMoth/Zap/releases/download/zap-android/Zap-Android.apk) and follow the [one-time setup](mobile/android/README.md). Zap filters DNS on the device and checks GitHub automatically for signed app and blocklist updates.

The [Firefox for Android preview](mobile/firefox-android/README.md) adds page cleanup, a touch picker, a reader and media controls. The unsigned preview runs temporarily with Mozilla’s developer tools.

## iPhone and iPad

[Set up automatic DNS filtering](mobile/profiles/README.md) with the free sing-box MT app. The remote profiles and blocklists update through GitHub.

The [Safari preview for iOS and iPadOS](mobile/safari-ios/README.md) adds a Safari content blocker, page cleanup, a touch picker, a reader and media controls. Free installation requires Xcode on a Mac and weekly renewal. The DNS profiles work independently.

## Desktop updates

Install 0.7.0 or later once. Earlier versions cannot fetch updates. Use **Updates** in the menu bar or tray to check now or turn automatic updates off. By default Zap checks at launch and about every 12 hours. It downloads updates from this public repository without a GitHub account.

- **Filters** refresh daily on GitHub. Zap verifies the signature, checks the archive and updates the running resolver without restarting it. Chrome, Edge and Firefox Developer Edition sync hostname changes. Safari receives additional exact hosts. Changes to existing administrator-approved hosts-file entries still require approval.
- **App updates** install automatically on supported per-user installations when Zap can exit safely. Portable Windows copies offer an installer. The first Mac upgrade from 0.7.2 or earlier can require one more Live DNS approval and Accessibility grant. Later releases reuse the same app identity and compatible helper. Browser permission prompts still apply. Reload unpacked extensions and approve updated Firefox add-ons as needed.
- **Privacy** — GitHub receives ordinary HTTPS requests for public release files, including the connecting IP address. Public updates send no browsing history, detected hosts, user rules, account name or installation ID to GitHub. Optional [encrypted sync](browser/Sync.md) uses a separate private repository. Daily filter refreshes use public upstream lists.

See [update verification and release instructions](tools/updates/README.md).

## Browser and desktop controls

Open the toolbar to change **Privacy**, **Page cleanup** or **Playback**. Changes to page behavior take effect on reload. **Activity and diagnostics** shows actions on this page, version information and backup controls. [Browser settings](browser/README.md) describes coverage and limits.

The **Pick an element** control lets you hide one item until reload, save a selector or preview similar items. In Chrome, Edge and Firefox Developer Edition you can also select an ad source. Escape cancels. On the desktop, use a temporary cover, pause covers for an app, control future picker learning and back up saved covers. Matching another window is optional. System DNS decisions remain shared across apps.

The daily [browser data feed](tools/updates/README.md) supplies a limited set of corroborated malicious domains and article detection hints. A damaged filter archive can fall back to the last verified pack. The [compatibility workflow](.github/workflows/compatibility.yml) tests browser behavior daily with fixtures and public samples. It cannot test personal accounts or every live page.

## Article popups

Zap automatically opens a temporary reader when it recognizes a paywall over an article or detects that the end of the story disappeared. Chrome, Edge, Firefox Developer Edition and Safari use the same filter. Choose **Back to page** or press **Escape** to return. The reader uses text already rendered in that tab. It cannot supply text the browser never displayed.

To turn off popup filtering and the reader on a site, open Zap in the browser toolbar, turn off **Hide subscription popups** and reload. In Safari, use [Zap for YouTube](safari/README.md#article-popups) and grant website access on article sites.

## Streaming compatibility

For supported streaming players, Zap allows the requests needed to start playback and load playlists. It keeps separate ad requests blocked. Ads inserted directly into a video may still play.

If Zap's system filter also blocks the player, leave **Live DNS** on and enable **Streaming compatibility** under **Protection → Exceptions** on Mac or **Automatic protection** on Windows. Approve the system change, then reload the tab. Safari also needs **Zap for YouTube** enabled on the streaming site.

This moves automatic blocks for `imasdk.googleapis.com` and `pubads.g.doubleclick.net` to Live DNS. A supported tab requests temporary DNS access even when paused. Other apps can resolve both hosts during that time and for up to 100 seconds after the last renewal. Existing connections may last longer. With Live DNS off, automatic blocking of those two names is unavailable. Turn off the setting to restore the previous automatic blocks. [Details and tests](browser/README.md#streaming-compatibility).

## YouTube skips

**Paid sponsorships** and **Creator promotions** are separate desktop switches. Open the Zap home window or choose **YouTube skips** from the Mac menu bar. On Windows use Open Zap or the tray menu. Each switch controls every connected browser on this computer. Both start off on a new installation.

Zap uses creator-labeled chapters locally and community timestamps when available. Use **Allow SponsorBlock** in the extension popup if requested and reload existing YouTube tabs. The optional service receives a four-character video hash prefix and your IP address. See [YouTube skips and coverage](browser/Sponsors.md).

## Other protection features

- **Shared learning** connects Zap to the Chrome, Edge and Firefox Developer Edition extensions installed under this computer account. Site selectors, fixed source patterns and Undo follow the same site across profiles. Only recognized ad hosts qualify for system blocking. Safari imports exact network rules and exceptions. Each computer has independent local storage. See the [sharing protocol and limits](dns/README.md).
- **Automatic repair** checks DNS responsiveness, filtering and system routing, retries approved sessions and repairs missing browser registrations. The browser checks its static pack, learned rules and player registrations each minute while awake. The unpacked Chromium extension also tests a synthetic request in the compiled matcher. A warning means protection or sync needs attention. A disabled extension, a disabled login item or a revoked permission can require your approval.
- **Verified blocks** require a confirmed rule. With Live DNS active the Mac picker also checks a real loopback answer. Windows checks the hosts record and local resolver. Browser rules are read back after writing. A verified rule alone cannot prove that the selected ad came from that host.
- **Exceptions** apply to one exact hostname. Open **Automatic protection → Exceptions** on Mac or **Exceptions** in the Windows tray menu. Use a one-hour allowance or leave it in place until removed. Windows also offers 15 minutes. Existing Zap entries in the system hosts file require a permanent exception and administrator approval to remove or restore. Exact exceptions override Zap's network rules. Other subdomains, page hiding, covers and other blockers stay independent. Refresh the affected tab or app after sync.
- **Adaptive detection** recognizes ad-delivery labels on regional and numbered servers. If two distinct numbered aliases under one parent point to known advertising infrastructure, the resolver can anticipate related ad servers in that family. It stores concrete matches locally.

## Enable protection

1. **Mac** — Open Zap in `~/Applications` and choose the lightning bolt → **Automatic protection…**. The installer supports both Apple Silicon and Intel. The standalone Mac ZIP is for Apple Silicon. **Windows** — Open Zap from Start and choose **Automatic protection** in the tray menu. If using the ZIP, extract it fully and open Zap.exe.
2. **Maximum** selects 62,749 exact hostnames. The status line shows the active count. Use **Review hosts** to see the proposed names. Choose **Enable protection…**, **Expand protection…** or **Switch to maximum…** and approve the operating system request. The two smaller profiles contain 13,332 and 1,032 names. These counts overlap. Existing mappings are skipped.
3. **Automatic startup** — On the Mac, choose **Launch at login…** from the bolt and **Automatic protection → Live DNS → Start Live DNS with Zap**. Approve the helper once. Keep the app in `~/Applications`. Zap uses one background item targeting `~/Applications/Zap.app` across updates. Check **Login Items → Allow in the Background** if macOS requests approval. On Windows, choose **Startup… → Enable both…** from the tray icon. Approve the administrator prompt once. See [Windows DNS requirements and recovery](dns/windows/README.md). Live DNS uses its own Maximum list, independent of your hosts selection.
4. Fully quit and reopen the affected apps to clear existing connections. Install the [Chrome, Edge or Firefox companion](browser/README.md) or [Safari content blocker](safari/README.md) separately in each desired profile. These can block individual requests and hide page elements that share a host with normal content. Firefox Developer Edition can install the local XPI persistently on an already configured development profile. Regular Firefox requires Mozilla signing for a permanent installation. Safari requires opting in to unsigned extensions again after quitting Safari.

Desktop builds are locally signed on the Mac and unsigned on Windows. No subscription or Apple Developer membership is required. Keep the installed Mac app at a stable path. The combined app includes all the controls previously offered in the separate Protection window.

## What learns

| Layer | Detection and action | Persistence |
|---|---|---|
| System hosts | Maps listed exact hosts to blocked IPv4 and IPv6 addresses for all users using the system resolver. | Until removed, including when Zap quits or the computer restarts. |
| Live DNS | Checks 49,476 listed suffixes, additional ad networks and ad-delivery labels. Follows CNAME and HTTPS/SVCB aliases in replies. Stores newly classified ad names locally. | Learned names survive restart. Live filtering runs during an enabled session. |
| Desktop Zap | An explicit right-click can expose a recognized ad hostname. Zap automatically submits an eligible name to the running Mac DNS worker or requests OS approval for an exact persistent host block. Generic destinations and provider names alone do not justify a global block. | Mac hosts-file additions appear in **Review hosts**. Windows has **Learned hosts**. |
| Chrome, Edge, Firefox | Sources within recognized ad units can create site-specific rules. **Zap ad** immediately saves a suitable selector and qualifying network rules. | Shared locally between connected profiles. Use Undo or the extension's site controls. |
| Safari | 65,410 static WebKit rules plus shared exact host blocks and exceptions. | The toolbar also supports local element rules on permitted pages. |
| YouTube in Chrome, Edge, Firefox and Safari | Zap filters player ad instructions, suppresses marked ad playback and clicks an available Skip button. | Reload existing tabs. Safari needs the separate **Zap for YouTube** switch and website access. See [playback coverage](browser/README.md#youtube-playback). |
| Window covers | Visual fallback for fixed promotions. These can hide other content in the same region after navigation. | Saved per app and window geometry, independent of network protection. |

A previously unknown request may arrive before the browser can classify it. The DNS layer can block a newly discovered alias in its first reply. Apps may reuse cached material, use their own encrypted resolver, connect directly to an address or embed a promotion in ordinary content. DNS cannot separate ads and useful content inside one video stream or response. Broad rules can affect legitimate services including analytics. There is no guarantee that every ad disappears.

## Performance and testing

The Mac keeps the full review list in memory only while its panel is open. Covers subscribe to desktop events only when enabled rules exist. The resolver uses a compact index, batches learned names and checks local file metadata every 12 seconds. The desktop controller still checks that DNS is healthy and can recover. Browser learning examines added resources and late ad markers in bounded batches.

## Desktop Zap

Choose **Arm Zap** from the lightning bolt or click the main reticle. Right-click the item within 15 seconds. Escape cancels. The reticle consumes the click. An eligible host can be blocked independently of any cover. Canceling a cover does not undo an approved host change.

If the app exposes a specific dismissal button, approve a one-time dismissal. For a hardcoded item, select the element or draw a rectangle, preview the cover and choose **Save cover**. A cover intercepts clicks. It cannot stop downloads, audio or follow a scrolling item. The Mac app remembers the nearest window edges and waits for a unique matching window after restart. Updates and changed window sizes can require reselection. Use the menu to pause covers or remove a saved rule.

**Mac Accessibility** allows inspection of the explicitly selected element. The menu hides **Enable element inspection…** after a recognized grant. If a new local build still shows that action, open **System Settings → Privacy & Security → Accessibility**. Remove only the previous Zap entry, add the installed `~/Applications/Zap.app` and enable it. Reopen Zap if needed. Network rules and manual drawing work without this permission.

## Privacy and recovery

Zap uses no screenshots, screen recording, TLS certificate, audio recording or background scan of other apps' elements. Selection reads limited accessibility attributes on demand. Active covers check window geometry, visibility and stacking. Browser filtering checks page markup locally. Connected profiles exchange site rules through a local native messaging host. The optional sponsor lookup is described above. Live DNS receives DNS questions, forwards ordinary lookups to configured resolvers and stores learned ad hostnames. It does not write a general query log, URLs or page text. Browser rules and ad aliases can identify sites. Bundled public lists are snapshots. Local learning and upstream list updates are separate.

- **Mac** — Choose **Live DNS → Stop Live DNS** or quit Zap. The manager requests a temporary resolver through the macOS dynamic store and checks a synthetic hostname before reporting On. A normal stop, worker exit or app exit ends the helper session. The worker exits on repeated upstream errors. The Mac app stops filtering after detecting a changed primary network or split resolver. Use a standard Wi-Fi or Ethernet configuration. Leave this layer off on networks with custom DNS security, VPNs or managed policies. The app stores learned DNS names and covers in `~/Library/Application Support/Zap/`. Stop Live DNS before clearing its learned rules. With **Start Live DNS with Zap** enabled, a normal app launch requests the temporary route through a one-time approved helper. The helper accepts a local port and session ID only from the approved user account and a Zap client that matches the enrolled identity. Release clients must match the desktop identifier and exact signing certificate. Ad hoc development builds remain tied to one build. It runs on demand. Startup and network changes retry automatically. Stop ends the current session. Turn off the startup switch to keep DNS off across launches. Use **Remove DNS helper…** and **Disable launch at login…** before uninstalling. Changing the signer, replacing the helper or revoking a permission may require a new approval.
- **Windows** — Use **Startup…** to disable automatic DNS and sign-in launch independently. Press Enter to stop a manually launched DNS manager. The manager saves the previous adapter configuration and schedules temporary recovery before activation. [Windows setup and limitations](windows/README.md) and [DNS recovery](dns/windows/README.md) describe network requirements and emergency recovery. The Windows installer supports both IPv4-only networks and networks that use IPv4 and IPv6 together.
- **Both systems** — For broken content, start with an exact exception and check the browser's per-site controls. If an approved hosts-file change is required, canceling it keeps the previous exception state. Clearing the resolver’s learned rules leaves independent browser, manual and desktop sources in place. Disable automatic startup and remove persistent rules before uninstalling. After quitting the desktop app, remove Zap’s own `com.zap.desktop.json` registrations from the Chrome, Microsoft Edge and Mozilla NativeMessagingHosts directories in `~/Library/Application Support` on Mac. See the [Windows instructions](windows/README.md) for the Windows removal command.

## Development

See the [filter sources](shared/README.md) and [attribution](shared/NOTICE.txt).

Build on Apple Silicon using Xcode, Go, Python 3 and the Windows cross-toolchain described in [Windows instructions](windows/README.md). Go dependencies use the versions in `dns/go.mod`. Build the DNS manager after the worker because it embeds the worker's SHA-256 digest.

```sh
dns/build.sh
bash dns/windows/build.sh
# After verifying the freshly built manager, update its expected digest.
shasum -a 256 .build/dns/ZapDNSManager.exe | cut -d " " -f 1 > windows/manager.sha256
mac/build.sh
windows/cross-build.sh
python3 browser/build.py
safari/build.sh
tools/package.sh
```

The Mac build stages `.build/combined/Zap.app` to avoid replacing the running, authorized copy while testing. The packaging script verifies the embedded lists, worker pin and all five ZIPs. SHA-256 checksums in `dist/SHA256SUMS.txt` cover the packaged archives and Firefox installer.

For a release, first [configure Mac signing](tools/updates/README.md#mac-release-identity). After building the archives, run `bash tools/installer/package-mac.sh` for the universal Mac package and follow the [Windows installer instructions](tools/windows-installer/README.md) for the x64 setup executable. Both builders verify their output before placing it in `dist/Installers`.

```sh
tests/run.sh
tests/startup/run.sh
bash tests/startup/xpc/run.sh
xcrun swiftc -swift-version 5 -module-cache-path .build/mac-cache mac/[A-Z]*.swift mac/tests/UpdateChecks.swift -o .build/test-updates
.build/test-updates
tests/automatic/run.sh
tests/mac/interface.sh --render
tests/automatic/dns.sh
bash tests/automatic/performance.sh
# On a Mac with automatic startup installed and running
python3 -B tests/startup/installed.py
python3 -B shared/test_pack.py
python3 -B shared/test_expanded.py
python3 -B tests/automatic/verify.py
(cd dns && source env.sh && go test -race . && ZAP_DNS_BIN="$PWD/../.build/dns" go test ./windows)
```

The DNS tests need loopback sockets. The verification script reads only the active tagged section and checks resolver results for a small sample of its ad hosts. It exits with an error if protection is off or a sample resolves to an unexpected address. No app inspection is involved.
