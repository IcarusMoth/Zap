# Zap for iPhone and iPad

[Download the Xcode source archive](https://github.com/IcarusMoth/Zap/releases/download/zap-ios-safari/Zap-Safari-Xcode.zip). This preview targets iOS and iPadOS 17 or newer. Use Safari 18 or newer for [page-world scripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_scripts#browser_compatibility) such as the page-level privacy signal and early video filtering.

- **Zap Rules** provides Safari’s network and cosmetic content blocker. The app displays its status and can reload the bundled rules.
- **Zap Web** runs on websites you allow. It clears recognized ad-blocker prompts, handles cookie choices, cleans links, hides sponsored items, and can open a reader when articles are obscured or shortened. The reader uses text already rendered in the tab. It cannot retrieve missing content from a publisher.
- In Safari’s page menu, open **Zap Web** to change site, privacy and playback settings or to check page activity. **Pick an element** arms the next tap for 15 seconds. Choose **Until reload**, **Always** or **Similar**. Persistent rules require confirmation. Tap **Undo** immediately or remove a saved rule from the picker on that site.

These extensions work in Safari. They do not inspect other apps, capture your screen, or require a DNS server. The [device-wide filter profiles](https://github.com/IcarusMoth/Zap/tree/main/mobile/profiles) work separately. Safari preferences and picker rules stay on this device.

## Install with a free Apple account

A Mac with Xcode and a connected device are required. Apple’s [Personal Team provisioning](https://developer.apple.com/help/account/basics/about-your-developer-account) expires after seven days. Rebuild and reinstall from Xcode to renew it. No paid developer membership or self-hosted DNS server is required.

1. Extract the entire archive. Keep the shared filters and browser sources alongside the project. Add your Apple account to Xcode and pair your device. Enable [Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device) if prompted.
2. Open `Zap-Safari/mobile/safari-ios/Zap.xcodeproj`. Select your Personal Team and automatic signing for **Zap**, **ZapRules** and **ZapWeb**. If the default identifier is taken, put `ZAP_BASE_ID = personal.zap.youruniqueid` with your own unique identifier in `mobile/safari-ios/build/Personal.xcconfig`. The extensions add `.rules` and `.web` automatically. Keep personal signing changes local.
3. Select the **Zap** scheme and your device, then choose **Product → Run**.
4. Open [Safari extension settings](https://support.apple.com/guide/iphone/get-extensions-iphab0432bf6/ios) in **Settings → Apps → Safari → Extensions**. On iOS 17, Safari appears directly under Settings. Enable **Zap Rules** and **Zap Web** separately. Allow Zap Web on the sites you choose. Granting access to all sites allows it to read and change each page.
5. Reopen the app, check that **Zap Rules** shows **Enabled**, and tap **Reload rules**. Refresh existing tabs. Check **Zap Web → Activity and diagnostics** on an allowed site. Some Safari versions limit network rules, including the Global Privacy Control header.

## Data and updates

- Zap Web periodically checks GitHub for a signed list of threat domains and reader markers, at most twice daily while the extension can run. GitHub sees the request and your IP address. The request is independent of the page you visit. The extension checks the signature, size, age, repository, channel and format before using the data. The threat switch controls blocking. An expired feed is discarded on recheck.
- The content blocker and extension code are bundled at build time. To update those, download a new archive and rebuild. Reloading rules in the app applies the installed bundle.
- The YouTube sponsor and creator promotion switches use labeled chapters on the website. Both start off. **Community timestamps** separately opts in to [SponsorBlock](https://sponsor.ajay.app/), which receives your IP address, selected categories and a four-character hash prefix. The full video ID stays local. Lookups require an enabled category and permission and skip private tabs. SponsorBlock contributions are licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Other credits appear in the app and the extension.

## Verify and package

From the extracted `Zap-Safari` folder or the repository root, use Xcode 16.2 or a compatible newer version with the iOS SDK installed.

```sh
CHECK_RULES=1 bash mobile/safari-ios/build.sh
python3 -I -B mobile/safari-ios/package.py
```

The unsigned build checks the iPhone and iPad binaries, both extensions, rule inputs, script resources and signature verification. The optional rule check compiles the list in an isolated macOS WebKit store and exercises the packaged page scripts in a phone-sized WebKit view. The deterministic source package is written to `.build/ios81/Zap-Safari-Xcode.zip`. Packaging rejects signing identifiers in the shared project.

For the worker tests, use Node 22 or newer. Add `TOUCH=1` with Playwright and Chromium installed to exercise a phone-sized viewport with touch input and simulated browser APIs.

```sh
node mobile/safari-ios/test.cjs mobile/safari-ios/build/DerivedData/Build/Products/Release-iphoneos/Zap.app/PlugIns/ZapWeb.appex
```

These checks do not verify Personal Team provisioning, Safari grants or on-device behavior.
