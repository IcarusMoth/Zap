package app.zap.mobile;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/** Offline test fixtures. No emulator, system network, Android API or third party dependencies. */
public final class CoreTest {
    private static final int HEADER = 28;

    private static void require(boolean result, String message) {
        if (!result) throw new AssertionError(message);
    }

    private static InputStream lines(String hosts) {
        return new ByteArrayInputStream(hosts.getBytes(StandardCharsets.UTF_8));
    }

    private static void rules() throws IOException {
        Set<String> allowed = new HashSet<>(Arrays.asList("EXCEPT.ADS.TEST.", "conflict.test"));
        Set<String> denied = new HashSet<>(Arrays.asList("denied.TEST", "conflict.test"));
        DomainRules names = new DomainRules(lines("ads.test\nexact.test\nzz.test"),
                lines("ads.test\nother.test\n"), allowed, denied);
        denied.clear();
        allowed.clear();
        require(names.blocks("ads.test") && names.blocks("one.two.Ads.test."), "suffix");
        require(names.blocks("other.test") && names.blocks("new.other.test"), "independent suffix");
        require(names.blocks("zz.test") && !names.blocks("new.zz.test"), "last line without LF");
        require(names.blocks("exact.test") && !names.blocks("a.exact.test"), "exact only");
        require(!names.blocks("notads.test") && !names.blocks("ads.test.net"), "label boundaries");
        require(!names.blocks("except.ads.test") && names.blocks("sub.except.ads.test"), "allow exact");
        require(names.blocks("denied.test") && !names.blocks("new.denied.test"), "deny exact");
        require(!names.blocks("conflict.test"), "allow overrides all");
        DomainRules fingerprints = new DomainRules(names,null,0,true);
        require(!names.blocks("fpjs.io") && fingerprints.decision("fpjs.io")==DomainRules.FINGERPRINT &&
            fingerprints.blocks("cdn.fingerprintjs.com") && fingerprints.blocks("fpjscdn.net") &&
            fingerprints.blocks("openfpcdn.io") && !fingerprints.blocks("cdn.jsdelivr.net") &&
            !fingerprints.blocks("unpkg.com") && !fingerprints.blocks("cdnjs.cloudflare.com"),
            "optional fingerprinting without blocking shared CDNs");
        require("example.net".equals(DomainRules.normalize("  EXAMPLE.net. ")), "normalize");
        for (String bad : new String[] {null, "", ".", "a", "localhost", "..", "bad..example",
                "https://ads.test", "ads.test/path", "*", "ad s.test", "*.test", ".ads.test",
                "ads.test..", "192.0.2.1", "example.net:123", "ads.test?x", "-a.test",
                "a-.test", "ad.test-", "a..test", "foo.test.123", repeat('a', 64) + ".test"})
            require(DomainRules.normalize(bad) == null && !names.blocks(bad), "reject bad name");
        for (String bad : new String[] {"\n", "bad..test", "z.test\na.test", "a.test\na.test",
                "A.test", "one.test\n\n", "x.123", "a.test\n-a.test", repeat('b', 64) + ".test"}) {
            try {
                new DomainRules(lines(bad), lines(""), allowed, denied);
                throw new AssertionError("Bad asset loaded");
            } catch (IOException expected) { /* Invalid input must not create a partial index. */ }
        }
        Path exact = Paths.get("shared/maximum.txt"), suffix = Paths.get("shared/suffixes.txt");
        DomainRules full;
        try (InputStream a = Files.newInputStream(exact); InputStream b = Files.newInputStream(suffix)) {
            full = new DomainRules(a, b, allowed, denied);
        }
        for (Path path : new Path[] {exact, suffix}) {
            int count = 0;
            try (BufferedReader reader = Files.newBufferedReader(path)) {
                for (String line; (line = reader.readLine()) != null;) {
                    require(full.blocks(path == exact ? line : "fresh." + line), "pack mismatch");
                    count++;
                }
            }
            require(count > 40000, "missing production lists");
            System.out.println("PASS " + count + " entries in " + path);
        }
        require(full.blocks("ads.pubmatic.com") && full.blocks("test.openx.net"), "production ad names");
        for (String host : new String[] {"github.com", "google.com", "apple.com", "example.org",
                "raw.githubusercontent.com", "accounts.google.com", "android.com", "notopenx.net"})
            require(!full.blocks(host), "critical domain " + host);
        System.out.println("PASS exact, suffix, exceptions, precedence, validation under 16 MiB heap");
    }

    private static void links() {
        String base="https://example.org/story";
        require(base.equals(CleanLink.clean(base+"?%75tm_source=article&fbclid=2")), "remove only tracking query");
        require((base+"?a=z+a%20b&a=3#test").equals(CleanLink.clean(
            base+"?a=z+a%20b&UTM_campaign=test&a=3&gclid=123#test")), "preserve raw URL and parameter order");
        for (String raw : new String[] {null,"javascript:alert(1)?utm_test=123",
            base,base+"?a=2","http://user@example.org/?fbclid=1",base+"?fbclid=1&X-Amz-Signature=1",
            base+"?%74oken=x&fbclid=1",base+"?fbclid=1&a=2;token=b",base+"?utm_=1",base+"/login?gclid=1",
            base+"?utm_test=1#checkout",base+"?utm_test=%XX",base+"?utm_test=2\n"+base,
            base+"?utm_source=foo&state=encoded","https://example.org:443/?utm_id=t"})
            require(CleanLink.clean(raw)==null,"preserve ambiguous and sensitive links");
        System.out.println("PASS tracking link removal, raw query order and sensitive link exceptions");
    }

    private static String repeat(char c, int n) {
        char[] result = new char[n];
        Arrays.fill(result, c);
        return new String(result);
    }

    private static void put(byte[] b, int i, int value) {
        b[i] = (byte) (value >>> 8);
        b[i + 1] = (byte) value;
    }

    private static int get(byte[] b, int i) {
        return (b[i] & 255) * 256 + (b[i + 1] & 255);
    }

    private static byte[] packet(String host, int type, int edns) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        buf.write(new byte[HEADER + 12]);
        if (!host.isEmpty()) {
            for (String label : host.split("[.]")) {
                buf.write(label.length());
                buf.write(label.getBytes(StandardCharsets.US_ASCII));
            }
        }
        buf.write(new byte[] {0, (byte)(type >>> 8), (byte) type, 0, 1});
        if (edns > 0)
            buf.write(new byte[] {0, 0, 41, (byte)(edns >>> 8), (byte)edns, 0, 0, (byte)128, 0, 0, 0});
        byte[] ip = buf.toByteArray();
        ip[0] = 0x45;
        ip[8] = 64;
        ip[9] = 17;
        put(ip, 2, ip.length);
        put(ip, 6, 0x4000);
        System.arraycopy(InetAddress.getByName(DnsPacket.TUN_ADDRESS).getAddress(), 0, ip, 12, 4);
        System.arraycopy(InetAddress.getByName(DnsPacket.DNS_ADDRESS).getAddress(), 0, ip, 16, 4);
        put(ip, 20, 53214);
        put(ip, 22, 53);
        put(ip, 24, ip.length - 20);
        put(ip, HEADER, 0xbeef);
        put(ip, HEADER + 2, 0x0130); // recursion, authenticated data requested, checking disabled
        put(ip, HEADER + 4, 1);
        if (edns > 0) put(ip, HEADER + 10, 1);
        return ip;
    }

    private static void checksums(byte[] ip) {
        require(ip.length == get(ip, 2) && ip.length <= DnsPacket.MTU, "IP packet length");
        require(get(ip, 14) == 0x0202 && get(ip, 18) == 0x0201, "reversed IP pair");
        require(get(ip, 20) == 53 && get(ip, 22) == 53214, "reversed UDP ports");
        require(get(ip, 24) == ip.length - 20 && get(ip, 26) != 0, "UDP header");
        require(get(ip, HEADER) == 0xbeef && get(ip, HEADER + 4) == 1, "ID and question");
        int sum = 0;
        for (int i = 0; i < 20; i += 2) sum += get(ip, i);
        require(sum % 65535 == 0, "IP checksum");
        sum = 17 + get(ip, 24);
        for (int i = 12; i < ip.length; i++)
            sum += (ip[i] & 255) * (i % 2 == 0 ? 256 : 1);
        require(sum % 65535 == 0, "UDP checksum");
    }

    private static void synthetic() throws IOException {
        for (String host : new String[] {"AD.EXAMPLE", "ads.example", "_https._tcp.example", ""}) {
            for (int type : new int[] {1, 28, 65, 12, 16, 257}) {
                for (int edns : new int[] {0, 1232}) {
                    byte[] ip = packet(host, type, edns);
                    byte[] larger = Arrays.copyOf(ip, 1500);
                    DnsPacket dns = DnsPacket.parse(larger, ip.length);
                    Arrays.fill(larger, (byte)0);
                    require(dns != null && host.equalsIgnoreCase(dns.host), "question host");
                    require(Arrays.equals(dns.query, Arrays.copyOfRange(ip, HEADER, ip.length)),
                            "question copy and exact EDNS bytes");
                    byte[] answer = dns.blocked();
                    checksums(answer);
                    int bytes = type == 1 ? 4 : type == 28 ? 16 : 0;
                    int end = ip.length - (edns == 0 ? 0 : 11);
                    require(answer.length == end + (bytes == 0 ? 0 : 12 + bytes), "answer size");
                    require(get(answer, HEADER + 2) == 0x8190 && get(answer, HEADER + 10) == 0,
                            "no DNSSEC authentication, OPT not echoed");
                    require(get(answer, HEADER + 6) == (bytes == 0 ? 0 : 1), "answer count");
                    if (bytes > 0) {
                        require(get(answer, end) == 0xc00c && get(answer, end + 2) == type, "RR type");
                        require(get(answer, end + 8) == 30 && get(answer, end + 10) == bytes, "TTL and address");
                        for (int i = end + 12; i < answer.length; i++)
                            require(answer[i] == 0, "zero address");
                    }
                    byte[] failed = dns.failed();
                    checksums(failed);
                    require(get(failed, HEADER + 2) == 0x8192 && get(failed, HEADER + 6) == 0
                            && failed.length == end, "SERVFAIL");
                }
            }
        }
        System.out.println("PASS A, AAAA, HTTPS, PTR, TXT, CAA, EDNS0, SERVFAIL and checksums");
    }

    private static void reject(byte[] ip) {
        require(DnsPacket.parse(ip, ip.length) == null, "invalid request accepted");
    }

    private static void forwarding() throws IOException {
        byte[] ip = packet("EXAMPLE.org", 1, 1232);
        DnsPacket dns = DnsPacket.parse(ip, ip.length);
        require(dns != null && "example.org".equals(dns.host), "lowercase query");
        byte[] answer = dns.blocked();
        byte[] wire = Arrays.copyOfRange(answer, HEADER, answer.length);
        wire[13] = 'e'; // An upstream may alter case.
        wire[wire.length - 4] = (byte)192;
        wire[wire.length - 2] = 2;
        wire[wire.length - 1] = 17;
        byte[] good = dns.reply(wire);
        checksums(good);
        require(Arrays.equals(wire, Arrays.copyOfRange(good, HEADER, good.length)), "upstream bytes");
        for (int k : new int[] {0, 2, 5, 7, 13, 26, 28, 30, 40}) {
            byte[] changed = wire.clone();
            changed[k] ^= (byte)(k == 2 ? 128 : 1);
            require(dns.reply(changed) == null, "response mismatch " + k);
        }
        for (int i = 0; i < wire.length; i++)
            require(dns.reply(Arrays.copyOf(wire, i)) == null, "partial response");
        require(dns.reply(null) == null && dns.reply(dns.query) == null, "no reply or reflected query");
        require(dns.reply(Arrays.copyOf(wire, wire.length + 1)) == null, "extra trailing data");
        byte[] tc = dns.reply(Arrays.copyOf(wire, 1233));
        checksums(tc);
        require((get(tc, HEADER + 2) & 0x0200) != 0 && get(tc, HEADER + 6) == 0, "truncated");
        put(wire, 2, 0x8380);
        require(Arrays.equals(tc, dns.reply(wire)), "upstream TC preserved");
        require(DnsPacket.parse(null, 0) == null && DnsPacket.parse(ip, -1) == null
                && DnsPacket.parse(ip, ip.length + 1) == null, "invalid read");
        for (int k : new int[] {0, 2, 6, 9, 12, 19, 23, 24, 30, 33, 35, 37, 39, 40,
                ip.length - 12, ip.length - 9, ip.length - 1}) {
            byte[] bad = ip.clone();
            bad[k] ^= (byte)(k == 30 || k == 40 ? 128 : 1);
            reject(bad);
        }
        for (int size = 0; size < ip.length; size++) {
            byte[] partial = Arrays.copyOf(ip, size);
            if (size >= HEADER) {
                put(partial, 2, size);
                put(partial, 24, size - 20);
            }
            reject(partial);
        }
        reject(packet("example.org", 252, 0));
        reject(packet(repeat('a', 64) + ".test", 1, 0));
        System.out.println("PASS safe forwarding, ID/question checks, truncation, packet rejection");
    }

    public static void main(String[] args) throws IOException {
        rules();
        links();
        synthetic();
        forwarding();
    }
}
