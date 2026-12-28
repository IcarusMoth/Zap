# Local DNS and rule sharing

The ZapDNS binary runs in two modes. The desktop controller launches the loopback resolver with explicit flags. A supported browser launches a separate short-lived copy for one native message. The browser process mode opens no DNS socket and changes no network settings.

## Rule files

Zap stores these files next to the worker's learned rules, under the current account. macOS uses `~/Library/Application Support/Zap` and Windows uses `%LOCALAPPDATA%\Zap\DNS`.

| File | Writer | Scope |
|---|---|---|
| `sponsor-mode.txt` | Desktop | Read-only to extensions. One line holding `off`, `on` for paid only, `selfpromo` for creator promotions only, or `both`. No video IDs or titles. |
| `exceptions.txt` | Desktop | Exact domain, optionally followed by a space and a Unix expiry in seconds. An omitted expiry or zero means permanent. |
| `browser-rules.json` | Native bridge | Validated per-site selector and source edits, including ignored sources. |
| `shared-hosts.txt` | Native bridge | Eligible browser domains. Path-only rules and CSS stay in browser profiles. |
| `desktop-hosts.txt` | Desktop | Verified picker hosts. |
| `learned-dns.txt` or Windows `learned-hosts.txt` | Resolver | Concrete ad hosts learned through DNS and confirmed desktop Zaps. |

Domain files accept up to 16,384 lower-case names and 5 MiB each. The resolver checks modification metadata every 12 seconds and refreshes on control requests. It validates a complete policy before replacing the live one. An active exact exception takes precedence over pinned, learned, imported and alias-based blocks. Expiry is evaluated on matching lookups. Previously cached DNS responses may take longer to expire.

Removing a browser rule removes its derived import after sync, provided no other browser rule still supplies that domain. A host independently identified by the resolver, explicitly zapped on desktop or included in a bundled list can still be blocked. Use an exact exception for a deliberate override. Hosts-file rules are managed by the desktop app.

Known ad-delivery labels can include deployment qualifiers and numbered shards. Additional browser-corroborated labels require a matching browser rule or picker entry. Two distinct numbered aliases on one parent domain pointing to known ad infrastructure can establish a numbered family such as `auction-01.publisher.org` and `auction-02.publisher.org`. Only specific auction and video-ad labels participate. Family evidence expires with the resolver session. Concrete matches persist. The resolver never writes a list of ordinary lookups.

## Control pipe

When launched with `-control`, the resolver writes `READY <port>` and consumes newline-delimited commands. A parent should send one request at a time and match the returned host.

| Request | Result |
|---|---|
| `ZAP <host>` | `BLOCKED <host>` after checking a bundled rule or saving and rereading the learned rule. Otherwise `REJECTED <host>`. |
| `CHECK <host>` | `ALLOWED <host>` for an active exception, `BLOCKED <host>` for a confirmed rule or import, otherwise `UNKNOWN <host>`. This does not learn a new host. |
| `RELOAD` | `RELOADED` after policy refresh and save or `RELOAD_ERROR` on failure. |
| `STOP` or EOF | Shut down and flush pending changes. |

Both canaries are synthetic. `health.zap.invalid` returns 127.0.0.42 for an A query. `blocked.zap.invalid` checks the immutable ad index and returns 0.0.0.0. A damaged index fails the probe. Neither canary is sent to an upstream resolver.

## Native messaging

The desktop registers `com.zap.desktop` for the Zap extension. The bridge accepts one UTF-8 JSON request and returns one response. Each has a 32-bit length prefix in the byte order of the supported Macs and Windows PCs, with a 1,000,000-byte application limit. See the [Chrome protocol](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), [Firefox launch arguments](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging) and [Edge registration](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging).

```json
{"v":1,"edits":["hide\tpublisher.org\taside.promo","block\tpublisher.org\thttps\tadverts.publisher.org\timage\t"]}
```

An empty edit list reads the latest snapshot. Accepted operations are `hide` and `remove` for selectors, plus `block` and `ignore` for network rules. Network rows carry the site, scheme, host, resource role and a fixed ad path prefix or an empty final field. The bridge validates sources and selector syntax, merges profile edits under an exclusive file lock and returns `ok`, `rows`, `blocked` and `allowed`. The maximum is 4,096 rows. The optional `partial` flag indicates a shortened domain export. DNS filtering remains active beyond the browser limit.

## Verification

Run from the project root. The DNS tests use temporary loopback sockets. Native messaging tests isolate their rules in temporary directories. No adapter, system hosts file or browser profile is modified.

```sh
cd dns
source env.sh
go test -race -count=1 .
go test -v -run 'TestNativeStdio|TestInvalidNativeFrames|TestConcurrentBrowserProfiles|TestBrowserGrammarParity|TestBrowserWorkerRoundTrip|TestLivePolicyWire' .
go vet .
```

With Node available, the grammar test compares the actual JavaScript and Go policies. Subprocess tests exercise framed standard input and output with Chromium and Firefox launch arguments. Further tests cover malformed frames, simultaneous profile writes, desktop and browser rule changes, expired and removed exceptions, storage failures, adaptive detection and UDP/TCP canary answers. A Windows cross-build verifies compilation. It cannot establish that a live browser launches the installed host or that changing network adapters restores DNS correctly.
