# Zap Web for Firefox on Android

[Download the unsigned test package](https://github.com/IcarusMoth/Zap/releases/download/zap-firefox-android/Zap-Firefox-Android.xpi). It targets Firefox for Android 144 or newer. The [Android DNS app](../android/) can run separately, including while the browser extension is absent.

## Try it for free

This GitHub preview supports a **temporary Firefox session**. A regular, persistent Firefox release install requires [Mozilla signing](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/). Opening this unsigned XPI in release Firefox directly will fail. No signing or security setting changes are needed for the temporary test.

1. On your computer, install [Mozilla web-ext and Android platform tools](https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/). Use an Android emulator or a test device with Firefox installed. Follow Mozilla’s Android and Firefox USB debugging setup. Authorize only your own computer.
2. Unzip the XPI into an empty folder. Open a terminal there, beside `manifest.json`. Run `adb devices` to find the device ID, then replace `DEVICE_ID` below.

```sh
web-ext run --target=firefox-android --android-device=DEVICE_ID --firefox-apk=org.mozilla.firefox
```

3. Keep the session running. Open a new article in Firefox, then open **Extensions → Zap Web** and check **Activity and diagnostics**. The extension can read and change HTTP and HTTPS pages where Firefox grants it access.
4. Stop the development session to remove the temporary add-on. Turn off USB debugging afterward. Repeat with the latest XPI to update the extension and its built-in request lists. See [Mozilla's temporary installation instructions](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/#test-in-firefox-for-android).

## Controls and data

- Zap blocks ad requests and hides matching slots, labeled inline ad frames and supported prompts asking you to disable your ad blocker. The reader can preserve text the page has already displayed. It cannot retrieve missing text. The article switch is per site.
- Privacy controls include automatic cookie refusal when supported, Global Privacy Control, tracking link cleanup and optional fingerprinting script blocking. The network and page privacy signals are enabled by default.
- **Pick an element** arms your next tap for 15 seconds. Choose **Until reload**, **Always** or **Similar**. Persistent selections require confirmation. Rules, preferences and activity stay local to Firefox, and temporary session data may be lost when testing ends. The extension has no native messaging or desktop sync.
- **YouTube sponsors** has separate switches for paid sponsorships and creator promotions. Labeled chapters work locally. Both categories and **Community timestamps** start off. Community queries require an enabled category and Firefox’s optional browsing activity permission. [SponsorBlock](https://sponsor.ajay.app/) then sees your IP, selected categories and a four-character video hash prefix. The full ID stays local. Timestamp data is licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
- Zap checks GitHub for signed threat domains and reader markers at most every 12 hours while running. The check sends no page or account information. GitHub sees your IP. Invalid or older updates are rejected. Data older than ten days expires on recheck. Bundled ad lists continue to work offline.

## Build and test

Run from the repository root with Python 3.10+, Node 22+, Firefox and Mozilla web-ext. Set `FIREFOX` to the desktop Firefox executable if needed. Use an empty extraction folder for each build.

```sh
python3 -I -B mobile/firefox-android/build.py
unzip dist/Mobile/Zap-Firefox-Android.xpi -d .build/firefox-android
web-ext lint --source-dir .build/firefox-android
node mobile/firefox-android/verify.cjs .build/firefox-android
python3 -I -B mobile/firefox-android/firefox.py
```

Pass a current public `Zap-web.json` file as a second argument to the Node test to check it against the packaged public key. The Firefox integration test loads the unmodified XPI in an isolated desktop Gecko profile using loopback fixtures. It loads a separate instrumented copy for the popup, touch and video tests. These checks do not verify Android hardware or Firefox’s mobile toolbar integration.
