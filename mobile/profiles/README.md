# Automatic DNS filtering for iPhone and iPad

Use the free [sing-box MT app](https://apps.apple.com/us/app/sing-box-mt/id6785326793) on iOS or iPadOS 15 or later with sing-box 1.14.13 or newer. Zap filters DNS on your device. No Mac, developer membership or hosted DNS server is required.

## Connect once

1. Install sing-box MT. On a computer, [download the setup page](https://github.com/IcarusMoth/Zap/releases/download/zap-ios/Setup.html), open it in a browser and scan the **Zap** QR code with your phone. If you prefer, enter one of the addresses below in sing-box under **Profiles → + → Create Manually**.
2. Choose **Remote**. Leave **Auto Update** on, set **Auto Update Interval** to **60 minutes** and tap **Create**. If you previously imported a local JSON file, create a new Remote profile once. Opening a JSON file as Local does not subscribe to future configuration changes.
3. Select the new profile, leave **Include All Networks** off, connect and approve the VPN request. This can disconnect an existing VPN. The first connection needs internet access to download the initial rules.
4. Confirm normal browsing on Wi-Fi and cellular. A system DNS lookup for `ads.pubmatic.com` should return a name error. Once the new profile works, you can remove the old local profile.

**Zap** includes the Maximum ad list and its designated subdomains. It also blocks exact hostnames reported by multiple phishing and malware lists. A threat report alone never blocks the parent domain or other subdomains. Existing remote subscribers receive this protection on the next successful rule update.

```text
https://github.com/IcarusMoth/Zap/releases/download/zap-ios/Zap.json
```

**Zap Light** uses the smaller Expanded ad list with exact hostnames only. It skips the threat list.

```text
https://github.com/IcarusMoth/Zap/releases/download/zap-ios/Zap-Light.json
```

## What updates automatically

GitHub publishes the tested [iOS release](https://github.com/IcarusMoth/Zap/releases/tag/zap-ios) after the daily filter refresh and when the profile implementation changes on main. Only changed files are replaced. While connected, sing-box checks the [Remote profile](https://sing-box.sagernet.org/en/docs/clients/general/) at the selected interval and [blocklists](https://sing-box.sagernet.org/en/docs/configuration/rule-set/) every 12 hours. iOS suspension, offline periods and GitHub availability can delay checks. After the first successful download, cached rules survive failed refreshes and restarts. No ongoing manual imports are needed.

The profile checks cover settings, including DNS and VPN routing. Subscribe only if you trust this repository. The GitHub workflow verifies both signed feeds before publishing. If either fails validation, the last published files stay available. The client downloads the profiles and rule sets over HTTPS and does not check Zap’s desktop signature on the phone. These updates do not install apps or renew a separate Safari extension.

## Privacy and recovery

The supplied profiles route only two virtual DNS addresses through the VPN interface. They use the existing system resolver for allowed names and contain no external proxy. The rule cache stores lists. Persistent DNS answer caching and engine logging are disabled. Your DNS provider can see allowed requests, and GitHub sees your IP address when downloading public files. The third-party client has its own privacy settings.

Both profiles allow two playback hostnames across apps. They cannot tell when a player is active. This can let some ads through. Apps with separate resolvers, ads served with content and blank ad spaces may remain. If connectivity fails, disconnect and disable any automatic connection in sing-box MT. Try Zap Light if the main list breaks a service. To stop all updates, remove the Remote profile.

The published [NOTICE.txt](https://github.com/IcarusMoth/Zap/releases/download/zap-ios/NOTICE.txt) includes the ad and threat sources and license terms. Keep it with redistributed profiles and rule sets.

## Build and verify

The [publication workflow](../../.github/workflows/ios-profiles.yml) uses Python 3.10+, OpenSSL 3 or newer, [Go](../../dns/go.mod) and a checksum-pinned sing-box CLI. The build checks both Ed25519 signatures and the archive digest, validates all entries, then compiles and decodes both lists to verify matching scope. The shared desktop validator excludes public suffixes and protected services from threat data. Browser-only markers never become DNS rules.

From the repository root, set `ENGINE` to the trusted sing-box executable. Put the current public `Zap-filters.json`, `Zap-filters.zip` and `Zap-web.json` from [daily filters](https://github.com/IcarusMoth/Zap/releases/tag/zap-filters) in `feed/`. Run

```sh
python3 -B mobile/profiles/build.py --feed feed --sing-box "$ENGINE" --output dist/ios-feed/Zap-iOS-DNS.zip
python3 -B mobile/profiles/test_profiles.py --feed feed --sing-box "$ENGINE" --assets dist/ios-feed
python3 -B mobile/profiles/test_refresh.py --sing-box "$ENGINE" --assets dist/ios-feed
```

Omit `--feed feed` for offline tests with the repository’s ad lists alone. Without `--sing-box`, the build script creates only the setup archive under `dist/Mobile`. The runtime tests use loopback listeners, simulated DNS answers and temporary caches. The workflow also verifies all public downloads and runs a fresh-cache test against the live HTTPS URLs. No test changes the host’s DNS or starts a real VPN.
