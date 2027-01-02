#pragma once
#include "policy.hpp"
#include <dwmapi.h>
#include <vector>

namespace zap {
using std::wstring;
constexpr wchar_t key[]=L"Software\\Zap\\Covers";
constexpr UINT refreshMessage=WM_APP+1;
constexpr size_t maxRules=64;
struct Cover {
    DWORD version=1;
    wchar_t path[1024]{};
    wchar_t cls[256]{};
    FILETIME modified{};
    UINT dpi{};
    int width{},height{};
    Box region{};
    DWORD tint{},follow{};
};
struct Rule {
    Cover value{};
    wstring uid;
    HWND bound{};
    DWORD pid{};
    bool temporary() const { return uid.empty(); }
};
constexpr DWORD matchingWindows=2;
constexpr DWORD hideCovers=1,skipLearning=2;
constexpr wchar_t policyKey[]=L"Software\\Zap\\CoverPolicy";
inline DWORD coverPolicy(const wchar_t *path) {
    DWORD flags=0,size=sizeof flags;
    auto status=RegGetValueW(HKEY_CURRENT_USER,policyKey,path,RRF_RT_REG_DWORD,nullptr,&flags,&size);
    if(status==ERROR_FILE_NOT_FOUND || status==ERROR_PATH_NOT_FOUND) return 0;
    return status==ERROR_SUCCESS ? flags : hideCovers|skipLearning;
}
struct Target {
    HWND hwnd{};
    DWORD pid{};
    POINT origin{};
    Cover signature{};
};

inline wstring baseName(const wchar_t *full) {
    const wchar_t *p=wcsrchr(full,L'\\');
    return p ? p+1 : full;
}
inline bool sameApp(const Cover &a,const Cover &b) {
    return !_wcsicmp(a.path,b.path) && wcscmp(a.cls,b.cls)==0 &&
           CompareFileTime(&a.modified,&b.modified)==0;
}
inline bool sameWindow(const Cover &a,const Cover &b) {
    return sameApp(a,b) && a.dpi==b.dpi && a.width==b.width && a.height==b.height;
}
inline Box placed(const Cover &a,const Cover &window) {
    if(!sameApp(a,window) || a.dpi!=window.dpi) return {};
    if(a.follow!=1 && !sameWindow(a,window)) return {};
    return safeAnchor(a.region,a.width,a.height,window.width,window.height);
}
inline bool validRule(const Cover &a) {
    return a.version==1 && !a.path[1023] && !a.cls[255] && a.path[0] && a.cls[0] && a.dpi &&
           a.tint<=2 && a.follow<=matchingWindows && validCover(a.region,a.width,a.height);
}
inline bool eligible(HWND h) {
    if(!IsWindow(h) || !IsWindowVisible(h) || IsIconic(h) || h==GetDesktopWindow() ||
       h==GetShellWindow() || (GetWindowLongPtrW(h,GWL_EXSTYLE)&(WS_EX_TOOLWINDOW|WS_EX_TOPMOST))) return false;
    DWORD state=0;
    return FAILED(DwmGetWindowAttribute(h,DWMWA_CLOAKED,&state,sizeof state)) || !state;
}

inline bool identify(HWND h,Target &t) {
    if(!eligible(h) || !GetWindowThreadProcessId(h,&t.pid) || t.pid==GetCurrentProcessId()) return false;
    auto &s=t.signature;
    t.hwnd=h;
    if(!GetClassNameW(h,s.cls,256) || !wcscmp(s.cls,L"Shell_TrayWnd") ||
       !wcscmp(s.cls,L"Progman") || !wcscmp(s.cls,L"WorkerW") || !wcscmp(s.cls,L"#32770")) return false;
    auto p=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,t.pid);
    if(!p) return false;
    DWORD n=1024;
    HANDLE token=nullptr;
    TOKEN_ELEVATION state{};
    DWORD size=0;
    bool ok=QueryFullProcessImageNameW(p,0,s.path,&n) &&
        OpenProcessToken(p,TOKEN_QUERY,&token) &&
        GetTokenInformation(token,TokenElevation,&state,sizeof state,&size) && !state.TokenIsElevated;
    if(token) CloseHandle(token);
    CloseHandle(p);
    if(!ok) return false;
    WIN32_FILE_ATTRIBUTE_DATA attrs{};
    if(!GetFileAttributesExW(s.path,GetFileExInfoStandard,&attrs)) return false;
    s.modified=attrs.ftLastWriteTime;
    RECT rect{};
    t.origin={0,0};
    if(!GetClientRect(h,&rect) || !ClientToScreen(h,&t.origin)) return false;
    s.width=rect.right;
    s.height=rect.bottom;
    // Early Windows 10 builds predate GetDpiForWindow.
    using DpiFn=UINT(WINAPI*)(HWND);
    static const auto getDpi=reinterpret_cast<DpiFn>(GetProcAddress(GetModuleHandleW(L"user32.dll"),"GetDpiForWindow"));
    s.dpi=getDpi?getDpi(h):96;
    return s.width>=8 && s.height>=8 && s.dpi && s.width<100000 && s.height<100000;
}

inline bool unambiguous(const Target &target) {
    struct Count {const Target &t; int count;};
    Count c{target,0};
    EnumWindows([](HWND h,LPARAM arg)->BOOL {
        auto &check=*reinterpret_cast<Count*>(arg);
        wchar_t cls[256]{};
        if(!GetClassNameW(h,cls,256) || wcscmp(cls,check.t.signature.cls)) return TRUE;
        Target other{};
        if(identify(h,other) && sameApp(other.signature,check.t.signature)) ++check.count;
        return check.count<2;
    },reinterpret_cast<LPARAM>(&c));
    return c.count==1;
}

inline bool unchanged(const Target &original) {
    Target now{};
    return identify(original.hwnd,now) && original.pid==now.pid &&
           sameWindow(original.signature,now.signature) &&
           now.origin.x==original.origin.x && now.origin.y==original.origin.y;
}

inline bool readRules(std::vector<Rule> &rules) {
    rules.clear();
    HKEY k;
    auto result=RegOpenKeyExW(HKEY_CURRENT_USER,key,0,KEY_READ,&k);
    if(result!=ERROR_SUCCESS) return result==ERROR_FILE_NOT_FOUND;
    for(DWORD i=0;i<maxRules;i++) {
        wchar_t uid[64]{};
        Cover a;
        DWORD type=0,n=64,bytes=sizeof a;
        auto status=RegEnumValueW(k,i,uid,&n,nullptr,&type,reinterpret_cast<BYTE*>(&a),&bytes);
        if(status==ERROR_NO_MORE_ITEMS) break;
        if(status!=ERROR_SUCCESS || type!=REG_BINARY || bytes!=sizeof a || !n || !validRule(a)) continue;
        rules.push_back({a,uid});
    }
    RegCloseKey(k);
    return true;
}

inline bool save(const Cover &v) {
    GUID id{};
    wchar_t uid[64]{};
    if(FAILED(CoCreateGuid(&id)) || !StringFromGUID2(id,uid,64) || !validRule(v)) return false;
    HKEY k;
    if(RegCreateKeyExW(HKEY_CURRENT_USER,key,0,nullptr,0,KEY_SET_VALUE,nullptr,&k,nullptr)!=ERROR_SUCCESS)
        return false;
    auto n=RegSetValueExW(k,uid,0,REG_BINARY,reinterpret_cast<const BYTE*>(&v),sizeof v);
    RegCloseKey(k);
    return n==ERROR_SUCCESS;
}

// Look up the windows above the target once per refresh, regardless of the
// number of covers. No other window's contents are queried or retained.
template<class Visit>
inline void windowsAbove(HWND target,Visit visit) {
    for(HWND h=GetWindow(target,GW_HWNDPREV);h;h=GetWindow(h,GW_HWNDPREV)) {
        if(!IsWindowVisible(h) || IsIconic(h)) continue;
        DWORD pid=0,cloaked=0;
        GetWindowThreadProcessId(h,&pid);
        if(pid==GetCurrentProcessId()) continue;
        if(SUCCEEDED(DwmGetWindowAttribute(h,DWMWA_CLOAKED,&cloaked,sizeof cloaked)) && cloaked) continue;
        RECT r{};
        if(GetWindowRect(h,&r) && !visit(Box{r.left,r.top,r.right-r.left,r.bottom-r.top})) break;
    }
}
inline bool coveredByOther(HWND target,Box area) {
    bool covered=false;
    windowsAbove(target,[&](Box frame) {
        covered=overlaps(area,frame);
        return !covered;
    });
    return covered;
}

inline std::vector<Rule> rules;
inline void reloadRules() {
    std::vector<Rule> fresh;
    if(!readRules(fresh)) return;
    for(const auto &r:rules) if(r.temporary() && fresh.size()<maxRules) fresh.push_back(r);
    rules.swap(fresh);
}
inline std::vector<HWND> masks;
inline HWND controller=nullptr;
inline bool busy=false, paused=false, pending=false, moving=false;
inline HWINEVENTHOOK foregroundHook=nullptr;
inline std::vector<HWINEVENTHOOK> targetHooks;
inline DWORD trackedPid=0;
inline HWND trackedWindow=nullptr;

inline void hideAll() {
    for(auto h:masks) if(IsWindowVisible(h)) ShowWindow(h,SW_HIDE);
}
inline void queueRefresh() {
    if(!pending) pending=PostMessageW(controller,refreshMessage,0,0);
}

inline void CALLBACK onWindow(HWINEVENTHOOK,DWORD event,HWND h,LONG obj,LONG child,DWORD,DWORD) {
    if(event!=EVENT_SYSTEM_FOREGROUND && (obj!=OBJID_WINDOW || child!=CHILDID_SELF)) return;
    if(event==EVENT_SYSTEM_FOREGROUND) {
        if(h!=trackedWindow) {hideAll();moving=false;}
    } else if(h==trackedWindow) {
        if(event==EVENT_SYSTEM_MOVESIZESTART) {hideAll();moving=true;}
        if(event==EVENT_SYSTEM_MOVESIZEEND) moving=false;
        if(event==EVENT_OBJECT_HIDE || event==EVENT_OBJECT_DESTROY ||
           event==EVENT_SYSTEM_MINIMIZESTART) {hideAll();moving=false;}
    } else if(!h || (GetWindowLongPtrW(h,GWL_STYLE)&WS_CHILD)) {
        // A control scrolling or animating within the app cannot change
        // top-level ambiguity or occlusion. Sibling windows still matter.
        return;
    }
    // The controller refreshes after a menu closes. During a drag the masks
    // stay hidden until the end event, so geometry ticks need no messages.
    if(!busy && !moving) queueRefresh();
}

inline void track(const Target *t) {
    if(t && t->pid==trackedPid && t->hwnd==trackedWindow) return;
    for(auto x : targetHooks) if(x) UnhookWinEvent(x);
    targetHooks.clear();
    trackedPid=t ? t->pid : 0;
    trackedWindow=t ? t->hwnd : nullptr;
    moving=false;
    if(t) {
        for(auto event : {EVENT_OBJECT_LOCATIONCHANGE,EVENT_OBJECT_HIDE,EVENT_OBJECT_SHOW,
                          EVENT_OBJECT_DESTROY,EVENT_SYSTEM_MINIMIZESTART,EVENT_SYSTEM_MINIMIZEEND,
                          EVENT_SYSTEM_MOVESIZESTART,EVENT_SYSTEM_MOVESIZEEND})
            targetHooks.push_back(SetWinEventHook(event,event,nullptr,onWindow,t->pid,0,WINEVENT_OUTOFCONTEXT));
    }
}

inline HWND maskWindow() {
    return CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,L"ZapMask",L"",WS_POPUP,
                             0,0,0,0,nullptr,nullptr,GetModuleHandleW(nullptr),nullptr);
}

inline void tintMask(HWND h,DWORD tint) {
    if(GetWindowLongPtrW(h,GWLP_USERDATA)==LONG_PTR(tint)) return;
    SetWindowLongPtrW(h,GWLP_USERDATA,tint);
    InvalidateRect(h,nullptr,TRUE);
}

inline void refresh() {
    pending=false;
    if(!busy) rules.erase(std::remove_if(rules.begin(),rules.end(),[](const auto &r) {
        DWORD pid=0;
        return r.temporary() && (!GetWindowThreadProcessId(r.bound,&pid) || pid!=r.pid);
    }),rules.end());
    if(paused || rules.empty()){
        hideAll(); track(nullptr);
        if(foregroundHook){ UnhookWinEvent(foregroundHook);foregroundHook=nullptr;}
        return;
    }
    if(!foregroundHook) foregroundHook=SetWinEventHook(EVENT_SYSTEM_FOREGROUND,EVENT_SYSTEM_FOREGROUND,
                                                     nullptr,onWindow,0,0,WINEVENT_OUTOFCONTEXT);
    if(!foregroundHook || busy || moving) {hideAll();return;}
    HWND active=GetForegroundWindow();
    wchar_t activeClass[256]{};
    if(!GetClassNameW(active,activeClass,256) || std::none_of(rules.begin(),rules.end(),[&](const auto &r){
        return wcscmp(activeClass,r.value.cls)==0;
    })) {hideAll();track(nullptr);return;}
    Target t{};
    if(!identify(active,t) || (coverPolicy(t.signature.path)&hideCovers)){hideAll();track(nullptr);return;}
    struct Region { Box box; DWORD tint; };
    std::array<Region,maxRules> visible{};
    size_t count=0;
    bool checked=false,unique=false;
    for(const auto &r:rules) {
        if(!sameApp(r.value,t.signature)) continue;
        if(r.temporary() && (r.bound!=t.hwnd || r.pid!=t.pid)) continue;
        track(&t);
        auto b=placed(r.value,t.signature);
        if(!b.w) continue;
        if(!r.temporary() && r.value.follow!=matchingWindows) {
            if(!checked) {unique=unambiguous(t);checked=true;}
            if(!unique) continue;
        }
        b.x+=t.origin.x; b.y+=t.origin.y;
        if(count<maxRules) visible[count++]={b,r.value.tint};
    }
    if(active!=trackedWindow) track(nullptr);
    if(count) windowsAbove(active,[&](Box frame) {
        auto end=std::remove_if(visible.begin(),visible.begin()+count,
                                [&](const Region &r){return overlaps(r.box,frame);});
        count=size_t(end-visible.begin());
        return count!=0;
    });
    if(!count || std::find(targetHooks.begin(),targetHooks.end(),nullptr)!=targetHooks.end() ||
        active!=GetForegroundWindow()) {hideAll();return;}
    // Insert the masks in stable order above the app. Respect higher-priority
    // system windows, and skip movement and painting for unchanged covers.
    HWND above=GetWindow(active,GW_HWNDPREV);
    while(above && std::find(masks.begin(),masks.end(),above)!=masks.end())
        above=GetWindow(above,GW_HWNDPREV);
    for(size_t i=0;i<count;++i) {
        if(masks.size()<=i) {
            auto m=maskWindow();
            if(!m) break;
            masks.push_back(m);
        }
        auto b=visible[i].box;
        tintMask(masks[i],visible[i].tint);
        RECT rect{};
        if(!IsWindowVisible(masks[i]) || GetWindow(masks[i],GW_HWNDPREV)!=above ||
           !GetWindowRect(masks[i],&rect) || rect.left!=b.x || rect.top!=b.y ||
           rect.right-rect.left!=b.w || rect.bottom-rect.top!=b.h) {
            HWND anchor=(!above || (GetWindowLongPtrW(above,GWL_EXSTYLE)&WS_EX_TOPMOST))?HWND_TOP:above;
            if(!SetWindowPos(masks[i],anchor,b.x,b.y,b.w,b.h,SWP_NOACTIVATE|SWP_SHOWWINDOW)) {
                hideAll(); return;
            }
        }
        above=masks[i];
    }
    for(size_t i=count;i<masks.size();++i) if(IsWindowVisible(masks[i])) ShowWindow(masks[i],SW_HIDE);
}
}
