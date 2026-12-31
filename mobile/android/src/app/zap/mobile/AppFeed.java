package app.zap.mobile;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.regex.*;

/** Authenticates a dedicated Android release, independently of the filter signing key. */
final class AppFeed {
    private static final String ROOT = "https://github.com/IcarusMoth/Zap/releases/download/zap-android/";
    private static final String KEY = "MCowBQYDK2VwAyEAan62tC5UEzSkjUgmNFsFiMLEoTz/SWEoz1LZist42TQ=";
    private static final int MAX_META = 4096, MAX_APK = 64 << 20;
    // Match the publisher's exact schema. Neither the feed nor a redirect may select another app.
    private static final Pattern ENVELOPE = Pattern.compile(
        "\\{\"Payload\":\"([A-Za-z0-9+/]+={0,2})\",\"Signature\":\"([A-Za-z0-9+/]{86}==)\"\\}\n?");
    private static final Pattern PAYLOAD = Pattern.compile(
        "\\{\"Schema\":1,\"Repository\":\"IcarusMoth/Zap\",\"Channel\":\"android\"," +
        "\"Package\":\"app\\.zap\\.mobile\",\"Version\":\"((?:0|[1-9][0-9]{0,3})(?:\\.(?:0|[1-9][0-9]{0,3})){2})\"," +
        "\"VersionCode\":([1-9][0-9]{0,9}),\"Published\":([1-9][0-9]{9})," +
        "\"Files\":\\{\"Zap-Android\\.apk\":\\{\"Size\":([1-9][0-9]{0,7}),\"SHA256\":\"([a-f0-9]{64})\"\\}\\}\\}");
    final long code;
    final String version;
    final int size;
    private final byte[] digest = new byte[32];

    private static void require(boolean ok) throws IOException {
        if (!ok) throw new IOException("Invalid Android release");
    }

    AppFeed(byte[] envelope) throws Exception {
        require(envelope.length <= MAX_META);
        Matcher outer = ENVELOPE.matcher(new String(envelope, StandardCharsets.US_ASCII));
        require(outer.matches());
        Base64.Decoder b64 = Base64.getDecoder();
        byte[] payload = b64.decode(outer.group(1));
        KeyFactory factory;
        try { factory = KeyFactory.getInstance("Ed25519"); }
        catch (NoSuchAlgorithmException e) { factory = KeyFactory.getInstance("EdDSA"); }
        Signature signature = Signature.getInstance("Ed25519");
        signature.initVerify(factory.generatePublic(new X509EncodedKeySpec(b64.decode(KEY))));
        signature.update(payload);
        require(signature.verify(b64.decode(outer.group(2))));
        Matcher doc = PAYLOAD.matcher(new String(payload, StandardCharsets.US_ASCII));
        require(doc.matches());
        version = doc.group(1);
        code = Long.parseLong(doc.group(2));
        size = Integer.parseInt(doc.group(4));
        // Releases can be months apart. The installer checks against the installed version code.
        require(code <= 2100000000L && size <= MAX_APK &&
            Long.parseLong(doc.group(3)) <= System.currentTimeMillis() / 1000 + 3600);
        for (int i = 0; i < digest.length; i++)
            digest[i] = (byte)Integer.parseInt(doc.group(5).substring(2*i, 2*i+2), 16);
    }

    static AppFeed fetch() throws Exception {
        ByteArrayOutputStream meta = new ByteArrayOutputStream();
        ReleaseDownload.get(ROOT, "Zap-android.json", MAX_META, meta);
        return new AppFeed(meta.toByteArray());
    }

    void download(File destination) throws Exception {
        File part = File.createTempFile("zap-", ".part", destination.getAbsoluteFile().getParentFile());
        try {
            try (FileOutputStream out = new FileOutputStream(part)) {
                ReleaseDownload.get(ROOT, "Zap-Android.apk", size, out);
            }
            verify(part);
            Files.move(part.toPath(), destination.toPath(),
                StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally { part.delete(); }
    }

    void verify(File file) throws Exception {
        require(file.isFile() && file.length() == size);
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[32768];
            int total = 0;
            for (int n; (n = in.read(buf)) != -1;) {
                require(n > 0 && (total += n) <= size);
                sha.update(buf, 0, n);
            }
            require(total == size && MessageDigest.isEqual(sha.digest(), digest));
        }
    }
}
