# Automatic ad host pack

[automatic.txt](automatic.txt) contains exact ASCII names for the desktop hosts rules and browser companion. Each line names one host. Only the generated data and [attribution](NOTICE.txt) need to ship with an app. Generation needs Python 3 and the standard library. It never writes the system hosts file, inspects installed apps or captures network traffic.

## Scope

The [EasyList ad-server source](https://github.com/easylist/easylist/blob/master/easylist/easylist_adservers.txt) is a browser list. Zap considers only plain host rules without path, option, wildcard or exception syntax. The [AdAway default blocklist](https://github.com/AdAway/adaway.github.io/blob/master/hosts.txt) adds known subdomains, including mobile app services. Both original source files are retained unmodified in gzip archives under their respective [licenses](NOTICE.txt).

The generator selects exact names with ad-serving labels, or exact AdAway entries under an eligible EasyList or curated advertising network. It excludes many telemetry, account, update, shared infrastructure and app-service names. [extra.txt](extra.txt) contains reviewed auction, tag and creative delivery endpoints. The original manual entries are included. Dedicated Google tag hosts are documented in [Google's publisher tag guide](https://developers.google.com/publisher-tag/guides/general-best-practices). Prebid documents the OpenX [publisher-specific delivery endpoint format](https://docs.prebid.org/dev-docs/bidders/openx.html).

A host can serve more than one function. Check for breakage when enabling a rule pack. The source filters cannot establish which ad host a particular live application contacted. Exact hosts do not cover arbitrary subdomains, first-party delivery paths, embedded content or cached creatives.

## Build a filter update

Run these commands from the project root. The first uses the four current upstream lists. The second reproduces the checked-in packs offline. Each writes a separate ZIP containing only the four filter files and their attribution.

```sh
python3 -B shared/refresh_feed.py --output dist/filters.zip
python3 -B shared/refresh_feed.py --offline --output dist/filters-pinned.zip
python3 -B shared/test_refresh_feed.py
```

The refresh runs the existing generators in a temporary directory. It leaves the source snapshots, installed filters and personal rules untouched. It checks hostname syntax, ordering, critical coverage and consistency across the four lists. It rejects protected update domains and any pack where removals exceed 15% or additions and removals together exceed 30% of its checked-in host count. A failed run preserves the previous ZIP. Review a rejected change before refreshing the checked-in baseline with the commands below.

The ZIP still needs a signed update manifest for delivery. The SHA-256 value printed by the tool identifies the exact bytes to sign.

## Verify and update the baseline

From the project root run these offline checks.

```sh
python3 -B shared/generate.py --check
python3 -B shared/test_pack.py
```

Run `python3 -B shared/generate.py` to regenerate from local snapshots after editing the supplemental list. The command verifies SHA-256 digests of both decompressed feeds against [sources.sha256](sources.sha256). Supplemental names must be lowercase and unambiguous. Blank lines and comment lines beginning with # are accepted.

Run `python3 -B shared/generate.py --update` to deliberately refresh both upstream snapshots via HTTPS. This replaces the local snapshots, digest file and generated list after checking the inputs. Compare names with the previous version, review newly added services and exclusions, rerun both offline checks, then rebuild each platform's embedded data. The updater does not activate rules on any computer. Distribute [NOTICE.txt](NOTICE.txt) with any adapted data.

## Desktop expansion and maximum coverage

[expanded.txt](expanded.txt) always includes the entire base pack. The remaining priority goes to the manually reviewed [detected.txt](detected.txt) names, additional exact ad delivery and auction hosts from EasyList and AdAway, and then filtered [AdGuard advertising CNAME aliases](https://github.com/AdguardTeam/cname-trackers/blob/master/data/combined_disguised_ads_justdomains.txt). It excludes the AdGuard general trackers and clickthrough feeds. An alias classified by the upstream feed as advertising may also provide another service, including analytics. The alias list includes many rotating names. This generator neither resolves DNS nor invents hostnames. If present, detected.txt must contain manually reviewed exact ad endpoints, one per line. Never add user URLs, query strings, device names or credentials.

[suffixes.txt](suffixes.txt) uses unconditional plain host rules from EasyList ad servers and [third-party ads](https://github.com/easylist/easylist/blob/master/easylist/easylist_thirdparty.txt). It omits scoped rules, most infrastructure suffixes, ambiguous subdomains and common account, telemetry and update names. Consumers should match the exact name or a dot-delimited subdomain after checking service and user exceptions. [maximum.txt](maximum.txt) combines those exact names with expanded.txt for use by exact-host consumers. Avoid treating the entire maximum list as suffixes. Coverage is broader and some services may break. Keep a way to restore previous DNS settings and disable individual rules.

Run these additional offline checks from the project root, after the base pack checks.

```sh
python3 -B shared/expand.py --check
python3 -B shared/maximum.py --check
python3 -B shared/test_expanded.py
```

For regeneration, run generate.py, expand.py and maximum.py in that order without `--check`. Use `--update` only on generate.py and expand.py for a deliberate HTTPS snapshot refresh. Review all changes before shipping. [expanded.sha256](expanded.sha256) pins decompressed AdGuard and third-party snapshots. [maximum.sha256](maximum.sha256) covers generated maximum and suffix files. All packs require [attribution](NOTICE.txt).
