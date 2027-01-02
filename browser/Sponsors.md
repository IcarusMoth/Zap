# Media skips

In Zap on Mac, use the home window or choose **YouTube skips** from the lightning bolt menu. Windows has the same choices in **Open Zap** and the tray menu.

| Setting | What it skips |
|---|---|
| Paid sponsorships | Clearly labeled sponsor breaks and community segments marked `sponsor` |
| Creator promotions | Clearly labeled self-promotion, such as a merch plug, and community segments marked `selfpromo` |

Each choice starts off on a fresh installation and applies to all connected browsers for the current computer account. The extension popup reports the settings. Change them in the desktop app. A site pause or denied website access can prevent the player scripts from running.

## Connect a browser

1. Update Zap and the corresponding extension to 0.6.1 or later. Open the desktop app once and allow the extension on YouTube.
2. Open **Zap** from the browser toolbar, or **Zap for YouTube** in Safari. Choose **Allow SponsorBlock** if shown. Firefox Developer Edition can request [optional browsing activity permission](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/). Safari requests access to `sponsor.ajay.app`. A browser can use labeled chapters locally while that permission is missing.
3. Reload YouTube tabs opened before the update. New videos and the toolbar popup read the settings from Zap. Already playing videos normally sync within a minute. The player checks again before a later sponsor skip. A missing desktop connection turns off paid and creator skips and community lookups.

## Chapters and timestamps

Zap reads creator chapters in YouTube’s player metadata. Labels such as “Sponsor”, “Patrocinio”, “Werbung” and “広告” indicate paid breaks. “Our merch” and “Self-promotion” indicate creator promotions. A discussion such as “How sponsorships work” stays intact. A skip ends at the next chapter. Zap ignores ambiguous labels, automatic chapters and invalid timelines. Only a short final outro can use the end of the video as its boundary.

The browser also has settings for intros, outros, recaps and like or subscribe reminders. These start on and work with labeled chapters even when community lookups are off. On podcast and video pages, Zap can use timed chapter cues an HTML player already makes available. It ignores captions and disabled tracks. Paid breaks and creator promotions still require the matching desktop choice.

When a desktop skip category and browser permission are both active, Zap also uses [SponsorBlock timestamps](https://wiki.sponsor.ajay.app/w/API_Docs) on YouTube. A lookup can include the enabled [community categories](https://wiki.sponsor.ajay.app/w/Guidelines) for intros and intermissions (`intro`), end credits (`outro`), recaps and previews (`preview`), and interaction reminders (`interaction`). The full video ID is compared locally. Standard watch URLs, embeds and Shorts need a compatible player.

Live, unmarked or mismatched segments can play through. Zap ignores intervals longer than ten minutes and plans covering at least half the video. It merges overlapping YouTube segments. Select **Undo skip** within seven seconds or seek back to replay the segment.

## Playback controls

The browser can hide recognized end screens and promotional overlays and mute marked commercial breaks. Zap restores sound when the marker clears and leaves an existing mute in place. A timeout limits muting if a player leaves a stale marker. Commercials embedded in an unmarked stream can still play.

With compatibility enabled, a supported streaming player can renew its existing temporary access when playback stalls. Zap can also retry a direct, same-site media file once after a network error and resume at the previous position. This retry excludes live streams, encrypted players and URLs with query parameters.

## Privacy

Chapter titles and timestamps stay on the page. There is no screen capture, audio analysis or saved watch history. With a desktop category active and permission granted, a YouTube lookup sends the first four hexadecimal characters of the video ID’s SHA-256 hash. SponsorBlock sees this prefix, the requested categories and your IP address. Multiple videos can share a prefix. Requests omit cookies and referrers. Zap submits no votes, segments or viewing statistics.

[SponsorBlock](https://sponsor.ajay.app/) community data is [licensed under CC BY-NC-SA 4.0](https://github.com/ajayyy/SponsorBlock/wiki/Database-and-API-License).

## Tests

Run `node browser/tests/sponsors.mjs`, `node browser/tests/media.mjs`, `node browser/tests/playback-session.mjs`, `node browser/tests/youtube-player.mjs` and `node browser/tests/youtube-response.mjs` for offline consent, category, chapter and playback checks. After building the native worker and extensions, run `node browser/tests/media-chromium.cjs` and `node browser/tests/sponsors-chromium.cjs` with Playwright, `python3 -B browser/tests/firefox.py` with a test browser, and `CHECK_PLAYER=1 safari/build.sh` for in-memory WebKit playback checks. The fixtures use synthetic players and timestamps.
