package app.zap.mobile;
import java.nio.file.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import java.util.*;
import java.io.*;
public class FeedTest {
    static final Set<String> none=Collections.emptySet();
    interface Checked { void run() throws Exception; }
    static void reject(Checked test) throws Exception {
        try { test.run(); } catch (Exception ok) { return; }
        throw new AssertionError("Unexpected acceptance");
    }
    static void threats(byte[] data, byte[] filters, File file, long now, boolean online) throws Exception {
        WebFeed feed=WebFeed.install(file,data,now,0);
        if (feed.count<=0 || feed.count>8000 || feed.notice.isEmpty()) throw new AssertionError();
        long v=feed.version;
        reject(()->new WebFeed(filters,now,0));
        reject(()->new FilterFeed(data,now,0));
        reject(()->new WebFeed(data,now,v+1));
        reject(()->new WebFeed(data,v+864001,0));
        reject(()->new WebFeed(data,v-3601,0));
        reject(()->new WebFeed(new byte[330001],now,0));
        byte[] wrong=data.clone(); wrong[500]^=1;
        reject(()->WebFeed.install(file,wrong,now,0));
        if (!Arrays.equals(data,Files.readAllBytes(file.toPath()))) throw new AssertionError();
        Files.write(file.toPath(),wrong);
        if (WebFeed.cached(file,now,v).version!=v) throw new AssertionError();
        reject(()->WebFeed.cached(file,now,v+1));
        WebFeed.install(file,data,now,v);
        if (!Arrays.equals(data,Files.readAllBytes(file.toPath()))) throw new AssertionError();

        DomainRules clean=new DomainRules(new ByteArrayInputStream(new byte[0]),
            new ByteArrayInputStream(new byte[0]),none,none);
        DomainRules rules=new DomainRules(clean,feed.hosts,v,false);
        String raw=new String(FilterFeed.verify(data,330000),UTF_8);
        String hosts=raw.split("\"Hosts\":\\[\"")[1].split("\"\\],\"Markers\"")[0];
        String[] names=hosts.split("\",\"");
        if (feed.count!=names.length) throw new AssertionError();
        for (String host:names)
            if (rules.decision(host,now)!=DomainRules.THREAT) throw new AssertionError("Missing entry");
        String first=names[0];
        if (rules.decision(first,v+864001)!=DomainRules.PASS || rules.decision(first,v-3601)!=DomainRules.PASS ||
            rules.decision(first,v+864000)!=DomainRules.THREAT || rules.blocks("github.com") ||
            rules.blocks("anything.invalid")) throw new AssertionError();
        DomainRules exceptions=new DomainRules(new ByteArrayInputStream(new byte[0]),new ByteArrayInputStream(new byte[0]),
            Collections.singleton(first),Collections.singleton("blocked.example"));
        DomainRules override=new DomainRules(exceptions,feed.hosts,v,false);
        if (override.decision(first,now)!=DomainRules.EXCEPTION ||
            override.decision("blocked.example",now)!=DomainRules.CUSTOM) throw new AssertionError();
        if (online && WebFeed.refresh(file,now,v).version<v) throw new AssertionError();
        System.out.println("PASS "+feed.count+" verified threat domains, runtime expiry, overrides, isolation and recovery");
    }
    public static void main(String[] args) throws Exception {
        Path dir=Paths.get(args[0]), target=Paths.get(args[1]);
        byte[] meta=Files.readAllBytes(dir.resolve("Zap-filters.json"));
        byte[] zip=Files.readAllBytes(dir.resolve("Zap-filters.zip"));
        long now=System.currentTimeMillis()/1000;
        threats(Files.readAllBytes(dir.resolve("Zap-web.json")),meta,target.resolveSibling("web.json").toFile(),
            now,args.length>2 && args[2].equals("--online"));
        FilterFeed v=new FilterFeed(meta,now,0);
        reject(()->new FilterFeed(meta,v.version+864001,0));
        reject(()->new FilterFeed(meta,v.version-3601,0));
        reject(()->new FilterFeed(meta,now,v.version+1));
        byte[] wrong=meta.clone(); wrong[55]^=1;
        reject(()->new FilterFeed(wrong,now,0));
        FilterFeed.Pack p=FilterFeed.install(target.toFile(),meta,zip,now,0,none,none);
        if (!p.rules.blocks("ads.pubmatic.com") || p.rules.blocks("github.com")) throw new AssertionError();
        byte[] stored=Files.readAllBytes(target);
        zip[zip.length/2]^=1;
        reject(()->FilterFeed.install(target.toFile(),meta,zip,now,0,none,none));
        if (!Arrays.equals(stored,Files.readAllBytes(target))) throw new AssertionError();
        FilterFeed.Pack cached=FilterFeed.cached(target.toFile(),now,v.version,Collections.singleton("ads.pubmatic.com"),none);
        if (cached.rules.blocks("ads.pubmatic.com") || cached.version!=v.version) throw new AssertionError();
        stored[stored.length-1]^=1;
        Files.write(target,stored);
        reject(()->FilterFeed.cached(target.toFile(),now,0,none,none));
        FilterFeed.Pack recovered=FilterFeed.recover(target.toFile(),now,v.version,none,none);
        if (recovered.version!=v.version || !recovered.rules.blocks("ads.pubmatic.com")) throw new AssertionError();
        reject(()->FilterFeed.recover(target.toFile(),now,v.version+1,none,none));
        reject(()->FilterFeed.recover(target.toFile(),v.version+864001,v.version,none,none));
        if(args.length>2 && args[2].equals("--online")) {
            FilterFeed.Pack live=FilterFeed.refresh(target.toFile(),now,v.version,none,none);
            if(live.version<v.version)throw new AssertionError();
            System.out.println("PASS public GitHub download, signature, archive and damaged cache recovery");
        }
        System.out.println("PASS signed filter version "+v.version+", expiry, future, rollback, integrity, atomicity and exact exceptions");
    }
}
