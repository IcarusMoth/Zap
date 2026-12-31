package app.zap.mobile;

import android.content.res.AssetManager;
import java.io.*;

/** The emulator's older test APK reads signed fixtures. Never built into a distributed APK. */
final class ReleaseDownload {
    static AssetManager assets;
    static void get(String root, String name, int limit, OutputStream out) throws IOException {
        try (InputStream in = assets.open(name)) { out.write(FilterFeed.read(in,limit)); }
    }
}
