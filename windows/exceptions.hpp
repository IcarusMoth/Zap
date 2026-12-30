#pragma once
#include "learning.hpp"
#include <map>

namespace zap {
constexpr size_t maxSharedHosts=16384;
constexpr size_t maxSharedBytes=5*1024*1024;
using Exceptions=std::map<std::string,uint64_t>;

// No URL paths, links, ports, wildcards or arbitrary records.
inline std::string exceptionHost(std::wstring_view text) {
    auto first=text.find_first_not_of(L" \t");
    if(first==text.npos) return {};
    text=text.substr(first,text.find_last_not_of(L" \t")-first+1);
    if(!text.empty() && text.back()=='.') text.remove_suffix(1);
    if(text.empty() || text.size()>253) return {};
    std::string name;
    for(auto c:text) {
        if(!c || c>127) return {};
        name.push_back(char(c>=L'A' && c<=L'Z'?c+32:c));
    }
    return validDomain(name)?name:std::string{};
}

inline bool readExceptionList(std::string_view data,uint64_t now,Exceptions &out) {
    if(data.size()>maxSharedBytes) return false;
    Exceptions next;
    size_t count=0;
    while(!data.empty()) {
        auto newline=data.find('\n');
        auto line=data.substr(0,newline);
        if(!line.empty() && line.back()=='\r') line.remove_suffix(1);
        auto space=line.find(' ');
        auto name=line.substr(0,space);
        if(!validDomain(name) || ++count>maxSharedHosts) return false;
        uint64_t until=0;
        if(space!=line.npos) {
            auto digits=line.substr(space+1);
            if(digits.empty() || digits.size()>11) return false;
            for(char c:digits) {
                if(c<'0' || c>'9') return false;
                until=until*10+uint64_t(c-'0');
            }
            if(!until) return false;
        }
        if((!until || until>now) && !next.emplace(std::string(name),until).second) return false;
        if(newline==data.npos) break;
        data.remove_prefix(newline+1);
    }
    out=std::move(next);
    return true;
}

inline std::string exceptionList(const Exceptions &data) {
    std::string out;
    for(const auto &item:data) {
        out+=item.first;
        if(item.second) out+=" "+std::to_string(item.second);
        out+="\n";
    }
    return out;
}

struct HostMarker {
    size_t start,end;
    char source;
    bool joined;
};
using HostMarkers=std::map<std::string,HostMarker>;

inline bool hostMarkers(std::string_view bytes,HostMarkers &markers) {
    markers.clear();
    auto index=bytes.find(allowBegin);
    while(index!=bytes.npos) {
        auto end=bytes.find('\n',index);
        if(!lineStart(bytes,index) || end==bytes.npos || bytes[end-1]!='\r') return false;
        auto line=bytes.substr(index,end-index);
        auto host=allowedName(line);
        bool joined=line.substr(0,allowJoined.size())==allowJoined;
        if(host.empty() || (joined && (index<2 || bytes.substr(index-2,2)!="\r\n"))) return false;
        char source=line[(joined?allowJoined:allowBegin).size()];
        if(!markers.emplace(host,HostMarker{index,end+1,source,joined}).second ||
           markers.size()>maxSharedHosts) return false;
        index=bytes.find(allowBegin,end+1);
    }
    return true;
}

// Only a previously verified host can be removed. A conflicting external
// record or duplicate must leave the entire file unchanged.
inline bool changeHostException(std::string &bytes,std::string_view host,bool add,
                                std::string_view base,std::string_view expanded,
                                std::string_view maximum,std::string_view suffixes,bool playback=false) {
    HostMarkers markers;
    if(!validDomain(host) || !hostMarkers(bytes,markers) ||
       activeState(bytes,learnedTags)==Automatic::damaged ||
       activeState(bytes)==Automatic::damaged) return false;
    auto found=markers.find(std::string(host));
    if(add!=(found==markers.end())) return false;
    auto next=bytes;
    if(add) {
        char source='A';
        auto active=activeSection(bytes);
        auto learned=learnedSection(bytes);
        auto pos=std::find(active.domains.begin(),active.domains.end(),host);
        if(managed(bytes,host)) {
            source='M';
            if(!change(next,host,false)) return false;
        } else if(std::find(learned.domains.begin(),learned.domains.end(),host)!=learned.domains.end()) {
            source='L';
            if(!changeLearned(next,host,false,maximum,suffixes)) return false;
        } else if(pos!=active.domains.end()) {
            if(active.domains.size()==1) return false;
            active.domains.erase(pos);
            auto payload=mappings(active.domains);
            auto footer=std::string(automaticTags.end)+sectionCheck(payload)+"\r\n";
            next.replace(active.recordsBegin,active.sectionEnd-active.recordsBegin,payload+footer);
        } else if(!inPack(maximum,host)) return false;
        if(hasEntry(next,host) || markers.size()>=maxSharedHosts) return false;
        bool joined=!next.empty() && next.back()!='\n';
        if(joined) next+="\r\n";
        next+=joined?allowJoined:allowBegin;
        next+=source;
        next+=' ';
        next+=host;
        next+="\r\n";
    } else {
        if(hasEntry(bytes,host)) return false;
        auto marker=found->second;
        eraseRecord(next,marker.start,marker.end,marker.joined);
        if(marker.source=='M') {
            if(!change(next,host,true)) return false;
        } else if(marker.source=='L') {
            if(!changeLearned(next,host,true,maximum,suffixes)) return false;
        } else {
            // Determine the current profile with the exception still active,
            // then restore only this domain when the current list contains it.
            auto previous=planProtection(bytes,base,expanded,maximum,playback);
            if(previous.installed.state==Automatic::on) {
                auto current=planProtection(next,base,expanded,maximum,playback);
                bool recognized=false;
                for(auto level:{Protection::maximum,Protection::expanded,Protection::base}) {
                    if(!previous.batch(level).ready() ||
                       previous.batch(level).check!=previous.installed.check) continue;
                    recognized=true;
                    auto &batch=current.batch(level);
                    if(!batch.ready()) return false;
                    next=batch.revised;
                    break;
                }
                // Do not change an unknown or externally modified profile.
                if(!recognized) return false;
            }
        }
    }
    if(next.size()>maxHostsBytes || activeState(next)==Automatic::damaged ||
       activeState(next,learnedTags)==Automatic::damaged || !hostMarkers(next,markers) ||
       bool(markers.count(std::string(host)))!=add) return false;
    bytes=std::move(next);
    return true;
}
}
