// Native Windows 10+ tray client. This process normally runs unelevated.
#ifndef UNICODE
#define UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <windowsx.h>
#include <objbase.h>
#include <ole2.h>
#include <commctrl.h>
#include <shellscalingapi.h>
#include "hosts.hpp"
#include "startup.hpp"
#include "sharing.hpp"
#include "updates.hpp"
#include "inspect.hpp"
#include "reticle.hpp"

namespace zap {
constexpr UINT trayCallback=WM_APP+2;
HINSTANCE instance;
HICON icon;
UINT taskbarRestored;
wstring executable;
using std::to_wstring;

wstring dimensions(const Box &b) {
    return to_wstring(b.w)+L" × "+to_wstring(b.h)+L" at ("+to_wstring(b.x)+L", "+to_wstring(b.y)+L")";
}

int applyHosts(const wstring &parameters,bool silent=false) {
    SHELLEXECUTEINFOW run{};
    run.cbSize=sizeof run;
    run.fMask=SEE_MASK_NOCLOSEPROCESS|SEE_MASK_NOASYNC;
    run.lpVerb=L"runas"; run.lpFile=executable.c_str(); run.lpParameters=parameters.c_str();
    run.nShow=SW_SHOWNORMAL;
    if(!ShellExecuteExW(&run)) {
        bool cancelled=GetLastError()==ERROR_CANCELLED;
        if(!silent && !cancelled) notice(L"Windows could not launch the hosts helper.");
        return cancelled?3:4;
    }
    DWORD code=STILL_ACTIVE;
    while(code==STILL_ACTIVE) {
        if(MsgWaitForMultipleObjects(1,&run.hProcess,FALSE,INFINITE,QS_ALLINPUT)==WAIT_OBJECT_0) {
            if(!GetExitCodeProcess(run.hProcess,&code)) code=4;
        } else {
            MSG msg;
            while(PeekMessageW(&msg,nullptr,0,0,PM_REMOVE)) { TranslateMessage(&msg); DispatchMessageW(&msg); }
        }
    }
    CloseHandle(run.hProcess);
    if(silent) return int(code);
    if(code==0 && !sharing::refresh()) notice(L"Windows hosts updated. Shared rules could not be confirmed.");
    else if(code==0) notice(L"Hosts file updated. Restart the affected app to test the change.");
    else if(code!=3) notice(L"The hosts change could not be confirmed. Review the current rules before trying again.");
    return int(code);
}

bool readWindowsRules(std::string &contents) {
    File file;
    return readHosts(file,contents);
}

void editException(Exceptions list,const std::string &name,bool adding,const std::string &current) {
    if(adding && list.count(name)) {notice(L"This host already has an exception.");return;}
    if(adding && list.size()>=maxSharedHosts) {notice(L"Remove an exception before adding another.");return;}
    HostMarkers markers;
    if(!hostMarkers(current,markers)) {notice(L"Check the exception comments in the Windows hosts file.");return;}
    auto host=wide(name);
    const bool mapped=hasEntry(current,name);
    const bool playback=sharing::playbackEnabled();
    bool system=adding?(mapped || inPack(resourceText(6),name)):markers.count(name)!=0;
    if(system) {
        auto preview=current;
        if(!changeHostException(preview,name,adding,resourceText(3),resourceText(5),resourceText(6),resourceText(7),playback)) {
            notice(L"Zap could not verify this mapping. Check for external records or a modified hosts section.");
            return;
        }
    }
    uint64_t duration=0;
    if(adding) {
        const auto detail=mapped?
           L"Windows hosts rules require administrator approval. This exception stays until removed and affects all users.":
           system?L"Temporarily allow in Live DNS and connected browsers. Always allow also excludes this host from Windows lists for all users.":
           L"Allow this exact domain in Live DNS and connected browsers. Subdomains keep their own rules.";
        std::vector<ui::Choice> options;
        if(!mapped) {
            options.push_back({101,L"Allow for 15 minutes"});
            options.push_back({102,L"Allow for 1 hour"});
        }
        options.push_back({103,system?L"Always allow…":L"Always allow",true});
        int action=choose(L"Allow host?",host+L"\n\n"+detail,options);
        if(action==101 && !mapped) duration=900;
        else if(action==102 && !mapped) duration=3600;
        else if(action!=103) return;
        if(duration) system=false;
    } else {
        auto detail=system?L"Restore the prior Windows rule or the current automatic list and resume normal filtering.":
                           L"Use normal filtering for this host again.";
        if(choose(L"Remove exception?",host+L"\n\n"+detail,{{101,system?L"Remove exception…":L"Remove exception",true}})!=101)
            return;
    }
    if(system) {
        auto status=applyHosts((adding?L"--allow-host ":playback?L"--unallow-playback-host ":L"--unallow-host ")+host,true);
        if(status!=0) {
            if(status!=3) notice(L"Windows could not verify the hosts change. Check the active rules.");
            return;
        }
    }
    std::string result;
    if(!readWindowsRules(result) || !hostMarkers(result,markers) ||
       (system && bool(markers.count(name))!=adding) || (adding && hasEntry(result,name))) {
        notice(L"The hosts file changed. Check this exception again.");return;
    }
    if(adding) list[name]=duration?uint64_t(std::time(nullptr))+duration:0;
    else list.erase(name);
    if(!sharing::store(list) || !sharing::publishDesktop(result)) {
        notice(system?L"The Windows hosts file changed, but the shared rule files could not be confirmed. Review Exceptions.":
                      L"The shared rule files could not be confirmed. Review Exceptions.");
    }
}

void chooseLearnedException(const Exceptions &list,const std::string &current) {
    auto dir=sharing::directory();
    DomainList choices;
    for(auto path:{L"learned-hosts.txt",L"shared-hosts.txt",L"desktop-hosts.txt"}) {
        std::string data;
        if(dir.empty() || !sharing::read(dir+path,data)) {notice(L"Could not read shared hosts.");return;}
        std::string_view rest=data;
        while(!rest.empty()) {
            auto line=rest.find('\n');
            auto host=rest.substr(0,line);
            if(!host.empty() && host.back()=='\r') host.remove_suffix(1);
            if(validDomain(host) && !list.count(std::string(host))) choices.emplace_back(host);
            if(choices.size()>3*maxSharedHosts) {notice(L"The learned list exceeds its limit.");return;}
            if(line==rest.npos) break;
            rest.remove_prefix(line+1);
        }
    }
    std::sort(choices.begin(),choices.end());
    choices.erase(std::unique(choices.begin(),choices.end()),choices.end());
    if(choices.empty()) {notice(L"No other learned hosts.");return;}
    constexpr size_t page=5;
    for(size_t start=0;start<choices.size();) {
        auto end=std::min(start+page,choices.size());
        std::vector<ui::Choice> rows;
        for(size_t i=start;i<end;++i) rows.push_back({101+int(i-start),wide(choices[i]),false,L"Allow…"});
        if(start) rows.push_back({110,L"Previous"});
        if(end<choices.size()) rows.push_back({111,L"Next"});
        auto choice=choose(L"Learned domains",to_wstring(start+1)+L"–"+to_wstring(end)+L" of "+
            to_wstring(choices.size())+L" · Live DNS, desktop and browser hosts",rows);
        if(choice==110 && start) start-=page;
        else if(choice==111) start+=page;
        else {
            if(choice>=101 && size_t(choice-101)<end-start) editException(list,choices[start+choice-101],true,current);
            return;
        }
    }
}

void manageExceptions() {
    constexpr size_t pageSize=3;
    size_t start=0;
    for(;;) {
        Exceptions list;
        std::string current;
        if(!readWindowsRules(current) || !sharing::reconcile(current,list)) {
            notice(L"Could not verify the exception list or Windows hosts file. No changes made.");return;
        }
        start=std::min(start,list.empty()?size_t(0):(list.size()-1)/pageSize*pageSize);
        std::vector<ui::Choice> rows{{100,L"Add exception…",true},{109,L"Choose a learned domain…"}};
        auto it=list.begin();
        std::advance(it,start);
        std::vector<std::string> names;
        auto now=uint64_t(std::time(nullptr));
        for(;it!=list.end() && names.size()<pageSize;++it) {
            auto remaining=it->second>now?it->second-now:0;
            auto status=it->second?to_wstring((remaining+59)/60)+L" min":L"Always";
            rows.push_back({101+int(names.size()),wide(it->first),false,status});
            names.push_back(it->first);
        }
        if(start) rows.push_back({110,L"Previous"});
        if(start+names.size()<list.size()) rows.push_back({111,L"Next"});
        auto message=to_wstring(list.size())+L" allowed · Select a host to remove it. Changes apply to new requests after Live DNS and connected browsers refresh.";
        int picked=choose(L"Exceptions",message,rows);
        if(picked==100) {
            wstring entry;
            if(choose(L"Add exception",L"Enter one exact hostname, without a URL, wildcard or port.",
                      {{101,L"Continue",true}},nullptr,nullptr,&entry)==101) {
                auto name=exceptionHost(entry);
                if(name.empty()) notice(L"Enter a valid hostname, such as ads.example.com.");
                else editException(list,name,true,current);
            }
        } else if(picked==109) chooseLearnedException(list,current);
        else if(picked==110 && start) start-=pageSize;
        else if(picked==111) start+=pageSize;
        else if(picked>=101 && size_t(picked-101)<names.size()) editException(list,names[picked-101],false,current);
        else return;
    }
}

wstring verifySelection(const wstring &host,const std::string &name,bool added) {
    std::string installed;
    if(!readWindowsRules(installed)) return L"Could not verify the Windows hosts file.";
    auto learned=learnedSection(installed);
    auto active=activeSection(installed);
    auto included=[&](const Automatic &section) {
        return section.ready() && std::find(section.domains.begin(),section.domains.end(),name)!=section.domains.end();
    };
    if(!included(learned) && (added || (!managed(installed,name) && !included(active))))
        return L"Existing mapping preserved. Blocking unverified.";
    if(!sharing::publishDesktop(installed)) return L"Windows rule saved. Browser sharing could not be confirmed.";
    if(!sharing::blocked(host)) return L"Windows rule saved. DNS response not yet verified.";
    return added?L"Verified · Windows blocks this host.":L"Verified · Already blocked by Windows.";
}

wstring learnSelection(const wstring &host) {
    if(host.empty()) return {};
    std::string name(host.begin(),host.end());
    if(!eligibleAdHost(name,resourceText(6),resourceText(7))) return L"Unverified source. No host rule saved.";
    {
        std::string current;
        Exceptions list;
        if(!readWindowsRules(current)) return L"Windows hosts file unavailable.";
        if(!sharing::reconcile(current,list)) return L"Could not verify exceptions. No host rule saved.";
        if(list.count(name)) return L"Allowed by an exact host exception.";
        if(playerHost(name) && sharing::playbackEnabled()) return L"Streaming compatibility uses Live DNS for this host.";
        if(hasEntry(current,name)) return verifySelection(host,name,false);
        if(activeState(current,learnedTags)==Automatic::damaged ||
           activeState(current)==Automatic::damaged) return L"Existing host rules need review.";
    }
    GUID id{};
    wchar_t nonce[48]{};
    if(FAILED(CoCreateGuid(&id)) || !StringFromGUID2(id,nonce,48)) return L"Host rule unavailable.";
    pendingLearn=wstring(nonce)+L":"+host;
    int result=applyHosts(L"--learn-host "+pendingLearn,true);
    pendingLearn.clear();
    if(result==0) return verifySelection(host,name,true);
    return result==3 ? L"Windows approval canceled. No host rule saved.":
                       L"Host change could not be verified.";
}

void manageLearned() {
    constexpr size_t pageSize=5;
    size_t start=0;
    for(;;) {
        std::string current;
        {
            File file;
            if(!readHosts(file,current)) {notice(L"The Windows hosts file could not be checked.");return;}
        }
        auto learned=learnedSection(current);
        if(learned.state==Automatic::damaged) {notice(L"Learned rules could not be verified.");return;}
        if(learned.domains.empty()) {notice(L"No learned hosts.");return;}
        auto count=learned.domains.size();
        start=std::min(start,(count-1)/pageSize*pageSize);
        size_t end=std::min(start+pageSize,count);
        std::vector<ui::Choice> buttons;
        for(size_t i=start;i<end;++i)
            buttons.push_back({100+int(i-start),wide(learned.domains[i]),false,L"Remove"});
        if(start) buttons.push_back({110,L"Previous"});
        if(end<count) buttons.push_back({111,L"Next"});
        auto selected=choose(L"Learned hosts",to_wstring(start+1)+L"–"+to_wstring(end)+L" of "+
            to_wstring(count)+L" · These blocks stay active when automatic protection is off.",buttons);
        if(selected==110 && start) start-=pageSize;
        else if(selected==111) start+=pageSize;
        else if(selected>=100 && size_t(selected-100)<end-start) {
            auto host=wide(learned.domains[start+selected-100]);
            if(choose(L"Remove learned host?",host,{{101,L"Remove…",true}})==101)
                applyHosts(L"--forget-host "+host);
        } else return;
    }
}

void manageHosts(const wstring &hint={}) {
    std::string current;
    {
        File file;
        if(!readHosts(file,current)) { notice(L"The Windows hosts file could not be checked. No changes made."); return; }
    }
    auto learned=learnedSection(current);
    if(!learned.domains.empty()) {
        auto selected=choose(L"Blocked hosts",L"These rules apply across all apps.",
                    {{100,L"Learned hosts",false,to_wstring(learned.domains.size())},{101,L"Manual blocks"}});
        if(selected==100) {manageLearned();return;}
        if(selected!=101) return;
    }
    Exceptions exceptions;
    if(!sharing::reconcile(current,exceptions)) {notice(L"Check Exceptions before editing Windows hosts.");return;}
    auto automatic=activeSection(current);
    if(automatic.state==Automatic::damaged) {notice(L"Zap’s hosts section could not be verified. No changes made.");return;}
    std::vector<ui::Choice> buttons;
    for(auto host:hosts) {
        bool included=std::find(automatic.domains.begin(),automatic.domains.end(),host)!=automatic.domains.end();
        bool picked=std::find(learned.domains.begin(),learned.domains.end(),host)!=learned.domains.end();
        auto action=exceptions.count(std::string(host))?L"Allowed":managed(current,host)?L"Unblock":included?L"Automatic":picked?L"Learned":hasEntry(current,host)?L"External":L"Block";
        buttons.push_back({100+int(buttons.size()),wide(host),false,action});
    }
    wstring info=hint.empty()?L"":L"Link destination · "+hint+L"\n";
    info+=L"Host rules affect all apps and users. A link alone does not identify an ad server.";
    int i=choose(L"Blocked hosts",info,buttons)-100;
    if(i<0 || static_cast<size_t>(i)>=hosts.size()) return;
    auto host=hosts[i];
    if(exceptions.count(std::string(host))) {manageExceptions();return;}
    bool undo=managed(current,host);
    if(std::find(automatic.domains.begin(),automatic.domains.end(),host)!=automatic.domains.end()) {
        editException(exceptions,std::string(host),true,current);return;
    }
    if(std::find(learned.domains.begin(),learned.domains.end(),host)!=learned.domains.end()) {
        manageLearned();return;
    }
    if(!undo && hasEntry(current,host)) {notice(L"A different entry already manages this host. No changes made.");return;}
    auto description=wide(host)+L"\n\n";
    if(undo) description+=L"Remove only the two lines Zap added to the Windows hosts file.";
    else description+=L"Save an exact IPv4 and IPv6 block in the Windows hosts file. Blocking a shared ad server may leave empty slots or affect unrelated apps. You can remove it from Blocked hosts.";
    if(choose(undo?L"Undo this host rule?":L"Block this ad server?",description,
             {{100,undo?L"Review removal as administrator":L"Review change as administrator",true}})!=100) return;
    const wstring parameters=(undo?L"--remove-host ":L"--add-host ")+wide(host);
    applyHosts(parameters);
}

void reviewDomains(const Automatic &batch) {
    // Keep the read-only native edit control bounded on the largest profile.
    constexpr size_t page=1000;
    for(size_t start=0;start<batch.domains.size();) {
        size_t end=std::min(start+page,batch.domains.size());
        wstring lines;
        for(size_t i=start;i<end;++i) lines+=wide(batch.domains[i])+L"\r\n";
        std::vector<ui::Choice> nav;
        if(start) nav.push_back({100,L"Previous"});
        if(end<batch.domains.size()) nav.push_back({101,L"Next"});
        auto selected=choose(L"Automatic protection",to_wstring(start+1)+L"–"+to_wstring(end)+
                   L" of "+to_wstring(batch.domains.size())+L" exact hosts",nav,nullptr,&lines);
        if(selected==101) start+=page;
        else if(selected==100 && start) start-=page;
        else return;
    }
}

void reviewSources() {
    auto text=resourceText(4);
    int length=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,text.data(),int(text.size()),nullptr,0);
    if(!length) {notice(L"The list notice is unavailable.");return;}
    wstring decoded(length,0),lines;
    MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,text.data(),int(text.size()),decoded.data(),length);
    for(auto c:decoded) {
        if(c==L'\r') continue;
        if(c==L'\n') lines+=L'\r';
        lines+=c;
    }
    choose(L"Sources and licenses",L"Automatic protection",{},nullptr,&lines);
}

void changePlayback(const std::string &current,const ProtectionPlan &previous,bool enable) {
    const auto level=previous.currentLevel();
    if(previous.installed.state==Automatic::on && level==Protection::disabled) {
        notice(L"Review the active list before changing streaming compatibility. It does not match a bundled profile.");
        return;
    }
    auto next=bundledProtection(current,enable);
    wstring request;
    if(level!=Protection::disabled && next.changes(level)) {
        Exceptions exceptions;
        if(!sharing::load(exceptions)) {notice(L"Check Exceptions before changing this setting.");return;}
        for(const auto &name:next.batch(level).domains) {
            if(playerHost(name) && exceptions.count(name)) {
                notice(L"Let the temporary player exception expire before restoring this block.");
                return;
            }
        }
        request=wstring(protectionArgument(level))+(enable?L" P-":L" ")+wide(next.token(level));
    }
    wstring text=enable?
        L"Use Live DNS for imasdk.googleapis.com and pubads.g.doubleclick.net. Other apps can reach both hosts during playback access or whenever Live DNS is off.":
        L"Stop temporary playback access. Restore the player hosts in the active automatic list.";
    if(!request.empty()) text+=L"\n\nThe hosts file change affects all users and requires administrator approval.";
    if(choose(L"Streaming compatibility",text,{{101,enable?L"Enable":L"Turn off",true}})!=101) return;
    if(!sharing::setPlayback(enable)) {notice(L"Could not save streaming compatibility.");return;}
    if(!request.empty()) {
        auto status=applyHosts(request,true);
        if(status!=0) {
            if(!sharing::setPlayback(!enable) || status!=3) notice(L"Check streaming compatibility and automatic protection. The change could not be verified.");
            return;
        }
    }
    notice(L"Streaming compatibility updated. Reload affected tabs.");
}

void manageAutomatic() {
    std::string current;
    {
        File file;
        if(!readHosts(file,current)) {notice(L"The Windows hosts file could not be checked.");return;}
    }
    const bool playback=sharing::playbackEnabled();
    auto plans=bundledProtection(current,playback);
    auto &installed=plans.installed;
    if(installed.state==Automatic::damaged) {
        notice(L"The host rules could not be verified. Check the hosts file for an incomplete or modified Zap section. No changes made.");
        return;
    }
    bool enabled=installed.state==Automatic::on;
    auto choice=Protection::maximum;
    for(;;) {
        const auto &target=plans.batch(choice);
        bool expanded=choice==Protection::expanded,maximum=choice==Protection::maximum;
        bool active=enabled && target.ready() && target.check==installed.check;
        wstring detail=maximum?L"Maximum":expanded?L"Expanded":L"Standard";
        if(target.state==Automatic::damaged) detail+=L" list unavailable. No changes made.";
        else if(!target.ready()) detail+=L" · All hosts already have mappings.";
        else {
            detail+=L" · "+to_wstring(target.domains.size())+(active?L" active hosts.":L" exact hosts.");
            if(target.skipped) detail+=L" "+to_wstring(target.skipped)+L" mappings or exceptions skipped.";
        }
        if(enabled && !active)
            detail+=L"\n"+to_wstring(installed.domains.size())+L" automatic rules currently active.";
        detail+=L"\n\nThe Windows hosts file affects all apps and users, even after Zap quits. "
                L"Shared services can break. Apps using independent DNS may bypass these rules.";
        std::vector<ui::Choice> buttons;
        if(plans.changes(choice)) {
            auto action=!enabled?L"Enable protection…":maximum?L"Switch to maximum…":
                        expanded?L"Switch to expanded…":L"Switch to standard…";
            buttons.push_back({100,action,true});
        }
        if(target.ready()) buttons.push_back({101,L"Review hosts"});
        buttons.push_back({102,L"Choose list…"});
        buttons.push_back({106,L"Streaming compatibility",false,playback?L"On":L"Off"});
        if(enabled) {
            if(!active) buttons.push_back({103,L"Review active hosts"});
            buttons.push_back({104,L"Disable protection…"});
        }
        buttons.push_back({105,L"Sources and licenses"});
        auto selected=choose(L"Automatic protection",detail,buttons);
        if(selected==101) reviewDomains(target);
        else if(selected==102) {
            auto summary=[&](Protection p){
                auto &option=plans.batch(p);
                if(!option.ready()) return wstring(L"Unavailable");
                return to_wstring(option.domains.size())+(enabled && option.check==installed.check?L" · Active":L"");
            };
            auto pick=choose(L"Choose list",L"Select a list to preview before applying any changes.",
                        {{100,L"Maximum",false,summary(Protection::maximum)},
                         {101,L"Expanded",false,summary(Protection::expanded)},
                         {102,L"Standard",false,summary(Protection::base)}});
            if(pick==100) choice=Protection::maximum;
            if(pick==101) choice=Protection::expanded;
            if(pick==102) choice=Protection::base;
        }
        else if(selected==103) reviewDomains(installed);
        else if(selected==105) reviewSources();
        else if(selected==106) {changePlayback(current,plans,!playback);return;}
        else {
            if(selected==104) choice=Protection::disabled;
            if((selected==100 || selected==104) && plans.changes(choice)) {
                if(choice!=Protection::disabled) {
                    Exceptions list;
                    if(!sharing::load(list)) {notice(L"Check Exceptions before changing the list.");return;}
                    for(const auto &host:target.domains) if(list.count(host)) {
                        notice(wide(host)+L" has an active exception. Let it expire or remove it before switching to this list.");
                        return;
                    }
                }
                applyHosts(wstring(protectionArgument(choice))+(playback?L" P-":L" ")+wide(plans.token(choice)));
            }
            return;
        }
    }
}

// The custom cursor belongs only to this brief selection. No system cursor
// settings or mouse hooks are used. Scale for the monitor under the pointer
// since one picker can span displays with different scaling factors.
class AimingCursor {
    HCURSOR previous=GetCursor(), active=nullptr, owned=nullptr;
    HMONITOR display=nullptr;

    static HCURSOR makeCursor(int size) {
        BITMAPINFO info{};
        info.bmiHeader.biSize=sizeof(BITMAPINFOHEADER);
        info.bmiHeader.biWidth=size;
        info.bmiHeader.biHeight=-size;
        info.bmiHeader.biPlanes=1;
        info.bmiHeader.biBitCount=32;
        info.bmiHeader.biCompression=BI_RGB;
        void *pixels=nullptr;
        HBITMAP color=CreateDIBSection(nullptr,&info,DIB_RGB_COLORS,&pixels,nullptr,0);
        if(!color) return nullptr;
        int stride=((size+15)/16)*2;
        std::vector<BYTE> mask(stride*size);
        for(int y=0;y<size;++y) for(int x=0;x<size;++x) {
            auto pixel=reticlePixel(x,y,size);
            static_cast<uint32_t*>(pixels)[y*size+x]=pixel;
            if(!pixel) mask[y*stride+x/8]|=BYTE(0x80>>(x%8));
        }
        HBITMAP mono=CreateBitmap(size,size,1,1,mask.data());
        ICONINFO cursor{};
        cursor.fIcon=FALSE;
        cursor.xHotspot=cursor.yHotspot=size/2;
        cursor.hbmColor=color;
        cursor.hbmMask=mono;
        auto result=mono?CreateIconIndirect(&cursor):nullptr;
        if(mono) DeleteObject(mono);
        DeleteObject(color);
        return result;
    }
public:
    void show() {
        POINT pt{};
        GetCursorPos(&pt);
        HMONITOR here=MonitorFromPoint(pt,MONITOR_DEFAULTTONEAREST);
        if(active && display==here) {SetCursor(active);return;}
        DEVICE_SCALE_FACTOR scale=SCALE_100_PERCENT;
        if(here) GetScaleFactorForMonitor(here,&scale);
        HCURSOR fresh=makeCursor(std::clamp(MulDiv(32,int(scale),100),32,160));
        display=here;
        active=fresh?fresh:LoadCursorW(nullptr,IDC_CROSS);
        SetCursor(active);
        if(owned) DestroyCursor(owned);
        owned=fresh;
    }
    void restore() {
        if(active && GetCursor()==active) SetCursor(previous?previous:LoadCursorW(nullptr,IDC_ARROW));
        if(owned) DestroyCursor(owned);
        active=owned=nullptr;
    }
    ~AimingCursor(){restore();}
};

struct Selection {
    AimingCursor cursor;
    bool drawing=false, dragging=false, rightDown=false, success=false;
    POINT anchor{}, result{};
    Box selected{};
    HWND guide=nullptr;
};

LRESULT CALLBACK pickerProc(HWND h,UINT code,WPARAM wp,LPARAM lp) {
    if(code==WM_NCCREATE) SetWindowLongPtrW(h,GWLP_USERDATA,
        reinterpret_cast<LONG_PTR>(reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams));
    auto *p=reinterpret_cast<Selection*>(GetWindowLongPtrW(h,GWLP_USERDATA));
    if(!p) return DefWindowProcW(h,code,wp,lp);
    switch(code) {
        case WM_SETCURSOR: p->cursor.show(); return TRUE;
        case WM_TIMER:
        case WM_CLOSE:
        case WM_DISPLAYCHANGE:
            ShowWindow(h,SW_HIDE); return 0;
        case WM_ACTIVATE:
            if(LOWORD(wp)==WA_INACTIVE && IsWindowVisible(h)) ShowWindow(h,SW_HIDE);
            return 0;
        case WM_KEYDOWN: if(wp==VK_ESCAPE) ShowWindow(h,SW_HIDE); return 0;
        case WM_RBUTTONDOWN: p->rightDown=true; return 0;
        case WM_RBUTTONUP:
            if(!p->drawing && p->rightDown) {
                p->result={GET_X_LPARAM(lp),GET_Y_LPARAM(lp)};
                p->success=ClientToScreen(h,&p->result);
            }
            ShowWindow(h,SW_HIDE); return 0;
        case WM_LBUTTONDOWN:
            if(p->drawing) {
                p->anchor={GET_X_LPARAM(lp),GET_Y_LPARAM(lp)};
                p->dragging=true; SetCapture(h);
            }
            return 0;
        case WM_LBUTTONUP:
        case WM_MOUSEMOVE: {
            if(p->dragging && code==WM_MOUSEMOVE) p->cursor.show();
            if(!p->drawing || !p->dragging) {
                if(code==WM_LBUTTONUP) ShowWindow(h,SW_HIDE);
                return 0;
            }
            RECT rect{};
            GetClientRect(h,&rect);
            int x=std::clamp(GET_X_LPARAM(lp),0,int(rect.right));
            int y=std::clamp(GET_Y_LPARAM(lp),0,int(rect.bottom));
            p->selected=drag(p->anchor.x,p->anchor.y,x,y);
            auto b=p->selected;
            POINT pt{b.x,b.y}; ClientToScreen(h,&pt);
            SetWindowPos(p->guide,h,pt.x,pt.y,b.w,b.h,SWP_NOACTIVATE|SWP_SHOWWINDOW);
            if(code==WM_LBUTTONUP) {
                p->dragging=false; ReleaseCapture();
                p->success=fits(b,rect.right,rect.bottom);
                ShowWindow(h,SW_HIDE);
            }
            return 0;
        }
        default: return DefWindowProcW(h,code,wp,lp);
    }
}

bool select(Selection &p,const Target *t=nullptr) {
    p.drawing=t!=nullptr;
    int x=GetSystemMetrics(SM_XVIRTUALSCREEN),y=GetSystemMetrics(SM_YVIRTUALSCREEN);
    int w=GetSystemMetrics(SM_CXVIRTUALSCREEN),h=GetSystemMetrics(SM_CYVIRTUALSCREEN);
    if(t) {
        x=t->origin.x; y=t->origin.y; w=t->signature.width; h=t->signature.height;
        p.guide=maskWindow();
        if(!p.guide) return false;
    }
    auto picker=CreateWindowExW(WS_EX_TOPMOST|WS_EX_TOOLWINDOW|WS_EX_LAYERED,L"ZapSelection",
       t?L"Drag over the ad":L"Right-click the ad",WS_POPUP,x,y,w,h,nullptr,nullptr,instance,&p);
    if(picker && SetLayeredWindowAttributes(picker,0,22,LWA_ALPHA) && SetTimer(picker,1,15000,nullptr)) {
        ShowWindow(picker,SW_SHOW);
        SetForegroundWindow(picker);
        p.cursor.show();
        MSG m;
        while(IsWindowVisible(picker) && GetMessageW(&m,nullptr,0,0)>0) {
            TranslateMessage(&m); DispatchMessageW(&m);
        }
    }
    p.cursor.restore();
    if(picker) DestroyWindow(picker);
    if(p.guide) DestroyWindow(p.guide);
    DwmFlush();
    return p.success;
}

void previewCover(Target t,Box selected,bool temporary=false,bool matching=false) {
    if(rules.size()>=maxRules) { notice(L"Remove a saved cover before adding another.");return;}
    if(matching) t.signature.follow=matchingWindows;
    while(unchanged(t) && (temporary || matching || unambiguous(t))) {
        if(!fits(selected,t.signature.width,t.signature.height)) {
            SetForegroundWindow(t.hwnd);
            Selection dragArea;
            if(!select(dragArea,&t)) return;
            if(!unchanged(t)) break;
            selected=dragArea.selected;
        }
        if(!validCover(selected,t.signature.width,t.signature.height)) {
            notice(L"Select a smaller part of the window. Covers may fill up to 70% of the content area.");
            selected={}; continue;
        }
        Box bounds=selected;
        bounds.x+=t.origin.x; bounds.y+=t.origin.y;
        if(coveredByOther(t.hwnd,bounds)) {notice(L"Part of the selected area is behind another window. Try again with the app in front.");return;}
        HWND mask=maskWindow();
        if(!mask) return;
        tintMask(mask,t.signature.tint);
        SetWindowPos(mask,HWND_TOP,bounds.x,bounds.y,bounds.w,bounds.h,SWP_NOACTIVATE|SWP_SHOWWINDOW);
        Preview preview{t,mask,bounds};
        wstring body=baseName(t.signature.path)+L" · "+dimensions(selected)+L"\n\n";
        body+=temporary?L"Only this window until Zap quits. No host changes. ":
              matching?L"Also covers same-size windows with the same app version, class and scaling. ":
              L"This area stays covered in every view of the matching window, even after restart. ";
        body+=L"Clicks are blocked. Downloads and audio continue.";
        auto decision=choose(L"Preview cover",body,{{101,temporary?L"Cover once":L"Save cover",true},{102,L"Redraw area"}},&preview);
        t=preview.target;
        DestroyWindow(mask);
        if(decision==102) {selected={};continue;}
        if(decision!=101) return;
        if(!unchanged(t) || (!temporary && !matching && !unambiguous(t)) || coveredByOther(t.hwnd,bounds)) break;
        for(const auto &r:rules) if((!r.temporary() || (r.bound==t.hwnd && r.pid==t.pid)) &&
                                   overlaps(selected,placed(r.value,t.signature))) {
            notice(L"A saved cover overlaps this area. Remove it first."); return;
        }
        t.signature.region=selected;
        if(!temporary && !save(t.signature)) notice(L"The cover could not be saved.");
        else {
            if(temporary) rules.push_back({t.signature,L"",t.hwnd,t.pid});
            else reloadRules();
            if(paused) notice(L"Resume covers from the Zap menu to show this cover.");
            else if(coverPolicy(t.signature.path)&hideCovers)
                notice(L"Covers are paused for this app. Resume them from the cover menu.");
            SetForegroundWindow(t.hwnd);
        }
        return;
    }
    notice(L"Window changed or more than one window matches. Select a unique window and try again.");
}

void appSettings(const wchar_t *path) {
    auto flags=coverPolicy(path);
    auto action=choose(L"App settings",baseName(path)+
        L"\n\nLearning applies to future picks. Existing host rules still affect all apps.",
        {{101,flags&hideCovers?L"Resume covers for this app":L"Pause covers for this app"},
         {102,flags&skipLearning?L"Learn hosts from future picks":L"Skip learning on future picks"}});
    if(action!=101 && action!=102) return;
    flags^=action==101?hideCovers:skipLearning;
    auto status=flags?RegSetKeyValueW(HKEY_CURRENT_USER,policyKey,path,REG_DWORD,&flags,sizeof flags):
                      RegDeleteKeyValueW(HKEY_CURRENT_USER,policyKey,path);
    if(status!=ERROR_SUCCESS) notice(L"App settings could not be saved.");
}

void arm(bool temporary=false) {
    Selection selection;
    if(!select(selection)) return;
    Target t{};
    auto pt=selection.result;
    HWND root=GetAncestor(WindowFromPoint(pt),GA_ROOT);
    if(!identify(root,t) || pt.x<t.origin.x || pt.x>=t.origin.x+t.signature.width ||
       pt.y<t.origin.y || pt.y>=t.origin.y+t.signature.height) {
        notice(L"Right-click inside an ordinary app window. Desktop, system, elevated and always-on-top windows are excluded.");
        return;
    }
    auto q=inspect(root,t.pid,pt);
    Box area{};
    wstring details=baseName(t.signature.path);
    if(q && !q->role.empty()) {
        details+=L"\n"+q->role;
        if(!q->id.empty()) details+=L" · "+q->id;
        auto provider=providerHint(q->id);
        if(!provider.empty()) details+=L"\nPossible provider · "+provider+L" (element ID)";
        area=q->target;
        area.x-=t.origin.x; area.y-=t.origin.y;
        if(fits(area,t.signature.width,t.signature.height)) details+=L"\n"+dimensions(area);
    } else details+=L"\nNo accessible control identified.";
    if(temporary) details+=L"\n\nOnly this window until Zap quits. No host changes.";
    else if(coverPolicy(t.signature.path)&skipLearning) details+=L"\n\nHost learning skipped for this app.";
    else if(q && !q->host.empty() && unchanged(t)) {
        details+=L"\nAd host · "+q->host;
        details+=L"\n\n"+learnSelection(q->host);
    } else details+=L"\n\nAd source unverified. Covers hide a fixed area.";
    std::vector<ui::Choice> buttons;
    if(sensible(area,t.signature.width,t.signature.height))
        buttons.push_back({102,L"Cover element",true});
    buttons.push_back({103,L"Draw cover",buttons.empty()});
    if(!temporary) buttons.push_back({105,L"Cover same-size windows…"});
    if(q && q->dismissible) buttons.push_back({101,L"Dismiss ad once"});
    if(!temporary) {
        buttons.push_back({104,L"Review hosts…"});
        buttons.push_back({106,L"App settings…"});
    }
    int action=choose(temporary?L"Temporary Zap":L"Inspect element",details,buttons);
    if(q) {
        q->invoke=action==101 && unchanged(t);
        SetEvent(q->command);
        if(action==101) {
            if(WaitForSingleObject(q->done,1500)!=WAIT_OBJECT_0 || !q->dismissed)
                notice(L"Dismissal could not be confirmed. No permanent change was saved.");
            return;
        }
    }
    if(action==102 || action==103) previewCover(t,action==102?area:Box{},temporary);
    if(action==105) previewCover(t,sensible(area,t.signature.width,t.signature.height)?area:Box{},false,true);
    if(action==104) manageHosts(q?q->host:L"");
    if(action==106) appSettings(t.signature.path);
}

void undo(size_t index) {
    if(index>=rules.size()) return;
    auto r=rules[index];
    auto action=choose(L"Window cover",baseName(r.value.path)+L"\n"+dimensions(r.value.region)+
        (r.temporary()?L" · Temporary":r.value.follow==matchingWindows?L" · Same-size windows":L""),
        {{101,L"Remove cover"},{102,L"App settings…"}});
    if(action==102) {appSettings(r.value.path);return;}
    if(action!=101) return;
    if(r.temporary()) {rules.erase(rules.begin()+index);return;}
    if(RegDeleteKeyValueW(HKEY_CURRENT_USER,key,r.uid.c_str())!=ERROR_SUCCESS) notice(L"Could not remove this cover.");
    reloadRules();
}

void togglePause() {
    paused=!paused;
    DWORD state=paused?1:0;
    RegSetKeyValueW(HKEY_CURRENT_USER,L"Software\\Zap",L"Paused",REG_DWORD,&state,sizeof state);
}

bool manageCovers() {
    constexpr size_t page=4;
    size_t start=0;
    while(!rules.empty()) {
        start=std::min(start,(rules.size()-1)/page*page);
        size_t end=std::min(start+page,rules.size());
        std::vector<ui::Choice> rows;
        for(size_t i=start;i<end;++i) {
            auto &r=rules[i].value;
            rows.push_back({100+int(i),baseName(r.path)+L" · "+dimensions(r.region),false,
                rules[i].temporary()?L"Temporary":r.follow==matchingWindows?L"Similar":L"Manage"});
        }
        if(start) rows.push_back({170,L"Previous"});
        if(end<rules.size()) rows.push_back({171,L"Next"});
        rows.push_back({172,paused?L"Resume covers":L"Pause covers"});
        int which=choose(L"Window covers",paused?L"Covers are paused.":L"Covers hide an area in the active window.",rows);
        if(which==170 && start) start-=page;
        else if(which==171) start+=page;
        else if(which==172) togglePause();
        else if(which>=100 && which<100+int(rules.size())) undo(which-100);
        else return false;
    }
    return choose(L"Window covers",L"No saved covers.",{{101,L"Arm Zap",true}})==101;
}

constexpr auto paidLabel=L"Skip YouTube sponsors";
constexpr auto promoLabel=L"Skip creator promotions";

void toggleYouTubeSkips(YouTubeSkips skips,int id) {
    if(!skips.enabled()) {
        const auto title=id==ui::paidSwitch?L"Skip paid YouTube sponsors?":L"Skip creators’ own promotions?";
        if(choose(title,L"Connected Zap extensions use SponsorBlock timestamps on YouTube. "
                  L"SponsorBlock receives your IP address and the first four characters of a video ID hash. "
                  L"Approve any requested permissions in the browser extension.",
                  {{100,L"Enable skipping",true}})!=100) return;
    }
    if(id==ui::paidSwitch) skips.paid=!skips.paid;
    else if(id==ui::promoSwitch) skips.promotions=!skips.promotions;
    else return;
    if(!sharing::saveYouTubeSkips(skips))
        notice(L"Couldn’t save YouTube settings. Check access to Zap’s local data folder.");
}

void openZap() {
    for(;;) {
        wstring count,status=L"Check";
        {
            File file;
            std::string content;
            if(readHosts(file,content)) {
                auto learned=learnedSection(content);
                count=to_wstring(learned.domains.size()+manualCount(content));
                auto active=activeState(content);
                if(active!=Automatic::damaged) status=active==Automatic::on?L"On":L"Off";
            }
        }
        auto skips=sharing::youtubeSkips();
        auto choice=choose(L"Zap",L"Right-click an item to inspect it.",
                           {{ui::armButton,L"Arm Zap",true},
                            {ui::autoButton,L"Automatic protection",false,status},
                            {ui::paidSwitch,paidLabel,false,{},skips.paid},
                            {ui::promoSwitch,promoLabel,false,{},skips.promotions},
                            {ui::coversButton,L"Window covers",false,to_wstring(rules.size())},
                            {ui::hostsButton,L"Blocked hosts",false,count}});
        if(choice==ui::armButton || (choice==ui::coversButton && manageCovers())) {arm();return;}
        if(choice==ui::autoButton) manageAutomatic();
        else if(ui::skipSwitch(choice)) toggleYouTubeSkips(skips,choice);
        else if(choice==ui::hostsButton) manageHosts();
        else if(choice!=ui::coversButton) return;
    }
}

void tray(DWORD command) {
    NOTIFYICONDATAW iconData{};
    iconData.cbSize=sizeof iconData;
    iconData.hWnd=controller;
    iconData.uID=1;
    iconData.uFlags=NIF_MESSAGE|NIF_ICON|NIF_TIP;
    iconData.hIcon=icon;
    iconData.uCallbackMessage=trayCallback;
    wcscpy(iconData.szTip,L"Zap · Click to arm, then right-click the item. Right-click the tray icon for options.");
    if(!Shell_NotifyIconW(command,&iconData) && command==NIM_ADD)
        notice(L"Could not create the Zap tray icon. Restart Zap to try again.");
}

void protectionReport() {
    std::string current;
    wstring text=L"Live DNS · ";
    text+=startup::ready()?L"Running":startup::active()?L"Connecting":!startup::enabled()?L"Off":
          startup::approved()?L"Offline":L"Needs approval";
    if(readWindowsRules(current)) {
        auto count=[](const Automatic &section)->wstring {
            return section.state==Automatic::damaged?L"Needs review":to_wstring(section.domains.size());
        };
        text+=L"\nAutomatic host rules · "+count(activeSection(current));
        text+=L"\nLearned host rules · "+count(learnedSection(current));
        text+=L"\nManual host rules · "+to_wstring(manualCount(current));
    } else text+=L"\nWindows host rules · Unavailable";
    Exceptions list;
    text+=L"\nActive exceptions · "+(sharing::load(list)?to_wstring(list.size()):L"Unavailable");
    auto temporary=std::count_if(rules.begin(),rules.end(),[](const auto &r){return r.temporary();});
    text+=L"\nWindow covers · "+to_wstring(rules.size()-temporary)+L" saved, "+to_wstring(temporary)+L" temporary";
    choose(L"Protection report",text,{{101,L"Done",true}});
}

// Keep local cover backups separate from the shared DNS data. Executable
// paths, class names and layout information never go to the sync worker.
void backupCovers(bool restore) {
    constexpr wchar_t name[]=L"CoverBackupV1";
    std::vector<Cover> saved;
    if(!restore) {
        for(const auto &rule:rules) if(!rule.temporary()) saved.push_back(rule.value);
        if(saved.empty()) {notice(L"No saved covers. Temporary covers stay in memory.");return;}
        if(choose(L"Back up saved covers?",L"Replace the local backup on this PC with "+to_wstring(saved.size())+
                  L" saved covers. Temporary covers and host rules are excluded.",{{101,L"Back up",true}})!=101) return;
        if(RegSetKeyValueW(HKEY_CURRENT_USER,updates::preferences,name,REG_BINARY,saved.data(),
                           DWORD(saved.size()*sizeof(Cover)))!=ERROR_SUCCESS) notice(L"Cover backup failed.");
        return;
    }
    saved.resize(maxRules);
    DWORD bytes=DWORD(saved.size()*sizeof(Cover));
    auto status=RegGetValueW(HKEY_CURRENT_USER,updates::preferences,name,RRF_RT_REG_BINARY,nullptr,saved.data(),&bytes);
    if(status!=ERROR_SUCCESS || !bytes || bytes%sizeof(Cover)) {notice(L"No valid cover backup found on this PC.");return;}
    saved.resize(bytes/sizeof(Cover));
    std::vector<Cover> missing;
    for(const auto &value:saved) {
        if(!validRule(value)) {notice(L"Invalid cover backup. No covers restored.");return;}
        auto matches=[&](const Cover &other) {
            return sameWindow(value,other) && overlaps(value.region,other.region);
        };
        if(std::none_of(rules.begin(),rules.end(),[&](const auto &r){return !r.temporary() && matches(r.value);}) &&
           std::none_of(missing.begin(),missing.end(),matches)) missing.push_back(value);
    }
    if(missing.empty()) {notice(L"No missing covers in this backup.");return;}
    if(missing.size()+rules.size()>maxRules) {notice(L"Remove some covers before restoring this backup.");return;}
    if(choose(L"Restore missing covers?",L"Keep existing covers and restore "+to_wstring(missing.size())+
              L" missing covers from this PC’s backup.",{{101,L"Restore",true}})!=101) return;
    for(const auto &cover:missing) if(!save(cover)) {notice(L"Some covers could not be restored.");break;}
    reloadRules();
}

void menu() {
    auto skips=sharing::youtubeSkips();
    HMENU popup=CreatePopupMenu();
    AppendMenuW(popup,MF_STRING,1,L"Arm Zap\tRight-click an item");
    AppendMenuW(popup,MF_STRING,16,L"Temporary Zap");
    SetMenuDefaultItem(popup,1,FALSE);
    AppendMenuW(popup,MF_STRING,6,L"Open Zap");
    AppendMenuW(popup,MF_STRING,7,L"Automatic protection…");
    AppendMenuW(popup,MF_STRING,17,L"Protection report…");
    AppendMenuW(popup,MF_STRING,9,L"Startup…");
    updates::appendMenu(popup);
    AppendMenuW(popup,MF_SEPARATOR,0,nullptr);
    AppendMenuW(popup,MF_STRING|(skips.paid?MF_CHECKED:0),11,paidLabel);
    AppendMenuW(popup,MF_STRING|(skips.promotions?MF_CHECKED:0),12,promoLabel);
    AppendMenuW(popup,MF_SEPARATOR,0,nullptr);
    AppendMenuW(popup,MF_STRING|(rules.empty()?MF_GRAYED:0),2,paused?L"Resume covers":L"Pause covers");
    auto saved=CreatePopupMenu();
    for(size_t k=0;k<rules.size();k++) {
        auto &r=rules[k].value;
        wstring label=baseName(r.path)+L" · "+dimensions(r.region);
        if(rules[k].temporary()) label+=L" · Temporary";
        else if(r.follow==matchingWindows) label+=L" · Same-size windows";
        for(auto &c:label) if(c==L'&') c=L'_';
        AppendMenuW(saved,MF_STRING,100+k,label.c_str());
    }
    AppendMenuW(popup,MF_POPUP|(rules.empty()?MF_GRAYED:0),reinterpret_cast<UINT_PTR>(saved),L"Window covers");
    auto backup=CreatePopupMenu();
    AppendMenuW(backup,MF_STRING,18,L"Back up saved covers…");
    AppendMenuW(backup,MF_STRING,19,L"Restore missing covers…");
    AppendMenuW(popup,MF_POPUP,reinterpret_cast<UINT_PTR>(backup),L"Cover backup");
    AppendMenuW(popup,MF_STRING,3,L"Blocked hosts…");
    AppendMenuW(popup,MF_STRING,8,L"Learned hosts…");
    AppendMenuW(popup,MF_STRING,10,L"Exceptions…");
    AppendMenuW(popup,MF_SEPARATOR,0,nullptr);
    AppendMenuW(popup,MF_STRING,4,L"Open test window");
    AppendMenuW(popup,MF_STRING,5,L"Quit Zap");
    POINT pt{}; GetCursorPos(&pt);
    SetForegroundWindow(controller);
    UINT action=TrackPopupMenu(popup,TPM_RETURNCMD|TPM_NONOTIFY|TPM_RIGHTBUTTON|TPM_BOTTOMALIGN,pt.x,pt.y,0,controller,nullptr);
    PostMessageW(controller,WM_NULL,0,0);
    DestroyMenu(popup);
    if(action==1) arm();
    if(action==16) arm(true);
    if(action==17) protectionReport();
    if(action==18 || action==19) backupCovers(action==19);
    if(action==2) togglePause();
    if(action==6) openZap();
    if(action==7) manageAutomatic();
    if(action==8) manageLearned();
    if(action==10) manageExceptions();
    if(action==11) toggleYouTubeSkips(skips,ui::paidSwitch);
    if(action==12) toggleYouTubeSkips(skips,ui::promoSwitch);
    if(action==9) startup::settings(executable);
    if(action==13) updates::begin(executable,updates::Task::check);
    if(action==14) updates::toggle(executable);
    if(action==15) updates::details(executable);
    if(action==3) manageHosts();
    if(action==4) ShellExecuteW(nullptr,L"open",executable.c_str(),L"--fixture",nullptr,SW_SHOWNORMAL);
    if(action==5) DestroyWindow(controller);
    if(action>=100) undo(action-100);
}

LRESULT CALLBACK controllerProc(HWND h,UINT msg,WPARAM w,LPARAM l) {
    if(msg==WM_TIMER && w==updates::syncTimer) { updates::syncIfConfigured(executable);return 0; }
    if(msg==WM_TIMER && w==updates::scheduleTimer) { updates::schedule(executable);return 0; }
    if(msg==WM_TIMER && w==updates::pollTimer) {
        if(!busy) {
            busy=true;
            updates::poll(executable);
            busy=false;
        }
        return 0;
    }
    if(msg==WM_TIMER && w==startup::repairTimer) { startup::repair(executable);return 0; }
    if(msg==WM_TIMER && w==startup::approvalTimer) { startup::pollApproval(executable);return 0; }
    if(msg==WM_COPYDATA) return consumeLearning(l);
    if(msg==taskbarRestored && taskbarRestored) {tray(NIM_ADD);return 0;}
    if(msg==refreshMessage) {refresh();return 0;}
    if(msg==trayCallback && !busy && !updates::readyEvent && (l==WM_LBUTTONUP || l==WM_RBUTTONUP || l==WM_CONTEXTMENU)) {
        busy=true; hideAll();
        if(l==WM_LBUTTONUP) arm(); else menu();
        busy=false;
        if(IsWindow(h)) queueRefresh();
        return 0;
    }
    if(msg==WM_DESTROY) {
        updates::closeChild();
        updates::closeSync();
        startup::releaseProcess();
        if(startup::bridgeProcess) CloseHandle(startup::bridgeProcess);
        paused=true; refresh();
        tray(NIM_DELETE);
        PostQuitMessage(0);return 0;
    }
    return DefWindowProcW(h,msg,w,l);
}

LRESULT CALLBACK maskProc(HWND h,UINT msg,WPARAM w,LPARAM l) {
    if(msg==WM_ERASEBKGND) {
        auto tint=GetWindowLongPtrW(h,GWLP_USERDATA);
        HDC dc=reinterpret_cast<HDC>(w);
        RECT rect{}; GetClientRect(h,&rect);
        SetDCBrushColor(dc,ui::swatches[tint>=0 && tint<=2?tint:0]);
        FillRect(dc,&rect,reinterpret_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
        return 1;
    }
    if(msg==WM_MOUSEACTIVATE) return MA_NOACTIVATEANDEAT;
    if(msg==WM_NCHITTEST) return HTCLIENT;
    return DefWindowProcW(h,msg,w,l);
}

LRESULT CALLBACK fixtureProc(HWND h,UINT msg,WPARAM w,LPARAM l) {
    // The fixture is a separate process with a single ordinary, resizable
    // app window. Its labels and Dismiss ad action remain native controls.
    static ui::Fonts font;
    if(msg==WM_CREATE) {
        BOOL dark=TRUE;
        DwmSetWindowAttribute(h,DWMWA_USE_IMMERSIVE_DARK_MODE,&dark,sizeof dark);
        font.set(ui::displayDpi(MonitorFromWindow(h,MONITOR_DEFAULTTONEAREST)));
        if(!ui::child(h,101,L"App content above the banner",SS_LEFT,false) ||
           !ui::child(h,102,L"Sponsored placement",SS_LEFT,false) ||
           !ui::child(h,103,L"Dismiss ad",BS_PUSHBUTTON|WS_TABSTOP) ||
           !ui::child(h,104,L"App content below the banner",SS_LEFT,false)) return -1;
        return 0;
    }
    if(msg==WM_DPICHANGED) {
        ui::Fonts previous;
        font.swap(previous);
        font.set(HIWORD(w));
        RECT bounds=*reinterpret_cast<RECT*>(l);
        SetWindowPos(h,nullptr,bounds.left,bounds.top,bounds.right-bounds.left,bounds.bottom-bounds.top,
                     SWP_NOACTIVATE|SWP_NOZORDER);
        SendMessageW(h,WM_SIZE,0,0);
        return 0;
    }
    if(msg==WM_SIZE && w!=SIZE_MINIMIZED) {
        RECT rect{};
        GetClientRect(h,&rect);
        int pad=font.px(24),width=std::max(1,int(rect.right)-2*pad);
        ui::place(h,101,font.body,pad,pad,width,font.px(24));
        ui::place(h,102,font.title,pad,font.px(74),width,font.px(32));
        ui::place(h,103,font.button,pad,font.px(116),font.px(124),font.px(36));
        ui::place(h,104,font.body,pad,font.px(188),width,font.px(24));
        RedrawWindow(h,nullptr,nullptr,RDW_INVALIDATE|RDW_ALLCHILDREN|RDW_ERASE);
        return 0;
    }
    if(msg==WM_GETMINMAXINFO) {
        auto info=reinterpret_cast<MINMAXINFO*>(l);
        info->ptMinTrackSize={font.px(310),font.px(282)};
        return 0;
    }
    if(msg==WM_CTLCOLORSTATIC) {
        SetTextColor(reinterpret_cast<HDC>(w),GetDlgCtrlID(reinterpret_cast<HWND>(l))==102?ui::text:ui::muted);
        SetBkColor(reinterpret_cast<HDC>(w),ui::background);
        return reinterpret_cast<LRESULT>(ui::darkBrush());
    }
    if(msg==WM_NOTIFY && ui::paintButton(l,font)) return CDRF_SKIPDEFAULT;
    if(msg==WM_COMMAND && LOWORD(w)==103 && HIWORD(w)==BN_CLICKED) {
        ShowWindow(GetDlgItem(h,102),SW_HIDE);
        ShowWindow(GetDlgItem(h,103),SW_HIDE);return 0;
    }
    if(msg==WM_DESTROY){PostQuitMessage(0);return 0;}
    return DefWindowProcW(h,msg,w,l);
}

bool windowClass(LPCWSTR name,WNDPROC proc,HBRUSH brush) {
    WNDCLASSW wc{};
    wc.lpfnWndProc=proc; wc.hInstance=instance;
    wc.hIcon=icon; wc.hCursor=LoadCursorW(nullptr,IDC_ARROW);
    wc.lpszClassName=name; wc.hbrBackground=brush;
    return RegisterClassW(&wc)!=0;
}
}

int APIENTRY wWinMain(HINSTANCE module,HINSTANCE,LPWSTR,int) {
    using namespace zap;
    instance=module;
    INITCOMMONCONTROLSEX cc{sizeof cc,ICC_STANDARD_CLASSES};
    InitCommonControlsEx(&cc);
    int argc=0;
    auto argv=CommandLineToArgvW(GetCommandLineW(),&argc);
    bool fixture=argc==2 && !wcscmp(argv[1],L"--fixture");
    bool login=argc==2 && !wcscmp(argv[1],L"--login");
    bool updated=argc==2 && !wcscmp(argv[1],L"--updated");
    bool updateFailed=argc==2 && !wcscmp(argv[1],L"--update-failed");
    if(argc!=1 && !fixture && !login && !updated && !updateFailed) return helperArgument(argc,argv);
    LocalFree(argv);
    if(elevated()){notice(L"Launch Zap without administrator rights.");return 1;}
    wchar_t path[32768]{};
    auto n=GetModuleFileNameW(nullptr,path,32768);
    if(!n || n>=32768) return 1;
    executable=path;
    icon=LoadIconW(module,MAKEINTRESOURCEW(1));
    if(fixture) {
        windowClass(L"ZapFixture",fixtureProc,ui::darkBrush());
        int dpi=ui::displayDpi(MonitorFromPoint({0,0},MONITOR_DEFAULTTOPRIMARY));
        auto demo=CreateWindowW(L"ZapFixture",L"Zap · Offline test",WS_OVERLAPPEDWINDOW|WS_VISIBLE|WS_CLIPCHILDREN,
                                 CW_USEDEFAULT,CW_USEDEFAULT,MulDiv(410,dpi,96),MulDiv(306,dpi,96),nullptr,nullptr,module,nullptr);
        if(!demo) return 1;
        SetFocus(GetDlgItem(demo,103));
    } else {
        HANDLE single=CreateMutexW(nullptr,FALSE,L"Local\\ZapDesktop_92382373");
        if(!single || GetLastError()==ERROR_ALREADY_EXISTS) return 0;
        if(!windowClass(L"ZapController",controllerProc,nullptr) ||
           !windowClass(L"ZapMask",maskProc,CreateSolidBrush(RGB(34,34,34))) ||
           !windowClass(L"ZapSelection",pickerProc,GetSysColorBrush(COLOR_WINDOWTEXT))) return 1;
        taskbarRestored=RegisterWindowMessageW(L"TaskbarCreated");
        controller=CreateWindowW(L"ZapController",L"Zap",WS_POPUP,0,0,0,0,nullptr,nullptr,module,nullptr);
        if(!controller) return 1;
        tray(NIM_ADD);
        DWORD state=0,size=sizeof state;
        if(RegGetValueW(HKEY_CURRENT_USER,L"Software\\Zap",L"Paused",RRF_RT_REG_DWORD,nullptr,&state,&size)==ERROR_SUCCESS)
            paused=state!=0;
        readRules(rules); refresh();
        sharing::refresh();
        startup::onLaunch(executable);
        updates::schedule(executable);
        updates::syncIfConfigured(executable);
        SetTimer(controller,updates::syncTimer,15*60*1000,nullptr);
        if(updateFailed) updates::alert(L"The update failed. Open Updates in the tray menu to try again.");
        if(updated && startup::enabled() && !startup::approved()) {
            busy=true;
            if(choose(L"Live DNS",L"Windows needs approval for the updated Live DNS helper.",
                      {{101,L"Reauthorize Live DNS…",true}})==101 &&
               !startup::launch(executable,startup::Mode::enable))
                notice(L"Open Startup in the tray menu to reauthorize Live DNS.");
            busy=false;
            queueRefresh();
        }
    }
    MSG m{};
    while(GetMessageW(&m,nullptr,0,0)>0){TranslateMessage(&m);DispatchMessageW(&m);}
    return 0;
}
