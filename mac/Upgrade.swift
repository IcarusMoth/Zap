import AppKit

enum MacUpgrade {
    static let failed = "--update-failed"
    static let completed = "--update-complete"
    static let application = LoginStartup.agent.app

    static var installedHere: Bool {
        guard RouteSetup.supported, Bundle.main.bundleURL.path == application.path else {return false}
        let parent = application.deletingLastPathComponent()
        for url in [parent, application, parent.appendingPathComponent("Zap for Safari.app"),
                    parent.appendingPathComponent("Zap Setup")] {
            if url.resolvingSymlinksInPath().path != url.path {return false}
        }
        return true
    }

    static var alone: Bool {
        NSRunningApplication.runningApplications(withBundleIdentifier:"personal.zap.safari").isEmpty
            && NSRunningApplication.runningApplications(withBundleIdentifier:RoutePolicy.clientID)
               .allSatisfy({$0.processIdentifier == getpid()})
    }

    // A one-shot child waits for normal termination, including DNS teardown.
    // Neither the downloaded data nor an on-disk script supplies shell commands.
    // Recheck the signed response *and* exact package bytes after the shutdown.
    // The product archive is restricted to the user's home Applications folder.
    static let script = """
    set -eu
    umask 077
    parent=$1
    app=$2
    pkg=$3
    response=$4
    sha=$5
    version=$6
    expected=$7
    attempts=0
    while /bin/kill -0 "$parent" 2>/dev/null; do
        attempts=$((attempts + 1))
        [ "$attempts" -le 60 ] || exit 1
        /bin/sleep 0.5
    done
    verified() {
        [ -d "$1" ] && [ ! -L "$1" ] || return 1
        if [ "$2" = personal.zap.desktop ] && [ -n "$expected" ]; then
            /usr/bin/codesign --verify --deep --strict --all-architectures -R="$expected" "$1"
            return $?
        fi
        /usr/bin/codesign --verify --deep --strict --all-architectures -R="identifier \\"$2\\"" "$1"
    }
    recover() {
        if verified "$app" personal.zap.desktop; then
            /usr/bin/open -g "$app" --args --background --update-failed
        fi
        exit 1
    }
    verified "$app" personal.zap.desktop || recover
    [ -f "$pkg" ] && [ ! -L "$pkg" ] || recover
    current=$("$app/Contents/MacOS/ZapDNS" --updates status) || recover
    [ "$current" = "$response" ] || recover
    actual=$(/usr/bin/shasum -a 256 < "$pkg" | /usr/bin/cut -d ' ' -f 1) || recover
    [ "$actual" = "$sha" ] || recover
    /usr/sbin/installer -pkg "$pkg" -target CurrentUserHomeDirectory || recover
    safari="$HOME/Applications/Zap for Safari.app"
    verified "$app" personal.zap.desktop || recover
    verified "$safari" personal.zap.safari || recover
    for item in "$app" "$safari"; do
        installed=$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$item/Contents/Info.plist") || recover
        [ "$installed" = "$version" ] || recover
    done
    /usr/bin/open -g "$app" --args --background --update-complete || recover
    """

    static func start(_ report: UpdateReport) throws {
        guard installedHere, alone, report.state == .ok, let release = report.installer else {
            throw CocoaError(.fileReadNoPermission)
        }
        let process = Process()
        process.executableURL = URL(fileURLWithPath:"/bin/sh")
        process.arguments = ["-c", script, "Zap", String(getpid()), application.path,
                             release.file.path, report.line, release.hash, release.version,
                             RouteSetup.client == RoutePolicy.releaseClient ?
                                RoutePolicy.requirement(RoutePolicy.releaseClient)! : ""]
        process.environment = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL":"C",
                               "HOME":FileManager.default.homeDirectoryForCurrentUser.path,
                               "USER":NSUserName(), "LOGNAME":NSUserName()]
        process.currentDirectoryURL = URL(fileURLWithPath:"/")
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
    }
}
