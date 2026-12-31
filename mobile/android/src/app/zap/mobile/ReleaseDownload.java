package app.zap.mobile;

import java.io.*;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;

/** Download bounded assets from the Zap channels and GitHub's release CDN only. */
final class ReleaseDownload {
    private static void require(boolean ok) throws IOException {
        if (!ok) throw new IOException("Invalid release download");
    }

    static void get(String root, String name, int limit, OutputStream out) throws IOException {
        URL url = new URL(root + name);
        long start = System.nanoTime();
        for (int i = 0; i < 5; i++) {
            String host = url.getHost();
            require(url.getProtocol().equals("https") && url.getUserInfo() == null &&
                url.getPort() == -1 && (host.equals("github.com") ||
                host.equals("release-assets.githubusercontent.com") || host.equals("objects.githubusercontent.com")));
            HttpsURLConnection c = (HttpsURLConnection)url.openConnection();
            try {
                c.setInstanceFollowRedirects(false);
                c.setUseCaches(false);
                c.setConnectTimeout(10000);
                c.setReadTimeout(15000);
                c.setRequestProperty("Accept-Encoding", "identity");
                int status = c.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String location = c.getHeaderField("Location");
                    require(location != null);
                    url = new URL(url, location);
                    continue;
                }
                require(status == 200 && c.getContentLengthLong() <= limit);
                try (InputStream in = c.getInputStream()) {
                    byte[] buf = new byte[Math.min(limit, 32768)];
                    int total = 0;
                    for (int n; (n = in.read(buf)) != -1;) {
                        if (Thread.currentThread().isInterrupted() || System.nanoTime() - start > 120_000_000_000L)
                            throw new InterruptedIOException("Android update interrupted");
                        require(n > 0 && (total += n) <= limit);
                        out.write(buf, 0, n);
                    }
                }
                return;
            } finally { c.disconnect(); }
        }
        throw new IOException("Too many Android update redirects");
    }
}
