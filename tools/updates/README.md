# Zap update verification

The desktop apps run their bundled ZapDNS worker in a separate update mode. The normal resolver never makes update requests. An automatic check is throttled for about 12 hours. The status command is offline. A manual check bypasses the time limit.

## Trust and recovery

The only release source is [IcarusMoth/Zap](https://github.com/IcarusMoth/Zap). The [daily workflow](../../.github/workflows/filters.yml) checks all four public inputs in a temporary directory. It publishes a data-only pre-release tagged `zap-filters`. Application packages use stable tags such as `v0.8.1`. The latest stable release must include both installers and `Zap-app.json`.

Zap verifies Ed25519 signatures with separate pinned public keys for each channel, then checks asset names, sizes and SHA-256 digests. GitHub Actions receives only the filter key. The application key stays offline from GitHub. These signatures are specific to the updater. They do not confer Apple notarization or Windows publisher trust. Install the first copy from a trusted source.

Filters must be no more than ten days old to activate. The resolver checks the active manifest at its existing 12-second policy interval. An interrupted download or invalid replacement leaves the previous working index in memory. With no usable signed pack at startup, Zap uses its bundled filters. Learned rules and exceptions remain separate. The browser bridge applies at most 4,096 changes against the bundled baseline. Safari changes are supplemental exact matches. Browser code and the compiled base rules are shipped with the app.

Turn off automatic updates under **Updates** to stop scheduled checks. A check that has already started can finish. To return to the built-in data, quit Zap after stopping Live DNS, move the `Updates` subfolder out of the Zap data directory, then relaunch. The data directory is `~/Library/Application Support/Zap` on Mac and `%LOCALAPPDATA%\Zap\DNS` on Windows. Keep the remaining files in place. Permanent system hosts entries are managed separately in Automatic protection.

## Browser threat data and reader hints

The daily workflow also builds `Zap-web.json` for the `zap-filters` prerelease. It selects active domains from [Phishing.Database](https://github.com/Phishing-Database/Phishing.Database) corroborated by at least one of [The Block List Project’s phishing and malware feeds](https://github.com/blocklistproject/Lists). The generator never opens the listed websites. It excludes private and shared suffixes, protected services and invalid names. Sites appearing in all three lists take priority. A deterministic sample fills the remaining space, up to 8,000 names. Attribution and the MIT grant travel inside the signed document.

Reader hints come from [the reviewed token list](web/markers.txt). Each is a short literal word or hyphenated identifier. The client rejects selectors, URLs, scripts, additional fields, invalid signatures, rollbacks and data older than ten days. Browser messages contain only the version, hostnames and up to 48 tokens in fewer than 240 KB. An unavailable browser feed leaves the primary filters and application updates independent.

To reproduce the daily build, use an empty absolute `STAGE` directory, the release signing directory `KEYS`, and the same Go toolchain as the DNS worker. Run from the repository root after building the DNS worker.

```sh
(cd dns && go test ../tools/updates/web/main.go ../tools/updates/web/main_test.go)
(cd dns && go run ../tools/updates/web/main.go -output "$STAGE/Zap-web-input.json")
go run tools/updates/main.go -mode web -keys "$KEYS" -assets "$STAGE"
(cd dns && ZAP_WEB_VERIFY_FILE="$STAGE/Zap-web.json" go test -count=1 -run '^TestWebPublished$' -v .)
```

Upload only `Zap-web.json` to the `zap-filters` prerelease. Keep `Zap-web-input.json` out of release assets.

## Startup across upgrades

The Mac installer replaces `~/Applications/Zap.app` in place. On first launch, Zap checks for a previous login item pointing to that exact app and transfers it to `~/Library/LaunchAgents/personal.zap.desktop.login.plist`. It leaves unrelated entries alone. If macOS can’t resolve an old entry, check Login Items and enable startup in the installed Zap. The per-user job opens the current app once at login. It does not restart Zap after Quit. Disable launch at login in Zap to remove the job. Neither update completion nor recovery turns a disabled preference back on.

Windows uses a single per-user **Zap Desktop** startup value. Setup replaces the app at its existing path. Both platforms guard against concurrent starts before desktop protection begins.

## Mac release identity

Zap 0.7.3 introduced a dedicated desktop code-signing certificate. The certificate and identifier form the app’s [designated requirement](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/). macOS controls Accessibility. This self-signed certificate supplies continuity across updates without adding a trust anchor. It does not confer notarization or bypass Gatekeeper.

The new Live DNS helper pins the exact Zap certificate, the desktop identifier, a protocol version and the enrolling user. The client checks the helper identity as well. The privileged setup checks the staged file digest before installing it. No private key or network access is needed by the helper. Development builds without the release certificate use individual code hashes. A necessary helper replacement requires changing the protocol prefix in `mac/RouteProtocol.swift` and one administrator approval. Changing the certificate requires an explicit migration and can require a fresh Accessibility grant.

For official builds, export `ZAP_MAC_SIGNING_DIR` pointing to the private directory outside the checkout with `desktop-key.pem` and `desktop-cert.pem` (owner-only permissions). Keep an encrypted offline backup and reserve the key for reviewed Zap releases. Export `ZAP_RCODESIGN` pointing to the [apple-codesign 0.29.0](https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign%2F0.29.0) macOS universal executable. The signing script checks the executable digest, signs offline and verifies all architectures with Apple’s tools. The release certificate fingerprint is public. The private key stays on the release machine and is separate from the manifest keys.

The regular Mac package builder checks the pinned identity. Local builders without these credentials can set `ZAP_DEVELOPMENT_PACKAGE=1` for ad hoc test packages. Never publish a development package to the official channel. Verify the new and previous signed bundles with `python3 -B tools/installer/sign-desktop.py path/to/Zap.app`. Confirm that an in-place upgrade retains Accessibility, reuses the installed helper and resumes Live DNS. Check that rejected signatures, disabled startup and canceled installs remain safe.

## Release procedure

Keep both seeds outside the checkout and back them up securely. The existing public keys are in [release_keys.go](../../dns/release_keys.go). The initial command `go run tools/updates/main.go -mode init -keys "$KEYS"` creates two files with user-only access and refuses to replace existing public keys. For a new fork use your own repository identifiers and keys. A key rotation requires a trusted application release.

Set `ZAP_FILTER_SEED` as an Actions secret with the contents of `filters.seed`. The workflow runs at 05:37 UTC and supports manual dispatch on main. It replaces the data archive before replacing the signed manifest. A transitory mismatch will be rejected. If a feed changes beyond the configured bounds, review the difference and refresh the checked-in snapshots before resuming publication.

For an app release, align the worker, desktop, extension and installer versions. Run the [build and test steps](../../README.md#development) and verify both installers. Copy only those two installers to an empty release directory. With `KEYS` pointing at the private signing folder and `RELEASE` at that directory, sign and publish the exact tested files.

```sh
version=0.8.1
go run tools/updates/main.go -mode app -version "$version" -keys "$KEYS" -assets "$RELEASE"
gh release create "v$version" --repo IcarusMoth/Zap --target main --latest --title "Zap $version" \
  "$RELEASE/Zap-app.json" "$RELEASE/Zap-$version-macOS-Universal.pkg" \
  "$RELEASE/Zap-$version-Windows-x64-Setup.exe"
```

Publish fixes under a higher version. Changing the files at an existing version will fail the update client's rollback checks. Verify a first install and an upgrade on each target platform before broad deployment.
