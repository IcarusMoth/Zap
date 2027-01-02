/* Loaded only in isolated extension contexts. Never persist an arbitrary
   URL, a page-provided path or free-form CSS. */
(() => {
  'use strict';
  const labels = /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/;
  const token = /^[a-zA-Z_][a-zA-Z0-9_-]{1,48}$/;
  const tag = /^(?:div|section|aside|figure|picture|img|span|a|li|article|ins|iframe|footer|video|object|embed|canvas|[a-z][a-z0-9]{0,24}-[a-z0-9-]{1,28})$/;
  // CSS also handles slots that have no identifiable resource.
  const slots = [
    'ins.adsbygoogle', 'amp-ad', 'amp-auto-ads', '[data-ad-slot][data-ad-client]',
    '[data-google-query-id][id^="div-gpt-ad"]', '[id^="div-gpt-ad-"]',
    '[id^="google_ads_iframe_"]', 'iframe[src^="https://googleads.g.doubleclick.net/"]',
    'iframe[title="Advertisement" i]', 'iframe[aria-label="Advertisement" i]',
    'iframe[title="Advertising" i]', 'iframe[aria-label="Advertising" i]',
    'iframe[title="Ad" i]', 'iframe[aria-label="Ad" i]',
    'iframe[title="Sponsored content" i]', 'iframe[aria-label="Sponsored content" i]',
    'iframe[title="Ad frame" i]', 'iframe[aria-label="Ad frame" i]',
    'iframe[title="Anzeige" i]', 'iframe[aria-label="Anzeige" i]',
    'iframe[title="Publicité" i]', 'iframe[aria-label="Publicité" i]',
    'iframe[title="Publicidad" i]', 'iframe[aria-label="Publicidad" i]',
    'iframe[title="Pubblicità" i]', 'iframe[aria-label="Pubblicità" i]',
    'iframe[title="Publicidade" i]', 'iframe[aria-label="Publicidade" i]',
    'iframe[title="Advertentie" i]', 'iframe[aria-label="Advertentie" i]',
    'iframe[title="広告"]', 'iframe[aria-label="広告"]',
    'iframe[title="广告"]', 'iframe[aria-label="广告"]',
    'iframe[title="廣告"]', 'iframe[aria-label="廣告"]',
    '[data-freestar-ad]', '[data-ad-position][data-ad-size]', '[data-ad-unit-path][data-ad-size]',
    '.ad-adhesion', '.ad-rectangle', '.ad-mrec', '.ad-interstitial', '.ad-wrap', '.ad-space',
    'iframe[src^="https://tpc.googlesyndication.com/"]',
    'iframe[src^="https://securepubads.g.doubleclick.net/"]',
    '[data-ad-unit-id]', '[data-advertisement-id]', '.ad-slot', '.ad-slot-container',
    '.ad-placement', '.ad-banner', '.ad-container', '.advertisement-wrapper',
    '.ad-leaderboard', '.ad-mpu', '.dfp-ad', '.gpt-ad', '.adsbygoogle',
    '#ad-leaderboard', '#ad-banner', '#ad-container', '#sponsored-ad',
    '[data-ad-slot]', '[data-ad-unit]', '[data-advertising-id]',
    '.advertisement', '.ad-unit', '.ad-wrapper', '.ad-box', '.ad-rail',
    '.ads-container', '.advertising-banner', '.sponsored-ad', '.ad-banner-wrapper',
    '[id^="ad-slot-"]', '[id^="ad_unit_"]', '[id^="ad-placement-"]',
    '[id^="taboola-"][data-mode]', '[data-widget-type="ad"]',
    '.google-auto-placed', 'ins[data-ad-client^="ca-pub-"]', 'iframe[id^="aswift_"]',
    'iframe[src^="https://adservice.google.com/"]', 'iframe[src^="https://ad.doubleclick.net/"]',
    '[data-native-ad-id]', '[data-ad-zone]', '[data-ad-placement]', '[data-dfp-slot]',
    '[data-advertisement-slot]', '[data-ad-slot-id]', '[data-ad-unit-path]', '[data-ad-format][data-ad-client]',
    '.ad-slot-wrapper', '.ad-slot-placeholder', '.ad-unit-container',
    '.ad-placement-container', '.ad-banner-container', '.native-ad-container',
    '.advertisement-container', '.advertisement-slot',
    '.trc_rbox .trc_spotlight_item', '[id^="ad-container-"]', '[id^="ad-banner-"]'
  ];
  const youtube = ['ytd-ad-slot-renderer', 'ytd-display-ad-renderer',
    'ytd-promoted-sparkles-web-renderer', 'ytd-in-feed-ad-layout-renderer',
    'ytd-companion-slot-renderer', 'ytd-promoted-video-renderer',
    'ytm-promoted-sparkles-web-renderer', 'ytd-banner-promo-renderer', '#player-ads',
    'ytd-promoted-sparkles-text-search-renderer', 'ytd-search-pyv-renderer',
    'ytd-action-companion-ad-renderer', 'ytm-ad-slot-renderer', 'ytm-promoted-video-renderer',
    'ytm-display-ad-renderer', 'ytm-companion-ad-renderer'];

  function host(url) {
    try {
      const u = new URL(url);
      return ['http:', 'https:'].includes(u.protocol) && validHost(u.hostname) ? u.hostname : null;
    } catch { return null; }
  }
  function validHost(name) {
    return typeof name === 'string' && name.length <= 253 && name.split('.').every(x => labels.test(x));
  }
  // Only allow fixed, ad-specific prefixes when an asset shares its host
  // with site content. Never derive a pattern from a full URL or landing link.
  const paths = ['/ads/', '/ad/', '/adserver/', '/adverts/', '/ad-service/',
    '/advertising/', '/advertisement/', '/advertisements/', '/api/ads/',
    '/api/v1/ads/', '/api/v2/ads/', '/assets/ads/', '/images/ads/',
    '/static/ads/', '/pagead/', '/ad-serving/', '/ad-banners/', '/prebid/',
    '/libs/ads/', '/ad-delivery/', '/video-ads/', '/adservice/', '/gampad/',
    '/api/v3/ads/', '/api/ad/', '/api/adserver/', '/api/advertisements/',
    '/adserve/', '/ad-serving-api/', '/ad-assets/', '/native-ads/', '/banner-ads/',
    '/display-ads/', '/static/advertisements/', '/assets/advertisements/'];
  const roles = ['image', 'sub_frame', 'script', 'media'];
  const service = /^(?:(?:ads?|adserver|adservers|adservice|adservices|adserving|adverts?|advertisements?|advertising|adtech|ad-delivery|adnetwork|adexchange|adcreative|adsdk|adcdn|adtag|adunit|adsystem|adbanner|pagead|prebid|headerbid|headerbidding|bidder|bidding|openrtb|adroll|admanager|doubleclick)\d*)(?:[.-])/;
  function publicName(name) {
    return validHost(name) && /\.[a-z]{2,63}$/.test(name) &&
      !/(?:^|\.)(?:local|localhost|localdomain|corp|home|lan|internal|invalid|onion)$/.test(name) &&
      !/(?:^|[.-])(?:token|session|secret|email|password|auth|login|checkout|accounts|pay|sso|updates?|downloads?)(?:[.-]|$)|[a-f0-9]{16}|\d{10}/i.test(name);
  }
  function validSource(site, src) {
    if (!publicName(site) || !publicName(src?.host) || !roles.includes(src.role) ||
        !['http','https'].includes(src.scheme)) return false;
    if (src.prefix === '') return src.host !== site && !site.endsWith('.' + src.host) && service.test(src.host);
    return paths.includes(src.prefix);
  }
  function source(site, raw, role) {
    try {
      // Local data and blob URLs can be very large, and are never eligible.
      if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw)) return null;
      const url = new URL(raw);
      if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return null;
      const src = {host:url.hostname, scheme:url.protocol.slice(0,-1), role, prefix:''};
      if (validSource(site, src)) return src;
      if (url.port) return null;
      src.prefix = paths.find(path => url.pathname.startsWith(path));
      return validSource(site, src) ? src : null;
    } catch { return null; }
  }
  function sourceRule(site, src, id) {
    if (!validSource(site, src)) throw new Error('Unsupported source');
    return {id, priority:2, action:{type:'block'}, condition:{
      initiatorDomains:[site], resourceTypes:[src.role],
      urlFilter:'|' + src.scheme + '://' + src.host + (src.prefix || '^')
    }};
  }
  function ruleSource(rule) {
    const c = rule.condition;
    if (rule.priority !== 2 || rule.action.type !== 'block' ||
        c.initiatorDomains?.length !== 1 || c.resourceTypes?.length !== 1) return null;
    const match = /^\|(https?):\/\/([a-z0-9.-]+)(\^|\/[a-z0-9/-]+)$/.exec(c.urlFilter);
    if (!match) return null;
    const src = {scheme:match[1], host:match[2], role:c.resourceTypes[0], prefix:match[3] === '^' ? '' : match[3]};
    return validSource(c.initiatorDomains[0], src) ? src : null;
  }
  function sourceKey(src) { return [src.scheme, src.host, src.role, src.prefix].join(' '); }
  function slotSelector(site) {
    return [...slots, ...(site === 'youtube.com' || site.endsWith('.youtube.com') ? youtube : [])].join(',');
  }
  function validToken(name) {
    return token.test(name) && !/\d{5}|[a-f0-9]{9}|(?:^|[-_])(?:token|secret|email|password|session)(?:[-_]|$)/i.test(name);
  }
  function validSelector(s) {
    if (typeof s !== 'string' || s.length > 244) return false;
    const parts = s.split(' > ');
    return parts.length <= 4 && parts.every(part => {
      const match = /^([a-z0-9-]+)((?:[.#][A-Za-z0-9_-]+){0,2})$/.exec(part);
      return match && tag.test(match[1]) && match[2].split(/[.#]/).slice(1).every(validToken);
    }) && /[.#]/.test(parts[0]);
  }
  function appearance(site, fixes) {
    return [slotSelector(site), ...fixes.filter(validSelector)].join(',\n') + '{display:none!important}';
  }
  function allowRules(site, firstId) {
    if (!validHost(site)) throw new Error('Invalid site');
    return ['http', 'https'].map((scheme, i) => ({
      id: firstId + i, priority: 100, action: {type: 'allowAllRequests'},
      condition: {requestDomains: [site], urlFilter: '|' + scheme + '://' + site + '^',
                  resourceTypes: ['main_frame']}
    }));
  }
  globalThis.ZapPolicy = Object.freeze({host, validHost, validToken, validSelector, appearance, allowRules, tag,
    source, sourceKey, sourceRule, ruleSource, validSource, slotSelector, learnableSite:publicName});
})();
