package app.zap.mobile;

import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.security.interfaces.EdECPrivateKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.*;
import java.util.regex.*;
import static java.nio.charset.StandardCharsets.US_ASCII;

public class AppFeedTest {
    private static final Base64.Encoder encoder = Base64.getEncoder();
    private static final Base64.Decoder decoder = Base64.getDecoder();

    // Build test-only copies of the publisher and client, with a fresh temporary trust anchor.
    private static void prepare(Path dir) throws Exception {
        KeyPair pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        Files.write(dir.resolve("test.seed"), encoder.encode(((EdECPrivateKey)pair.getPrivate()).getBytes().orElseThrow()));
        Files.write(dir.resolve("test.pk8"), pair.getPrivate().getEncoded());
        String keys = Files.readString(Path.of("dns/release_keys.go"));
        Matcher m = Pattern.compile("const appPublicKey = \"([a-f0-9]{64})\"").matcher(keys);
        if (!m.find()) throw new AssertionError("Missing desktop app key");
        String pin = m.group(1);
        byte[] spki = pair.getPublic().getEncoded();
        String testPin = HexFormat.of().formatHex(spki, spki.length-32, spki.length);
        String key = encoder.encodeToString(HexFormat.of().parseHex("302a300506032b6570032100" + pin));
        String publisher = Files.readString(Path.of("mobile/android/tools/sign.go"));
        String client = Files.readString(Path.of("mobile/android/src/app/zap/mobile/AppFeed.java"));
        if (!publisher.contains(pin) || !client.contains(key)) throw new AssertionError("App trust anchors differ");
        Files.writeString(dir.resolve("sign.go"), publisher.replace(pin, testPin));
        Files.writeString(dir.resolve("AppFeed.java"), client.replace(key, encoder.encodeToString(spki)));
        Files.write(dir.resolve("Zap-Android.apk"), new byte[65537]);
    }

    interface Checked { void run() throws Exception; }
    private static void reject(Checked test) throws Exception {
        try { test.run(); } catch (Exception expected) { return; }
        throw new AssertionError("Unexpected acceptance");
    }

    private static byte[] sign(PrivateKey key, String payload) throws Exception {
        byte[] data = payload.getBytes(US_ASCII);
        Signature s = Signature.getInstance("Ed25519");
        s.initSign(key);
        s.update(data);
        return ("{\"Payload\":\"" + encoder.encodeToString(data) +
                "\",\"Signature\":\"" + encoder.encodeToString(s.sign()) + "\"}").getBytes(US_ASCII);
    }

    private static void synthetic(Path dir, byte[] envelope, File apk) throws Exception {
        AppFeed release = new AppFeed(envelope);
        release.verify(apk);
        if (!release.version.equals("1.2.3") || release.code != 123 || release.size != 65537) throw new AssertionError();
        reject(() -> new AppFeed(Arrays.copyOf(envelope, envelope.length - 5)));
        reject(() -> new AppFeed(new byte[4097]));
        byte[] damaged = envelope.clone();
        damaged[damaged.length-30] ^= 1;
        reject(() -> new AppFeed(damaged));
        byte[] data = Files.readAllBytes(apk.toPath());
        data[32768] = 1;
        Files.write(apk.toPath(), data);
        reject(() -> release.verify(apk));
        Files.write(apk.toPath(), Arrays.copyOf(data, data.length-1));
        reject(() -> release.verify(apk));
        PrivateKey key = KeyFactory.getInstance("Ed25519").generatePrivate(
            new PKCS8EncodedKeySpec(Files.readAllBytes(dir.resolve("test.pk8"))));
        String payload = new String(decoder.decode(new String(envelope, US_ASCII).split("\"")[3]), US_ASCII);
        for (String invalid : List.of(
                payload.replace("android", "filters"), payload.replace("android", "app"),
                payload.replace("IcarusMoth", "Other"), payload.replace("zap.mobile", "zap.other"),
                payload.replace("1.2.3", "1.02.3"), payload.replace("Code\":123", "Code\":0"),
                payload.replace("Code\":123", "Code\":2100000001"),
                payload.replace("65537", "67108865"), payload.replace("65537", "0"),
                payload.replace("Zap-Android.apk", "Other.apk"),
                payload.replaceFirst("Published\":[0-9]+", "Published\":9999999999"),
                payload.replace("\"Schema\":1", "\"Schema\":1,\"Schema\":1"))) {
            reject(() -> new AppFeed(sign(key, invalid)));
        }
        System.out.println("PASS Android publisher and verifier, trust pins, channel, package, metadata, bounds, signature and APK digest");
    }

    public static void main(String[] args) throws Exception {
        Path dir = Path.of(args[0]);
        if ("--prepare".equals(args[1])) { prepare(dir); return; }
        byte[] envelope = Files.readAllBytes(dir.resolve("Zap-android.json"));
        File apk = dir.resolve("Zap-Android.apk").toFile();
        if ("--reject".equals(args[1])) { reject(() -> new AppFeed(envelope)); return; }
        if ("--synthetic".equals(args[1])) { synthetic(dir, envelope, apk); return; }
        AppFeed expected = new AppFeed(envelope);
        expected.verify(apk);
        System.out.println("PASS release manifest and APK for " + expected.version + " (" + expected.code + ")");
        if ("--online".equals(args[1])) {
            AppFeed live = AppFeed.fetch();
            if (expected.code != live.code || !expected.version.equals(live.version)) throw new AssertionError("Release mismatch");
            File downloaded = new File(args[2]);
            live.download(downloaded);
            expected.verify(downloaded);
            System.out.println("PASS live Android update and APK match the locally verified release");
        }
    }
}
