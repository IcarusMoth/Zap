#pragma once
#include "policy.hpp"
#include <unordered_set>
#include <vector>

namespace zap {
constexpr size_t maxHostsBytes=8*1024*1024,maxListBytes=2300000,maxDomains=100000;
struct SectionTags {std::string_view tag,begin,joined,end;};
constexpr SectionTags automaticTags={"# Zap automatic",autoBegin,autoJoined,"# Zap automatic end v1 "};
constexpr SectionTags learnedTags={"# Zap learned",learnedBegin,learnedJoined,"# Zap learned end v1 "};

inline bool validDomain(std::string_view name) {
    if(name.empty() || name.size()>253 || name.find('.')==name.npos) return false;
    auto suffix=name.substr(name.rfind('.')+1);
    if(suffix=="localhost" || suffix=="local" || suffix=="invalid" || suffix=="internal" ||
       suffix=="onion" || suffix=="arpa" || suffix.size()<2 ||
       !std::all_of(suffix.begin(),suffix.end(),[](char c){return c>='a' && c<='z';})) return false;
    for(;;) {
        auto dot=name.find('.');
        auto label=name.substr(0,dot);
        if(label.empty() || label.size()>63 || label.front()=='-' || label.back()=='-') return false;
        for(char c:label) if(!(c>='a' && c<='z') && !(c>='0' && c<='9') && c!='-') return false;
        if(dot==name.npos) return true;
        name.remove_prefix(dot+1);
    }
}

using DomainList=std::vector<std::string>;
inline bool playerHost(std::string_view name) {
    return name=="imasdk.googleapis.com" || name=="pubads.g.doubleclick.net";
}

inline std::string_view allowedName(std::string_view line) {
    auto prefix=line.substr(0,allowJoined.size())==allowJoined?allowJoined:allowBegin;
    if(line.substr(0,prefix.size())!=prefix) return {};
    line.remove_prefix(prefix.size());
    if(line.size()<3 || (line[0]!='A' && line[0]!='M' && line[0]!='L') || line[1]!=' ') return {};
    line.remove_prefix(2);
    if(!line.empty() && line.back()=='\r') line.remove_suffix(1);
    return validDomain(line)?line:std::string_view{};
}

// Bundled lists are sorted. Check those without building a second, per-host
// hash table. Older lists and learned hosts may arrive in arbitrary order.
inline bool distinct(const DomainList &names) {
    if(std::is_sorted(names.begin(),names.end()))
        return std::adjacent_find(names.begin(),names.end())==names.end();
    std::unordered_set<std::string_view> seen;
    seen.reserve(names.size());
    for(const auto &name:names) if(!seen.insert(name).second) return false;
    return true;
}

inline DomainList parseList(std::string_view text) {
    if(text.size()>maxListBytes) return {};
    DomainList result;
    result.reserve(std::min(maxDomains,size_t(std::count(text.begin(),text.end(),'\n'))+1));
    while(!text.empty()) {
        auto line=text.find('\n');
        auto domain=text.substr(0,line);
        if(!domain.empty() && domain.back()=='\r' && line!=text.npos) domain.remove_suffix(1);
        if(result.size()>=maxDomains || !validDomain(domain)) return {};
        result.emplace_back(domain);
        if(line==text.npos) break;
        text.remove_prefix(line+1);
    }
    if(!distinct(result)) return {};
    return result;
}

// Detect accidental edits to a managed block, including changes which would
// otherwise look like valid domain pairs. This checksum authenticates nothing.
inline std::string sectionCheck(std::string_view content) {
    uint64_t sum=14695981039346656037ULL;
    for(unsigned char c:content) sum=(sum^c)*1099511628211ULL;
    return std::to_string(sum);
}

struct Automatic {
    enum State {off,on,damaged} state=off;
    DomainList domains;
    size_t skipped=0;
    size_t recordsBegin=0,sectionEnd=0;
    std::string revised;
    std::string check;
    bool ready() const {return state!=damaged && !domains.empty() && !check.empty();}
};

inline std::string mappings(const DomainList &domains) {
    std::string output;
    output.reserve(domains.size()*56);
    for(const auto &domain:domains)
        output.append("0.0.0.0\t").append(domain).append("\r\n::\t").append(domain).append("\r\n");
    return output;
}

// Recognize only the exact two records per host and the matching end tag.
// An older build's section can still be removed after the bundled list changes.
inline Automatic readSection(std::string_view bytes,bool prepareRemoval,SectionTags tags,bool keepNames) {
    Automatic result;
    result.state=Automatic::damaged;
    if(bytes.size()>maxHostsBytes || bytes.find('\0')!=bytes.npos) return result;
    auto first=bytes.find(tags.tag);
    if(first==bytes.npos) return {};
    if(!lineStart(bytes,first)) return result;
    bool joined=bytes.substr(first,tags.joined.size())==tags.joined;
    auto begin=joined?tags.joined:tags.begin;
    if(bytes.substr(first,begin.size())!=begin ||
       (joined && (first<2 || bytes.substr(first-2,2)!="\r\n"))) return result;
    auto body=first+begin.size();
    auto end=bytes.find(tags.tag,body);
    if(end==bytes.npos || end<=body || !lineStart(bytes,end)) return result;
    auto payload=bytes.substr(body,end-body);
    if(payload.size()>2*maxListBytes+16*maxDomains) return result;
    result.check=sectionCheck(payload);
    auto footer=std::string(tags.end)+result.check+"\r\n";
    if(bytes.substr(end,footer.size())!=footer ||
       bytes.find(tags.tag,end+footer.size())!=bytes.npos) return result;
    // Validate each IPv4/IPv6 pair in place. Never materialize a second list
    // of lines, or allocate a fresh IPv6 record for every hostname.
    DomainList names;
    if(keepNames) names.reserve(std::min(maxDomains,size_t(std::count(payload.begin(),payload.end(),'\n'))/2));
    size_t nameBytes=0,count=0;
    std::string_view previous;
    constexpr std::string_view prefix="0.0.0.0\t";
    while(!payload.empty()) {
        if(payload.substr(0,prefix.size())!=prefix) return result;
        auto stop=payload.find("\r\n");
        if(stop==payload.npos || stop<prefix.size() || stop>prefix.size()+253) return result;
        auto name=payload.substr(prefix.size(),stop-prefix.size());
        nameBytes+=name.size()+1;
        if(nameBytes>maxListBytes || ++count>maxDomains || !validDomain(name)) return result;
        payload.remove_prefix(stop+2);
        if(payload.size()<name.size()+5 || payload.substr(0,3)!="::\t" ||
           payload.substr(3,name.size())!=name || payload.substr(3+name.size(),2)!="\r\n") return result;
        payload.remove_prefix(name.size()+5);
        if(keepNames) names.emplace_back(name);
        else {
            // Status and integrity checks only need one prior name when
            // sorted. For unsorted legacy lists repeat with full validation.
            if(name==previous) return result;
            if(name<previous) return readSection(bytes,prepareRemoval,tags,true);
            previous=name;
        }
    }
    if(!count || (keepNames && !distinct(names))) return result;
    result.domains=std::move(names);
    result.state=Automatic::on;
    result.recordsBegin=body;
    result.sectionEnd=end+footer.size();
    if(prepareRemoval) {
        result.revised=bytes;
        eraseRecord(result.revised,first,result.sectionEnd,joined);
    }
    return result;
}

inline Automatic activeSection(std::string_view bytes,bool prepareRemoval=false,SectionTags tags=automaticTags) {
    return readSection(bytes,prepareRemoval,tags,true);
}

inline Automatic::State activeState(std::string_view bytes,SectionTags tags=automaticTags) {
    return readSection(bytes,false,tags,false).state;
}

// Scan the original file once. Ignore comments and fold ASCII aliases before
// comparing with bundled names. Existing manual or external records always win.
inline Automatic planAutomatic(std::string_view bytes,std::string_view bundle,bool playback=false) {
    auto result=activeSection(bytes,true);
    if(result.state!=Automatic::off) return result;
    auto names=parseList(bundle);
    if(names.empty()) {result.state=Automatic::damaged;return result;}
    if(playback) names.erase(std::remove_if(names.begin(),names.end(),playerHost),names.end());
    // Normally only a few external mappings compete with tens of thousands
    // of bundled rules. Track those conflicts instead of copying the pack.
    std::unordered_set<std::string_view> skipped;
    const bool ordered=std::is_sorted(names.begin(),names.end());
    std::unordered_set<std::string_view> index;
    if(!ordered) index.insert(names.begin(),names.end());
    auto rest=bytes;
    while(!rest.empty()) {
        auto stop=rest.find('\n');
        auto line=rest.substr(0,stop);
        auto allowed=allowedName(line);
        line=allowed.empty()?line.substr(0,line.find('#')):allowed;
        while(!line.empty()) {
            auto start=line.find_first_not_of(" \t\r");
            if(start==line.npos) break;
            line.remove_prefix(start);
            auto space=line.find_first_of(" \t\r");
            auto token=line.substr(0,space);
            if(!token.empty() && token.back()=='.') token.remove_suffix(1);
            if(token.size()<=253) {
                std::string key(token);
                for(auto &c:key) if(c>='A' && c<='Z') c+=32;
                if(ordered) {
                    auto it=std::lower_bound(names.begin(),names.end(),key);
                    if(it!=names.end() && *it==key) skipped.insert(*it);
                } else {
                    auto it=index.find(key);
                    if(it!=index.end()) skipped.insert(*it);
                }
            }
            if(space==line.npos) break;
            line.remove_prefix(space);
        }
        if(stop==rest.npos) break;
        rest.remove_prefix(stop+1);
    }
    result.skipped=skipped.size();
    if(skipped.empty()) result.domains=std::move(names);
    else {
        result.domains.reserve(names.size()-skipped.size());
        for(const auto &domain:names) if(!skipped.count(domain)) result.domains.push_back(domain);
    }
    if(result.domains.empty()) return result;
    auto payload=mappings(result.domains);
    result.check=sectionCheck(payload);
    result.revised=bytes;
    bool joined=!bytes.empty() && bytes.back()!='\n';
    if(joined) result.revised+="\r\n";
    result.revised+=joined?autoJoined:autoBegin;
    result.recordsBegin=result.revised.size();
    result.revised+=payload;
    result.revised+=automaticTags.end;
    result.revised+=result.check+"\r\n";
    result.sectionEnd=result.revised.size();
    if(result.revised.size()>maxHostsBytes) {
        result.state=Automatic::damaged;
        result.revised.clear();
    }
    return result;
}

enum class Protection { disabled, base, expanded, maximum };

// Form each candidate from the original file minus only the verified Zap
// section. The intermediate unprotected file never reaches disk.
struct ProtectionPlan {
    Automatic installed,base,expanded,maximum;
    const Automatic &batch(Protection choice) const {
        if(choice==Protection::disabled) return installed;
        if(choice==Protection::maximum) return maximum;
        return choice==Protection::base?base:expanded;
    }
    Protection currentLevel() const {
        for(auto choice:{Protection::maximum,Protection::expanded,Protection::base})
            if(batch(choice).ready() && batch(choice).check==installed.check &&
               batch(choice).domains==installed.domains) return choice;
        return Protection::disabled;
    }
    bool changes(Protection choice) const {
        if(installed.state==Automatic::damaged || !batch(choice).ready()) return false;
        return choice==Protection::disabled || batch(choice).check!=installed.check;
    }
    // Include both sides of a switch so the helper cannot use a stale preview.
    std::string token(Protection choice) const {
        if(!changes(choice)) return {};
        auto prior=installed.state==Automatic::on?installed.check:"off";
        return prior+"-"+(choice==Protection::disabled?"off":batch(choice).check);
    }
};

inline ProtectionPlan planProtection(std::string_view contents,std::string_view base,std::string_view expanded,
                                    std::string_view maximum={},bool playback=false) {
    ProtectionPlan result;
    result.installed=activeSection(contents,true);
    if(result.installed.state==Automatic::damaged) return result;
    auto original=result.installed.state==Automatic::on?std::string_view(result.installed.revised):contents;
    result.base=planAutomatic(original,base,playback);
    result.expanded=planAutomatic(original,expanded,playback);
    result.maximum=planAutomatic(original,maximum,playback);
    if(result.installed.state==Automatic::on) {
        // Keep the section at its original location and retain the original
        // separator flag. A later list switch can restore the exact bytes,
        // including any manual records appended after the section.
        auto &old=result.installed;
        for(auto candidate:{&result.base,&result.expanded,&result.maximum}) {
            if(!candidate->ready()) continue;
            std::string revised(contents);
            auto length=candidate->sectionEnd-candidate->recordsBegin;
            revised.replace(old.recordsBegin,old.sectionEnd-old.recordsBegin,
                            candidate->revised,candidate->recordsBegin,length);
            candidate->recordsBegin=old.recordsBegin;
            candidate->sectionEnd=old.recordsBegin+length;
            candidate->revised=std::move(revised);
            if(candidate->revised.size()>maxHostsBytes) candidate->state=Automatic::damaged;
        }
    }
    return result;
}
}
