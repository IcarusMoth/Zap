# YouTube skips

In Zap on Mac, use the home window or choose **YouTube skips** from the lightning bolt menu. Windows has the same choices in **Open Zap** and the tray menu.

| Setting | What it skips |
|---|---|
| Paid sponsorships | Clearly labeled sponsor breaks and community segments marked `sponsor` |
| Creator promotions | Clearly labeled self-promotion, such as a merch plug, and community segments marked `selfpromo` |

Each choice starts off on a fresh installation and applies to all connected browsers for the current computer account. The extension popup reports the settings. Change them in the desktop app. A site pause or denied website access can prevent the player scripts from running.

## Connect a browser

1. Update Zap and the corresponding extension to 0.6.1 or later. Open the desktop app once and allow the extension on YouTube.
2. Open **Zap** from the browser toolbar, or **Zap for YouTube** in Safari. Choose **Allow SponsorBlock** if shown. Firefox Developer Edition can request [optional browsing activity permission](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/). Safari requests access to `sponsor.ajay.app`. A browser can use labeled chapters locally while that permission is missing.
3. Reload YouTube tabs opened before the update. New videos and the toolbar popup read the settings from Zap. Already playing videos normally sync within a minute. The player checks again before a later skip. A missing desktop connection turns skipping off.

## Chapters and timestamps

Zap reads explicit creator chapters exposed in the current watch page’s player metadata. Labels such as “Sponsor”, “Sponsored by Example” and “Paid promotion” indicate paid breaks. “Our merch” and “Self-promotion” indicate creator promotions. English labels must clearly identify a segment. A discussion such as “How sponsorships work” stays intact. A skip ends at the next chapter. An ambiguous label, automatic chapter, invalid timeline or final chapter without a following boundary cannot trigger a chapter skip.

When permission is available, Zap also uses [SponsorBlock timestamps](https://wiki.sponsor.ajay.app/w/API_Docs) for the enabled categories. The full video ID is compared locally. Standard watch URLs, embeds and Shorts need a compatible player. Unmarked, live, mismatched or excessively long segments can play through. Zap ignores intervals longer than ten minutes and plans covering at least half the video. Overlapping segments are merged. Seek back to replay a skipped segment.

## Privacy

Chapter titles and timestamps stay on the page. There is no screen capture, audio analysis or saved watch history. While at least one category is active and permission is granted, the lookup sends the first four hexadecimal characters of the video ID’s SHA-256 hash. SponsorBlock sees this prefix, the requested categories and your IP address. Multiple videos can share a prefix. Requests omit cookies and referrers. Zap submits no votes, segments or viewing statistics.

[SponsorBlock](https://sponsor.ajay.app/) community data is [licensed under CC BY-NC-SA 4.0](https://github.com/ajayyy/SponsorBlock/wiki/Database-and-API-License).

## Tests

Run `node browser/tests/sponsors.mjs` and `node browser/tests/youtube-response.mjs` for offline consent, category, chapter and playback checks. After building the native worker and extensions, run `node browser/tests/sponsors-chromium.cjs` with Playwright, `python3 -B browser/tests/firefox.py` with a test browser, and `CHECK_PLAYER=1 safari/build.sh` for in-memory WebKit playback checks. The fixtures use synthetic players and timestamps.
