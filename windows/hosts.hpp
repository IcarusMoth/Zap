#pragma once
#include "panel.hpp"
#include "exceptions.hpp"
#include <shellapi.h>

namespace zap {

inline wstring wide(std::string_view ascii) { return wstring(ascii.begin(),ascii.end()); }
inline bool elevated() {
    HANDLE token;
    if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token)) return true;
    TOKEN_ELEVATION state{};
    DWORD size=0;
    bool ok=GetTokenInformation(token,TokenElevation,&state,sizeof state,&size);
    CloseHandle(token);
    return !ok || state.TokenIsElevated;
}

inline wstring hostsPath() {
    wchar_t sys[MAX_PATH]{};
    auto n=GetSystemDirectoryW(sys,MAX_PATH);
    if(!n || n>=MAX_PATH) return {};
    return wstring(sys)+L"\\drivers\\etc\\hosts";
}

struct File {
    HANDLE handle=INVALID_HANDLE_VALUE;
    ~File(){if(handle!=INVALID_HANDLE_VALUE) CloseHandle(handle);}
    File()=default;
    File(const File&)=delete;
    File &operator=(const File&)=delete;
};

inline bool readHosts(File &f,std::string &data) {
    f.handle=CreateFileW(hostsPath().c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_DELETE,nullptr,
                         OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
    if(f.handle==INVALID_HANDLE_VALUE) return false;
    BY_HANDLE_FILE_INFORMATION st{};
    if(!GetFileInformationByHandle(f.handle,&st) || st.nNumberOfLinks!=1 ||
       (st.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT)) ||
       st.nFileSizeHigh || st.nFileSizeLow>maxHostsBytes) return false;
    DWORD n=0;
    data.resize(st.nFileSizeLow);
    return data.empty() || (ReadFile(f.handle,data.data(),st.nFileSizeLow,&n,nullptr) && n==data.size());
}

inline std::string_view resourceText(unsigned id) {
    HMODULE module=GetModuleHandleW(nullptr);
    auto resource=FindResourceW(module,MAKEINTRESOURCEW(id),RT_RCDATA);
    if(!resource) return {};
    auto size=SizeofResource(module,resource);
    auto loaded=LoadResource(module,resource);
    auto data=loaded?static_cast<const char*>(LockResource(loaded)):nullptr;
    return data && size && size<=maxListBytes?std::string_view(data,size):std::string_view{};
}

inline ProtectionPlan bundledProtection(std::string_view contents,bool playback=false) {
    return planProtection(contents,resourceText(3),resourceText(5),resourceText(6),playback);
}
inline const wchar_t *protectionArgument(Protection choice) {
    if(choice==Protection::disabled) return L"--disable-automatic";
    if(choice==Protection::maximum) return L"--enable-maximum";
    return choice==Protection::base?L"--enable-base":L"--enable-automatic";
}

// Both single-host and batch edits use the same read/validate/replace path.
template<typename Edit>
inline int commitHosts(Edit edit) {
    if(!elevated()) return 2;
    const wstring dest=hostsPath();
    if(dest.empty()) return 4;
    File original;
    std::string before;
    if(!readHosts(original,before)) return 4;
    auto content=before;
    if(!edit(content) || content==before || content.size()>maxHostsBytes) return 4;
    GUID id{};
    if(FAILED(CoCreateGuid(&id))) return 4;
    wchar_t guid[48]{};
    StringFromGUID2(id,guid,48);
    const wstring tmp=dest+L".Zap."+guid;
    bool ok=false;
    {
        File out;
        out.handle=CreateFileW(tmp.c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
        if(out.handle==INVALID_HANDLE_VALUE) return 4;
        DWORD n=0;
        ok=WriteFile(out.handle,content.data(),static_cast<DWORD>(content.size()),&n,nullptr) &&
           n==content.size() && FlushFileBuffers(out.handle);
    }
    // Refuse a concurrent rename or replacement. Holding the original handle
    // without FILE_SHARE_WRITE also prevents in-place edits during this step.
    if(ok) {
        File check;
        std::string current;
        BY_HANDLE_FILE_INFORMATION a{},b{};
        ok=readHosts(check,current) && GetFileInformationByHandle(original.handle,&a)
          && GetFileInformationByHandle(check.handle,&b)
          && a.dwVolumeSerialNumber==b.dwVolumeSerialNumber && a.nFileIndexHigh==b.nFileIndexHigh &&
             a.nFileIndexLow==b.nFileIndexLow && current==before;
    }
    if(ok) ok=ReplaceFileW(dest.c_str(),tmp.c_str(),nullptr,0,nullptr,nullptr);
    if(!ok) { DeleteFileW(tmp.c_str()); return 4; }
    File verify;
    std::string installed;
    return readHosts(verify,installed) && installed==content ? 0:4;
}

// Elevated entry point. Neither paths nor file contents are accepted from
// the tray process. Read fresh bytes and leave any pre-existing mapping alone.
inline int authorizedChange(size_t i,bool add) {
    if(i>=hosts.size() || !elevated()) return 2;
    const auto hostname=hosts[i];
    auto scope=wide(hostname);
    const wstring prompt=(add ? L"Block " : L"Remove the Zap block for ")+scope+
        L" for the entire computer?\n\nThis edits the Windows hosts file for all apps and users. "
        L"Other views or apps may use this same server. Applications with independent DNS may bypass it. "
        L"Existing connections can remain active until restarted.";
    if(choose(L"Confirm hosts change",prompt,{{101,add?L"Block host":L"Remove block",true}})!=101) return 3;
    return commitHosts([&](std::string &s){
        HostMarkers markers;
        return activeState(s)!=Automatic::damaged && hostMarkers(s,markers) &&
               (!add || !markers.count(std::string(hostname))) && change(s,hostname,add);
    });
}

inline int authorizedAutomatic(Protection choice,std::wstring_view expected) {
    if(!elevated()) return 2;
    File file;
    std::string current;
    if(!readHosts(file,current)) return 4;
    // Reconstruct the preview from bundled resources. The elevated process
    // never reads personal settings or accepts a hostname for this change.
    bool playback=expected.substr(0,2)==L"P-";
    if(playback) expected.remove_prefix(2);
    auto options=bundledProtection(current,playback);
    if(!options.changes(choice) || wide(options.token(choice))!=expected) return 4;
    const auto &plan=options.batch(choice);
    auto count=std::to_wstring(plan.domains.size());
    bool disable=choice==Protection::disabled;
    bool replace=!disable && options.installed.state==Automatic::on;
    wstring prompt=disable?L"Remove automatic rules for "+count+L" exact hosts?":
        (replace?L"Replace "+std::to_wstring(options.installed.domains.size())+L" automatic rules with ":
                 wstring(L"Block "))+count+L" exact hosts from the "+
        (choice==Protection::base?L"standard":choice==Protection::maximum?L"maximum":L"expanded")+L" list?";
    prompt+=L"\n\nThis edits the Windows hosts file for all apps and users. "
            L"Existing manual and external mappings stay in place.";
    if(!disable) prompt+=L" Blocks persist after quitting Zap. Shared services may be affected.";
    if(playback && !disable) prompt+=L" Two streaming hosts rely on Live DNS.";
    auto label=disable?L"Disable protection":replace?L"Switch list":L"Enable protection";
    if(choose(L"Automatic protection",prompt,{{101,label,true}})!=101) return 3;
    // Refuse a stale preview. The token can reject a changed set of domains
    // but can never select a domain, address, file or arbitrary replacement.
    return commitHosts([&](std::string &s){
        if(s!=current) return false;
        s=plan.revised;
        return true;
    });
}

// A launched helper must consume the exact live request from this copy of
// the picker. A hand-written command, stale request or second replay fails.
inline constexpr ULONG_PTR learnMessage=0x5A41504C;
inline wstring pendingLearn;

inline bool consumeLearning(LPARAM l) {
    if(!busy || pendingLearn.empty() || !l) return false;
    auto packet=reinterpret_cast<COPYDATASTRUCT*>(l);
    if(packet->dwData!=learnMessage || !packet->lpData || packet->cbData!=pendingLearn.size()*sizeof(wchar_t) ||
       memcmp(packet->lpData,pendingLearn.data(),packet->cbData)) return false;
    pendingLearn.clear();
    return true;
}

inline bool verifyPicker(std::wstring_view request) {
    HWND picker=FindWindowW(L"ZapController",L"Zap");
    DWORD pid=0;
    if(!picker || !GetWindowThreadProcessId(picker,&pid) || pid==GetCurrentProcessId()) return false;
    HANDLE source=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);
    if(!source) return false;
    wchar_t own[32768]{},path[32768]{};
    DWORD n=32768;
    bool same=GetModuleFileNameW(nullptr,own,32768) && QueryFullProcessImageNameW(source,0,path,&n)
              && !_wcsicmp(own,path);
    CloseHandle(source);
    if(!same) return false;
    COPYDATASTRUCT packet{learnMessage,DWORD(request.size()*sizeof(wchar_t)),const_cast<wchar_t*>(request.data())};
    DWORD_PTR accepted=0;
    return SendMessageTimeoutW(picker,WM_COPYDATA,0,reinterpret_cast<LPARAM>(&packet),
                               SMTO_ABORTIFHUNG|SMTO_BLOCK,2500,&accepted) && accepted==TRUE;
}

inline int authorizedLearning(std::wstring_view request,bool add) {
    if(!elevated() || request.size()>292) return 2;
    auto raw=request;
    if(add) {
        if(raw.size()<=39 || raw.front()!=L'{' || raw[37]!=L'}' || raw[38]!=L':') return 2;
        raw.remove_prefix(39);
    }
    if(std::any_of(raw.begin(),raw.end(),[](wchar_t c){return c>127;})) return 2;
    std::string host(raw.begin(),raw.end());
    if(!validDomain(host)) return 2;
    if(add) {
        if(!eligibleAdHost(host,resourceText(6),resourceText(7)) || !verifyPicker(request)) return 2;
    } else if(choose(L"Remove learned host?",wide(host)+L" will be removed from Zap’s learned rules for all users.",
                     {{101,L"Remove host",true}})!=101) return 3;
    return commitHosts([&](std::string &contents){
        HostMarkers markers;
        return hostMarkers(contents,markers) && (!add || !markers.count(host)) &&
               changeLearned(contents,host,add,resourceText(6),resourceText(7));
    });
}

// The privileged operation receives one domain, never a path to an
// exceptions file. Recompute the entire single edit from trusted inputs.
inline int authorizedException(std::wstring_view raw,bool add,bool playback=false) {
    if(!elevated()) return 2;
    auto host=exceptionHost(raw);
    if(host.empty() || wide(host)!=raw) return 2;
    auto action=add?L"Allow host":L"Remove exception";
    auto prompt=wide(host)+L"\n\n"+(add?
        L"Exclude this exact host from Zap’s Windows hosts rules for all users, including after restart.":
        L"Restore this host to the current list or its previous individual rule for all users.");
    if(choose(L"Host exception",prompt,{{101,action,true}})!=101) return 3;
    return commitHosts([&](std::string &contents) {
        return changeHostException(contents,host,add,resourceText(3),resourceText(5),resourceText(6),resourceText(7),playback);
    });
}

inline int helperArgument(int argc,wchar_t **argv) {
    if(argc!=3) return 2;
    if(!wcscmp(argv[1],L"--allow-host")) return authorizedException(argv[2],true);
    if(!wcscmp(argv[1],L"--unallow-host")) return authorizedException(argv[2],false);
    if(!wcscmp(argv[1],L"--unallow-playback-host")) return authorizedException(argv[2],false,true);
    if(!wcscmp(argv[1],L"--learn-host")) return authorizedLearning(argv[2],true);
    if(!wcscmp(argv[1],L"--forget-host")) return authorizedLearning(argv[2],false);
    for(auto type:{Protection::disabled,Protection::base,Protection::expanded,Protection::maximum})
        if(!wcscmp(argv[1],protectionArgument(type))) return authorizedAutomatic(type,argv[2]);
    if(wcscmp(argv[1],L"--add-host") && wcscmp(argv[1],L"--remove-host")) return 2;
    for(size_t i=0;i<hosts.size();i++) if(wide(hosts[i])==argv[2])
        return authorizedChange(i,!wcscmp(argv[1],L"--add-host"));
    return 2;
}
}
