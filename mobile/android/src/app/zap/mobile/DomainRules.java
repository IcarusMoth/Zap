package app.zap.mobile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/** Immutable snapshot. Callers own the two streams and may close them after construction. */
public final class DomainRules {
    private final HostList exact;
    private final HostList suffixes;
    private final Set<String> allowed;
    private final Set<String> denied;

    public DomainRules(InputStream exact, InputStream suffixes, Set<String> allowed,
                       Set<String> denied) throws IOException {
        this.exact = new HostList(exact);
        this.suffixes = new HostList(suffixes);
        this.allowed = normalizedSet(allowed);
        this.denied = normalizedSet(denied);
    }

    private static Set<String> normalizedSet(Set<String> raw) {
        Set<String> names = new HashSet<>();
        for (String item : raw) {
            String name = normalize(item);
            if (name != null) names.add(name);
        }
        return names;
    }

    /** Accept ASCII DNS names including punycode. Never interpret URLs, IPs or wildcards. */
    public static String normalize(String raw) {
        if (raw == null || raw.length() > 512) return null;
        String name = raw.trim();
        if (name.endsWith(".")) name = name.substring(0, name.length() - 1);
        if (name.length() < 4 || name.length() > 253) return null;
        int width = 0;
        boolean dot = false, letter = false;
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            if (c == '.') {
                if (width == 0 || name.charAt(i - 1) == '-') return null;
                width = 0;
                letter = false;
                dot = true;
                continue;
            }
            if (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z') {
                letter = true;
            } else if (!(c >= '0' && c <= '9') && !(c == '-' && width > 0)) {
                return null;
            }
            if (++width > 63) return null;
        }
        if (!dot || !letter || width < 2 || name.endsWith("-")) return null;
        return name.toLowerCase(Locale.ROOT);
    }

    public boolean blocks(String host) {
        String name = normalize(host);
        if (name == null || allowed.contains(name)) return false;
        if (denied.contains(name) || exact.contains(name, 0)) return true;
        // Check suffixes only at label boundaries. No substrings or regex per query.
        int start = 0;
        for (int dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', start)) {
            if (suffixes.contains(name, start)) return true;
            start = dot + 1;
        }
        return false;
    }

    // The signed packs are sorted ASCII. Keep the original bytes and four bytes per
    // line instead of allocating over 100,000 String objects and hash table entries.
    private static final class HostList {
        private final byte[] data;
        private final int[] starts;

        HostList(InputStream input) throws IOException {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = input.read(buf)) != -1; ) {
                if (n == 0 || bytes.size() + n > 2_000_000) throw new IOException("Invalid host pack size");
                bytes.write(buf, 0, n);
            }
            data = bytes.toByteArray();
            int count = data.length > 0 && data[data.length - 1] != '\n' ? 1 : 0;
            for (byte c : data) if (c == '\n') count++;
            if (count > 100_000) throw new IOException("Too many hosts");
            starts = new int[count + 1];
            int row = 0, width = 0;
            boolean dot = false, letter = false;
            for (int i = 0; i < data.length; i++) {
                byte c = data[i];
                if (c == '\n') {
                    validateRow(row++, i, width, dot, letter);
                    starts[row] = i + 1;
                    width = 0;
                    dot = letter = false;
                } else if (c == '.') {
                    if (width == 0 || data[i - 1] == '-') throw new IOException("Invalid host label");
                    dot = true;
                    letter = false;
                    width = 0;
                } else {
                    if (c >= 'a' && c <= 'z') letter = true;
                    else if (!(c >= '0' && c <= '9') && !(c == '-' && width > 0))
                        throw new IOException("Invalid host character");
                    if (++width > 63) throw new IOException("Host label too long");
                }
            }
            if (row < count) {
                validateRow(row, data.length, width, dot, letter);
                starts[count] = data.length + 1;
            }
        }

        private void validateRow(int row, int end, int width, boolean dot, boolean letter)
                throws IOException {
            int start = starts[row];
            if (!dot || !letter || width < 2 || data[end - 1] == '-' || end - start > 253)
                throw new IOException("Invalid host");
            if (row > 0) {
                int a = starts[row - 1], b = start;
                while (a < start - 1 && b < end && data[a] == data[b]) { a++; b++; }
                if (b == end || (a < start - 1 && data[a] > data[b]))
                    throw new IOException("Host pack is unsorted or contains duplicate names");
            }
        }

        boolean contains(String name, int from) {
            int low = 0, high = starts.length - 2;
            while (low <= high) {
                int mid = (low + high) >>> 1;
                int p = starts[mid], end = starts[mid + 1] - 1, i = from;
                while (p < end && i < name.length() && data[p] == name.charAt(i)) { p++; i++; }
                if (p == end && i == name.length()) return true;
                if (p == end || (i < name.length() && data[p] < name.charAt(i))) low = mid + 1;
                else high = mid - 1;
            }
            return false;
        }
    }
}
