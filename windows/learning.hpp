#pragma once
#include "automatic.hpp"

namespace zap {
// Binary search the two sorted, embedded ASCII resources in-place. A click
// checks only the host and its DNS label boundaries. No idle matcher or logs.
inline bool inPack(std::string_view pack,std::string_view name) {
    size_t first=0,last=pack.size();
    while(first<last) {
        auto mid=first+(last-first)/2;
        auto start=mid==first?first:pack.rfind('\n',mid-1)+1;
        auto end=pack.find('\n',start);
        auto item=pack.substr(start,end-start);
        if(!item.empty() && item.back()=='\r') item.remove_suffix(1);
        if(name==item) return true;
        if(name<item) last=start;
        else if(end==pack.npos) return false;
        else first=end+1;
    }
    return false;
}

inline bool domainIs(std::string_view name,std::string_view suffix) {
    return name==suffix || (name.size()>suffix.size() && name[name.size()-suffix.size()-1]=='.'
                          && name.substr(name.size()-suffix.size())==suffix);
}

// Classify complete labels, optional region/edge prefix or suffix and
// decimal sharding only. The last group requires the explicit picker signal.
inline bool pickerDelivery(std::string_view label) {
    auto stem=label;
    while(!stem.empty() && stem.back()>='0' && stem.back()<='9') stem.remove_suffix(1);
    if(stem.empty() || label.size()-stem.size()>4) return false;
    for(auto signal:{"adverts","advertisements","adsystem","adbanner","adroll","doubleclick","headerbid"})
        if(stem==signal) return true;
    if(stem.size()<label.size() && stem.back()=='-') stem.remove_suffix(1);
    auto delivery=[](std::string_view s) {
        for(auto name:{"adserver","adservers","ad-server","ad-serving","adserving","adservice",
                "adservices","adexchange","adnetwork","ad-delivery","adservercdn","ad-bidder","ad-bid",
                "adtag","bannerads","banner-ads","googleads","mobileads","videoads","video-ads","adsdk",
                "prebid","adsrv","adslot","adslots","adassets","ad-banner","adrender","inappads",
                "ads","ad-servers","ad-service","ad-services","adcdn","ad-cdn","adscdn","adimages",
                "ad-assets","adcreative","adcreatives","ad-banners","audioads","audio-ads","instreamads",
                "adunit","adunits","ad-unit","ad-units","ad-render","pagead","headerbidding","openrtb"})
            if(s==name) return true;
        return false;
    };
    auto edge=[](std::string_view s) {
        for(auto name:{"edge","cdn","delivery","serve","serving","static","render","media","secure","banner",
                "video","audio","mobile","native","display","interstitial","preroll","midroll","us","eu",
                "apac","na","emea","asia","us-east","us-west","eu-west","eu-central","ap-south","ap-southeast"})
            if(s==name) return true;
        return false;
    };
    if(delivery(stem)) return true;
    auto dash=stem.find('-'),last=stem.rfind('-');
    if(dash==stem.npos) return false;
    return (edge(stem.substr(0,dash)) && delivery(stem.substr(dash+1))) ||
           (delivery(stem.substr(0,dash)) && edge(stem.substr(dash+1))) ||
           (delivery(stem.substr(0,last)) && edge(stem.substr(last+1)));
}

// A provider name, automation ID or ordinary landing page never qualifies.
// Do not extend ad-network matches to account, consent, software or support
// services. An eligible child yields one exact host, never a wildcard rule.
inline bool eligibleAdHost(std::string_view name,std::string_view exact,std::string_view suffixes) {
    if(!validDomain(name)) return false;
    if(permitted(name)) return true;
    // These are the exact shared-service exceptions approved by the pack
    // generator. Never inherit that approval for siblings or descendants.
    for(auto reviewed:{"imasdk.googleapis.com","adservice.google.com","displayads-formats.googleusercontent.com"})
        if(name==reviewed) return inPack(exact,name);
    for(auto local:{"lan","localhost","localdomain","internal","intranet","corp","home","private",
                    "test","example","local","localnet","invalid","onion","arpa","edu","gov","mil"})
        if(domainIs(name,local)) return false;
    for(auto shared:{"google.com","googleapis.com","googleusercontent.com","gstatic.com","youtube.com",
            "apple.com","icloud.com","microsoft.com","microsoft.net","windows.com","live.com","xbox.com",
            "cloudfront.net","amazonaws.com","azure.com","azureedge.net","azurewebsites.net","amazon.com",
            "github.com","github.io","githubusercontent.com","cloudflare.com","cloudflare.net","fastly.net",
            "fastly.com","akamai.net","akamaihd.net","akamaized.net","edgekey.net","edgesuite.net",
            "curseforge.com","curseforge.net","forgecdn.net","overwolf.com","overwolf.net","steamcontent.com",
            "steampowered.com","discord.com","facebook.com","example.com","example.org","example.net",
            "googlevideo.com","office.com","windowsupdate.com","pages.dev","workers.dev","vercel.app",
            "netlify.app","appspot.com","herokuapp.com","firebaseapp.com","blob.core.windows.net"})
        if(domainIs(name,shared)) return false;
    auto labels=name;
    for(;;) {
        auto dot=labels.find('.');
        if(dot==labels.npos) break;
        auto label=labels.substr(0,dot);
        for(auto part:{"account","auth","login","signin","sign-in","signup","password","security","billing",
                       "payments","support","update","install","download","consent","privacy","license","licence",
                       "optout","opt-out","telemetry","analytics","beacon","report","status","tracking","dashboard"})
            if(label.find(part)!=label.npos) return false;
        for(auto reserved:{"www","api","id","help","admin","portal","sso","mail","smtp","oauth","saml",
                           "settings","prefs","profile","service","services","cmp","dev","docs","sync","cdn",
                           "assets","push","events","config","app","test","internal","corp","local","localhost",
                           "developer","identity","payment","gov","edu","mil","intranet","localdomain","home",
                           "private","lan","localnet","vpn","checkout","captcha","token","activation","session"})
            if(label==reserved) return false;
        labels.remove_prefix(dot+1);
    }
    if(inPack(exact,name)) return true;
    for(auto network:{"doubleclick.net","googlesyndication.com","googletagservices.com","googleadservices.com",
            "adsrvr.org","nitropay.com","adnxs.com","openx.net","smartadserver.com","pubmatic.com",
            "rubiconproject.com","amazon-adsystem.com","applovin.com","applvn.com","admob.com","inmobi.com",
            "vungle.com","adcolony.com","unityads.unity3d.com","criteo.net","prebid.org","advertising.com",
            "adform.net","ad-delivery.net","yieldmo.com","adviverse.com","adsjumbo.com"})
        if(name!=network && domainIs(name,network)) return true;
    // Support newly encountered first-party delivery hosts on explicit Zap,
    // matching only the entire leftmost label. Keep roots and short country
    // registries out of this heuristic, and never infer a block from a path.
    const auto dot=name.find('.');
    auto parent=name.substr(dot+1);
    if(parent.find('.')!=parent.npos &&
       !(parent.find('.')==parent.rfind('.') && parent.size()-parent.rfind('.')==3 &&
         parent.find('.')<=3)) {
        auto label=name.substr(0,dot);
        if(pickerDelivery(label)) return true;
    }
    while(name.find('.')!=name.npos) {
        if(inPack(suffixes,name)) return true;
        name.remove_prefix(name.find('.')+1);
    }
    return false;
}

inline std::string learnableLink(std::wstring_view address,std::string_view exact,std::string_view suffixes) {
    auto name=linkHost(address);
    return eligibleAdHost(name,exact,suffixes)?name:std::string{};
}

inline Automatic learnedSection(std::string_view contents,bool removal=false) {
    return activeSection(contents,removal,learnedTags);
}

// Match learned records independently from the chosen automatic profile.
// The administrator helper repeats the eligibility check for every addition.
inline bool changeLearned(std::string &contents,std::string_view name,bool add,
                          std::string_view exact,std::string_view suffixes) {
    if(!validDomain(name) || activeState(contents)==Automatic::damaged) return false;
    auto section=learnedSection(contents,!add);
    if(section.state==Automatic::damaged) return false;
    auto it=std::find(section.domains.begin(),section.domains.end(),name);
    if(add) {
        if(!eligibleAdHost(name,exact,suffixes) || it!=section.domains.end() ||
           section.domains.size()>=maxDomains || hasEntry(contents,name)) return false;
        section.domains.emplace_back(name);
    } else {
        if(it==section.domains.end()) return false;
        section.domains.erase(it);
        if(section.domains.empty()) {
            contents=std::move(section.revised);
            return true;
        }
    }
    auto tail=mappings(section.domains);
    auto checksum=sectionCheck(tail);
    tail+=learnedTags.end;
    tail+=checksum+"\r\n";
    auto next=contents;
    if(section.state==Automatic::on)
        next.replace(section.recordsBegin,section.sectionEnd-section.recordsBegin,tail);
    else {
        bool joined=!contents.empty() && contents.back()!='\n';
        if(joined) next+="\r\n";
        next+=joined?learnedJoined:learnedBegin;
        next+=tail;
    }
    if(next.size()>maxHostsBytes || learnedSection(next).domains!=section.domains) return false;
    contents=std::move(next);
    return true;
}
}
