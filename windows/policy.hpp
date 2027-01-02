#pragma once
#include <cstdlib>
#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <string_view>

namespace zap {

// This exact, shared format is read by ZapDNS in native messaging mode.
// Unknown or incomplete preferences must never opt a user in.
struct YouTubeSkips {
    bool paid=false;
    bool promotions=false;
    bool enabled() const { return paid || promotions; }
    static YouTubeSkips parse(std::string_view mode) {
        return {mode=="on\n" || mode=="both\n",mode=="selfpromo\n" || mode=="both\n"};
    }
    std::string serialize() const {
        if(paid) return promotions?"both\n":"on\n";
        return promotions?"selfpromo\n":"off\n";
    }
};

struct Box { int x, y, w, h; };

inline bool fits(Box b, int w, int h) {
    return b.x >= 0 && b.y >= 0 && b.w >= 8 && b.h >= 8 &&
        b.w <= w && b.h <= h && b.x <= w - b.w && b.y <= h - b.h;
}

inline bool sensible(Box b, int w, int h) {
    return fits(b, w, h) && static_cast<int64_t>(b.w) * b.h * 2 <= static_cast<int64_t>(w) * h;
}

inline bool validCover(Box b, int w, int h) {
    return fits(b,w,h) && w <= 100000 && h <= 100000 &&
        static_cast<int64_t>(b.w) * b.h * 10 <= static_cast<int64_t>(w) * h * 7;
}

// Preserves size and distance to the nearest edges, without inspecting pixels.
inline Box anchor(Box b,int width,int height,int newWidth,int newHeight) {
    if(b.x*2+b.w>width) b.x+=newWidth-width;
    if(b.y*2+b.h>height) b.y+=newHeight-height;
    return b;
}

inline Box safeAnchor(Box b,int w,int h,int newW,int newH) {
    if(!validCover(b,w,h) || newW<8 || newW>100000 || newH<8 || newH>100000 ||
       newW*3<w*2 || newW*2>w*3 || newH*3<h*2 || newH*2>h*3) return {};
    auto result=anchor(b,w,h,newW,newH);
    if((result.x*2+result.w>newW)!=(b.x*2+b.w>w) ||
       (result.y*2+result.h>newH)!=(b.y*2+b.h>h) || !validCover(result,newW,newH)) return {};
    return result;
}

inline bool overlaps(Box a, Box b) {
    return a.x < b.x+b.w && b.x < a.x+a.w && a.y < b.y+b.h && b.y < a.y+a.h;
}

inline Box drag(int x1, int y1, int x2, int y2) {
    return {std::min(x1,x2), std::min(y1,y2), std::abs(x1-x2), std::abs(y1-y2)};
}

inline bool dismissName(std::wstring_view name) {
    // Exclude ordinary Close, OK, Skip and Dismiss buttons.
    for (auto label : {L"close ad", L"dismiss ad", L"close advertisement", L"dismiss advertisement"}) {
        std::wstring_view exact(label);
        if (name.size() == exact.size() && std::equal(name.begin(),name.end(),exact.begin(),[](wchar_t a, wchar_t b) {
            return (a >= L'A' && a <= L'Z' ? a+32 : a) == b;
        })) return true;
    }
    return false;
}

// Match the selected control's AutomationId only. Keep provider hints
// informational and independent of the exact-host rules below.
inline std::wstring providerHint(std::wstring_view id) {
    if(id.empty() || id.size()>70) return {};
    std::wstring key(id);
    for(auto &c:key) {
        if(c>=L'A' && c<=L'Z') c+=32;
        if(c==L'-' || c==L'.') c=L'_';
    }
    auto token=[&](std::wstring_view word){
        return key.compare(0,word.size(),word)==0 &&
               (key.size()==word.size() || key[word.size()]==L'_');
    };
    if(token(L"adsjumbo") || token(L"adsjumbobannerad")) return L"AdsJumbo";
    if(token(L"owadview") || token(L"owad")) return L"Overwolf";
    if(token(L"google_ads_iframe") || token(L"div_gpt_ad")) return L"Google Publisher Tag";
    if(token(L"adviverse") || token(L"adviversead")) return L"Adviverse";
    if(token(L"pubfinity")) return L"Pubfinity";
    if(token(L"vungle")) return L"Liftoff Vungle";
    if(token(L"playwire")) return L"Playwire";
    if(token(L"prebid")) return L"Prebid";
    return {};
}

inline constexpr std::array<std::string_view,7> hosts{{
    "pagead2.googlesyndication.com", "googleads.g.doubleclick.net",
    "securepubads.g.doubleclick.net", "serve.adviverse.com",
    "ads.pubmatic.com", "ad.doubleclick.net", "ib.adnxs.com"
}};

inline bool permitted(std::string_view host) {
    return std::find(hosts.begin(), hosts.end(), host) != hosts.end();
}

// A link is only a lead. Ignore credentials, ports, non-HTTP schemes and
// every non-allowlisted domain. Never retain paths, tokens or fragments.
inline std::string linkHost(std::wstring_view url) {
    auto scheme=[&](std::wstring_view expected) {
        return url.size()>=expected.size() &&
            std::equal(expected.begin(),expected.end(),url.begin(),[](wchar_t a,wchar_t b) {
                return a==(b>=L'A' && b<=L'Z'?b+32:b);
            });
    };
    if(scheme(L"https://")) url.remove_prefix(8);
    else if(scheme(L"http://")) url.remove_prefix(7);
    else return {};
    auto authority=url.substr(0,url.find_first_of(L"/?#"));
    if(authority.empty()) return {};
    if(authority.back()==L'.') authority.remove_suffix(1);
    if(authority.empty() || authority.size()>253) return {};
    std::string result;
    for(wchar_t c:authority) {
        if(c<=0 || c>127) return {};
        result.push_back(static_cast<char>(c>=L'A' && c<=L'Z'?c+32:c));
    }
    return result;
}

inline std::string hostHint(std::wstring_view url) {
    auto result=linkHost(url);
    return permitted(result) ? result : std::string{};
}

// A rule owns two exact lines, never an arbitrary text range. The first
// marker tracks whether a separator was added to a file without a final LF.
inline std::string record(std::string_view host, bool joined) {
    const std::string h(host);
    return "0.0.0.0\t"+h+"\t# Zap v1"+(joined ? " +":"")+"\r\n::\t"+h+"\t# Zap v1\r\n";
}

inline bool lineStart(std::string_view s, size_t pos) {
    return pos == 0 || (pos != std::string_view::npos && s[pos-1] == '\n');
}

// Search for the manual ownership marker, which is absent from automatic
// records. Searching for "0.0.0.0" revisits every entry in a Maximum list.
inline size_t manualRecord(std::string_view s,std::string_view host,bool joined) {
    constexpr std::string_view marker="# Zap v1";
    const auto expected=record(host,joined);
    const size_t prefix=expected.find(marker);
    for(size_t pos=s.find(marker);pos!=s.npos;pos=s.find(marker,pos+marker.size())) {
        if(pos>=prefix && lineStart(s,pos-prefix) &&
           s.substr(pos-prefix,expected.size())==expected) return pos-prefix;
    }
    return s.npos;
}

inline bool managed(std::string_view s, std::string_view host) {
    if(!permitted(host)) return false;
    return manualRecord(s,host,false)!=s.npos || manualRecord(s,host,true)!=s.npos;
}

inline size_t manualCount(std::string_view s) {
    if(s.find("# Zap v1")==s.npos) return 0;
    return std::count_if(hosts.begin(),hosts.end(),[&](auto h){return managed(s,h);});
}

inline bool hasEntry(std::string_view s, std::string_view host) {
    while (!s.empty()) {
        auto end=s.find('\n');
        auto line=s.substr(0,end);
        line=line.substr(0,line.find('#'));
        while (!line.empty()) {
            auto first=line.find_first_not_of(" \t\r");
            if(first==std::string_view::npos) break;
            line.remove_prefix(first);
            auto sep=line.find_first_of(" \t\r");
            auto token=line.substr(0,sep);
            if (!token.empty() && token.back()=='.') token.remove_suffix(1);
            if (token.size()==host.size() && std::equal(token.begin(),token.end(),host.begin(),[](char x,char y) {
                return (x>='A' && x<='Z' ? x+32 : x)==y;
            })) return true;
            if(sep==std::string_view::npos) break;
            line.remove_prefix(sep);
        }
        if(end==std::string_view::npos) break;
        s.remove_prefix(end+1);
    }
    return false;
}

// An exception is a comment only. Retain which approved section it
// displaced so removal can restore the correct kind of rule.
inline constexpr std::string_view allowBegin="# Zap exception v1 ";
inline constexpr std::string_view allowJoined="# Zap exception v1 + ";
inline constexpr std::string_view autoBegin="# Zap automatic v1\r\n";
inline constexpr std::string_view autoJoined="# Zap automatic v1 +\r\n";
inline constexpr std::string_view learnedBegin="# Zap learned v1\r\n";
inline constexpr std::string_view learnedJoined="# Zap learned v1 +\r\n";

// The added line separator belongs to the first Zap record after it.
// Transfer ownership to a following Zap record, or keep it before user data.
inline void eraseRecord(std::string &s,size_t start,size_t end,bool joined) {
    if(joined && start>=2 && s.compare(start-2,2,"\r\n")==0) {
        if(end==s.size()) start-=2;
        else if(s.compare(end,autoBegin.size(),autoBegin)==0)
            s.replace(end,autoBegin.size(),autoJoined);
        else if(s.compare(end,learnedBegin.size(),learnedBegin)==0)
            s.replace(end,learnedBegin.size(),learnedJoined);
        else if(s.compare(end,allowBegin.size(),allowBegin)==0 && s.compare(end,allowJoined.size(),allowJoined)!=0)
            s.replace(end,allowBegin.size(),allowJoined);
        else for(auto h:hosts) {
            auto next=record(h,false);
            if(s.compare(end,next.size(),next)==0) {
                s.replace(end,next.size(),record(h,true));
                break;
            }
        }
    }
    s.erase(start,end-start);
}

inline bool change(std::string &s, std::string_view host, bool add) {
    if (!permitted(host) || s.find('\0')!=std::string::npos) return false;
    if (add) {
        if (hasEntry(s,host)) return false;
        bool joined=!s.empty() && s.back()!='\n';
        if (joined) s+="\r\n";
        s+=record(host,joined);
        return true;
    }
    for(bool joined : {false,true}) {
        auto r=record(host,joined);
        auto start=manualRecord(s,host,joined);
        if(start==s.npos) continue;
        auto end=start+r.size();
        eraseRecord(s,start,end,joined);
        return true;
    }
    return false;
}
}
