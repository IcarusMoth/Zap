"""Build a Safari content blocker entirely from pinned project resources."""
import sys
import ast
from pathlib import Path
import json
import re
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'browser'))
from build import DNS, PATHS, EMBED_NETWORKS, read_pack
from streaming import safari_rules

TYPES = ["image", "style-sheet", "script", "font", "media", "raw", "svg-document",
         "fetch", "ping"]

# Keep the same reviewed CSS in every browser. Accept literal lists only.
def selectors(name):
    policy = (HERE.parent / "browser/src/policy.js").read_text("utf8")
    result = re.search(r"const " + name + r" = (\[.*?\]);", policy, re.S)
    if result is None:
        raise ValueError("Missing CSS selector list " + name)
    items = ast.literal_eval(result[1])
    if (not isinstance(items, list) or not items or len(items) != len(set(items))
            or not all(isinstance(s, str) and not any(x in s for x in "{};") for s in items)):
        raise ValueError("Invalid selector list " + name)
    return items

SLOTS = selectors("slots")
VIDEO = selectors("youtube")

def host_pattern(host, children=False):
    return r'^https?://' + (r'([a-z0-9.-]+\.)?' if children else '') + host.replace('.', r'\.') + r'(:[0-9]+)?/'

def path_patterns(source):
    """Translate the browser generator's narrow subset of domain-anchored URL filters."""
    host, _, path = source[2:].partition('/')
    if not source.startswith('||') or not DNS.fullmatch(host) or not re.fullmatch(r'[-_./a-zA-Z0-9?*=]+\^?', path):
        raise ValueError(f'Unsupported browser path filter: {source}')
    # Dots and question marks in the source are literal. '*' is a wildcard.
    body = path.rstrip('^').replace('.', r'\.').replace('?', r'\?').replace('*', '.*')
    base = host_pattern(host, True) + body
    # The ABP separator is either end of URL or a non-word delimiter.
    # WebKit's content blocker grammar does not support alternation.
    if path.endswith('^'):
        return [base + '$', base + r'[^a-z0-9_.%-]']
    return [base]

def network(pattern, third=False):
    trigger = {"url-filter":pattern, "resource-type":TYPES}
    if third:
        trigger["load-type"] = ["third-party"]
    return {"trigger":trigger, "action":{"type":"block"}}

def compile_rules():
    hosts, broad, paths = read_pack()
    assert 's.nitropay.com' in hosts and 'overwolf-d.openx.net' in hosts
    rules = [network(host_pattern(host)) for host in hosts]
    rules.extend(network(host_pattern(host, True), True) for host in broad)
    # The WebKit shipped with macOS 14 rejects child-document. Do not
    # replace it with document, which would also block direct navigation.
    for host in sorted(EMBED_NETWORKS):
        trigger = network(host_pattern(host, True).replace("^https?", "^wss?"), True)
        trigger["trigger"]["resource-type"] = ["websocket"]
        rules.append(trigger)
    for filters, third in [(PATHS, False), (paths, True)]:
        for source in filters:
            rules.extend(network(pattern, third) for pattern in path_patterns(source))
    rules.extend(safari_rules())
    for slots, filters in [(SLOTS, {}), (VIDEO, {'if-domain': ['*youtube.com']})]:
        rules.append({'trigger': {'url-filter':'.*', **filters}, 'action': {'type':'css-display-none', 'selector':', '.join(slots)}})
    assert 1000 < len(rules) < 150000
    exact = host_pattern('ads.pubmatic.com')
    assert re.match(exact,'https://ads.pubmatic.com:443/file')
    assert not re.match(exact,'https://other.ads.pubmatic.com/')
    suffix = host_pattern('openx.net', True)
    assert re.match(suffix,'https://overwolf-d.openx.net/test')
    for url in ['https://notopenx.net/', 'https://openx.net.invalid/', 'https://safe.example/openx.net/']:
        assert not re.match(suffix,url)
    for source in list(PATHS) + paths:
        test_url = 'https://' + source[2:].rstrip('^').replace('*', 'key=test&')
        assert any(re.match(pattern, test_url) for pattern in path_patterns(source))
    patterns = path_patterns('||www.google.com/pagead/ads^')
    for ending in ('', '?key=test', '/path'):
        assert any(re.match(p, 'https://www.google.com/pagead/ads' + ending) for p in patterns)
    for ending in ('more', '.js', '-other', '_other', '%20'):
        assert not any(re.match(p, 'https://www.google.com/pagead/ads' + ending) for p in patterns)
    dest = HERE / '.build'
    dest.mkdir(exist_ok=True)
    (dest/'blockerList.json').write_text(json.dumps(rules, separators=(',',':')), encoding='ascii')
    (dest/'NOTICE.txt').write_text((HERE.parent/'shared/NOTICE.txt').read_text(encoding='utf-8') +
        '\nSafari data in blockerList.json is also CC BY-SA 3.0. It combines the expanded exact host pack with simple EasyList domains and paths for third-party subresources, including subdomains. It omits shared service roots and unsupported syntax, consolidates redundant domains, and adds targeted ad paths and cosmetic selectors.\n'
        '\nOptional YouTube sponsor timestamps use SponsorBlock data (https://sponsor.ajay.app/) licensed under CC BY-NC-SA 4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/).\n',encoding='utf-8')
    print(len(hosts),'exact hosts,',len(broad),'third-party domains,',len(PATHS)+len(paths),'paths,',len(SLOTS)+len(VIDEO),'selectors.',len(rules),'rules.')
if __name__ == '__main__':
    compile_rules()
