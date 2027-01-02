from pathlib import Path
import json
import plistlib
import sys

root = Path(sys.argv[1]) / 'Contents'
version = '0.8.2'
base = 'personal.zap.safari'

def bundle(name, executable, suffix='', point='', handler='', description=''):
    directory = root / 'PlugIns' / (executable + '.appex') / 'Contents' if suffix else root
    for subdir in ('MacOS', 'Resources'):
        (directory / subdir).mkdir(parents=True, exist_ok=True)
    plist = dict(CFBundleInfoDictionaryVersion='6.0', CFBundleVersion='83',
                 CFBundleShortVersionString=version, CFBundleName=name,
                 CFBundleDisplayName=name, CFBundleDevelopmentRegion='en',
                 CFBundleSupportedPlatforms=['MacOSX'], LSMinimumSystemVersion='14.8.9',
                 CFBundleIdentifier=base + suffix, CFBundleExecutable=executable,
                 CFBundlePackageType='XPC!' if suffix else 'APPL')
    if suffix:
        plist.update(NSHumanReadableDescription=description,
                     NSExtension=dict(NSExtensionPointIdentifier='com.apple.Safari.' + point,
                                      NSExtensionPrincipalClass=handler))
    else:
        plist['CFBundleIconFile'] = 'Zap.icns'
    (directory/'Info.plist').write_bytes(plistlib.dumps(plist))
    return directory / 'Resources'

bundle('Zap for Safari', 'ZapSafari')
bundle('Zap for Safari', 'ZapRules', '.rules', 'content-blocker', 'ZapBlockerHandler',
       'Block known ad requests and hide common ad slots in Safari.')
description = 'Hide subscription popups on articles, filter YouTube ads, optionally skip sponsored segments and support streaming playback.'
resources = bundle('Zap for YouTube', 'ZapYouTube', '.youtube', 'web-extension',
                   'ZapYouTubeHandler', description)
matches = ['https://' + host + '/*' for host in (
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'youtube-nocookie.com', 'www.youtube-nocookie.com')]
playback = ['https://' + host + '/*' for host in (
    'paramountplus.com', 'www.paramountplus.com', 'cbs.com', 'www.cbs.com')]
manifest = dict(manifest_version=3, name='Zap for YouTube', version=version,
                description=description, host_permissions=matches + playback + ['http://*/*','https://*/*'],
                permissions=['storage','nativeMessaging','alarms','declarativeNetRequest'],
                optional_host_permissions=['https://sponsor.ajay.app/*'],
                background=dict(scripts=['policy.js','web-protection.js','preferences.js','web-safari.js','sponsor-background.js','playback-background.js'],persistent=False),
                action=dict(default_popup='sponsor.html',default_title='Zap for YouTube',
                            default_icon={str(size): f'icons/{size}.png' for size in (16, 32, 128)}),
                icons={str(size): f'icons/{size}.png' for size in (16, 32, 128)},
                content_scripts=[
                    dict(matches=matches, js=scripts, run_at='document_start',
                         all_frames=True, world=world)
                    for scripts, world in [(['youtube-response.js'], 'MAIN'),
                                           (['media-player.js','youtube-player.js','sponsor-player.js'], 'ISOLATED')]] + [
                    dict(matches=playback, js=[script], run_at='document_start',
                         all_frames=False, world=world)
                    for script, world in [('playback.js', 'MAIN'), ('playback-session.js', 'ISOLATED')]] + [
                    dict(matches=['http://*/*', 'https://*/*'],
                         exclude_matches=['https://sponsor.ajay.app/*'],
                         js=['privacy-safari.js'],run_at='document_start',all_frames=False,world='MAIN'),
                    dict(matches=['http://*/*', 'https://*/*'],
                         exclude_matches=['https://sponsor.ajay.app/*'],
                         js=['policy.js','web-protection.js','preferences.js','media-player.js','protection-content.js','articles.js', 'articles-safari.js'], run_at='document_start',
                         all_frames=False, world='ISOLATED')])
(resources/'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
Path('.build/sandbox.plist').write_bytes(plistlib.dumps({'com.apple.security.app-sandbox':True}))
Path('.build/youtube.plist').write_bytes(plistlib.dumps({
    'com.apple.security.app-sandbox':True,
    'com.apple.security.temporary-exception.files.home-relative-path.read-only':[
        '/Library/Application Support/Zap/sponsor-mode.txt',
        '/Library/Application Support/Zap/playback-enabled.txt',
        '/Library/Application Support/Zap/browser-web.json'],
    'com.apple.security.temporary-exception.files.home-relative-path.read-write':[
        '/Library/Application Support/Zap/playback-until.txt']
}))
Path('.build/rules.plist').write_bytes(plistlib.dumps({
    'com.apple.security.app-sandbox':True,
    'com.apple.security.temporary-exception.files.home-relative-path.read-only':[
        '/Library/Application Support/Zap/safari-rules.json']
}))
