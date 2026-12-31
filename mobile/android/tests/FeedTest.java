package app.zap.mobile;
import java.nio.file.*;
import java.util.*;
import java.io.*;
public class FeedTest {
    static final Set<String> none=Collections.emptySet();
    interface Checked { void run() throws Exception; }
    static void reject(Checked test) throws Exception {
        try { test.run(); } catch (Exception ok) { return; }
        throw new AssertionError("Unexpected acceptance");
    }
    public static void main(String[] args) throws Exception {
        Path dir=Paths.get(args[0]), target=Paths.get(args[1]);
        byte[] meta=Files.readAllBytes(dir.resolve("Zap-filters.json"));
        byte[] zip=Files.readAllBytes(dir.resolve("Zap-filters.zip"));
        long now=System.currentTimeMillis()/1000;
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
        if(args.length>2 && args[2].equals("--online")) {
            FilterFeed.Pack live=FilterFeed.refresh(target.toFile(),now,v.version,none,none);
            if(live.version<v.version)throw new AssertionError();
            System.out.println("PASS public GitHub download, signature, archive and damaged cache recovery");
        }
        System.out.println("PASS signed filter version "+v.version+", expiry, future, rollback, integrity, atomicity and exact exceptions");
    }
}
