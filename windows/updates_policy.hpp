#pragma once
#include "startup_policy.hpp"
#include <array>
#include <cstdint>

namespace zap::updates {
enum class Mode { automatic, check, status };
enum class State { pending, ok, offline, unconfigured, error, invalid };
constexpr size_t maxReply=512;
constexpr unsigned interval=12*60*60*1000;

struct Result {
    State state=State::pending;
    uint64_t filters=0,checked=0;
    std::string version,digest;
    bool ready() const { return state==State::ok && !version.empty() && !digest.empty(); }
    std::wstring filename() const {
        return ready()?L"Zap-"+std::wstring(version.begin(),version.end())+L"-Windows-x64-Setup.exe":L"";
    }
};

inline std::wstring command(const std::wstring &path,Mode action) {
    if(!startup::localExecutable(path)) return {};
    return L"\""+path+L"\" --updates "+(action==Mode::automatic?L"auto":action==Mode::check?L"check":L"status");
}

inline bool number(std::string_view value,size_t width) {
    return !value.empty() && value.size()<=width && (value.size()==1 || value.front()!='0') &&
           value.find_first_not_of("0123456789")==value.npos;
}
inline bool timestamp(std::string_view value,uint64_t &out) {
    out=0;
    if(value=="-") return true;
    if(!number(value,11)) return false;
    for(auto c:value) out=out*10+uint64_t(c-'0');
    return out>0;
}
inline bool semver(std::string_view input) {
    for(int i=0;i<2;++i) {
        auto dot=input.find('.');
        if(dot==input.npos || !number(input.substr(0,dot),4)) return false;
        input.remove_prefix(dot+1);
    }
    return number(input,4);
}
inline bool digest(std::string_view field) {
    return field.size()==64 && startup::expectedDigest(field)==field;
}

inline bool canApply(const Result &offer,const Result &checked) {
    return offer.ready() && checked.ready() && offer.version==checked.version && offer.digest==checked.digest;
}

inline bool canAutomate(const Result &offer,bool installed,bool enabled,std::string_view previous) {
    return installed && enabled && offer.ready() && offer.version!=previous;
}

// Only a successful, bounded response from the pinned worker can offer setup.
// No path, URL, command-line switches or untrusted message text come over the pipe.
inline Result parse(std::string_view line) {
    Result invalid;
    invalid.state=State::invalid;
    if(line.empty() || line.size()>maxReply || line.back()!='\n') return invalid;
    line.remove_suffix(1);
    if(!line.empty() && line.back()=='\r') line.remove_suffix(1);
    std::array<std::string_view,9> fields{};
    for(size_t i=0;i+1<fields.size();++i) {
        auto end=line.find('\t');
        if(end==line.npos) return invalid;
        fields[i]=line.substr(0,end);
        line.remove_prefix(end+1);
    }
    fields.back()=line;
    Result result;
    if(fields[0]=="ok") result.state=State::ok;
    else if(fields[0]=="offline") result.state=State::offline;
    else if(fields[0]=="unconfigured") result.state=State::unconfigured;
    else if(fields[0]=="error") result.state=State::error;
    else return invalid;
    if(!timestamp(fields[1],result.filters) || !timestamp(fields[8],result.checked)) return invalid;
    for(size_t i=4;i<8;++i)
        if(result.filters ? !digest(fields[i]) : fields[i]!="-") return invalid;
    if(fields[2]!="-" || fields[3]!="-") {
        if(!semver(fields[2]) || !digest(fields[3])) return invalid;
        result.version=fields[2];
        result.digest=fields[3];
    }
    return result;
}
}
