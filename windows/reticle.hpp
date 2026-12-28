#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace zap {
// Return one premultiplied BGRA pixel for a top-down Win32 alpha cursor.
// Supersample the thin strokes. The center of the hotspot pixel is the aim.
inline uint32_t reticlePixel(int x, int y, int size) {
    constexpr int grid=4;
    unsigned a=0,white=0;
    for(int i=0;i<grid;++i) for(int j=0;j<grid;++j) {
        const double dx=std::abs(x-size/2+(i+0.5)/grid-0.5)*32.0/size;
        const double dy=std::abs(y-size/2+(j+0.5)/grid-0.5)*32.0/size;
        const double radius=std::sqrt(dx*dx+dy*dy);
        const double ring=std::abs(radius-9.0);
        const double along=std::max(dx,dy), across=std::min(dx,dy);
        const bool tick=along>=5.0 && along<=14.25 && across<=0.85;
        const bool outline=along>=4.0 && along<=15.25 && across<=1.85;
        if(radius<=1.55 || tick || ring<=0.75) white+=255;
        else if(radius>2.5 && !outline && ring>1.75) continue;
        a+=255;
    }
    auto avg=[](unsigned channel){return (channel+8)/16;};
    return (avg(a)<<24)|(avg(white)*0x010101);
}
}
