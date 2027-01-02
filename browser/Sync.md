# Private settings sync

Zap works without an account. By default Chrome, Edge and Firefox Developer Edition exchange rules with the local desktop bridge. A separate opt-in connects desktop installations through a private GitHub repository.

## What syncs

- Browser protection preferences, including privacy and additional media switches
- Shared rules for hiding elements, blocking learned sources and disabling learned sources

The store excludes browsing history, article text, full URLs, account credentials, DNS logs, desktop covers, system exceptions, site pauses and the desktop's two SponsorBlock switches. Safari's interactive settings and picker rules stay in Safari.

Zap uses the Go standard library's AES-256-GCM with a fresh random nonce for every write and binds the ciphertext to the repository name. Only the encrypted file `vault.zap` is uploaded. GitHub can see the account, IP address, file sizes and commit times. Rule names can identify sites once decrypted. Keep the key, local files and device backups private. The local settings directory contains readable working files.

## Connect a computer

1. Install GitHub CLI and sign in as the repository owner on this computer. Create an empty private repository named `Zap-Sync`. Keep it separate from your application source. The client checks the account, ownership and private status before each exchange.
2. From the installed app run `ZapDNS --sync-init OWNER/Zap-Sync`. Replace OWNER with the account login. On macOS the executable is `~/Applications/Zap.app/Contents/MacOS/ZapDNS`. On Windows use `ZapDNS.exe` beside `Zap.exe`. For an isolated GitHub CLI account, include the absolute CLI configuration directory as a final argument.
3. Back up `sync-key.bin` securely. The settings directory is `~/Library/Application Support/Zap` on Mac and `%LOCALAPPDATA%\Zap\DNS` on Windows. Losing every copy of the key makes the remote data unreadable.
4. On another device authenticate the same owner and copy only the key through a secure channel to the same settings directory before running the initialization command. Restrict access to the user account. On Mac use `chmod 600` on that file. Never commit the key or configuration.

Zap checks at launch and about every 15 minutes while the desktop app is running. Changes are merged per preference and rule. If both devices edited one item since the previous successful check, the local edit takes precedence during its next successful exchange. A conflicting remote write makes the client retry on the next check. Offline edits stay local until a successful exchange. Only changes cause a commit. View the last successful check under **Activity and diagnostics** in the browser toolbar.

## Backup and recovery

Run `ZapDNS --sync-now` to check immediately. Run `ZapDNS --sync-off` on each device to disconnect. This keeps the local key, rules and GitHub history. A new repository or lost credentials require explicit setup.

Use **Back up rules** in the toolbar before a reset. **Restore** replaces the shared rules and browser preferences from one local snapshot, saving the previous state in `browser-before-restore.json`. Restart or reload open tabs to refresh filtering. Restored changes can propagate to connected computers. The equivalent commands are `ZapDNS --rules-backup` and `ZapDNS --rules-restore`. Desktop window covers have separate local backup controls.
