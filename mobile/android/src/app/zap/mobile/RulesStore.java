package app.zap.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.*;
import java.util.*;

/** Local, private preferences. Only explicit rule edits, update times and version are persisted. */
final class RulesStore {
    static final String ALLOW = "allow", BLOCK = "block", STREAM = "stream",
        AUTO = "auto", CHECKED = "checked", VERSION = "version", PROTECTED = "protectionRunning";
    private final Context app;
    final SharedPreferences prefs;
    private final File cache;
    RulesStore(Context context) {
        app = context.getApplicationContext();
        prefs = app.getSharedPreferences("settings", Context.MODE_PRIVATE);
        cache = new File(app.getNoBackupFilesDir(),"filters.pack");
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

    static long now() { return System.currentTimeMillis()/1000; }

    FilterFeed.Pack load(boolean refresh) throws Exception {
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
        if (cache.isFile()) {
            try { return FilterFeed.cached(cache,time,floor,allow,block); }
            catch (Exception invalid) { /* Use the signed app's built-in lists. */ }
        }
        try (InputStream base = app.getAssets().open("maximum.txt");
             InputStream roots = app.getAssets().open("suffixes.txt")) {
            return new FilterFeed.Pack(new DomainRules(base,roots,allow,block),0);
        }
    }
}
