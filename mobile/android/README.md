# Zap for Android

[Download Zap for Android 13 or later](https://github.com/IcarusMoth/Zap/releases/download/zap-android/Zap-Android.apk) · [Release files and checksums](https://github.com/IcarusMoth/Zap/releases/tag/zap-android)

Zap uses [Android’s VPN service](https://developer.android.com/develop/connectivity/vpn) for local DNS filtering. Allowed lookups use your network’s existing resolver. No hosted Zap server, root access, screen capture or Accessibility permission is needed.

## One-time setup

1. Open the APK on the device. Android may ask you to allow installs from the browser or file manager used to open it. You can revoke that source’s permission after setup. A development preview uses a different key. If one is installed, save any custom rules and uninstall it first.
2. Open Zap. Under **Updates**, tap **Allow Zap to install updates**, turn on **Allow from this source** for Zap and return. Leave **Automatic app updates** and **Daily filter updates** on. The app can update itself when [Android permits](https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams#setRequireUserAction(int)). Some devices require confirmation or restrict installs. Use the notification or **Review update** in Zap if prompted.
3. Tap **Enable protection**, approve the VPN request and allow notifications for the Stop action and update prompts. Android uses a single VPN slot. An existing VPN may disconnect.
4. Test a normal website over Wi-Fi and mobile data. A fresh system DNS lookup of `ads.pubmatic.com` should return a zero address and increase Zap’s counter. Use **Website rules** for exact hostname exceptions. Cached answers and existing connections may persist.
5. For automatic startup, select Zap in Android’s VPN settings and enable **Always-on VPN**. Leave **Block connections without VPN** off. The tunnel only routes DNS and enabling lockdown can interrupt normal connectivity.

To stop protection, turn off Always-on VPN first, then tap **Stop protection**. To stop background checks, turn off both update switches. You can revoke Zap’s installation permission in Android’s **Install unknown apps** settings without stopping blocklist updates.

## Filtering and privacy controls

- **Malware and phishing** is on by default. Zap checks exact hostnames locally against up to 8,000 signed entries from the [web threat feed](https://github.com/IcarusMoth/Zap/releases/download/zap-filters/Zap-web.json). Reports come from The Block List Project and Phishing.Database. Both lists must report a host for inclusion. A threat match blocks the hostname across apps using the VPN. A hostname outside the list can still be unsafe.
- **Fingerprinting hosts** is optional and starts off. It blocks four dedicated hostnames used by fingerprinting libraries. Some sign-in and fraud checks use these services. Shared script hosts remain available under this option.
- **Check a hostname** tests the active DNS rules locally without contacting that site. Explicit **Website rules** take precedence. The main screen counts blocked DNS requests during the current VPN session. DNS caches and retries mean those counts can differ from visible ads.
- **Local backup** saves a single copy of website rules and filtering switches on this device. Confirm before replacing, restoring or deleting the copy. Restore leaves update settings, download versions and VPN permission unchanged. Uninstalling Zap removes the backup.
- Share a single web address to **Zap · Clean link** to review it without recognized tracking parameters. Only **Copy clean link** writes to the clipboard. Zap never opens shared links. It leaves ambiguous or sensitive links, including recognized login, checkout and signed download links, alone.
- DNS filtering does not inspect page contents. Page overlays, cookie choices, script filtering and video skips need a compatible browser extension.

## Updates and privacy

Zap checks when opened and when protection starts, then uses Android’s network-aware job scheduler. It checks for app releases about every 12 hours and blocklists about daily, including when protection is off. Battery, connectivity and Android background limits may delay checks. Force-stopping the app can pause them until you reopen it.

- Zap downloads [Android releases](https://github.com/IcarusMoth/Zap/releases/tag/zap-android) over HTTPS. It verifies the signed update record, package name, newer version code, APK size, SHA-256 and installed signing certificate before submitting the update to Android. A separate offline key signs app metadata. Android may interrupt the VPN briefly during replacement. Zap requests a restart if protection was running and permission remains available.
- The [daily filter feed](https://github.com/IcarusMoth/Zap/releases/tag/zap-filters) has its own verification key. Zap checks signature, age, version, archive digest and format before switching lists. A failed refresh preserves existing rules. The threat list updates independently under the same daily switch and expires after ten days, including during an active session. Turning off threat protection stops those downloads. Each feed keeps a recovery copy subject to the same checks. If both copies fail, ad filtering uses the bundled lists and threat filtering waits for fresh data. **Refresh filters** checks both enabled feeds manually.
- GitHub receives the device’s IP address on download. Zap sends no browsing history, custom rules, account details or installation identifiers. Allowed DNS names are visible to the network resolver.
- Zap handles UDP DNS requests over a single virtual IPv4 route, including queries for IPv6 records. It cannot filter apps using independent encrypted DNS, all custom Private DNS settings, or ads served alongside content on the same hostname. TCP retries for truncated DNS replies are unsupported. Streaming compatibility allows two playback hosts unless you block them explicitly.

## Build and test

Use JDK 17 or 21, Android SDK platform 36 and build tools 36.0.0, Go, Python 3, Bash, curl and zip. Set `ANDROID_HOME` to your SDK. The first build or feed test caches [Bouncy Castle 1.87](https://central.sonatype.com/artifact/org.bouncycastle/bcprov-jdk15to18/1.87) from Maven Central. Each build checks its pinned SHA-256. Android and JVM tests use its Ed25519 verifier for both feeds. The APK includes its license under **Privacy and filter sources**. From the repository root run

```sh
bash mobile/android/tests/test-core.sh
bash mobile/android/tests/test-app-feed.sh
bash mobile/android/tests/test-feed.sh
bash mobile/android/build.sh
```

The filter test downloads both signed feeds. For offline tests, pass a directory containing fresh `Zap-filters.json`, `Zap-filters.zip` and `Zap-web.json` files. Add `--online` as the second argument for the live Java client. The Android workflow tests restoring local settings, loading both verified feeds and an in-place upgrade on disposable Android 13 and 16 emulators. It signs test APKs and a test manifest with temporary keys and supplies fixtures in place of HTTP downloads. It has read-only access and no release keys.

## Publishing an Android release

The default build creates a preview under `dist/Mobile`. Keep the production key, password and app seed outside the repository and CI. Keep protected backups. Never publish a preview or test fixture.

1. Increase `versionCode` and update `versionName` in `AndroidManifest.xml`. Check the version code exceeds the last published code. Run the tests above.
2. Set `ZAP_ANDROID_KEYSTORE` and `ZAP_ANDROID_PASSWORD_FILE` to absolute paths of owner-only files for the permanent certificate (alias `zap`, matching [fingerprint](release-cert.sha256)). Set `ZAP_APP_SEED` to the offline app signing seed file. Run `bash mobile/android/release.sh`. The script verifies the production signature and signs the Android manifest.
3. Update the dedicated `zap-android` GitHub prerelease. Keep it separate from the desktop latest release. Upload the verified `Zap-Android.apk` and `SHA256SUMS.txt` from the new versioned directory. Replace `Zap-android.json` last, after checking the published APK digest. Never reuse a version code for different bytes.
4. Run `bash mobile/android/tests/test-app-feed.sh dist/Mobile/android-VERSION-CODE --online` using that directory to verify the public manifest and APK against the release.
