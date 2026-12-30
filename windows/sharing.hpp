#pragma once
#include "hosts.hpp"
#include <shlobj.h>
#include <windns.h>
#include <ctime>

namespace zap::sharing {
// User data is published by the unelevated tray client. The elevated
// process operates solely on the Windows hosts file.
inline wstring directory() {
    PWSTR local=nullptr;
    if(FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData,0,nullptr,&local))) return {};
    wstring dir=local;
    CoTaskMemFree(local);
    for(auto child:{L"\\Zap",L"\\DNS"}) {
        dir+=child;
        if(!CreateDirectoryW(dir.c_str(),nullptr) && GetLastError()!=ERROR_ALREADY_EXISTS) return {};
        DWORD attr=GetFileAttributesW(dir.c_str());
        if(attr==INVALID_FILE_ATTRIBUTES || !(attr&FILE_ATTRIBUTE_DIRECTORY) || (attr&FILE_ATTRIBUTE_REPARSE_POINT)) return {};
    }
    return dir+L"\\";
}

inline bool read(const wstring &path,std::string &data,size_t limit=maxSharedBytes) {
    data.clear();
    File file;
    file.handle=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_DELETE,nullptr,
                            OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
    if(file.handle==INVALID_HANDLE_VALUE) return GetLastError()==ERROR_FILE_NOT_FOUND;
    BY_HANDLE_FILE_INFORMATION st{};
    if(!GetFileInformationByHandle(file.handle,&st) || st.nNumberOfLinks!=1 ||
       (st.dwFileAttributes&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT)) ||
       st.nFileSizeHigh || st.nFileSizeLow>limit) return false;
    DWORD n=0;
    data.resize(st.nFileSizeLow);
    return data.empty() || (ReadFile(file.handle,data.data(),st.nFileSizeLow,&n,nullptr) && n==data.size());
}

inline bool publish(const wstring &path,const std::string &data) {
    std::string current;
    if(data.size()>maxSharedBytes || !read(path,current)) return false;
    if(data==current) return true;
    GUID id{};
    wchar_t guid[48]{};
    if(FAILED(CoCreateGuid(&id)) || !StringFromGUID2(id,guid,48)) return false;
    auto tmp=path+L"."+guid;
    bool ok=false;
    {
        File file;
        file.handle=CreateFileW(tmp.c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
        if(file.handle==INVALID_HANDLE_VALUE) return false;
        DWORD n=0;
        ok=WriteFile(file.handle,data.data(),DWORD(data.size()),&n,nullptr) && n==data.size() &&
           FlushFileBuffers(file.handle);
    }
    if(!ok || !MoveFileExW(tmp.c_str(),path.c_str(),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH)) {
        DeleteFileW(tmp.c_str());return false;
    }
    return read(path,current) && current==data;
}

inline bool playbackEnabled() {
    auto dir=directory();
    std::string data;
    return !dir.empty() && read(dir+L"playback-enabled.txt",data,1) && data=="1";
}

inline bool setPlayback(bool enabled) {
    auto dir=directory();
    if(dir.empty()) return false;
    auto forget=[&](const wchar_t *leaf) {
        auto path=dir+leaf;
        std::string data;
        return read(path,data,64) && (DeleteFileW(path.c_str()) || GetLastError()==ERROR_FILE_NOT_FOUND);
    };
    if(!forget(L"playback-until.txt")) return false;
    if(enabled) return publish(dir+L"playback-enabled.txt","1");
    return forget(L"playback-enabled.txt");
}

inline YouTubeSkips youtubeSkips() {
    auto dir=directory();
    std::string data;
    if(dir.empty() || !read(dir+L"sponsor-mode.txt",data,10)) return {};
    return YouTubeSkips::parse(data);
}

inline bool saveYouTubeSkips(YouTubeSkips selected) {
    auto dir=directory();
    return !dir.empty() && publish(dir+L"sponsor-mode.txt",selected.serialize());
}

inline bool publishDesktop(std::string_view bytes) {
    auto dir=directory();
    if(dir.empty()) return false;
    auto learned=learnedSection(bytes);
    if(learned.state==Automatic::damaged) return false;
    auto &names=learned.domains;
    if(bytes.find("# Zap v1")!=bytes.npos)
        for(auto name:hosts) if(managed(bytes,name)) names.emplace_back(name);
    if(names.size()>maxSharedHosts) return false;
    std::sort(names.begin(),names.end());
    std::string snapshot;
    for(auto &name:names) snapshot+=name+"\n";
    return publish(dir+L"desktop-hosts.txt",snapshot);
}

inline bool load(Exceptions &list) {
    auto dir=directory();
    std::string data;
    return !dir.empty() && read(dir+L"exceptions.txt",data) &&
           readExceptionList(data,uint64_t(std::time(nullptr)),list);
}

inline bool store(const Exceptions &list) {
    auto dir=directory();
    return !dir.empty() && list.size()<=maxSharedHosts &&
           publish(dir+L"exceptions.txt",exceptionList(list));
}

// Reconcile any system exception the user approved before a shutdown
// interrupted publication. Expired exceptions are dropped on the next save.
inline bool reconcile(std::string_view bytes,Exceptions &list) {
    HostMarkers markers;
    if(!load(list) || !hostMarkers(bytes,markers)) return false;
    for(const auto &entry:markers) list[entry.first]=0;
    return store(list);
}

inline bool refresh() {
    File file;
    std::string bytes;
    Exceptions list;
    return readHosts(file,bytes) && reconcile(bytes,list) && publishDesktop(bytes);
}

// This check cannot issue an external query. Verify the exact A and AAAA
// records visible to the Windows DNS Client after the hosts-file readback.
inline bool blocked(const wstring &host) {
    for(WORD type:{WORD(DNS_TYPE_A),WORD(DNS_TYPE_AAAA)}) {
        PDNS_RECORD reply=nullptr;
        auto error=DnsQuery_W(host.c_str(),type,DNS_QUERY_NO_WIRE_QUERY|DNS_QUERY_TREAT_AS_FQDN,
                              nullptr,&reply,nullptr);
        bool valid=error==ERROR_SUCCESS;
        bool found=false;
        for(auto r=reply;r && valid;r=r->pNext) {
            if(r->Flags.S.Section!=DnsSectionAnswer) continue;
            if(!r->pName || (_wcsicmp(r->pName,host.c_str()) && _wcsicmp(r->pName,(host+L".").c_str())) ||
               r->wType!=type) { valid=false;break; }
            found=true;
            if(type==DNS_TYPE_A) valid=r->Data.A.IpAddress==0;
            else for(auto b:r->Data.AAAA.Ip6Address.IP6Byte) if(b) valid=false;
        }
        if(reply) DnsRecordListFree(reply,DnsFreeRecordList);
        if(!valid || !found) return false;
    }
    return true;
}
}
