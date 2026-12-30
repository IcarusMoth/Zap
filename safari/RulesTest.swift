import Foundation

@main enum RulesTest {
    static func main() throws {
        let policy = Data(#"{"blocked":["ads.fresh.example","ads.allow.example","ads.expired.example"],"allowed":{"ads.allow.example":0,"ads.timed.example":123,"ads.expired.example":100}}"#.utf8)
        let small = Data(#"[{"trigger":{"url-filter":"^https://ads\\.fresh\\.example/player"},"action":{"type":"ignore-previous-rules"}}]"#.utf8)
        guard let merged = SafariRules.merged(base:small,data:policy,now:100) else {fatalError("No rules")}
        let rules = try JSONSerialization.jsonObject(with:merged) as! [[String:Any]]
        precondition(rules.count == 9)
        precondition((rules[4]["trigger"] as? [String:String])?["url-filter"] == #"^https://ads\.fresh\.example/player"#)
        for (index,name) in ["ads.expired.example","ads.fresh.example","ads.allow.example","ads.timed.example"].enumerated() {
            for (j,scheme) in ["https","wss"].enumerated() {
                let rule=rules[(index >= 2 ? 1 : 0)+index*2+j]
                let trigger=rule["trigger"] as! [String:Any]
                let pattern=trigger["url-filter"] as! String
                let kind=(rule["action"] as! [String:String])["type"]!
                precondition(kind == (index >= 2 ? "ignore-previous-rules" : "block"))
                let types=trigger["resource-type"] as! [String]
                precondition(!types.contains("document") && types.contains(j == 1 ? "websocket" : "image"))
                precondition((scheme+"://"+name+":8080/item").range(of:pattern,options:.regularExpression) != nil)
                for bad in ["child."+name,name+".test",name.replacingOccurrences(of:".",with:"-")] {
                    precondition((scheme+"://"+bad+"/item").range(of:pattern,options:.regularExpression) == nil)
                }
            }
        }
        for bad in ["", ".","a...b","a.b-","*","a..example","a.*.example","a.2","a\\.example","foo.å","a.b/","a.b\n"] {
            precondition(!SafariRules.valid(bad))
        }
        precondition(SafariRules.merged(base:small,data:Data("{}".utf8),now:0)==nil)
        for json in [#"{"blocked":["pubads.g.doubleclick.net"],"allowed":{}}"#,
                     #"{"blocked":[],"allowed":{"ads.example":0}}"#] {
            let only = SafariRules.merged(base:small,data:Data(json.utf8),now:0)!
            let parsed = try JSONSerialization.jsonObject(with:only) as! [[String:Any]]
            precondition(parsed.count == 3)
        }
        if CommandLine.arguments.contains("--sandbox-test") {
            guard let saved = SafariRules.snapshot(),saved==policy else {fatalError("sandbox read failed")}
        } else {
            let base = try Data(contentsOf:URL(fileURLWithPath:".build/blockerList.json"))
            let result = SafariRules.merged(base:base,data:policy,now:100)!
            let provider = SafariRules.provider(result)
            let done = DispatchSemaphore(value:0)
            provider.loadDataRepresentation(forTypeIdentifier:"public.json") { bytes,error in
                precondition(error == nil && bytes == result)
                done.signal()
            }
            precondition(done.wait(timeout:.now()+5) == .success)
            try result.write(to:URL(fileURLWithPath:".build/merged.json"))
        }
        print("PASS Safari exact host rules, expiry, input validation and both protocols.")
    }
}
