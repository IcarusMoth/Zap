#pragma once
#include "policy.hpp"

namespace zap {

// Fit the panel to the monitor work area, including small high-DPI displays.
// The actual height is measured from the current text and controls.
inline int panelDpi(int monitorDpi, Box work) {
    return std::max(48,std::min({monitorDpi,(work.w-16)*96/448,(work.h-16)*96/540}));
}

inline Box panelPosition(Box work,int width,int height,int gap,Box avoid={}) {
    const int dx=std::max(0,work.w-width),dy=std::max(0,work.h-height);
    Box best{work.x+dx/2,work.y+dy/2,width,height};
    if(!avoid.w || !avoid.h) return best;
    const int margin=std::min({gap,dx/2,dy/2});
    int64_t least=INT64_MAX;
    for(int x:{work.x+margin,work.x+dx-margin}) {
        for(int y:{work.y+margin,work.y+dy-margin}) {
            int w=std::max(0,std::min(x+width,avoid.x+avoid.w)-std::max(x,avoid.x));
            int h=std::max(0,std::min(y+height,avoid.y+avoid.h)-std::max(y,avoid.y));
            int64_t area=int64_t(w)*h;
            if(area<least) {best.x=x;best.y=y;least=area;}
        }
    }
    return best;
}

}
