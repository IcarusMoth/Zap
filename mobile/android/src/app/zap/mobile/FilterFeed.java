package app.zap.mobile;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.*;
import java.util.*;
import java.util.regex.*;
import java.util.zip.*;

/** Only data signed by the existing Zap filter publisher enters the local index. */
final class FilterFeed {
    static final String ROOT = "https://github.com/IcarusMoth/Zap/releases/download/zap-filters/";
    static final String KEY = "MCowBQYDK2VwAyEApQBvY+c/3Fnr4yzG3u6eVbjYls349zjLdlN9BvUcqcs=";
    private static final int MAX_META = 16384, MAX_ZIP = 4_000_000;
    // Match only the Go publisher's canonical schema. A format change must fail closed.
    private static final Pattern ENVELOPE = Pattern.compile(
        "\\{\"Payload\":\"([A-Za-z0-9+/=]+)\",\"Signature\":\"([A-Za-z0-9+/=]+)\"\\}\n?");
    private static final Pattern PAYLOAD = Pattern.compile(
        "\\{\"Schema\":1,\"Repository\":\"IcarusMoth/Zap\",\"Channel\":\"filters\"," +
        "\"Version\":\"([0-9]{10})\",\"Published\":([0-9]{10}),\"Files\":\\{\"Zap-filters\\.zip\":" +
        "\\{\"Size\":([0-9]{1,7}),\"SHA256\":\"([a-f0-9]{64})\"\\}\\}\\}");
    final long version;
    private final int length;
    private final String digest;

    private static void require(boolean ok) throws IOException {
        if (!ok) throw new IOException("Invalid filter release");
    }

    static byte[] verify(byte[] envelope, int maxBytes) throws Exception {
        require(envelope.length <= maxBytes);
        Matcher outer = ENVELOPE.matcher(new String(envelope, StandardCharsets.US_ASCII));
        require(outer.matches());
        Base64.Decoder b64 = Base64.getDecoder();
        byte[] payload = b64.decode(outer.group(1));
        require(Publisher.signed(KEY,payload,b64.decode(outer.group(2))));
        return payload;
    }

    FilterFeed(byte[] envelope, long now, long floor) throws Exception {
        Matcher doc = PAYLOAD.matcher(new String(verify(envelope,MAX_META), StandardCharsets.US_ASCII));
        require(doc.matches() && doc.group(1).equals(doc.group(2)));
        version = Long.parseLong(doc.group(1));
        length = Integer.parseInt(doc.group(3));
        digest = doc.group(4);
        require(version >= floor && version <= now + 3600 && version >= now - 864000);
        require(length > 0 && length <= MAX_ZIP);
    }

    static byte[] read(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) != -1;) {
            require(n > 0 && out.size() + n <= limit);
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    DomainRules unpack(byte[] archive, Set<String> allow, Set<String> block) throws Exception {
        require(archive.length == length);
        byte[] sha = MessageDigest.getInstance("SHA-256").digest(archive);
        for (int i = 0; i < sha.length; i++)
            require((sha[i] & 255) == Integer.parseInt(digest.substring(i*2,i*2+2),16));
        Set<String> pending = new HashSet<>(Arrays.asList("maximum.txt","suffixes.txt","automatic.txt","expanded.txt","NOTICE.txt"));
        byte[] exact = null, suffix = null;
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            for (ZipEntry item; (item = zip.getNextEntry()) != null;) {
                String name = item.getName();
                require(pending.remove(name));
                byte[] data = read(zip, name.equals("NOTICE.txt") ? 65536 : 2_000_000);
                require(data.length > 0);
                if (name.equals("maximum.txt")) exact = data;
                if (name.equals("suffixes.txt")) suffix = data;
            }
        }
        require(pending.isEmpty() && validSize(exact, 50000) && validSize(suffix, 40000));
        return new DomainRules(new ByteArrayInputStream(exact), new ByteArrayInputStream(suffix), allow, block);
    }

    private static boolean validSize(byte[] data, int minimum) {
        int lines = 0;
        for (byte c : data) if (c == '\n') lines++;
        return lines >= minimum && lines <= 100000 && data[data.length - 1] == '\n';
    }

    static byte[] download(String name, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ReleaseDownload.get(ROOT, name, limit, out);
        return out.toByteArray();
    }

    static final class Pack {
        final DomainRules rules;
        final long version;
        Pack(DomainRules rules, long version) { this.rules = rules; this.version = version; }
    }

    static Pack cached(File file, long now, long floor, Set<String> allow, Set<String> block) throws Exception {
        try (DataInputStream saved = new DataInputStream(new BufferedInputStream(new FileInputStream(file)))) {
            int size = saved.readInt();
            require(size > 0 && size <= MAX_META);
            byte[] envelope = new byte[size];
            saved.readFully(envelope);
            FilterFeed feed = new FilterFeed(envelope, now, floor);
            return new Pack(feed.unpack(read(saved, MAX_ZIP), allow, block), feed.version);
        }
    }

    static Pack recover(File file, long now, long floor, Set<String> allow, Set<String> block) throws Exception {
        try { return cached(file,now,floor,allow,block); }
        catch (Exception damaged) { return cached(backup(file),now,floor,allow,block); }
    }

    static File backup(File file) { return new File(file.getParentFile(),file.getName()+".bak"); }

    // Keep a second copy of the same verified release. Neither copy is ever
    // trusted on disk, and recovery never relaxes age or rollback checks.
    static void save(File file, byte[]... parts) throws IOException {
        File temp = File.createTempFile("zap", ".part", file.getParentFile());
        try {
            try (FileOutputStream out = new FileOutputStream(temp)) {
                for (byte[] part : parts) out.write(part);
                out.getFD().sync();
            }
            Files.move(temp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally { temp.delete(); }
    }

    static void saveBoth(File file, byte[]... parts) throws IOException {
        save(file,parts);
        try { save(backup(file),parts); }
        catch (IOException ignored) { /* A backup is optional on low storage. */ }
    }

    static Pack refresh(File file, long now, long floor, Set<String> allow, Set<String> block) throws Exception {
        byte[] meta = download("Zap-filters.json", MAX_META);
        FilterFeed feed = new FilterFeed(meta, now, floor);
        if (feed.version == floor && file.isFile()) {
            try { return cached(file, now, floor, allow, block); }
            catch (Exception missing) { /* Repair a damaged cache using the signed ZIP. */ }
        }
        byte[] zip = download("Zap-filters.zip", feed.length);
        return install(file, meta, zip, now, floor, allow, block);
    }

    static Pack install(File file, byte[] meta, byte[] zip, long now, long floor,
                        Set<String> allow, Set<String> block) throws Exception {
        FilterFeed feed = new FilterFeed(meta, now, floor);
        DomainRules rules = feed.unpack(zip, allow, block);
        byte[] size = java.nio.ByteBuffer.allocate(4).putInt(meta.length).array();
        saveBoth(file, size, meta, zip);
        return new Pack(rules,feed.version);
    }
}
