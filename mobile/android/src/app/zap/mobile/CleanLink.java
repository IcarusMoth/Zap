package app.zap.mobile;

import java.net.URI;
import java.net.URLDecoder;
import java.util.regex.Pattern;

/** Same tracking keys as the browser. Never resolve links or follow redirect targets. */
final class CleanLink {
    private static final Pattern TRACKING = Pattern.compile(
        "utm_[a-z0-9_]+|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|ttclid|yclid|srsltid|" +
        "igshid|mc_[ce]id|_hsenc|_hsmi|li_fat_id|mkt_tok|vero_id",Pattern.CASE_INSENSITIVE);
    private static final Pattern SECRET = Pattern.compile(
        "x-amz-.+|x-goog-.+|oauth.*|.*(?:token|signature|password|session|secret|credential|signed|apikey).*|" +
        "hash|sig|expires?|exp|key|code|auth|state|sso|nonce|hmac|policy|jwt|key-pair-id|samlrequest|samlresponse|" +
        "redirect_uri|return_to",Pattern.CASE_INSENSITIVE);
    private static final Pattern SENSITIVE = Pattern.compile(
        "(?:^|[/?#._=-])(?:auth|authorize|oauth2?|sso|saml|sign-?in|log-?in|sign-?up|logout|accounts?|password|" +
        "register|checkout|billing|payments?|pay|basket|cart|reset|verify|invite|confirm|unsubscribe|downloads?|" +
        "banking|wallet)(?:$|[/?#._=&-])",Pattern.CASE_INSENSITIVE);

    static String clean(String raw) {
        if (raw == null || raw.length()>4096 || raw.indexOf('?')<0) return null;
        // A share can come from any app. Accept one unambiguous URL only.
        for (int i=0;i<raw.length();i++) if (raw.charAt(i)<33 || raw.charAt(i)>126) return null;
        try {
            URI url = new URI(raw);
            String query = url.getRawQuery(), host = url.getHost();
            if (!("https".equalsIgnoreCase(url.getScheme()) || "http".equalsIgnoreCase(url.getScheme())) ||
                    DomainRules.normalize(host)==null || !host.equals(url.getRawAuthority()) ||
                    query==null || query.indexOf(';')>=0 ||
                    SENSITIVE.matcher(host+url.getPath()+"#"+url.getFragment()).find()) return null;
            StringBuilder kept = new StringBuilder();
            boolean changed = false;
            for (String param : query.split("&",-1)) {
                if (param.isEmpty()) return null;
                int eq=param.indexOf('=');
                String key=URLDecoder.decode(eq<0?param:param.substring(0,eq),"UTF-8");
                if (key.length()>128 || !key.matches("[A-Za-z0-9._~-]+") || SECRET.matcher(key).matches()) return null;
                if (TRACKING.matcher(key).matches()) { changed=true; continue; }
                kept.append(kept.length()==0 ? '?' : '&').append(param);
            }
            if (!changed) return null;
            int fragment=raw.indexOf('#');
            return raw.substring(0,raw.indexOf('?'))+kept+(fragment>=0?raw.substring(fragment):"");
        } catch (Exception malformed) { return null; }
    }
}
