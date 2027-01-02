// Package webpolicy defines the data-only boundary shared by the daily
// publisher and the desktop client. Nothing in the feed is executable.
package webpolicy

import (
	"encoding/json"
	"regexp"
	"strings"

	"golang.org/x/net/publicsuffix"
)

const (
	MaxHosts   = 8000
	MaxMarkers = 48
	MaxBytes   = 239_000
)

type Data struct {
	Version string   `json:"version"`
	Hosts   []string `json:"hosts"`
	Markers []string `json:"markers"`
}

var domain = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)
var sensitive = regexp.MustCompile(`(?:^|[.-])(?:token|session|secret|email|password|auth|login|checkout|accounts|pay|sso|updates?|downloads?)(?:[.-]|$)|[a-f0-9]{16}|\d{10}`)
var marker = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{4,62}[a-z0-9]$`)

// Keep shared services, update endpoints and reserved examples out even if a
// publisher reports abuse on a particular URL. Private hosting suffixes are
// excluded too, so a report about one tenant cannot disable the service.
var protected = func() map[string]bool {
	out := make(map[string]bool)
	for _, root := range strings.Fields(`
		local localhost localdomain corp home lan internal invalid onion test example alt
		example.org example.com example.net arpa github.com githubusercontent.com githubassets.com github.io github.dev githubapp.com
		apple.com icloud.com apple-cloudkit.com microsoft.com microsoftonline.com office.com live.com onedrive.com windows.com
		windowsupdate.com msftconnecttest.com mozilla.com mozilla.org firefox.com google.com googleusercontent.com googleapis.com
		gstatic.com googlevideo.com gmail.com youtube.com youtu.be ajay.app sponsor.ajay.app facebook.com instagram.com
		whatsapp.com x.com twitter.com reddit.com amazon.com amazonaws.com cloudfront.net cloudflare.com cloudflare.net
		cloudflare-dns.com paypal.com stripe.com discord.com t.co bit.ly tinyurl.com linkedin.com dropbox.com
		wikipedia.org wikimedia.org wordpress.com wordpress.org adobe.com shopify.com netflix.com spotify.com
		digicert.com letsencrypt.org pki.goog phish.co.za blocklistproject.github.io
	`) {
		out[root] = true
	}
	return out
}()

func ValidHost(host string) bool {
	if len(host) < 4 || len(host) > 253 || !domain.MatchString(host) || sensitive.MatchString(host) {
		return false
	}
	suffix, icann := publicsuffix.PublicSuffix(host)
	if !icann || suffix == host || suffix == "arpa" {
		return false
	}
	for rest := host; ; {
		if protected[rest] {
			return false
		}
		_, parent, found := strings.Cut(rest, ".")
		if !found {
			break
		}
		rest = parent
	}
	return true
}

func (d Data) Valid() bool {
	if len(d.Hosts) == 0 || len(d.Hosts) > MaxHosts || len(d.Markers) == 0 || len(d.Markers) > MaxMarkers {
		return false
	}
	for i, host := range d.Hosts {
		if (i > 0 && d.Hosts[i-1] >= host) || !ValidHost(host) {
			return false
		}
	}
	for i, token := range d.Markers {
		if (i > 0 && d.Markers[i-1] >= token) || !marker.MatchString(token) {
			return false
		}
	}
	data, err := json.Marshal(d)
	return err == nil && len(data) <= MaxBytes
}
