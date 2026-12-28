// Compile from the project root with:
// swiftc mac/HostRules.swift tests/host/main.swift -o /private/tmp/test-zap-hosts
import Foundation
import Darwin

let fs = FileManager.default
precondition(geteuid() != 0, "Run host tests as a normal user")
let dir = fs.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
try fs.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
defer { try? fs.removeItem(at: dir) }
let fixture = dir.appendingPathComponent("hosts")
let a = HostRules.allowed[0]
let b = HostRules.allowed[3]
var count = 0

func check(_ condition: @autoclosure () throws -> Bool, line: UInt = #line) throws {
    if try !condition() { fatalError("Assertion failed on line \(line)") }
    count += 1
}

func refused(_ action: () throws -> Void, line: UInt = #line) {
    do { try action(); fatalError("Unexpectedly allowed operation on line \(line)") }
    catch { count += 1 }
}

// Exercise the actual shell transaction with its only target redirected to
// our disposable directory, under our own UID. Do not request authorization.
func run(_ script: String, success: Bool = true, line: UInt = #line) throws {
    let local = script.replacingOccurrences(of: "cd /private/etc", with: "cd .")
        .replacingOccurrences(of: "'1:0'", with: "'1:\(geteuid())'")
    precondition(script.contains("cd /private/etc") && local.contains("cd ."))
    precondition(!local.contains("/etc") && !local.contains("osascript"))
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/bin/sh")
    task.currentDirectoryURL = dir
    task.environment = ["PATH": "/bin:/usr/bin", "LC_ALL": "C"]
    task.arguments = ["-c", local]
    let out = Pipe()
    task.standardError = out
    try task.run()
    let message = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    task.waitUntilExit()
    if (task.terminationStatus == 0) != success {
        fatalError("Unexpected status on line \(line) — \(message)")
    }
    try check(try !fs.contentsOfDirectory(atPath: dir.path).contains(where: { $0.hasPrefix(".zap-hosts") }))
}
func contents() throws -> Data { try Data(contentsOf: fixture) }
func change(_ name: String, _ blocked: Bool) throws {
    let s = try HostRules.operation(name, blocked: blocked, original: contents())!
    try run(s)
    try check(try HostRules.active(in: contents()).contains(name) == blocked)
    try check(try HostRules.operation(name, blocked: blocked, original: contents()) == nil)
}

try check(HostRules.candidates(for: a.uppercased() + ".") == [a])
try check(HostRules.candidates(for: nil).isEmpty)
for bad in [a + ".invalid", "www." + a, "https://" + a, " " + a, a + "\n", "foo; touch bad", ""] {
    try check(HostRules.candidates(for: bad).isEmpty)
    refused { _ = try HostRules.operation(bad, blocked: true, original: Data()) }
}

for original in [Data(), Data("127.0.0.1 localhost\n::1 localhost\n".utf8),
                 Data("# comment about \(a)\r\n127.0.0.1 local\r\n\r\n::1 localhost".utf8),
                 Data([35, 32, 0xFF, 0x0A])] {
    try original.write(to: fixture)
    try fs.setAttributes([.posixPermissions: 0o640], ofItemAtPath: fixture.path)
    let key = "com.zap.hostfixture"
    var attribute: UInt8 = 42
    try check(setxattr(fixture.path, key, &attribute, 1, 0, 0) == 0)
    try change(a, true)
    try check(String(decoding: contents(), as: UTF8.self).contains("0.0.0.0 \(a) "))
    try check(String(decoding: contents(), as: UTF8.self).contains(":: \(a) "))
    try change(b, true)
    try check(try HostRules.active(in: contents()) == [a, b])
    try change(a, false)
    try check(try HostRules.active(in: contents()) == [b])
    try change(b, false)
    try check(try contents() == original)
    try check(try fs.attributesOfItem(atPath: fixture.path)[.posixPermissions] as? Int == 0o640)
    var saved: UInt8 = 0
    try check(getxattr(fixture.path, key, &saved, 1, 0, 0) == 1 && saved == attribute)
}

let conflict = Data("127.0.0.1 unrelated \(a.uppercased()). # user mapping".utf8)
refused { _ = try HostRules.operation(a, blocked: true, original: conflict) }
let trial = try HostRules.operation(a, blocked: true, original: Data())!
try conflict.write(to: fixture)
try run(trial, success: false)
try check(try contents() == conflict)
let other = dir.appendingPathComponent("other")
try Data().write(to: other)
try fs.removeItem(at: fixture)
try fs.createSymbolicLink(at: fixture, withDestinationURL: other)
try run(trial, success: false)
try fs.removeItem(at: fixture)
try fs.linkItem(at: other, to: fixture)
try run(trial, success: false)
try check(try Data(contentsOf: other).isEmpty)
try fs.removeItem(at: other)
try run(trial)
let changed = try contents() + contents()
refused { _ = try HostRules.operation(a, blocked: false, original: changed) }
let edited = Data(String(decoding: try contents(), as: UTF8.self)
    .replacingOccurrences(of: "0.0.0.0 ", with: "127.0.0.1 ").utf8)
refused { _ = try HostRules.operation(a, blocked: false, original: edited) }
let userChange = Data("# user prefix\r\n".utf8)
try (userChange + contents() + conflict).write(to: fixture)
try change(a, false)
try check(try contents() == userChange + conflict)
try check(!HostRules.appleScript(trial).contains("\n"))
print("Host rule checks passed (\(count))")
