"""Verify the shipped archive without installing the app or opening Safari."""
import json
import plistlib
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

here = Path(__file__).resolve().parent
source = here.parent / 'browser' / 'src'
sys.path.insert(0, str(source.parent))
from streaming import safari_rules

root = 'Zap for Safari.app/Contents/'
hosts = {f'https://{name}/*' for name in (
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'youtube-nocookie.com', 'www.youtube-nocookie.com')}
playback = {f'https://{name}/*' for name in (
    'paramountplus.com', 'www.paramountplus.com', 'cbs.com', 'www.cbs.com')}

with ZipFile(here / 'dist/Zap-Safari.zip') as archive:
    app = plistlib.loads(archive.read(root + 'Info.plist'))
    assert app['CFBundleIdentifier'] == 'personal.zap.safari'
    assert app['CFBundleVersion'] == '84' and app['CFBundleShortVersionString'] == '0.8.3'
    for name, suffix, point, handler in (
        ('ZapRules', 'rules', 'content-blocker', 'ZapBlockerHandler'),
        ('ZapYouTube', 'youtube', 'web-extension', 'ZapYouTubeHandler')
    ):
        plug = root + f'PlugIns/{name}.appex/Contents/'
        info = plistlib.loads(archive.read(plug + 'Info.plist'))
        for key in ('CFBundleShortVersionString', 'CFBundleVersion'):
            assert info[key] == app[key]
        assert info['CFBundleIdentifier'] == app['CFBundleIdentifier'] + '.' + suffix
        assert info['CFBundlePackageType'] == 'XPC!'
        assert info['NSExtension'] == {
            'NSExtensionPointIdentifier': 'com.apple.Safari.' + point,
            'NSExtensionPrincipalClass': handler}
        assert handler.encode() in archive.read(plug + 'MacOS/' + info['CFBundleExecutable'])
        resources = plug + 'Resources/'
        binary = plug + 'MacOS/' + info['CFBundleExecutable']
        assert archive.read(binary) == (here / 'dist' / binary).read_bytes()
        expected = {'com.apple.security.app-sandbox':True}
        read = ['safari-rules.json'] if suffix == 'rules' else ['sponsor-mode.txt', 'playback-enabled.txt', 'browser-web.json']
        expected['com.apple.security.temporary-exception.files.home-relative-path.read-only'] = [
            '/Library/Application Support/Zap/' + leaf for leaf in read]
        if suffix == 'youtube':
            expected['com.apple.security.temporary-exception.files.home-relative-path.read-write'] = [
                '/Library/Application Support/Zap/playback-until.txt']
        actual = subprocess.check_output(
            ['codesign','-d','--entitlements','-','--xml',str((here / 'dist' / plug).parent)],
            stderr=subprocess.DEVNULL)
        assert plistlib.loads(actual) == expected
        if suffix == 'rules':
            assert archive.read(resources + 'blockerList.json') == (here / '.build/blockerList.json').read_bytes()
            rules = json.loads(archive.read(resources + 'blockerList.json'))
            allowances = [r for r in rules if r['action']['type'] == 'ignore-previous-rules']
            assert allowances == safari_rules()
            assert rules[-len(allowances)-2:-2] == allowances
            cosmetic = [r['action']['selector'] for r in rules if r['action']['type'] == 'css-display-none']
            assert len(cosmetic) == 2 and '[data-native-ad-id]' in cosmetic[0] and 'ytm-ad-slot-renderer' in cosmetic[1]
            for item in rules:
                if item['action']['type'] != 'block':
                    continue
                kinds = item['trigger']['resource-type']
                assert kinds and not {'document', 'top-document', 'child-document'}.intersection(kinds)
            assert any(r['trigger'].get('resource-type') == ['websocket'] for r in rules)
            continue
        manifest = json.loads(archive.read(resources + 'manifest.json'))
        assert manifest['manifest_version'] == 3
        assert manifest['version'] == app['CFBundleShortVersionString']
        assert manifest['permissions'] == ['storage','nativeMessaging','alarms','declarativeNetRequest']
        assert manifest['optional_host_permissions'] == ['https://sponsor.ajay.app/*']
        assert manifest['background'] == {'scripts':['policy.js','web-protection.js','preferences.js','web-safari.js','sponsor-background.js', 'playback-background.js'], 'persistent':False}
        assert archive.read(resources + manifest['action']['default_popup']) == (here / 'sponsor.html').read_bytes()
        assert set(manifest['host_permissions']) == hosts | playback | {'http://*/*','https://*/*'}
        scripts = [(['youtube-response.js'], 'MAIN', hosts, True),
                   (['media-player.js','youtube-player.js','sponsor-player.js'], 'ISOLATED', hosts, True),
                   (['playback.js'], 'MAIN', playback, False),
                   (['playback-session.js'], 'ISOLATED', playback, False),
                   (['privacy-safari.js'],'MAIN',{'http://*/*','https://*/*'},False),
                   (['policy.js','web-protection.js','preferences.js','media-player.js','protection-content.js','articles.js','articles-safari.js'], 'ISOLATED', {'http://*/*','https://*/*'}, False)]
        assert len(manifest['content_scripts']) == len(scripts)
        assert manifest['content_scripts'][-1]['exclude_matches'] == manifest['optional_host_permissions']
        for item, (names, world, scope, frames) in zip(manifest['content_scripts'], scripts):
            assert set(item['matches']) == scope
            assert item['world'] == world and item['js'] == names
            assert item['run_at'] == 'document_start' and item['all_frames'] is frames
        pages = [name for names, *_ in scripts for name in names]
        assert b'src="articles-toggle.js"' in archive.read(resources + 'sponsor.html')
        for filename in (*pages, *manifest['background']['scripts'], 'sponsor-toggle.js', 'articles-toggle.js', 'settings.js', 'status-safari.js',
                         'popup.css', *manifest['icons'].values()):
            folder = here if filename in ('articles-safari.js', 'articles-toggle.js','web-safari.js','privacy-safari.js','status-safari.js') else source
            assert archive.read(resources + filename) == (folder / filename).read_bytes(), filename
print('Verified Safari extensions, article, YouTube and playback scopes, rule pack, entitlements and scripts.')
