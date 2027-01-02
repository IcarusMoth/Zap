package app.zap.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.*;
import java.util.*;

/** Local, private preferences. Only explicit rule edits, update times and version are persisted. */
final class RulesStore {
    static final String ALLOW = "allow", BLOCK = "block", STREAM = "stream",
        FINGERPRINT = "fingerprinting", THREATS = "threats", WEB_CHECKED = "webChecked", WEB_VERSION = "webVersion", WEB_NOTICE = "webNotice",
        AUTO = "auto", CHECKED = "checked", VERSION = "version", PROTECTED = "protectionRunning";
    private final Context app;
    final SharedPreferences prefs;
    private final File cache, web;
    private final SharedPreferences backup;
    RulesStore(Context context) {
        app = context.getApplicationContext();
        prefs = app.getSharedPreferences("settings", Context.MODE_PRIVATE);
        cache = new File(app.getNoBackupFilesDir(),"filters.pack");
        web = new File(app.getNoBackupFilesDir(),"web.json");
        backup = app.getSharedPreferences("localBackup", Context.MODE_PRIVATE);
    }

    Set<String> names(String key) {
        return new TreeSet<>(prefs.getStringSet(key, Collections.emptySet()));
    }

    void edit(String host, String choice) {
        String name = DomainRules.normalize(host);
        if (name == null) throw new IllegalArgumentException();
        Set<String> allow = names(ALLOW), block = names(BLOCK);
        allow.remove(name);
        block.remove(name);
        if (ALLOW.equals(choice)) allow.add(name);
        if (BLOCK.equals(choice)) block.add(name);
        prefs.edit().putStringSet(ALLOW,allow).putStringSet(BLOCK,block).apply();
    }

    long backupTime() { return backup.getLong("saved",0); }

    // A local snapshot may only change filter options and custom rules. It can
    // never roll back version floors or alter update, VPN or installer consent.
    private static SharedPreferences.Editor copyRules(SharedPreferences from, SharedPreferences to) {
        return to.edit().putStringSet(ALLOW,new HashSet<>(from.getStringSet(ALLOW,Collections.emptySet())))
            .putStringSet(BLOCK,new HashSet<>(from.getStringSet(BLOCK,Collections.emptySet())))
            .putBoolean(STREAM,from.getBoolean(STREAM,true))
            .putBoolean(THREATS,from.getBoolean(THREATS,true))
            .putBoolean(FINGERPRINT,from.getBoolean(FINGERPRINT,false));
    }

    void saveBackup() { copyRules(prefs,backup).putLong("saved",now()).apply(); }
    void removeBackup() { backup.edit().clear().apply(); }
    boolean restoreBackup() {
        if (backupTime() == 0) return false;
        copyRules(backup,prefs).apply();
        return true;
    }

    static long now() { return System.currentTimeMillis()/1000; }

    void refreshWeb() throws Exception {
        long time = now();
        WebFeed feed = WebFeed.refresh(web,time,prefs.getLong(WEB_VERSION,0));
        prefs.edit().putLong(WEB_CHECKED,time).putLong(WEB_VERSION,feed.version)
            .putString(WEB_NOTICE,feed.notice).apply();
    }

    FilterFeed.Pack load(boolean refresh) throws Exception {
        FilterFeed.Pack base = filters(refresh);
        if (refresh) return base;
        WebFeed feed = null;
        if (prefs.getBoolean(THREATS,true)) {
            try { feed = WebFeed.cached(web,now(),prefs.getLong(WEB_VERSION,0)); }
            catch (Exception unavailable) { /* A missing feed must not disable DNS protection. */ }
        }
        return new FilterFeed.Pack(new DomainRules(base.rules,feed==null ? null : feed.hosts,
            feed==null ? 0 : feed.version,prefs.getBoolean(FINGERPRINT,false)),base.version);
    }

    private FilterFeed.Pack filters(boolean refresh) throws Exception {
        Set<String> allow = names(ALLOW), block = names(BLOCK);
        if (prefs.getBoolean(STREAM, true)) {
            // No browser lease on mobile. Never override a user's explicit block.
            for (String h : new String[]{"imasdk.googleapis.com","pubads.g.doubleclick.net"})
                if (!block.contains(h)) allow.add(h);
        }
        long time = now(), floor = prefs.getLong(VERSION, 0);
        if (refresh) {
            FilterFeed.Pack pack = FilterFeed.refresh(cache,time,floor,allow,block);
            prefs.edit().putLong(CHECKED,time).putLong(VERSION,pack.version).apply();
            return pack;
        }
        if (cache.isFile() || FilterFeed.backup(cache).isFile()) {
            try { return FilterFeed.recover(cache,time,floor,allow,block); }
            catch (Exception invalid) { /* Use the signed app's built-in lists. */ }
        }
        try (InputStream base = app.getAssets().open("maximum.txt");
             InputStream roots = app.getAssets().open("suffixes.txt")) {
            return new FilterFeed.Pack(new DomainRules(base,roots,allow,block),0);
        }
    }
}
