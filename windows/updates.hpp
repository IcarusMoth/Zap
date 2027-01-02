#pragma once
#include "updates_policy.hpp"
#include "sharing.hpp"
#include "startup.hpp"

namespace zap::updates {
constexpr UINT_PTR scheduleTimer=0x5a43,pollTimer=0x5a44;
constexpr UINT_PTR syncTimer=0x5a45;
inline HANDLE syncWorker=nullptr;
inline void closeSync() {
    if(syncWorker) CloseHandle(syncWorker);
    syncWorker=nullptr;
}
inline void syncIfConfigured(const wstring &exe) {
    if(syncWorker && WaitForSingleObject(syncWorker,0)!=WAIT_OBJECT_0) return;
    closeSync();
    const auto dir=sharing::directory();
    if(dir.empty()) return;
    auto attributes=GetFileAttributesW((dir+L"sync-config.json").c_str());
    if(attributes==INVALID_FILE_ATTRIBUTES || (attributes&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT))) return;
    const auto path=exe.substr(0,exe.find_last_of(L'\\')+1)+L"ZapDNS.exe";
    File worker;
    if(elevated() || !startup::fixedDrive(exe) || !startup::verifyFile(worker,path,resourceText(9))) return;
    auto line=L"\""+path+L"\" --sync-now";
    STARTUPINFOW info{};
    info.cb=sizeof info;
    PROCESS_INFORMATION process{};
    if(CreateProcessW(path.c_str(),line.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,nullptr,nullptr,&info,&process)) {
        CloseHandle(process.hThread);
        syncWorker=process.hProcess;
    }
}
constexpr wchar_t preferences[]=L"Software\\Zap";
constexpr wchar_t attemptName[]=L"LastAutomaticInstaller";
enum class Task { autoCheck, check, cached, userInstall, autoInstall };
inline Result current;
inline Task task=Task::cached;
inline HANDLE child=nullptr,output=nullptr,readyEvent=nullptr;
inline ULONGLONG deadline=0;
inline std::string notified;

inline bool automatic() {
    DWORD flag=0,size=sizeof flag;
    auto rc=RegGetValueW(HKEY_CURRENT_USER,preferences,L"AutomaticUpdates",RRF_RT_REG_DWORD,nullptr,&flag,&size);
    return rc==ERROR_FILE_NOT_FOUND || rc==ERROR_PATH_NOT_FOUND || (rc==ERROR_SUCCESS && flag==1);
}

inline bool installed(const wstring &exe) {
    PWSTR local=nullptr;
    if(FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData,0,nullptr,&local))) return false;
    wstring path=wstring(local)+L"\\Programs\\Zap";
    CoTaskMemFree(local);
    if(_wcsicmp((path+L"\\Zap.exe").c_str(),exe.c_str())) return false;
    wchar_t value[MAX_PATH]{};
    DWORD size=sizeof value;
    return RegGetValueW(HKEY_CURRENT_USER,
        L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ZapDesktop",L"InstallLocation",
        RRF_RT_REG_SZ,nullptr,value,&size)==ERROR_SUCCESS && !_wcsicmp(value,path.c_str());
}

inline bool mayInstall(const wstring &exe) {
    wchar_t value[24]{};
    DWORD size=sizeof value;
    auto rc=RegGetValueW(HKEY_CURRENT_USER,preferences,attemptName,RRF_RT_REG_SZ,nullptr,value,&size);
    if(rc!=ERROR_SUCCESS && rc!=ERROR_FILE_NOT_FOUND && rc!=ERROR_PATH_NOT_FOUND) return false;
    return canAutomate(current,installed(exe),automatic(),std::string(value,value+wcslen(value)));
}

inline void closeChild() {
    KillTimer(controller,pollTimer);
    if(child) CloseHandle(child);
    if(output) CloseHandle(output);
    if(readyEvent) CloseHandle(readyEvent);
    child=output=readyEvent=nullptr;
}

// Do not inherit any handles except stdout and NUL. The worker sends a single
// bounded reply. All GitHub access, signature checks and cache writes are its own.
inline bool startWorker(const wstring &exe,Mode mode) {
    const auto dir=exe.substr(0,exe.find_last_of(L'\\')+1);
    const auto path=dir+L"ZapDNS.exe";
    auto line=command(path,mode);
    File worker,sink,reader,writer;
    SECURITY_ATTRIBUTES sa{sizeof sa,nullptr,TRUE};
    if(line.empty() || !startup::fixedDrive(exe) || !startup::verifyFile(worker,path,resourceText(9))) return false;
    sink.handle=CreateFileW(L"NUL",GENERIC_READ|GENERIC_WRITE,FILE_SHARE_READ|FILE_SHARE_WRITE,
                            &sa,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
    if(sink.handle==INVALID_HANDLE_VALUE || !CreatePipe(&reader.handle,&writer.handle,&sa,4096) ||
       !SetHandleInformation(reader.handle,HANDLE_FLAG_INHERIT,0)) return false;
    STARTUPINFOEXW si{};
    si.StartupInfo.cb=sizeof si;
    si.StartupInfo.dwFlags=STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput=si.StartupInfo.hStdError=sink.handle;
    si.StartupInfo.hStdOutput=writer.handle;
    SIZE_T size=0;
    InitializeProcThreadAttributeList(nullptr,1,0,&size);
    if(!size) return false;
    std::vector<BYTE> buffer(size);
    si.lpAttributeList=reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(buffer.data());
    if(!InitializeProcThreadAttributeList(si.lpAttributeList,1,0,&size)) return false;
    HANDLE allowed[]={sink.handle,writer.handle};
    PROCESS_INFORMATION pi{};
    bool ok=UpdateProcThreadAttribute(si.lpAttributeList,0,PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                           allowed,sizeof allowed,nullptr,nullptr) &&
            CreateProcessW(path.c_str(),line.data(),nullptr,nullptr,TRUE,
                           CREATE_NO_WINDOW|EXTENDED_STARTUPINFO_PRESENT,nullptr,dir.c_str(),&si.StartupInfo,&pi);
    DeleteProcThreadAttributeList(si.lpAttributeList);
    if(!ok) return false;
    CloseHandle(pi.hThread);
    child=pi.hProcess;
    output=reader.handle;
    reader.handle=INVALID_HANDLE_VALUE;
    deadline=GetTickCount64()+(mode==Mode::status?40000:195000);
    return true;
}

inline void alert(const wstring &message) {
    NOTIFYICONDATAW n{};
    n.cbSize=sizeof n;
    n.hWnd=controller;
    n.uID=1;
    n.uFlags=NIF_INFO;
    wcscpy(n.szInfoTitle,L"Zap updates");
    wcsncpy(n.szInfo,message.c_str(),std::size(n.szInfo)-1);
    n.dwInfoFlags=NIIF_INFO|NIIF_RESPECT_QUIET_TIME;
    Shell_NotifyIconW(NIM_MODIFY,&n);
}

inline void failure(bool user) {
    auto message=L"Zap couldn’t verify or start the update. Check for updates again.";
    if(user) notice(message);
    else alert(message);
}

inline void begin(const wstring &exe,Task next) {
    if(child) return;
    task=next;
    auto mode=task==Task::check?Mode::check:task==Task::autoCheck?Mode::automatic:Mode::status;
    if(!SetTimer(controller,pollTimer,300,nullptr) || !startWorker(exe,mode)) {
        closeChild();
        current={};
        current.state=State::invalid;
        if(task==Task::check || task==Task::userInstall) failure(true);
    }
}

inline void schedule(const wstring &exe) {
    if(automatic()) {
        SetTimer(controller,scheduleTimer,interval,nullptr);
        begin(exe,Task::autoCheck);
    } else {
        KillTimer(controller,scheduleTimer);
        begin(exe,Task::cached);
    }
}

inline void toggle(const wstring &exe) {
    DWORD flag=automatic()?0:1;
    if(RegSetKeyValueW(HKEY_CURRENT_USER,preferences,L"AutomaticUpdates",REG_DWORD,&flag,sizeof flag)!=ERROR_SUCCESS ||
       automatic()!=bool(flag)) {
        notice(L"Couldn’t save the automatic update setting.");
        return;
    }
    if(flag) schedule(exe);
    else KillTimer(controller,scheduleTimer);
}

inline wstring date(uint64_t seconds,bool time) {
    std::time_t stamp=static_cast<std::time_t>(seconds);
    std::tm parts{};
    wchar_t text[32]{};
    if(!seconds || localtime_s(&parts,&stamp) ||
       !std::wcsftime(text,std::size(text),time?L"%Y-%m-%d %H:%M":L"%Y-%m-%d",&parts)) return L"—";
    return text;
}

inline wstring summary() {
    if(readyEvent) return L"Preparing installation…";
    if(child) return L"Checking for updates…";
    if(current.state==State::offline) return L"Couldn’t reach both GitHub releases";
    if(current.state==State::unconfigured) return L"No update source configured";
    if(current.state==State::invalid || current.state==State::error) return L"Update verification failed";
    if(current.ready()) return L"Zap "+wide(current.version)+L" is ready";
    if(!automatic() && task==Task::cached) return L"Automatic updates off";
    return current.checked?L"Zap is up to date":L"No recent update check";
}

inline void appendMenu(HMENU popup) {
    auto menu=CreatePopupMenu();
    AppendMenuW(menu,MF_STRING|MF_GRAYED,0,summary().c_str());
    if(current.filters) AppendMenuW(menu,MF_STRING|MF_GRAYED,0,(L"Live DNS filters   "+date(current.filters,false)).c_str());
    if(current.checked) AppendMenuW(menu,MF_STRING|MF_GRAYED,0,(L"Last check   "+date(current.checked,true)).c_str());
    AppendMenuW(menu,MF_SEPARATOR,0,nullptr);
    if(current.ready()) AppendMenuW(menu,MF_STRING|(child?MF_GRAYED:0),15,L"Install update…");
    AppendMenuW(menu,MF_STRING|(child?MF_GRAYED:0),13,L"Check for updates…");
    AppendMenuW(menu,MF_STRING|(automatic()?MF_CHECKED:0),14,L"Automatic updates");
    AppendMenuW(popup,MF_POPUP,reinterpret_cast<UINT_PTR>(menu),current.ready()?L"Updates · Ready":L"Updates");
}

inline void details(const wstring &exe) {
    if(child) return;
    auto message=summary();
    if(current.filters) message+=L"\nLive DNS filters   ·   "+date(current.filters,false);
    if(current.checked) message+=L"\nLast check   ·   "+date(current.checked,true);
    if(!current.ready()) {
        message+=L"\n\nUpdated filters apply to Live DNS. Windows hosts rules change only after administrator approval.";
        choose(L"Updates",message,{});
        return;
    }
    bool portable=!installed(exe);
    if(portable && startup::registration(exe)==startup::Login::on) {
        notice(L"Disable launch at sign-in in Startup before switching from this portable copy to the installer.");
        return;
    }
    message+=portable?L"\n\nSetup installs Zap for this Windows account. The portable folder stays in place.":
                      L"\n\nZap will close and reopen. Live DNS may need approval for the new build.";
    if(choose(L"Updates",message,{{101,portable?L"Quit and open setup":L"Install and restart",true}})==101)
        begin(exe,Task::userInstall);
}

// Standard installs use a two-way handoff. Setup verifies the registered app,
// stages the replacement, then signals readiness. Until that point DNS and
// the tray app keep running. Portable copies always need interactive setup.
inline bool launch(const wstring &exe,bool unattended) {
    bool managed=installed(exe);
    if(unattended && (!managed || !mayInstall(exe))) return false;
    if(startup::pendingBoth || (startup::active() && startup::latest!=startup::Mode::automatic && !startup::ready()))
        return false;
    auto root=sharing::directory();
    if(root.empty() || !current.ready()) return false;
    const auto dir=root+L"Updates";
    const auto path=dir+L"\\"+current.filename();
    File folder,installer;
    folder.handle=CreateFileW(dir.c_str(),FILE_READ_ATTRIBUTES,FILE_SHARE_READ|FILE_SHARE_WRITE,nullptr,
                              OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
    BY_HANDLE_FILE_INFORMATION info{};
    if(!startup::fixedDrive(path) || folder.handle==INVALID_HANDLE_VALUE ||
       !GetFileInformationByHandle(folder.handle,&info) || !(info.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY) ||
       (info.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT) ||
       !startup::verifyFile(installer,path,current.digest,128*1024*1024)) return false;
    wstring line=L"\""+path+L"\"";
    if(managed) {
        auto pid=std::to_wstring(GetCurrentProcessId());
        auto name=L"Local\\Zap.Update.Ready.v1."+pid;
        SetLastError(0);
        readyEvent=CreateEventW(nullptr,TRUE,FALSE,name.c_str());
        if(!readyEvent || GetLastError()==ERROR_ALREADY_EXISTS || !SetTimer(controller,pollTimer,200,nullptr)) {
            closeChild();
            return false;
        }
        line+=L" /S /ZAPUPDATE="+pid;
        auto version=wide(current.version);
        if(RegSetKeyValueW(HKEY_CURRENT_USER,preferences,attemptName,REG_SZ,version.c_str(),
                           DWORD((version.size()+1)*sizeof(wchar_t)))!=ERROR_SUCCESS) {
            closeChild();
            return false;
        }
    }
    STARTUPINFOW si{};
    si.cb=sizeof si;
    PROCESS_INFORMATION pi{};
    if(!CreateProcessW(path.c_str(),line.data(),nullptr,nullptr,FALSE,0,nullptr,dir.c_str(),&si,&pi)) {
        closeChild();
        return false;
    }
    CloseHandle(pi.hThread);
    if(managed) {
        child=pi.hProcess;
        deadline=GetTickCount64()+90000;
    } else {
        CloseHandle(pi.hProcess);
        DestroyWindow(controller);
    }
    return true;
}

inline Result receive() {
    DWORD exitCode=1,count=0,got=0;
    char buffer[maxReply];
    if(GetExitCodeProcess(child,&exitCode) && exitCode==0 && PeekNamedPipe(output,nullptr,0,nullptr,&count,nullptr) &&
       count && count<=maxReply && ReadFile(output,buffer,count,&got,nullptr) && got==count) {
        return parse({buffer,got});
    }
    Result invalid;
    invalid.state=State::invalid;
    return invalid;
}

inline void poll(const wstring &exe) {
    if(!child) return;
    bool running=WaitForSingleObject(child,0)==WAIT_TIMEOUT;
    if(readyEvent && running && WaitForSingleObject(readyEvent,0)==WAIT_OBJECT_0) {
        DestroyWindow(controller);
        return;
    }
    if(running && GetTickCount64()<deadline) return;
    if(readyEvent) {
        closeChild();
        failure(task==Task::userInstall);
        return;
    }
    auto checked=receive();
    closeChild();
    if(task==Task::autoInstall || task==Task::userInstall) {
        const bool silent=task==Task::autoInstall;
        if(silent && !automatic()) return;
        if(!canApply(current,checked) || !launch(exe,silent)) failure(!silent);
        return;
    }
    current=checked;
    if(task==Task::check) {
        details(exe);
    } else if(task==Task::autoCheck && automatic() && current.ready()) {
        if(mayInstall(exe) && !startup::pendingBoth) begin(exe,Task::autoInstall);
        else if(notified!=current.version) {
            notified=current.version;
            alert(L"Zap "+wide(current.version)+L" is available. Open Updates in the tray menu.");
        }
    }
}
}
