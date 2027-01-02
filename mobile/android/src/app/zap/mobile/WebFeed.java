package app.zap.mobile;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.*;

/** Data only. Threat names are exact DNS matches. Browser-only tokens never enter the VPN. */
final class WebFeed {
    private static final int LIMIT = 330000;
    private static final Pattern HEADER = Pattern.compile(
        "\\{\"Schema\":1,\"Repository\":\"IcarusMoth/Zap\",\"Channel\":\"web\"," +
        "\"Version\":\"([0-9]{10})\",\"Published\":([0-9]{10}),\"Hosts\":\\[\"");
    private static final String MARKERS = "\"],\"Markers\":[\"", NOTICE = "\"],\"Notice\":\"";
    private static final Pattern TOKEN = Pattern.compile("[a-z0-9][a-z0-9-]{4,62}[a-z0-9]");
    private static final Pattern SENSITIVE = Pattern.compile(
        "(?:^|[.-])(?:token|session|secret|email|password|auth|login|checkout|accounts|pay|sso|updates?|downloads?)" +
        "(?:[.-]|$)|[a-f0-9]{16}|[0-9]{10}");
    // Mirror the publisher's protected hosts. Public suffix exclusion runs upstream.
    private static final Set<String> RESERVED = new HashSet<>(Arrays.asList((
        "local localhost localdomain corp home lan internal invalid onion test example alt " +
        "example.org example.com example.net arpa github.com githubusercontent.com githubassets.com github.io github.dev githubapp.com " +
        "apple.com icloud.com apple-cloudkit.com microsoft.com microsoftonline.com office.com live.com onedrive.com windows.com " +
        "windowsupdate.com msftconnecttest.com mozilla.com mozilla.org firefox.com google.com googleusercontent.com googleapis.com " +
        "gstatic.com googlevideo.com gmail.com youtube.com youtu.be ajay.app sponsor.ajay.app facebook.com instagram.com " +
        "whatsapp.com x.com twitter.com reddit.com amazon.com amazonaws.com cloudfront.net cloudflare.com cloudflare.net " +
        "cloudflare-dns.com paypal.com stripe.com discord.com t.co bit.ly tinyurl.com linkedin.com dropbox.com " +
        "wikipedia.org wikimedia.org wordpress.com wordpress.org adobe.com shopify.com netflix.com spotify.com " +
        "digicert.com letsencrypt.org pki.goog phish.co.za blocklistproject.github.io").split(" ")));

    final long version;
    final DomainRules.HostList hosts;
    final int count;
    final String notice;

    private static void require(boolean condition) throws IOException {
        if (!condition) throw new IOException("Invalid threat data");
    }

    WebFeed(byte[] envelope, long now, long floor) throws Exception {
        byte[] payload = FilterFeed.verify(envelope,LIMIT);
        require(payload.length <= 245000);
        String data = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(payload)).toString();
        Matcher header = HEADER.matcher(data);
        require(header.lookingAt() && header.group(1).equals(header.group(2)));
        version = Long.parseLong(header.group(1));
        require(version >= 1700000000 && version >= floor && version >= now - 864000 && version <= now + 3600);
        int first = header.end(), split = data.indexOf(MARKERS,first), end = data.indexOf(NOTICE,split);
        require(split > first && end > split + MARKERS.length() && end - first - MARKERS.length() + 52 <= 239000 &&
            data.endsWith("\"}") && data.length() - end >= NOTICE.length()+102);
        String list = data.substring(first,split);
        count = validate(list,true);
        validate(data.substring(split+MARKERS.length(),end),false);
        notice = notice(data.substring(end+NOTICE.length(),data.length()-2));
        byte[] lines = list.replace("\",\"","\n").getBytes(StandardCharsets.US_ASCII);
        hosts = new DomainRules.HostList(new ByteArrayInputStream(lines));
    }

    private static int validate(String list, boolean names) throws IOException {
        int count = 0, pos = 0;
        String previous = "";
        Matcher sensitive = SENSITIVE.matcher("");
        while (true) {
            int sep = list.indexOf("\",\"",pos);
            String item = list.substring(pos,sep < 0 ? list.length() : sep);
            require(++count <= (names ? 8000 : 48) && previous.compareTo(item) < 0);
            if (names) {
                require(item.equals(DomainRules.normalize(item)) && !sensitive.reset(item).find());
                for (int i=item.lastIndexOf('.')+1; i<item.length(); i++)
                    require(item.charAt(i) >= 'a' && item.charAt(i) <= 'z');
                for (int start=0; ; ) {
                    require(!RESERVED.contains(item.substring(start)));
                    start = item.indexOf('.',start) + 1;
                    if (start == 0) break;
                }
            } else require(TOKEN.matcher(item).matches());
            if (sep < 0) return count;
            previous = item;
            pos = sep + 3;
        }
    }

    // The publisher currently emits plain UTF-8 with escaped line breaks and quotes.
    // This attribution is displayed as plain text and is never used as a rule.
    private static String notice(String raw) throws IOException {
        StringBuilder out = new StringBuilder();
        for (int i=0; i<raw.length(); i++) {
            char c = raw.charAt(i);
            require(c >= 32 && c != '"');
            if (c == '\\') {
                require(++i < raw.length());
                c = raw.charAt(i);
                if (c == 'n') c = '\n';
                else require(c == '"' || c == '\\');
            }
            out.append(c);
        }
        String text = out.toString();
        int bytes = text.getBytes(StandardCharsets.UTF_8).length;
        require(bytes >= 100 && bytes <= 4096);
        return text;
    }

    private static byte[] read(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) { return FilterFeed.read(in,LIMIT); }
    }

    static WebFeed cached(File file, long now, long floor) throws Exception {
        try { return new WebFeed(read(file),now,floor); }
        catch (Exception damaged) { return new WebFeed(read(FilterFeed.backup(file)),now,floor); }
    }

    static WebFeed refresh(File file, long now, long floor) throws Exception {
        return install(file,FilterFeed.download("Zap-web.json",LIMIT),now,floor);
    }

    static WebFeed install(File file, byte[] bytes, long now, long floor) throws Exception {
        WebFeed next = new WebFeed(bytes,now,floor);
        byte[] previous = null;
        try { previous = read(file); }
        catch (IOException absent) { /* First use or damaged cache. */ }
        if (Arrays.equals(previous,bytes)) return next;
        if (next.version == floor && previous != null) {
            WebFeed old = null;
            try { old = new WebFeed(previous,now,floor); }
            catch (Exception invalid) { /* Replace damaged copy. */ }
            require(old == null);
        }
        FilterFeed.saveBoth(file,bytes);
        return next;
    }
}
