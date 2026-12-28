#pragma once
#include "startup_policy.hpp"
#include "hosts.hpp"
#include <bcrypt.h>

namespace zap::startup {
inline constexpr wchar_t runKey[]=L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
inline constexpr wchar_t runName[]=L"Zap Desktop";
inline constexpr wchar_t dnsKey[]=L"Software\\Zap\\DNS";
inline constexpr UINT_PTR approvalTimer=0x5a41;
inline constexpr UINT_PTR repairTimer=0x5a42;
inline HANDLE managerProcess=nullptr,bridgeProcess=nullptr;
inline bool cleanStop=false,bridgeReady=false;
inline unsigned bridgeAttempts=0;
inline bool pendingBoth=false;
inline Mode latest=Mode::automatic;
inline bool managerUnavailable=false;

inline bool fixedDrive(const wstring &exe) {
    return localExecutable(exe) && GetDriveTypeW(exe.substr(0,3).c_str())==DRIVE_FIXED;
}

inline Login registration(const wstring &exe) {
    auto command=loginCommand(exe);
    if(command.empty() || !fixedDrive(exe)) return Login::unavailable;
    wchar_t stored[262]{};
    DWORD size=sizeof stored;
    auto rc=RegGetValueW(HKEY_CURRENT_USER,runKey,runName,RRF_RT_REG_SZ,nullptr,stored,&size);
    if(rc==ERROR_FILE_NOT_FOUND || rc==ERROR_PATH_NOT_FOUND) return Login::off;
    if(rc==ERROR_UNSUPPORTED_TYPE || rc==ERROR_MORE_DATA) return Login::conflict;
    if(rc!=ERROR_SUCCESS) return Login::unavailable;
    return size==(command.size()+1)*sizeof(wchar_t) && !_wcsicmp(stored,command.c_str())
        ? Login::on : Login::conflict;
}

inline bool changeLogin(const wstring &exe,bool enable) {
    const auto current=registration(exe);
    if(current==Login::unavailable || current==Login::conflict) return false;
    if((current==Login::on)==enable) return true;
    const auto command=loginCommand(exe);
    auto rc=enable?RegSetKeyValueW(HKEY_CURRENT_USER,runKey,runName,REG_SZ,command.c_str(),
                                  DWORD((command.size()+1)*sizeof(wchar_t)))
                  :RegDeleteKeyValueW(HKEY_CURRENT_USER,runKey,runName);
    return rc==ERROR_SUCCESS && registration(exe)==(enable?Login::on:Login::off);
}

inline bool enabled() {
    DWORD value=0,size=sizeof value;
    return RegGetValueW(HKEY_CURRENT_USER,dnsKey,L"Enabled",RRF_RT_REG_DWORD,
                        nullptr,&value,&size)==ERROR_SUCCESS && value==1;
}

inline bool approved() {
    auto expected=expectedDigest(resourceText(8));
    wchar_t value[65]{};
    DWORD size=sizeof value;
    return !expected.empty() &&
        RegGetValueW(HKEY_CURRENT_USER,dnsKey,L"ApprovedManagerSHA256",RRF_RT_REG_SZ,
                     nullptr,value,&size)==ERROR_SUCCESS && size==sizeof value && wide(expected)==value;
}

inline bool ready() {
    HANDLE event=OpenEventW(SYNCHRONIZE,FALSE,L"Local\\Zap.DNS.Ready.v1");
    if(!event) return false;
    bool live=WaitForSingleObject(event,0)==WAIT_OBJECT_0;
    CloseHandle(event);
    return live;
}

// Hold a read-only handle through CreateProcess. Never invoke an unverified
// sibling or ask Windows to search the working directory or PATH.
inline bool verifyFile(File &file,const wstring &path,std::string_view pin,DWORD limit=64*1024*1024) {
    auto expected=expectedDigest(pin);
    if(expected.empty()) return false;
    file.handle=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT|FILE_FLAG_SEQUENTIAL_SCAN,nullptr);
    BY_HANDLE_FILE_INFORMATION st{};
    if(file.handle==INVALID_HANDLE_VALUE || !GetFileInformationByHandle(file.handle,&st) ||
       (st.dwFileAttributes&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT)) ||
       st.nFileSizeHigh || !st.nFileSizeLow || st.nFileSizeLow>limit) return false;
    BCRYPT_ALG_HANDLE provider=nullptr;
    if(BCryptOpenAlgorithmProvider(&provider,BCRYPT_SHA256_ALGORITHM,nullptr,0)!=0) return false;
    BCRYPT_HASH_HANDLE hash=nullptr;
    bool ok=BCryptCreateHash(provider,&hash,nullptr,0,nullptr,0,0)==0;
    unsigned char buffer[65536],digest[32];
    DWORD total=0;
    while(ok && total<st.nFileSizeLow) {
        DWORD count=0;
        ok=ReadFile(file.handle,buffer,sizeof buffer,&count,nullptr) && count &&
           BCryptHashData(hash,buffer,count,0)==0;
        total+=count;
    }
    ok=ok && total==st.nFileSizeLow && BCryptFinishHash(hash,digest,sizeof digest,0)==0;
    if(hash) BCryptDestroyHash(hash);
    BCryptCloseAlgorithmProvider(provider,0);
    if(!ok) return false;
    constexpr char hex[]="0123456789abcdef";
    for(size_t i=0;i<sizeof digest;++i)
        if(expected[i*2]!=hex[digest[i]>>4] || expected[i*2+1]!=hex[digest[i]&15]) return false;
    return true;
}

inline void releaseProcess() {
    if(managerProcess) CloseHandle(managerProcess);
    managerProcess=nullptr;
}

inline bool active() {
    if(managerProcess && WaitForSingleObject(managerProcess,0)!=WAIT_TIMEOUT) {
        DWORD code=0;
        cleanStop=latest==Mode::disable || (GetExitCodeProcess(managerProcess,&code) && code==0);
        releaseProcess();
    }
    return managerProcess!=nullptr;
}

inline HANDLE startPinned(const wstring &exe,const wstring &dir,const wstring &path,wstring command) {
    File locked;
    STARTUPINFOW si{};
    si.cb=sizeof si;
    PROCESS_INFORMATION pi{};
    if(command.empty() || !fixedDrive(exe) || !verifyFile(locked,path,resourceText(8)) ||
        !CreateProcessW(path.c_str(),command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,
                        nullptr,dir.c_str(),&si,&pi)) return nullptr;
    CloseHandle(pi.hThread);
    return pi.hProcess;
}

inline bool launch(const wstring &exe,Mode mode) {
    if(pendingBoth || (active() && mode!=Mode::disable)) return false;
    const auto dir=exe.substr(0,exe.find_last_of(L'\\')+1);
    const auto path=dir+L"ZapDNSManager.exe";
    auto process=startPinned(exe,dir,path,managerCommand(path,mode,GetCurrentProcessId()));
    managerUnavailable=!process;
    if(managerUnavailable) return false;
    releaseProcess();
    managerProcess=process;
    latest=mode;
    cleanStop=false;
    return true;
}

// Register only the pinned browser bridge for this user. It runs once,
// verifies its worker, and exits without touching system DNS or asking for UAC.
inline void bridge(const wstring &exe,bool retry=false) {
    if(bridgeProcess) {
        if(WaitForSingleObject(bridgeProcess,0)==WAIT_TIMEOUT) return;
        DWORD code=0;
        bridgeReady=GetExitCodeProcess(bridgeProcess,&code) && code==0;
        CloseHandle(bridgeProcess);
        bridgeProcess=nullptr;
    }
    if(bridgeReady || !retry || bridgeAttempts>=3) return;
    ++bridgeAttempts;
    const auto dir=exe.substr(0,exe.find_last_of(L'\\')+1);
    const auto path=dir+L"ZapDNSManager.exe";
    bridgeProcess=startPinned(exe,dir,path,L"\""+path+L"\" bridge");
}

inline void repair(const wstring &exe) {
    bridge(exe,true);
    // A clean stop is intentional. A crashed manager needs to restart
    // without repeating approval, unless this user opted out meanwhile.
    if(!active() && !cleanStop && !pendingBoth && enabled() && approved() && !ready())
        launch(exe,Mode::automatic);
}

inline void onLaunch(const wstring &exe) {
    // The manager handles early logon, network changes and restoration when
    // this PID exits. Automatic mode must never initiate an elevation prompt.
    // A recently exited Zap's guard may still be restoring DNS. Let the
    // manager wait for that session instead of treating it as ours.
    SetTimer(controller,repairTimer,15000,nullptr);
    bridge(exe,true);
    const bool autoDNS=enabled();
    if(autoDNS && shouldStart(autoDNS,approved(),active())) launch(exe,Mode::automatic);
}

inline void pollApproval(const wstring &exe) {
    if(!pendingBoth) return;
    auto next=afterApproval(enabled() && approved(),!active());
    if(next==Pending::wait) return;
    KillTimer(controller,approvalTimer);
    pendingBoth=false;
    if(next==Pending::commitLogin && !changeLogin(exe,true))
        notice(L"Live DNS is enabled. Windows could not register Zap for sign-in.");
}

inline void settings(const wstring &exe) {
    pollApproval(exe);
    bridge(exe);
    auto login=registration(exe);
    bool autoDNS=enabled(), live=ready(), running=active();
    if(pendingBoth || (running && (latest==Mode::disable || !autoDNS))) {
        notice(L"Windows is updating live DNS. Check Startup again shortly.");
        return;
    }
    wstring body=L"Launch at sign-in   ·   ";
    body+=login==Login::on?L"On":login==Login::off?L"Off":
          login==Login::conflict?L"Another registration":L"Unavailable";
    body+=L"\nLive DNS with Zap   ·   ";
    body+=!autoDNS?L"Off":live?L"Running":running?L"Connecting":approved()?L"Enabled, offline":L"Needs approval";
    body+=L"\nBrowser bridge   ·   ";
    body+=bridgeReady?L"Registered":bridgeProcess?L"Checking":L"Unavailable";
    body+=L"\n\nLive DNS filters system DNS while Zap runs. Setup needs administrator approval once.";
    if(managerUnavailable) body+=L"\n\nRestore the matching DNS files from the Windows ZIP.";
    std::vector<ui::Choice> rows;
    if(login==Login::off && !autoDNS && !live) rows.push_back({101,L"Enable both…",true});
    if(login==Login::on || login==Login::off)
        rows.push_back({102,login==Login::off?L"Enable launch at sign-in":L"Disable launch at sign-in"});
    if(autoDNS || !live)
        rows.push_back({103,autoDNS?L"Disable live DNS with Zap":L"Enable live DNS with Zap…"});
    if(autoDNS && !live && !running) rows.push_back({104,L"Reauthorize live DNS…"});
    rows.push_back({105,L"Repair browser registration"});
    int action=choose(L"Startup",body,rows);
    if(action==105) {
        bridgeAttempts=0;
        bridgeReady=false;
        bridge(exe,true);
        return;
    }
    if(action==102) {
        if(!changeLogin(exe,login==Login::off)) notice(L"Windows could not change the sign-in entry.");
        return;
    }
    if(action!=101 && action!=103 && action!=104) return;
    if(autoDNS!=enabled()) {notice(L"DNS settings changed. Open Startup again.");return;}
    bool both=action==101;
    if(both && !SetTimer(controller,approvalTimer,500,nullptr)) {
        notice(L"Windows could not start setup.");return;
    }
    if(!launch(exe,action==103 && autoDNS?Mode::disable:Mode::enable)) {
        if(both) KillTimer(controller,approvalTimer);
        notice(L"Could not start the verified DNS manager. Keep all three executables from the same Windows ZIP together.");
        return;
    }
    pendingBoth=both;
}
}
