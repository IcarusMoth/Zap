# Zap for Safari

The [Mac installer](https://github.com/IcarusMoth/Zap/releases/latest) contains a locally signed universal app with two independent extensions. The minimum target is macOS 14.8.9. Use Safari 18 or later for the YouTube player filter.

* **Zap for Safari** blocks requests and hides ad slots using Safari’s built-in content blocker.
* **Zap for YouTube** hides subscription popups on article sites you allow, filters player ads on six YouTube hosts and supports playback on compatible streaming sites.

The toolbar also includes **Pick an element**, **Privacy**, **Page cleanup**, **Playback** and **Activity and diagnostics**. Grant website access where needed. The extension sends Global Privacy Control on permitted sites where Safari accepts custom headers. Older WebKit versions can reject the header. The page-level signal remains available to scripts after initialization. Header, tracking and threat rules install independently. The toolbar reports unavailable rule groups. It reads the validated browser data file through its native handler. Interactive rules and preferences are local to Safari. Select a page item to hide temporarily or preview a saved selector. Source blocking through the element picker and cross-device sync are available in the other desktop browsers.

Neither extension records browsing history or captures the screen. The YouTube extension uses a nonpersistent background script for optional sponsor lookups.

## Enable on this Mac

1. Open **Zap for Safari** once. Keep the app in its final location.
2. In Safari, open **Settings → Advanced** and turn on **Show features for web developers** if needed.
3. Safari normally ignores extensions without an Apple development signature. To test this local build, use **Settings → Developer → Allow unsigned extensions** only if you accept this Safari-wide developer setting. It permits other unsigned extensions for this session too. [Apple says the setting resets when you quit Safari](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension). This build does not require a paid account.
4. Under **Settings → Extensions**, enable **Zap for Safari** and **Zap for YouTube** in the desired profiles. Upgrades from the previous content blocker require enabling the new YouTube extension separately.
5. Allow **Zap for YouTube** on your article and video sites, then reload open tabs. Safari manages website access separately from each extension’s enabled state.
6. After rule updates, use **Reload rules** in the app. To disable a layer, switch off that extension in Safari and reload the affected tabs. System-wide DNS filtering stays independent.
7. Set **Paid sponsorships** and **Creator promotions** in Zap’s desktop **YouTube skips** section. Open **Zap for YouTube** in Safari and choose **Allow SponsorBlock** if prompted. Labeled chapters work locally. [Coverage and privacy](../browser/Sponsors.md).

If only **Zap for Safari** appears after enabling unsigned extensions, reopen the installed companion and click **Safari Extensions**. If **Zap for YouTube** is still missing, refresh just its registration. For an installation in the current user’s Applications folder, run the following command and reopen the Extensions panel.

```sh
/usr/bin/pluginkit -a "$HOME/Applications/Zap for Safari.app/Contents/PlugIns/ZapYouTube.appex"
```

## Article popups

In **Safari → Settings → Extensions → Zap for YouTube → Edit Websites…**, set article sites to **Allow**. Safari can also [grant website access](https://developer.apple.com/documentation/safariservices/managing-safari-web-extension-permissions) from the toolbar when a page is open. To cover new sites automatically, choose **Allow** for other websites if you want Zap to run on them. This grants the web extension access to page content. Reload existing tabs after changing permissions.

On permitted pages, Zap opens its temporary reader automatically when it recognizes a blocking subscription prompt or detects that the end of the article disappeared. To open it on a readable page, choose **Zap for YouTube → Open reader**. Press **Escape** or choose **Back to page** to return and discard the copy. Zap cannot supply text the browser never displayed.

To display a subscription offer again, open **Zap for YouTube** in Safari’s toolbar, switch **Hide subscription popups** off and reload the tab. This saves an exception for the exact hostname in Safari’s extension storage. Turning it on again removes the exception. No article text or page address is sent to a server by the article filter.

## YouTube playback

The web extension injects the same media scripts as the desktop browser packages at document start, limited to HTTPS on `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtube-nocookie.com` and `www.youtube-nocookie.com`. A page script removes ad instructions from recognized player data. An isolated script handles marked ads, hides and mutes the relevant video, and clicks an eligible visible Skip control. It restores playback state when the ad finishes. When the player exposes a separate ad video, the script can speed up that video. A shared video can still have a silent wait. The other isolated script applies optional community sponsor timestamps. Unmarked ads and promotions embedded in the program can remain.

## Streaming compatibility

Playback compatibility scripts run only on supported HTTPS pages opened in their own tabs. The content blocker makes 16 site-specific exceptions for player scripts, stream setup and playlists. It continues to block separate ad and tracking requests. Ads embedded in the stream can remain.

If system filtering prevents playback, enable **Streaming compatibility** in Zap’s desktop exceptions and reload the page. Keep Live DNS on. The extension requests access while a supported tab stays open, even if the video is paused. The native handler reads `playback-enabled.txt` and can write only an expiry timestamp to `playback-until.txt`. It receives no video ID or page address. The timestamp expires 100 seconds after the last successful renewal. While active, other apps can resolve `imasdk.googleapis.com` and `pubads.g.doubleclick.net` too. Turning Live DNS off leaves those two hosts accessible until you disable streaming compatibility.

## Coverage and verification

[Safari’s declarative content blocker](https://developer.apple.com/documentation/safariservices/creating-a-content-blocker) is separate from Chrome and Firefox’s interactive picker. Version 0.8.3 contains 65,410 static rules.

* 13,332 exact ad hosts use the shared expanded pack.
* 51,699 third-party domain filters cover listed hosts and their subdomains.
* 340 path filters cover 13 targeted paths and 327 third-party paths. Eight separator patterns each become two rules to match a delimiter or the end of a URL.
* 84 CSS selectors in two rules hide common ad slots and YouTube promotions.

The network rules apply to images, scripts, styles, fonts, media, raw loads, fetch, pings and SVG documents. An additional 13 rules cover WebSockets on specific third-party ad networks. They leave full-page and frame document navigation alone.

### Shared host rules

At each content blocker reload, **Zap for Safari** reads `~/Library/Application Support/Zap/safari-rules.json` when available. This file contains learned hostnames and exact exceptions with expiry times. A [read-only macOS sandbox entitlement](https://developer.apple.com/library/archive/documentation/Miscellaneous/Reference/EntitlementKeyReference/Chapters/AppSandboxTemporaryExceptionEntitlements.html#//apple_ref/doc/uid/TP40011195-CH5-SW7) is restricted to this single file. The web extension has separate access to the playback files and a read-only entitlement for `sponsor-mode.txt`. It cannot edit settings or read shared rules. The content blocker rejects malformed snapshots, symbolic links, files owned by another user and files over 10 MiB. It falls back to the built-in pack if the snapshot is absent or invalid.

The content blocker adds exact HTTP, HTTPS and WebSocket request rules. Active exceptions override previous network rules for the specified host. Subdomains and cosmetic hiding stay independent. Safari compiles a snapshot, so changes and expiry require a successful reload. Keep the desktop app running for automatic refresh. Learned hosts are batched for up to ten minutes to limit WebKit recompilation. Changes to exceptions and their expiry request a prompt reload. **Reload rules** in the Safari companion requests a refresh manually. Reload affected pages afterward. Safari does not export individual browser rules.

Run `safari/build.sh` on an Apple Silicon Mac with Xcode and Python 3. It checks the offline rule snapshots, compiles the host and both extensions, verifies all three signatures, tests exact host matching and expiry, checks the item provider and compiles the full pack with sample host rules in WebKit. Synthetic hosts stay out of the ZIP. Run `python3 -B safari/verify.py` after changes to confirm the ZIP has the expected extension identifiers, script worlds, entitlements, host permissions and current browser scripts. The build uses Xcode 16.2 when present. Code signing is local. The build requires no Apple ID, keychain edits, installation or Safari preference changes.

Run `CHECK_PLAYER=1 safari/build.sh` to add disposable WKWebView tests. In-memory pages with no network resources check player filtering and restoration, article overlay dismissal, scrolling, sign-in dialogs, site exceptions and the toolbar switch in separate WebKit worlds. The tests require permission to launch WebKit subprocesses. Live Safari registration, website access and real ad delivery require separate checks.

The Xcode 16.2 converter can warn about the manifest’s `world` field. [WebKit reads both MAIN and ISOLATED](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/Extensions/WebExtension.cpp#L1550-L1557). [Mozilla’s compatibility data](https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/content_scripts.json#L274-L289) lists support starting with Safari 18. The attribution and licensing terms in [NOTICE.txt](../shared/NOTICE.txt) are also included in the app and content blocker resources.

Verified filter updates add exact hosts to the desktop projection, which prioritizes learned rules within the existing 16,384-host limit. The bundled Safari rules and YouTube code are refreshed by app releases.
