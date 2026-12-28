"""Verify the shipped archive without installing the app or opening Safari."""
import json
import plistlib
import subprocess
from pathlib import Path
from zipfile import ZipFile

here = Path(__file__).resolve().parent
source = here.parent / 'browser' / 'src'
root = 'Zap for Safari.app/Contents/'
hosts = {f'https://{name}/*' for name in (
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'youtube-nocookie.com', 'www.youtube-nocookie.com')}

with ZipFile(here / 'dist/Zap-Safari.zip') as archive:
    app = plistlib.loads(archive.read(root + 'Info.plist'))
    assert app['CFBundleIdentifier'] == 'personal.zap.safari'
    assert app['CFBundleVersion'] == '70' and app['CFBundleShortVersionString'] == '0.7.0'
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
        leaf = 'safari-rules.json' if suffix == 'rules' else 'sponsor-mode.txt'
        expected['com.apple.security.temporary-exception.files.home-relative-path.read-only'] = [
            '/Library/Application Support/Zap/' + leaf]
        actual = subprocess.check_output(
            ['codesign','-d','--entitlements','-','--xml',str((here / 'dist' / plug).parent)],
            stderr=subprocess.DEVNULL)
        assert plistlib.loads(actual) == expected
        if suffix == 'rules':
            assert archive.read(resources + 'blockerList.json') == (here / '.build/blockerList.json').read_bytes()
            rules = json.loads(archive.read(resources + 'blockerList.json'))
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
        assert manifest['permissions'] == ['storage','nativeMessaging','alarms']
        assert manifest['optional_host_permissions'] == ['https://sponsor.ajay.app/*']
        assert manifest['background'] == {'scripts':['sponsor-background.js'], 'persistent':False}
        assert archive.read(resources + manifest['action']['default_popup']) == (here / 'sponsor.html').read_bytes()
        assert set(manifest['host_permissions']) == hosts
        assert len(manifest['content_scripts']) == 2
        scripts = (['youtube-response.js'], ['youtube-player.js','sponsor-player.js'])
        for item, names, world in zip(manifest['content_scripts'], scripts, ('MAIN', 'ISOLATED')):
            assert set(item['matches']) == hosts
            assert item['world'] == world and item['js'] == names
            assert item['run_at'] == 'document_start' and item['all_frames'] is True
        for filename in (*scripts[0], *scripts[1], 'sponsor-background.js', 'sponsor-toggle.js',
                         'popup.css', *manifest['icons'].values()):
            assert archive.read(resources + filename) == (source / filename).read_bytes(), filename
print('Verified both Safari extensions, rule pack, YouTube host scope and packaged scripts.')
