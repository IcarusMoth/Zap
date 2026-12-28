#pragma once
#include <uiautomation.h>
#include <atomic>
#include <memory>
#include <thread>
#include <cwctype>

namespace zap {

template <class T> struct Com {
    T *p=nullptr;
    Com()=default;
    Com(const Com&)=delete;
    Com &operator=(const Com&)=delete;
    ~Com() { if(p) p->Release(); }
    T *operator->() const { return p; }
};
struct Text {
    BSTR p=nullptr;
    ~Text(){SysFreeString(p);}
    std::wstring_view view() const {return p ? std::wstring_view(p,SysStringLen(p)):std::wstring_view{};}
};

struct Inspect {
    DWORD pid=0;
    HWND hwnd{};
    POINT point{};
    Box target{};
    wstring role,id,host;
    bool dismissible=false;
    std::atomic<bool> invoke{false},dismissed{false};
    HANDLE ready=CreateEventW(nullptr,TRUE,FALSE,nullptr);
    HANDLE command=CreateEventW(nullptr,TRUE,FALSE,nullptr);
    HANDLE done=CreateEventW(nullptr,TRUE,FALSE,nullptr);
    ~Inspect(){CloseHandle(ready);CloseHandle(command);CloseHandle(done);}
};

inline bool isDismissButton(IUIAutomationElement *e,POINT p,DWORD expectedPid) {
    Text label;
    CONTROLTYPEID role=0;
    BOOL offscreen=TRUE, enabled=FALSE, secret=TRUE;
    RECT bounds{};
    int pid=0;
    return SUCCEEDED(e->get_CurrentProcessId(&pid)) && static_cast<DWORD>(pid)==expectedPid &&
           SUCCEEDED(e->get_CurrentControlType(&role)) && role==UIA_ButtonControlTypeId &&
           SUCCEEDED(e->get_CurrentIsPassword(&secret)) && !secret &&
           SUCCEEDED(e->get_CurrentIsOffscreen(&offscreen)) && !offscreen &&
           SUCCEEDED(e->get_CurrentIsEnabled(&enabled)) && enabled &&
           SUCCEEDED(e->get_CurrentBoundingRectangle(&bounds)) && PtInRect(&bounds,p) &&
           SUCCEEDED(e->get_CurrentName(&label.p)) && dismissName(label.view());
}

inline wstring identifier(std::wstring_view s) {
    if(s.empty() || s.size()>70) return {};
    for(auto c:s) if(!iswalnum(c) && c!=L'_' && c!=L'-' && c!=L'.') return {};
    return wstring(s);
}

// All UI Automation calls run on this short-lived MTA worker. The one
// hit-tested element remains in its original apartment until preview ends.
inline void inspectOnce(Inspect &q) {
    Com<IUIAutomation> u;
    Com<IUIAutomationElement> e;
    if(FAILED(CoCreateInstance(__uuidof(CUIAutomation),nullptr,CLSCTX_INPROC_SERVER,
                               __uuidof(IUIAutomation),reinterpret_cast<void**>(&u.p))) ||
       FAILED(u->ElementFromPoint(q.point,&e.p)) || !e.p) return;
    CONTROLTYPEID role=0;
    BOOL secret=TRUE;
    int pid=0;
    if(FAILED(e->get_CurrentProcessId(&pid)) || static_cast<DWORD>(pid)!=q.pid ||
       FAILED(e->get_CurrentControlType(&role)) || FAILED(e->get_CurrentIsPassword(&secret)) || secret) return;
    switch(role) {
        case UIA_ButtonControlTypeId: q.role=L"Button"; break;
        case UIA_HyperlinkControlTypeId: q.role=L"Link"; break;
        case UIA_ImageControlTypeId: q.role=L"Image"; break;
        case UIA_GroupControlTypeId: q.role=L"Group"; break;
        case UIA_PaneControlTypeId: q.role=L"Pane"; break;
        case UIA_CustomControlTypeId: q.role=L"Custom control"; break;
        case UIA_DocumentControlTypeId: q.role=L"Document"; break;
        case UIA_TextControlTypeId: q.role=L"Text"; break;
        case UIA_EditControlTypeId: return;
        default: q.role=L"Control "+std::to_wstring(role); break;
    }
    Text id;
    if(SUCCEEDED(e->get_CurrentAutomationId(&id.p))) q.id=identifier(id.view());
    RECT rect{};
    if(SUCCEEDED(e->get_CurrentBoundingRectangle(&rect)) && PtInRect(&rect,q.point)
       && rect.left>=-100000 && rect.top>=-100000 && rect.right<=100000 && rect.bottom<=100000)
        q.target={rect.left,rect.top,rect.right-rect.left,rect.bottom-rect.top};
    // Only the explicitly hit image or link can supply an HTTP endpoint.
    // Ignore private fields, ancestors, unrelated windows, URL paths and queries.
    BOOL offscreen=TRUE;
    if((role==UIA_HyperlinkControlTypeId || role==UIA_ImageControlTypeId) && q.target.w>0 &&
       SUCCEEDED(e->get_CurrentIsOffscreen(&offscreen)) && !offscreen) {
        Com<IUIAutomationValuePattern> value;
        Text link;
        if(FAILED(e->GetCurrentPatternAs(UIA_ValuePatternId,__uuidof(IUIAutomationValuePattern),
                                         reinterpret_cast<void**>(&value.p))) || !value.p ||
           FAILED(value->get_CurrentValue(&link.p)) || !link.p) {
            Com<IUIAutomationLegacyIAccessiblePattern> legacy;
            if(SUCCEEDED(e->GetCurrentPatternAs(UIA_LegacyIAccessiblePatternId,
                    __uuidof(IUIAutomationLegacyIAccessiblePattern),reinterpret_cast<void**>(&legacy.p))) && legacy.p) {
                Text url;
                if(SUCCEEDED(legacy->get_CurrentValue(&url.p)))
                    q.host=wide(learnableLink(url.view(),resourceText(6),resourceText(7)));
            }
        } else q.host=wide(learnableLink(link.view(),resourceText(6),resourceText(7)));
    }
    Com<IUIAutomationInvokePattern> action;
    q.dismissible=role==UIA_ButtonControlTypeId && isDismissButton(e.p,q.point,q.pid) &&
        SUCCEEDED(e->GetCurrentPatternAs(UIA_InvokePatternId,__uuidof(IUIAutomationInvokePattern),
                                         reinterpret_cast<void**>(&action.p))) && action.p;
    if(!q.dismissible) return;
    SetEvent(q.ready);
    if(WaitForSingleObject(q.command,60000)!=WAIT_OBJECT_0 || !q.invoke.load()) return;
    DWORD pidNow=0;
    GetWindowThreadProcessId(q.hwnd,&pidNow);
    if(pidNow!=q.pid || !IsWindowVisible(q.hwnd) || IsIconic(q.hwnd)) return;
    if(isDismissButton(e.p,q.point,q.pid)) q.dismissed=SUCCEEDED(action->Invoke());
}

inline std::shared_ptr<Inspect> inspect(HWND h,DWORD pid,POINT pt) {
    auto q=std::make_shared<Inspect>();
    q->hwnd=h; q->pid=pid; q->point=pt;
    if(!q->ready || !q->command || !q->done) return {};
    std::thread([q] {
        if(SUCCEEDED(CoInitializeEx(nullptr,COINIT_MULTITHREADED))){
            inspectOnce(*q);
            CoUninitialize();
        }
        SetEvent(q->ready);
        SetEvent(q->done);
    }).detach();
    if(WaitForSingleObject(q->ready,900)==WAIT_OBJECT_0) return q;
    SetEvent(q->command);
    return {};
}
}
