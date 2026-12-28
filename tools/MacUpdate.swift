import AppKit

// Quit only the two current, validated copies in this user's Applications.
for (name,identifier) in [("Zap for Safari","personal.zap.safari"),("Zap","personal.zap.desktop")] {
    let destination=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/"+name+".app")
    for app in NSRunningApplication.runningApplications(withBundleIdentifier:identifier)
        where app.bundleURL?.standardizedFileURL==destination.standardizedFileURL ||
              app.bundleURL?.standardizedFileURL.path==destination.standardizedFileURL.path {
        guard app.terminate() else {exit(1)}
        let end=Date().addingTimeInterval(6)
        while !app.isTerminated && Date()<end {RunLoop.current.run(until:Date().addingTimeInterval(0.05))}
        guard app.isTerminated else {exit(2)}
    }
}
