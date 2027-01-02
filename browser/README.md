# Zap browser companion

[Get the installers with all browser add-ons](https://github.com/IcarusMoth/Zap/releases/latest)

The extension adds browser request and page filtering on macOS and Windows. The browser can filter on its own. Open the matching desktop build once to connect shared learning and network exceptions. Install the extension once in each browser profile where you want these controls. No certificate or screen access is needed.


## Protection controls

On permitted sites, Zap checks for requests to disable ad blocking, including unnamed overlays, delayed changes to a panel and open shadow roots. It uses wording and page structure together. Zap hides matching notices locally and checks for a second CSS scroll lock for up to eight seconds. It never accepts a request to allow ads. Forms, security challenges and unrelated dialogs stay available.

If a page script snaps the document back to the position of a hidden notice, Zap restores the attempted scroll. A separate dialog can still take focus. When it closes, Zap checks for a leftover lock and restores the reading position if the page jumped back. These checks run locally and follow the ad-block notice compatibility setting.

Placement checks combine ad labels, dedicated containers and media or link details. They cover inline ad frames, linked sponsor images, promotional cards, fallback banners and empty placeholders. An image’s dimensions alone never determine whether Zap hides it. A page may still contain ads or blank spaces when it lacks reliable markers.

**Privacy** can reject optional cookies when the page offers an explicit refusal, signal Global Privacy Control, strip common marketing parameters, unwrap recognized redirects and block tracking pixels. Signed threat data blocks a bounded list of independently corroborated domains, including links and downloads served by those hosts. It cannot scan downloaded files or guarantee safe destinations. Optional fingerprinting protection targets known scripts. It cannot prevent every fingerprint.

**Page cleanup** recognizes labeled sponsored items, common popups, recommendations, sticky elements and empty ad slots. Protected forms and ambiguous prompts may remain. On two media failures, compatibility recovery can retry a matching learned media rule on one tab for two minutes. It leaves system filtering active. Reload to apply page settings.

**Playback** includes controls for chapter skips, reminders, end screens, promotions, automatic muting and autoplay. See [playback settings](Sponsors.md). **Activity and diagnostics** shows per-page action counts without retaining browsing activity. Shared rules and settings can be backed up and restored from the desktop.

**Pick an element** starts a 15-second crosshair. Choose **Until reload**, **Always**, **Similar** or **Ad source**. Confirm the proposed matches before saving. Press Escape to cancel. Safari supports local element rules with its toolbar.

## Install

- **Firefox Developer Edition 144+** — In a development profile already configured to accept local extensions, open [Zap-Firefox.xpi](../dist/Zap-Firefox.xpi) with Firefox Developer Edition or choose **Add-ons and themes → gear → Install Add-on From File…**. Approve the installation and website access. This uses the regular profile installation flow and survives restarts. A standard Firefox release requires [Mozilla signing](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/) for that workflow.

- **Chrome 123+ or Edge 123+** — Unzip to a permanent folder. Open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the folder with `manifest.json`. The built [chromium directory](dist/chromium/) is ready to select directly. Keep that folder in place. See the [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) and [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading) instructions.
- **Firefox 144+** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select [the Firefox manifest](dist/firefox/manifest.json) or the Firefox ZIP. Grant access to HTTP and HTTPS websites in the add-on's permissions. This is an unsigned development build. [Firefox temporary installation](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) ends when Firefox restarts. Regular Firefox requires signing for persistent installation.

Reload pages you already had open. Browser-protected pages, private windows and other applications are outside this extension. The system blocklist can still affect them. The separate [Safari build](../safari/README.md) includes a content blocker and a YouTube player extension.

## Shared learning and recovery

When the desktop installation is available, the [local native messaging host](../dns/README.md) merges updates from Chrome, Edge and Firefox Developer Edition. Rules stay scoped to their originating site. Eligible hostnames are separately exported to Live DNS. Rules sync on edits and when you open the popup, and normally within a minute in other running profiles. If Zap shows **Sync unavailable**, open the desktop app and check that the extension has permission to exchange native messages. Existing local filters stay active.

Zap checks the static pack, dynamic rules and YouTube registrations. The unpacked Chromium extension tests the compiled matcher with a synthetic request and can reload itself after an interrupted update. It rate-limits repairs. Browser settings still control whether extensions and site access are enabled. Old tabs can need a reload.

The desktop verifies signed filter updates and sends changes to Chrome, Edge and Firefox through the local bridge. New exact hosts apply to HTTP and HTTPS subresources. New suffixes cover third-party subresources only. When a host leaves the list, Zap restores unaffected domains in its group before disabling that static rule. Separate browser rules, site fixes, pauses and exceptions retain their own scope.

The bridge accepts up to 4,096 host changes per update. If the browser cannot apply the complete set within its rule limits, Zap retains the packaged baseline and prioritizes personal rules. A newer browser package can refresh the baseline. Browser code, path filters, cosmetic rules and YouTube scripts still require extension updates.

Use the desktop **Exceptions** control for a single network hostname. The toolbar’s site pause remains local to that profile. Use **[YouTube skips](Sponsors.md)** in the desktop app to enable paid sponsorships or creator promotions across all connected browsers. The popup shows their status and requests any missing SponsorBlock permission.

## Article popups

**Hide subscription popups** is on by default. Zap looks for subscription offers over readable articles across publishers. It recognizes dialogs, sliding panels, labeled frames and standalone plan choices. It rechecks when the article loads after the prompt and restores scrolling on the page or the container around the article. Some prompts may flash briefly or go unrecognized.

Zap automatically opens the reader when it recognizes a blocking subscription prompt, even if the article underneath is intact. If the end of an article disappears silently, Zap checks again after 450 milliseconds to allow temporary layout changes to settle. It can detect a single missing paragraph, a headline-only replacement, or text cut off by the page layout. A sign-in or checkout dialog can delay opening. You can still use **Open reader** on an ordinary article when a copy is available.

The reader uses the longest version Zap saw rendered on that page. Choose **Back to page** or press **Escape** to close it and discard the copy. Reload to start over. The reader omits images and interactive elements. If the browser only displayed an excerpt, Zap cannot supply missing text or change account access.

Zap leaves ordinary inline subscription links, checkout forms, sign-in screens and consent controls alone. It does not select a plan.

To allow a site's prompts, open the Zap toolbar popup, turn off **Hide subscription popups** and reload the page. The setting is local to that hostname and browser profile. **Pause on this site** also pauses article filtering. [Safari](../safari/README.md#article-popups) uses the same filter in **Zap for YouTube** on sites where it has website access.

While this feature is on, the filter checks popup labels locally and keeps a temporary plain-text copy of eligible rendered articles in the tab. Zap discards the copy when you close the reader or leave the page. It does not save a reading history, write article text to disk, transmit it, clear cookies, follow subscription links or submit forms. Popup detection creates no DNS or learned ad rules.

## Streaming compatibility

Some [streaming players](https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/get-started/full-service) deliver video and ads through the same servers. On supported sites, Zap allows the HTTPS requests needed to load the player, start a stream and fetch its playlists. Following [uBlock Origin’s compatibility rules](https://github.com/uBlockOrigin/uAssets/blob/master/filters/filters-2024.txt#L110-L116), Zap handles the player’s ad-block flag at page load and supplies local replacements for optional ad tags and images. Other ad requests and tracking remain subject to normal filtering. Ads embedded in the video may still play. Reload the page after pausing or resuming Zap.

For the optional desktop setting, only a supported HTTPS top-level tab requests a short DNS permission. The message contains a version and a boolean. The desktop validates opt-in and records an expiry time locally. No page address, title, or video ID is part of the request. The tab renews every 45 seconds and stops on page exit. See [the desktop setup and system-wide tradeoff](../README.md#streaming-compatibility).

Run `python3 -B browser/tests/streaming-rules.py` to check the compiled patterns. After building the browser package and DNS worker, use `node browser/tests/streaming-chromium.cjs` with Playwright on macOS and `python3 -B browser/tests/firefox.py` with a local Firefox installation. The fixtures use disposable profiles and simulated players.

## YouTube playback

Zap removes recognized ad placements, slots and ad instructions from initial player data and subsequent player responses before playback. The scripts run at document start on the main, mobile, Music and embedded YouTube sites, including privacy-enhanced embeds. They leave the video servers, captions and playback authorization alone. No responses are stored.

When the player still marks an ad, Zap hides and mutes its video and clicks an enabled, visible Skip button. Zap restores the previous state at the end of the ad or when you navigate away. Only a distinct ad video can be accelerated. A shared player can still have a silent wait. A 35-second cutoff restores playback if a player keeps reporting an ad. Embedded sponsorships and unfamiliar ad formats can remain.

After installing or updating, reload existing YouTube tabs and any pages that embed YouTube. In Chrome, Edge and Firefox, open Zap on YouTube and check for **YouTube filters ready**. This confirms script registration and site permission for new loads. **Pause on this site** also pauses the player scripts on that hostname after a reload. Safari has its own **Zap for YouTube** switch and website permissions.

## Use

- **Automatic filtering** starts when you enable the extension. Built-in [declarative network rules](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest) prevent eligible subresource requests. CSS hides recognized ad slots, including ones added later. Direct page navigations stay available.
- **Automatic learning** checks image, script, video and frame sources inside marked ad units in the top document. A dedicated ad hostname or recognized ad path can generate a persistent request rule without a prompt. It covers the observed scheme, resource type and exact destination hostname. The [initiator filter](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/declarativeNetRequest/RuleCondition) applies to requests from the site and its subdomains. The first request can get through before a rule exists.
- **Zap ad** in the page context menu immediately saves a unique site selector and any qualifying source rules. The extension can handle an embedded frame if its source host uniquely identifies it. A matching element disappears immediately. **Undo** is available for ten seconds. Sensitive fields, large targets and ambiguous selectors can be declined. If the ad has no stable selector or identifiable ad source, try its surrounding container.
- **Rules for this site** in the toolbar popup lets you remove saved selectors or disable individual learned sources. Disabled sources stay excluded from learning until you choose **Restore**. Changes to a website can cause a filter to hide unrelated content. Reload affected tabs after editing these rules.
- **Pause on this site** suspends the extension for that exact hostname across HTTP and HTTPS. Use **Reload this tab** and reload any other open tabs for this site. **Resume** removes the exception. System blocks stay active during a browser pause.

## Scope and data

The packaged [shared lists](../shared/README.md) supply 13,332 exact hosts, 51,715 third-party domains from the [EasyList advertising list](https://github.com/easylist/easylist/blob/master/easylist/easylist_adservers.txt) and reviewed ad networks including subdomains, and 340 path filters. Domains are grouped into 27,395 delivery rules including one synthetic health probe. These groups overlap. Selected shared service roots, unsupported syntax and direct page blocks are omitted. See the [attribution](dist/chromium/NOTICE.txt). Embedded sponsorships, shared media streams, unfamiliar source names and first-party ads can remain.

Shared rules are local unless you enable [private encrypted sync](Sync.md). The optional sponsor lookup sends a video hash prefix to SponsorBlock. The page listener keeps a weak reference to the context-click target and checks it only when you choose **Zap ad**. Automatic detection batches changes to ad slots and reads their resource attributes. It never follows a landing link. The extension stores site exceptions, CSS selectors, learned request rules and disabled source exceptions locally. Network filters use hostnames, resource types, schemes and fixed ad path prefixes. They can identify a site where an ad appeared. No arbitrary URLs, parameters, page text, request history, screenshots or click coordinates are saved. Desktop update downloads are separate from optional encrypted sync.

To bound the cost of untrusted sites, learning processes up to 96 distinct candidates per document, saves up to 96 source rules and 256 selectors per hostname, and reserves space for site exceptions within browser limits. Existing exact static blocks do not require learned copies.

## Build and test

Run from the project root with Python 3 and Node.js. The base tests use built-in modules.

```sh
python3 browser/build.py
node browser/tests/policy.mjs
node browser/tests/filter-updates.mjs
node browser/tests/sponsors.mjs
node browser/tests/picker.mjs
node browser/tests/youtube-response.mjs
node browser/tests/youtube-player.mjs
node browser/tests/youtube-parse-benchmark.mjs
python3 browser/tests/package.py
python3 browser/tests/firefox.py
```

The first command builds both ZIPs and both unpacked folders in `browser/dist/` from local pinned files. Rebuild after updating the shared lists, then reload the installed extension.

The optional Firefox test uses a disposable profile, a loopback server and a temporary test package with fixture addresses. It verifies request blocking, automatic learning, site isolation, cosmetic filtering, player injection, ad handling and removal. Supply `FIREFOX` as an absolute path to a Firefox executable to override the default macOS Firefox path.

With Playwright and its Chromium executable installed, run `node browser/tests/youtube-chromium.cjs`. It loads the built Chrome and Edge extension into a disposable Chromium profile. Simulated pages exercise inline and subsequent player data, embeds, Skip, playback restoration, site isolation and Pause/Resume. Neither integration test plays a live YouTube video.

Run `node browser/tests/dynamic.cjs` with Playwright to check dynamic ad detection, ordinary page changes and bounded learning. Use `--baseline` followed by a previous source directory to compare scan work.

Run `node browser/tests/filter-updates-chromium.cjs` with Playwright to exercise the compiled matcher and verify filter scope, version reuse, grouped removals and rollback in a temporary offline profile.

Run `node browser/tests/articles-chromium.cjs` with Playwright to check initial and late subscription prompts, short previews, headline-only replacements, navigation, frames, scrolling, reused account forms, site exceptions and pause behavior on offline fixtures. `python3 browser/tests/firefox.py` also tests the toolbar reader, silent shortening, paragraph order and scrolling through the last paragraph.

The Playwright tests `shared-chromium.cjs` and `sponsors-chromium.cjs` run with disposable profiles. The first uses the staged ZapDNS binary in the Mac bundle. The second uses an offline SponsorBlock response. Set `ZAP_FIXTURE_BRIDGE=1` in the Firefox test to exercise the local bridge with a temporary uniquely named native manifest.
