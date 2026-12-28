#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace zap::ui {
// RGB for top-down, 32-bit BI_RGB. All blending is local to the control.
// Neither the desktop nor content behind the window supplies any pixels.
constexpr uint32_t graphite=0x090909;

inline uint32_t blend(uint32_t a,uint32_t b,unsigned level) {
    auto channel=[&](int shift) {
        return ((((a>>shift)&255)*(255-level)+((b>>shift)&255)*level+127)/255)<<shift;
    };
    return channel(16)|channel(8)|channel(0);
}

struct Surface {
    uint32_t top,bottom,rim,edge;
};

inline Surface appearance(bool primary,bool selected,bool hot,bool pushed) {
    Surface s=primary?Surface{0xffffff,0xe4e4e4,0xffffff,0xb9b9b9}
            :selected?Surface{0x393939,0x202020,0xf0f0f0,0xb3b3b3}
                     :Surface{0x202020,0x141414,0x414141,0x292929};
    if(hot || pushed) {
        auto tint=[&](uint32_t c){return pushed?blend(c,0,32):blend(c,0xffffff,primary?39:12);};
        s={tint(s.top),tint(s.bottom),tint(s.rim),tint(s.edge)};
    }
    return s;
}

// Flat horizontal spans, with fractional coverage only at the curved ends.
inline std::vector<uint32_t> buttonSurface(int w,int h,int radius,Surface s) {
    if(w<=0 || h<=0 || w>8192 || h>1024) return {};
    int r=std::clamp(radius,0,std::min(w,h)/2);
    std::vector<uint32_t> data(size_t(w)*h);
    for(int y=0;y<h;++y) {
        int depth=std::min(y,h-1-y);
        auto edge=blend(s.rim,s.edge,std::min(255,1020*y/h));
        auto face=blend(s.top,s.bottom,255*y/h);
        auto row=data.data()+size_t(y)*w;
        std::fill(row+r,row+w-r,depth?face:edge);
        float dy=std::max(0.f,r-depth-0.5f);
        for(int x=0;x<r;++x) {
            float dx=r-x-0.5f;
            float inset=r+0.5f-(dy?std::sqrt(dx*dx+dy*dy):dx);
            auto fraction=[](float a){return unsigned(std::clamp(a,0.f,1.f)*255+0.5f);};
            row[x]=row[w-1-x]=inset>=2?face:inset>1?blend(edge,face,fraction(inset-1)):
                               blend(graphite,edge,fraction(inset));
        }
    }
    return data;
}

// A small silver control inset into a black surround. The signed distances
// keep the reticle and its four ticks smooth at fractional display scales.
inline std::vector<uint32_t> armFace(int size,bool hot,bool pushed,bool keyboard) {
    if(size<1 || size>1024) return {};
    std::vector<uint32_t> result(size_t(size)*size);
    float scale=size/120.f;
    auto coverage=[&](float d){return std::clamp(0.5f+d*scale,0.f,1.f);};
    auto mix=[](float a,float b,float t){return a+(b-a)*t;};
    for(int y=0;y<size;++y) for(int x=0;x<size;++x) {
        float dx=(x+0.5f-size/2.f)/scale,dy=(y+0.5f-size/2.f)/scale;
        float radius=std::sqrt(dx*dx+dy*dy);
        float v=(60.f-dy)/120.f;
        float faceRadius=pushed?46.f:48.f;
        float halo=coverage(54-radius);
        float shade=mix(9.f,16.f+v*16,halo);
        shade=mix(shade,keyboard?240.f:42.f+v*58.f,coverage(0.55f-std::abs(radius-54.f)));
        float face=std::min(255.f,198.f+v*66.f+(hot?16.f:0.f))-(pushed?32.f:0.f);
        shade=mix(shade,face,coverage(faceRadius-radius));
        shade=mix(shade,255.f,coverage(0.65f-std::abs(radius-faceRadius+1)));
        float across=std::min(std::abs(dx),std::abs(dy));
        float along=std::max(std::abs(dx),std::abs(dy));
        float ticks=std::min({1.4f-across,along-13.f,27.f-along});
        float symbol=std::max({ticks,1.45f-std::abs(radius-19.f),3.7f-radius});
        shade=mix(shade,12.f,coverage(symbol));
        result[size_t(y)*size+x]=uint32_t(shade+0.5f)*0x010101;
    }
    return result;
}
}
