# Zap update verification

The desktop apps run their bundled ZapDNS worker in a separate update mode. The normal resolver never makes update requests. An automatic check is throttled for about 12 hours. The status command is offline. A manual check bypasses the time limit.

## Trust and recovery

The only release source is [IcarusMoth/Zap](https://github.com/IcarusMoth/Zap). The [daily workflow](../../.github/workflows/filters.yml) checks all four public inputs in a temporary directory. It publishes a data-only pre-release tagged `zap-filters`. Application packages use stable tags such as `v0.7.2`. The latest stable release must include both installers and `Zap-app.json`.

Zap verifies Ed25519 signatures with separate pinned public keys for each channel, then checks asset names, sizes and SHA-256 digests. GitHub Actions receives only the filter key. The application key stays offline from GitHub. These signatures are specific to the updater. They do not confer Apple notarization or Windows publisher trust. Install the first copy from a trusted source.

Filters must be no more than ten days old to activate. The resolver checks the active manifest at its existing 12-second policy interval. An interrupted download or invalid replacement leaves the previous working index in memory. With no usable signed pack at startup, Zap uses its bundled filters. Learned rules and exceptions remain separate. The browser bridge applies at most 4,096 changes against the bundled baseline. Safari changes are supplemental exact matches. Browser code and the compiled base rules are shipped with the app.

Turn off automatic updates under **Updates** to stop scheduled checks. A check that has already started can finish. To return to the built-in data, quit Zap after stopping Live DNS, move the `Updates` subfolder out of the Zap data directory, then relaunch. The data directory is `~/Library/Application Support/Zap` on Mac and `%LOCALAPPDATA%\Zap\DNS` on Windows. Keep the remaining files in place. Permanent system hosts entries are managed separately in Automatic protection.

## Startup across upgrades

The Mac installer replaces `~/Applications/Zap.app` in place. On first launch, Zap checks for a previous login item pointing to that exact app and transfers it to `~/Library/LaunchAgents/personal.zap.desktop.login.plist`. It leaves unrelated entries alone. If macOS can’t resolve an old entry, check Login Items and enable startup in the installed Zap. The per-user job opens the current app once at login. It does not restart Zap after Quit. Disable launch at login in Zap to remove the job. Neither update completion nor recovery turns a disabled preference back on.

Windows uses a single per-user **Zap Desktop** startup value. Setup replaces the app at its existing path. Both platforms guard against concurrent starts before desktop protection begins.

## Release procedure

Keep both seeds outside the checkout and back them up securely. The existing public keys are in [release_keys.go](../../dns/release_keys.go). The initial command `go run tools/updates/main.go -mode init -keys "$KEYS"` creates two files with user-only access and refuses to replace existing public keys. For a new fork use your own repository identifiers and keys. A key rotation requires a trusted application release.

Set `ZAP_FILTER_SEED` as an Actions secret with the contents of `filters.seed`. The workflow runs at 05:37 UTC and supports manual dispatch on main. It replaces the data archive before replacing the signed manifest. A transitory mismatch will be rejected. If a feed changes beyond the configured bounds, review the difference and refresh the checked-in snapshots before resuming publication.

For an app release, align the worker, desktop, extension and installer versions. Run the [build and test steps](../../README.md#development) and verify both installers. Copy only those two installers to an empty release directory. With `KEYS` pointing at the private signing folder and `RELEASE` at that directory, sign and publish the exact tested files.

```sh
version=0.7.2
go run tools/updates/main.go -mode app -version "$version" -keys "$KEYS" -assets "$RELEASE"
gh release create "v$version" --repo IcarusMoth/Zap --target main --latest --title "Zap $version" \
  "$RELEASE/Zap-app.json" "$RELEASE/Zap-$version-macOS-Universal.pkg" \
  "$RELEASE/Zap-$version-Windows-x64-Setup.exe"
```

Publish fixes under a higher version. Changing the files at an existing version will fail the update client's rollback checks. The installer must reauthorize any platform-specific helper bound to the previous build. Verify a first install and an upgrade on each target platform before broad deployment.
