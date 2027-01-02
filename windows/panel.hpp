#pragma once
#include "panel_layout.hpp"
#include "surface.hpp"
#include "covers.hpp"

namespace zap {
struct Preview {
    Target target;
    HWND sample;
    Box box;
};

namespace ui {
constexpr COLORREF background=RGB(graphite>>16,(graphite>>8)&255,graphite&255);
constexpr COLORREF surface=RGB(28,28,28), line=RGB(49,49,49);
constexpr COLORREF text=RGB(246,246,246), muted=RGB(176,176,176), silver=RGB(226,226,226);
constexpr COLORREF swatches[]={RGB(20,20,20),RGB(48,48,48),RGB(244,244,244)};
constexpr int heading=10,description=11,ink=201,follow=204;
constexpr UINT_PTR sampleTimer=1;
constexpr int appIcon=12,hostList=13,inputHost=14,armButton=301,coversButton=302,hostsButton=303,autoButton=304;
constexpr int paidSwitch=305,promoSwitch=306;
inline bool skipSwitch(int id) {return id==paidSwitch || id==promoSwitch;}

struct Choice {
    int id;
    wstring label;
    bool primary=false;
    wstring action{};
    bool checked=false;
};

inline HBRUSH darkBrush() {
    static HBRUSH brush=CreateSolidBrush(background);
    return brush;
}

inline int displayDpi(HMONITOR monitor) {
    UINT x=96,y=96;
    if(FAILED(GetDpiForMonitor(monitor,MDT_EFFECTIVE_DPI,&x,&y))) return 96;
    return static_cast<int>(x);
}

struct Fonts {
    int dpi=96;
    HFONT title=nullptr,body=nullptr,button=nullptr,icons=nullptr;
    int px(int n) const { return MulDiv(n,dpi,96); }
    Fonts()=default;
    Fonts(const Fonts &)=delete;
    Fonts &operator=(const Fonts &)=delete;
    void swap(Fonts &other) {
        std::swap(title,other.title);
        std::swap(body,other.body);
        std::swap(button,other.button);
        std::swap(icons,other.icons);
    }
    void release() {
        for(auto f:{title,body,button,icons}) if(f) DeleteObject(f);
    }
    void set(int newDpi) {
        dpi=newDpi;
        auto make=[&](int size,int weight){
            return CreateFontW(-px(size),0,0,0,weight,FALSE,FALSE,FALSE,DEFAULT_CHARSET,
                               OUT_DEFAULT_PRECIS,CLIP_DEFAULT_PRECIS,CLEARTYPE_QUALITY,
                               DEFAULT_PITCH|FF_DONTCARE,L"Segoe UI");
        };
        title=make(21,FW_SEMIBOLD);
        body=make(14,FW_NORMAL);
        button=make(14,FW_SEMIBOLD);
        icons=CreateFontW(-px(16),0,0,0,FW_NORMAL,FALSE,FALSE,FALSE,DEFAULT_CHARSET,
                          OUT_DEFAULT_PRECIS,CLIP_DEFAULT_PRECIS,ANTIALIASED_QUALITY,
                          DEFAULT_PITCH|FF_DONTCARE,L"Segoe MDL2 Assets");
    }
    ~Fonts(){release();}
};

inline HWND child(HWND owner,int id,const wstring &label,DWORD style,bool button=true) {
    return CreateWindowExW(0,button?L"BUTTON":L"STATIC",label.c_str(),style|WS_CHILD|WS_VISIBLE,
                           0,0,0,0,owner,reinterpret_cast<HMENU>(static_cast<INT_PTR>(id)),
                           GetModuleHandleW(nullptr),nullptr);
}

inline void place(HWND h,int id,HFONT f,int x,int y,int w,int height) {
    HWND control=GetDlgItem(h,id);
    SendMessageW(control,WM_SETFONT,reinterpret_cast<WPARAM>(f),FALSE);
    MoveWindow(control,x,y,w,height,FALSE);
}

// The standard BUTTON class retains its accessible role, name, checked
// state, arrow-key handling, focus and keyboard activation. Only paint changes.
inline bool paintButton(LPARAM data,const Fonts &font,const Choice *choice=nullptr,bool home=false) {
    auto header=reinterpret_cast<NMHDR*>(data);
    if(header->code!=NM_CUSTOMDRAW) return false;
    auto &draw=*reinterpret_cast<NMCUSTOMDRAW*>(data);
    if(draw.dwDrawStage!=CDDS_PREPAINT) return false;
    HWND control=header->hwndFrom;
    int id=GetDlgCtrlID(control);
    HDC dc=draw.hdc;
    int saved=SaveDC(dc);
    RECT box{};
    GetClientRect(control,&box);
    auto px=[&](int v){return font.px(v);};
    FillRect(dc,&box,darkBrush());
    SetBkMode(dc,TRANSPARENT);
    SelectObject(dc,font.button);
    auto state=Button_GetState(control);
    bool hot=(state&BST_HOT)||(draw.uItemState&CDIS_HOT);
    bool down=state&BST_PUSHED;
    bool checked=state&BST_CHECKED;
    bool accent=choice && choice->primary;
    bool radio=id>=ink && id<follow;
    bool check=id==follow;
    bool keyFocus=GetFocus()==control && !(SendMessageW(control,WM_QUERYUISTATE,0,0)&UISF_HIDEFOCUS);
    bool host=choice && !choice->action.empty();
    SelectObject(dc,GetStockObject(DC_PEN));
    SelectObject(dc,GetStockObject(DC_BRUSH));
    auto round=[&](RECT rect,int radius,COLORREF bg,COLORREF border){
        SetDCBrushColor(dc,bg);
        SetDCPenColor(dc,border);
        RoundRect(dc,rect.left,rect.top,rect.right,rect.bottom,px(radius),px(radius));
    };
    auto paintSurface=[&](int x,int y,int width,int height,const std::vector<uint32_t> &pixels){
        BITMAPINFO info{};
        info.bmiHeader.biSize=sizeof(BITMAPINFOHEADER);
        info.bmiHeader.biWidth=width;
        info.bmiHeader.biHeight=-height;
        info.bmiHeader.biPlanes=1;
        info.bmiHeader.biBitCount=32;
        info.bmiHeader.biCompression=BI_RGB;
        return !pixels.empty() && SetDIBitsToDevice(dc,x,y,width,height,0,0,0,height,
                                                    pixels.data(),&info,DIB_RGB_COLORS);
    };
    constexpr UINT format=DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX|DT_END_ELLIPSIS;
    auto glyph=[&](RECT bounds,const wchar_t *mark,COLORREF color) {
        SelectObject(dc,font.icons);
        SetTextColor(dc,color);
        DrawTextW(dc,mark,-1,&bounds,format|DT_CENTER);
        SelectObject(dc,font.button);
    };
    if(id==armButton) {
        int size=px(120);
        if(paintSurface((box.right-size)/2,0,size,size,armFace(size,hot,down,keyFocus))) {
            RECT label=box;
            label.top=size+px(5);
            SelectObject(dc,font.title);
            SetTextColor(dc,text);
            DrawTextW(dc,L"Arm Zap",-1,&label,format|DT_CENTER);
            RestoreDC(dc,saved);
            return true;
        }
    }
    bool close=home && id==IDCANCEL;
    if(!check && (!close || hot || down || keyFocus)) {
        int curve=home && !close?px(13):box.bottom/2;
        if(!paintSurface(0,0,box.right,box.bottom,buttonSurface(box.right,box.bottom,curve,
                  appearance(accent,radio&&checked,hot,down))))
            round(box,18,accent?silver:surface,accent||checked?silver:line);
    }
    if(close) {
        glyph(box,L"\uE711",hot||keyFocus?text:muted);
        RestoreDC(dc,saved);
        return true;
    }
    RECT caption=box;
    InflateRect(&caption,-px(host?14:10),0);
    SetTextColor(dc,accent?background:radio&&checked?silver:text);
    int cy=box.bottom/2;
    UINT flags=DT_CENTER;
    if(radio || check) {
        RECT sample{check?0:px(15),cy-px(8),check?px(16):px(31),cy+px(8)};
        if(radio) {
            round(sample,16,swatches[id-ink],RGB(135,135,135));
        } else {
            round(sample,7,checked?silver:surface,checked||hot?silver:muted);
            if(checked) {
                HPEN mark=CreatePen(PS_SOLID,px(2),background);
                auto previous=SelectObject(dc,mark);
                MoveToEx(dc,px(3),cy,nullptr);LineTo(dc,px(7),cy+px(4));LineTo(dc,px(13),cy-px(4));
                SelectObject(dc,previous); DeleteObject(mark);
            }
            SelectObject(dc,font.body);
        }
        caption.left=sample.right+px(9);
        flags=DT_LEFT;
    }
    wchar_t label[256]{};
    GetWindowTextW(control,label,256);
    if(home && skipSwitch(id)) {
        glyph({px(12),0,px(38),box.bottom},id==paidSwitch?L"\uE893":L"\uE768",silver);
        caption.left=px(46);
        RECT track{box.right-px(52),cy-px(10),box.right-px(14),cy+px(10)};
        round(track,20,checked?text:RGB(67,67,67),checked?text:RGB(100,100,100));
        int x=checked?track.right-px(10):track.left+px(10);
        auto color=checked?background:text;
        round({x-px(7),cy-px(7),x+px(7),cy+px(7)},14,color,color);
        caption.right=track.left-px(10);
        flags=DT_LEFT;
        SetTextColor(dc,text);
    } else if(home && (id==coversButton || id==hostsButton || id==autoButton)) {
        auto symbol=id==coversButton?L"\uE81E":id==hostsButton?L"\uE774":L"\uEA18";
        glyph({px(12),0,px(38),box.bottom},symbol,silver);
        glyph({box.right-px(34),0,box.right-px(10),box.bottom},L"\uE76C",muted);
        caption.left=px(46);
        caption.right=box.right-px(40);
        flags=DT_LEFT;
        SetTextColor(dc,text);
    }
    if(host) {
        SetTextColor(dc,home||choice->action==L"External"?muted:silver);
        DrawTextW(dc,choice->action.c_str(),-1,&caption,format|DT_RIGHT);
        SIZE extent{};
        GetTextExtentPoint32W(dc,choice->action.c_str(),int(choice->action.size()),&extent);
        caption.right-=extent.cx+px(8);
        SelectObject(dc,home?font.button:font.body);
        SetTextColor(dc,text);
        flags=DT_LEFT;
    }
    DrawTextW(dc,host?choice->label.c_str():label,-1,&caption,flags|format);
    if(keyFocus) {
        // Keyboard-only cue. Do not change the border of a selected color.
        RECT cue{box.right/2-px(9),box.bottom-px(5),box.right/2+px(9),box.bottom-px(3)};
        SetDCBrushColor(dc,accent?background:silver);
        FillRect(dc,&cue,reinterpret_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
    }
    RestoreDC(dc,saved);
    return true;
}

struct Panel {
    const wstring &title,&body;
    const std::vector<Choice> &choices;
    Preview *preview;
    const wstring *list;
    wstring *entry;
    Fonts font{};
    bool arranging=false;
    bool home() const {return !choices.empty() && choices[0].id==armButton;}

    bool create(HWND h) const {
        SetWindowTextW(h,(title==L"Zap"?title:L"Zap · "+title).c_str());
        if(!child(h,heading,title,SS_LEFT|SS_NOPREFIX,false) ||
           !child(h,description,body,(home()?SS_CENTER:SS_LEFT)|SS_NOPREFIX,false)) return false;
        if(home() && !child(h,appIcon,L"",SS_ICON|SS_REALSIZEIMAGE,false)) return false;
        if(entry) {
            HWND field=CreateWindowExW(0,L"EDIT",entry->c_str(),WS_CHILD|WS_VISIBLE|WS_TABSTOP|ES_AUTOHSCROLL,
                              0,0,0,0,h,reinterpret_cast<HMENU>(INT_PTR(inputHost)),GetModuleHandleW(nullptr),nullptr);
            if(!field) return false;
            SendMessageW(field,EM_SETLIMITTEXT,255,0);
            SendMessageW(field,EM_SETMARGINS,EC_LEFTMARGIN|EC_RIGHTMARGIN,MAKELPARAM(8,8));
            SendMessageW(field,EM_SETCUEBANNER,TRUE,reinterpret_cast<LPARAM>(L"ads.example.com"));
        }
        if(list) {
            HWND view=CreateWindowExW(0,L"EDIT",L"",WS_CHILD|WS_VISIBLE|WS_TABSTOP|WS_VSCROLL|
                            ES_MULTILINE|ES_AUTOVSCROLL|ES_READONLY,0,0,0,0,h,
                            reinterpret_cast<HMENU>(INT_PTR(hostList)),GetModuleHandleW(nullptr),nullptr);
            if(!view) return false;
            SendMessageW(view,EM_SETLIMITTEXT,list->size()+1,0);
            if(!SetWindowTextW(view,list->c_str())) return false;
        }
        if(preview) {
            const wchar_t *names[]={L"Ink",L"Slate",L"Light"};
            for(int i=0;i<3;++i)
                if(!child(h,ink+i,names[i],BS_AUTORADIOBUTTON|(i==0?WS_GROUP|WS_TABSTOP:0))) return false;
            CheckRadioButton(h,ink,ink+2,ink+preview->target.signature.tint);
            if(!child(h,follow,L"Follow resizing from the nearest corner",WS_TABSTOP|WS_GROUP|BS_AUTOCHECKBOX)) return false;
            CheckDlgButton(h,follow,preview->target.signature.follow==1?BST_CHECKED:BST_UNCHECKED);
            if(preview->target.signature.follow==matchingWindows) EnableWindow(GetDlgItem(h,follow),FALSE);
            if(!SetTimer(h,sampleTimer,200,nullptr)) return false;
        }
        for(auto &c:choices) {
            wstring name=c.action.empty()?c.label:home()?c.label+L" "+c.action:c.action+L" "+c.label;
            bool toggle=home() && skipSwitch(c.id);
            if(!child(h,c.id,name,WS_TABSTOP|WS_GROUP|(toggle?BS_CHECKBOX:BS_PUSHBUTTON))) return false;
            if(toggle) CheckDlgButton(h,c.id,c.checked?BST_CHECKED:BST_UNCHECKED);
        }
        return child(h,IDCANCEL,choices.empty()||home()?L"Close":L"Cancel",WS_GROUP|WS_TABSTOP|BS_DEFPUSHBUTTON)!=nullptr;
    }

    void layout(HWND h,const RECT *suggestion=nullptr) {
        if(arranging) return;
        arranging=true;
        POINT cursor{};
        GetCursorPos(&cursor);
        HMONITOR monitor=suggestion?MonitorFromRect(suggestion,MONITOR_DEFAULTTONEAREST):
            preview?MonitorFromWindow(preview->target.hwnd,MONITOR_DEFAULTTONEAREST):
            MonitorFromPoint(cursor,MONITOR_DEFAULTTONEAREST);
        MONITORINFO info{};
        info.cbSize=sizeof info;
        GetMonitorInfoW(monitor,&info);
        RECT r=info.rcWork;
        Box work{int(r.left),int(r.top),int(r.right-r.left),int(r.bottom-r.top)};
        // Replace fonts after assigning the new ones to every child.
        Fonts previous;
        font.swap(previous);
        font.set(panelDpi(displayDpi(monitor),work));
        auto px=[&](int v){return font.px(v);};
        int width=px(448),pad=px(22),gap=px(8),inner=width-2*pad,bh=px(36);
        int height=0;
        if(home()) {
            width=px(348);
            height=px(532);
            auto icon=LoadImageW(GetModuleHandleW(nullptr),MAKEINTRESOURCEW(1),IMAGE_ICON,px(27),px(27),LR_SHARED);
            SendDlgItemMessageW(h,appIcon,STM_SETICON,reinterpret_cast<WPARAM>(icon),0);
            place(h,appIcon,font.button,pad,px(17),px(27),px(27));
            place(h,heading,font.title,pad+px(35),px(15),px(190),px(30));
            place(h,IDCANCEL,font.button,width-px(48),px(14),px(32),px(32));
            place(h,armButton,font.title,(width-px(168))/2,px(48),px(168),px(154));
            place(h,description,font.body,pad,px(206),width-2*pad,px(24));
            int y=248;
            for(auto &c:choices) if(c.id!=armButton) {
                place(h,c.id,font.button,pad,px(y),width-2*pad,px(46));
                y+=54;
            }
        } else {
            int y=pad;
            place(h,heading,font.title,pad,y,inner,px(30));
            y+=px(38);
            HDC dc=GetDC(h);
            auto before=SelectObject(dc,font.body);
            RECT bodyRect{0,0,inner,0};
            DrawTextW(dc,body.c_str(),-1,&bodyRect,DT_CALCRECT|DT_WORDBREAK|DT_NOPREFIX);
            SelectObject(dc,before);
            ReleaseDC(h,dc);
            height=bodyRect.bottom+px(2);
            place(h,description,font.body,pad,y,inner,height);
            y+=height+px(18);
            if(preview) {
                int sw=(inner-2*gap)/3;
                for(int i=0;i<3;++i) place(h,ink+i,font.button,pad+i*(sw+gap),y,sw,bh);
                y+=bh+px(6);
                place(h,follow,font.body,pad,y,inner,px(29));
                y+=px(46);
            }
            if(entry) {
                place(h,inputHost,font.body,pad,y,inner,px(25));
                y+=px(43);
            }
            if(list) {
                int listHeight=px(choices.size()>1?242:300);
                place(h,hostList,font.body,pad,y,inner,listHeight);
                y+=listHeight+px(20);
            }
            int cancelW=px(90);
            if(preview) {
                int other=(inner-cancelW-2*gap)/2;
                place(h,choices[0].id,font.button,width-pad-other,y,other,bh);
                place(h,choices[1].id,font.button,pad+cancelW+gap,y,other,bh);
                place(h,IDCANCEL,font.button,pad,y,cancelW,bh);
            } else if(choices.size()==1) {
                place(h,IDCANCEL,font.button,pad,y,cancelW,bh);
                place(h,choices.front().id,font.button,pad+cancelW+gap,y,inner-gap-cancelW,bh);
            } else {
                for(const auto &c:choices) {
                    place(h,c.id,font.button,pad,y,inner,bh);
                    y+=bh+gap;
                }
                if(!choices.empty()) y+=gap;
                place(h,IDCANCEL,font.button,width-pad-cancelW,y,cancelW,bh);
            }
            height=y+bh+pad;
        }
        auto bounds=panelPosition(work,width,height,px(12),preview?preview->box:Box{});
        if(suggestion) {
            bounds.x=std::clamp(int(suggestion->left),work.x,std::max(work.x,work.x+work.w-width));
            bounds.y=std::clamp(int(suggestion->top),work.y,std::max(work.y,work.y+work.h-height));
        }
        SetWindowPos(h,nullptr,bounds.x,bounds.y,width,height,SWP_NOACTIVATE|SWP_NOZORDER);
        RedrawWindow(h,nullptr,nullptr,RDW_INVALIDATE|RDW_ALLCHILDREN|RDW_ERASE);
        arranging=false;
    }

    const Choice *find(int id) const {
        for(auto &c:choices) if(c.id==id) return &c;
        return nullptr;
    }

    static INT_PTR CALLBACK proc(HWND h,UINT msg,WPARAM w,LPARAM l) {
        auto p=reinterpret_cast<Panel*>(GetWindowLongPtrW(h,DWLP_USER));
        if(msg==WM_INITDIALOG) {
            p=reinterpret_cast<Panel*>(l);
            SetWindowLongPtrW(h,DWLP_USER,l);
            if(!p->create(h)) {EndDialog(h,IDCANCEL);return TRUE;}
            p->layout(h);
            int initial=p->entry?inputHost:p->home()?armButton:IDCANCEL;
            SendMessageW(h,DM_SETDEFID,p->entry?p->choices.front().id:initial,0);
            SetFocus(GetDlgItem(h,initial));
            return FALSE;
        }
        if(!p) return FALSE;
        auto sample=p->preview;
        switch(msg) {
            case WM_CLOSE: EndDialog(h,IDCANCEL);return TRUE;
            case WM_DPICHANGED: p->layout(h,reinterpret_cast<RECT*>(l));return TRUE;
            case WM_LBUTTONDOWN:
                SendMessageW(h,WM_NCLBUTTONDOWN,HTCAPTION,GetMessagePos());
                return TRUE;
            case WM_TIMER:
                if(sample && w==sampleTimer) {
                    bool visible=GetForegroundWindow()==h && unchanged(sample->target) &&
                                 !coveredByOther(sample->target.hwnd,sample->box);
                    if(visible!=bool(IsWindowVisible(sample->sample)))
                        ShowWindow(sample->sample,visible?SW_SHOWNOACTIVATE:SW_HIDE);
                    return TRUE;
                }
                return FALSE;
            case WM_COMMAND: {
                int id=LOWORD(w);
                if(HIWORD(w)!=BN_CLICKED) return FALSE;
                if(sample && id>=ink && id<follow) {
                    sample->target.signature.tint=id-ink;
                    tintMask(sample->sample,sample->target.signature.tint);
                } else if(sample && id==follow) {
                    sample->target.signature.follow=IsDlgButtonChecked(h,follow)==BST_CHECKED;
                } else if(id==IDCANCEL || p->find(id)) {
                    if(id!=IDCANCEL && p->entry) {
                        wchar_t value[256]{};
                        GetDlgItemTextW(h,inputHost,value,256);
                        *p->entry=value;
                    }
                    EndDialog(h,id);
                }
                return TRUE;
            }
            case WM_NOTIFY:
                if(!paintButton(l,p->font,p->find(int(w)),p->home())) return FALSE;
                SetWindowLongPtrW(h,DWLP_MSGRESULT,CDRF_SKIPDEFAULT);
                return TRUE;
            case WM_CTLCOLOREDIT: {
                static HBRUSH inputBrush=CreateSolidBrush(surface);
                SetTextColor(reinterpret_cast<HDC>(w),text);
                SetBkColor(reinterpret_cast<HDC>(w),surface);
                return reinterpret_cast<INT_PTR>(inputBrush);
            }
            case WM_CTLCOLORSTATIC:
                SetTextColor(reinterpret_cast<HDC>(w),GetDlgCtrlID(reinterpret_cast<HWND>(l))==heading?text:muted);
                SetBkColor(reinterpret_cast<HDC>(w),background);
                return reinterpret_cast<INT_PTR>(darkBrush());
            case WM_CTLCOLORDLG: return reinterpret_cast<INT_PTR>(darkBrush());
            case WM_PAINT: {
                PAINTSTRUCT ps{};
                HDC dc=BeginPaint(h,&ps);
                RECT box{};
                GetClientRect(h,&box);
                FillRect(dc,&box,darkBrush());
                SetDCBrushColor(dc,line);
                FrameRect(dc,&box,reinterpret_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
                box.bottom=1;
                SetDCBrushColor(dc,RGB(69,69,69));
                FillRect(dc,&box,reinterpret_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
                EndPaint(h,&ps);
                return TRUE;
            }
        }
        return FALSE;
    }
};
}

inline int choose(const wstring &title,const wstring &body,const std::vector<ui::Choice> &choices,
                  Preview *preview=nullptr,const wstring *list=nullptr,wstring *entry=nullptr) {
    ui::Panel panel{title,body,choices,preview,list,entry};
    auto result=DialogBoxParamW(GetModuleHandleW(nullptr),MAKEINTRESOURCEW(2),nullptr,ui::Panel::proc,
                                reinterpret_cast<LPARAM>(&panel));
    if(result==-1) {
        // If resources cannot be loaded, never infer approval.
        MessageBoxW(nullptr,L"Could not open Zap. No action was approved.",L"Zap",MB_OK|MB_ICONERROR);
        return IDCANCEL;
    }
    return static_cast<int>(result);
}

inline void notice(const wstring &message) {
    choose(L"Zap",message,{});
}
}
