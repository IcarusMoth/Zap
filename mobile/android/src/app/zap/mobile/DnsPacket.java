package app.zap.mobile;

import java.util.Arrays;
import java.util.Locale;

/** A single UDP question from Zap's DNS-only IPv4 TUN. No sockets or retained history. */
public final class DnsPacket {
    public static final String TUN_ADDRESS = "192.0.2.1";
    public static final String DNS_ADDRESS = "192.0.2.2";
    public static final int MTU = 1500;
    private static final int IP_SIZE = 20, HEADERS = IP_SIZE + 8, DNS_HEADER = 12;
    private static final int MAX_DNS = MTU - HEADERS;

    public final String host;
    /** The DNS message only. It does not alias the service's reusable read buffer. */
    public final byte[] query;
    private final int port, questionEnd, maxReply;

    private DnsPacket(String host, byte[] query, int port, int questionEnd, int maxReply) {
        this.host = host;
        this.query = query;
        this.port = port;
        this.questionEnd = questionEnd;
        this.maxReply = maxReply;
    }

    private static int u16(byte[] b, int i) {
        return ((b[i] & 255) << 8) | (b[i + 1] & 255);
    }

    private static void put16(byte[] b, int i, int v) {
        b[i] = (byte) (v >>> 8);
        b[i + 1] = (byte) v;
    }

    public static DnsPacket parse(byte[] ip, int length) {
        if (ip == null || length < HEADERS + DNS_HEADER + 5 || length > MTU || length > ip.length)
            return null;
        // Only accept the tunnel's local addresses. The app never acts as a public resolver.
        if (ip[0] != 0x45 || ip[9] != 17 || u16(ip, 2) != length || (u16(ip, 6) & 0xbfff) != 0
                || u16(ip, 12) != 0xc000 || u16(ip, 14) != 0x0201
                || u16(ip, 16) != 0xc000 || u16(ip, 18) != 0x0202
                || u16(ip, 20) == 0 || u16(ip, 22) != 53 || u16(ip, 24) != length - IP_SIZE)
            return null;
        int d = HEADERS;
        if ((u16(ip, d + 2) & ~0x0130) != 0 || u16(ip, d + 4) != 1
                || u16(ip, d + 6) != 0 || u16(ip, d + 8) != 0 || u16(ip, d + 10) > 1)
            return null;
        int p = d + DNS_HEADER;
        StringBuilder name = new StringBuilder();
        while (p < length && ip[p] != 0) {
            int size = ip[p++] & 255;
            if (size > 63 || p + size > length || p + size - d - DNS_HEADER > 254) return null;
            if (name.length() != 0) name.append('.');
            for (int i = 0; i < size; i++) {
                int c = ip[p++] & 255;
                // Preserve service labels such as _tcp. Reject ambiguous embedded separators.
                if (c <= 32 || c >= 127 || c == '.') return null;
                name.append((char) c);
            }
        }
        if (p + 5 > length || u16(ip, p + 3) != 1) return null;
        int type = u16(ip, p + 1);
        if (type == 0 || type == 251 || type == 252) return null;
        p += 5;
        int questionEnd = p - d, limit = 512;
        if (u16(ip, d + 10) == 1) {
            // Permit one EDNS OPT record. Preserve its options on outbound requests.
            if (p + 11 > length || ip[p] != 0 || u16(ip, p + 1) != 41
                    || u16(ip, p + 5) != 0 || u16(ip, p + 9) != length - p - 11)
                return null;
            limit = Math.min(MAX_DNS, Math.max(512, u16(ip, p + 3)));
            p += 11;
            while (p < length) {
                if (p + 4 > length) return null;
                p += 4 + u16(ip, p + 2);
            }
        }
        if (p != length) return null;
        return new DnsPacket(name.toString().toLowerCase(Locale.ROOT),
                Arrays.copyOfRange(ip, d, length), u16(ip, 20), questionEnd, limit);
    }

    /** Zero address for A/AAAA, NOERROR with no data for other types including HTTPS. */
    public byte[] blocked() {
        int type = u16(query, questionEnd - 4);
        int bytes = type == 1 ? 4 : type == 28 ? 16 : 0;
        return localAnswer(0, bytes);
    }

    public byte[] failed() {
        return localAnswer(2, 0); // SERVFAIL
    }

    private byte[] localAnswer(int flags, int addressSize) {
        byte[] answer = new byte[questionEnd + (addressSize == 0 ? 0 : 12 + addressSize)];
        System.arraycopy(query, 0, answer, 0, questionEnd);
        // Return the original ID and RD/CD bits, never assert DNSSEC validation.
        put16(answer, 2, 0x8080 | flags | (u16(query, 2) & 0x0110));
        put16(answer, 10, 0);
        if (addressSize != 0) {
            put16(answer, 6, 1);
            put16(answer, questionEnd, 0xc00c);
            put16(answer, questionEnd + 2, u16(query, questionEnd - 4));
            put16(answer, questionEnd + 4, 1);
            put16(answer, questionEnd + 8, 30);
            put16(answer, questionEnd + 10, addressSize);
        }
        return wrap(answer);
    }

    /** Validate the upstream DNS reply before returning it to the requesting socket. */
    public byte[] reply(byte[] wire) {
        if (wire == null || wire.length < questionEnd || wire.length > 65535
                || u16(wire, 0) != u16(query, 0) || (u16(wire, 2) & 0xf840) != 0x8000
                || u16(wire, 4) != 1) return null;
        for (int i = DNS_HEADER; i < questionEnd; i++) {
            if (wire[i] == query[i]) continue;
            // Some resolvers lowercase labels. Type and class must match exactly.
            if (i >= questionEnd - 4 || !sameLetter(wire[i], query[i])) return null;
        }
        // Keep TC responses small rather than sending IP fragments into the tunnel.
        if (wire.length > maxReply || (u16(wire, 2) & 0x0200) != 0) return localAnswer(0x0200, 0);
        int records = u16(wire, 6) + u16(wire, 8) + u16(wire, 10);
        int p = questionEnd;
        for (int i = 0; i < records; i++) {
            p = afterOwner(wire, p);
            if (p < 0 || p + 10 > wire.length) return null;
            p += 10 + u16(wire, p + 8);
            if (p > wire.length) return null;
        }
        return p == wire.length ? wrap(wire) : null;
    }

    private static boolean sameLetter(byte a, byte b) {
        int c = a | 32;
        return c >= 'a' && c <= 'z' && c == (b | 32);
    }

    // Follow only backward compression pointers. Drop truncated or cyclic owners.
    private static int afterOwner(byte[] wire, int offset) {
        int p = offset, next = -1, size = 0, jumps = 0;
        while (p < wire.length) {
            int n = wire[p++] & 255;
            if (n == 0) return next < 0 ? p : next;
            if ((n & 0xc0) == 0xc0) {
                if (p >= wire.length || ++jumps > 32) return -1;
                int target = ((n & 63) << 8) | (wire[p] & 255);
                if (target < DNS_HEADER || target >= p - 1) return -1;
                if (next < 0) next = p + 1;
                p = target;
            } else {
                size += 1 + n;
                if (n > 63 || size > 254) return -1;
                p += n;
            }
        }
        return -1;
    }

    private byte[] wrap(byte[] wire) {
        byte[] ip = new byte[HEADERS + wire.length];
        ip[0] = 0x45;
        put16(ip, 2, ip.length);
        put16(ip, 6, 0x4000);
        ip[8] = 64;
        ip[9] = 17;
        put16(ip, 12, 0xc000);
        put16(ip, 14, 0x0202);
        put16(ip, 16, 0xc000);
        put16(ip, 18, 0x0201);
        put16(ip, 10, checksum(ip, 0, IP_SIZE, 0));
        int udpLength = ip.length - IP_SIZE;
        put16(ip, 20, 53);
        put16(ip, 22, port);
        put16(ip, 24, udpLength);
        System.arraycopy(wire, 0, ip, HEADERS, wire.length);
        // IPv4 pseudo-header starts with the two addresses at byte 12.
        int udp = checksum(ip, 12, ip.length, 17 + udpLength);
        put16(ip, 26, udp == 0 ? 0xffff : udp);
        return ip;
    }

    private static int checksum(byte[] data, int start, int end, int sum) {
        int p = start;
        for (; p + 1 < end; p += 2) sum += u16(data, p);
        if (p < end) sum += (data[p] & 255) << 8;
        while ((sum >>> 16) != 0) sum = (sum & 0xffff) + (sum >>> 16);
        return ~sum & 65535;
    }
}
