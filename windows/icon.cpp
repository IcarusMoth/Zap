// Optional asset build. Run from windows/ to generate the packaged Zap.ico.
// Every icon is rasterized at its native display size for a sharp tray bolt.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <vector>

struct Point {double x,y;};

bool bolt(double x,double y) {
    constexpr Point shape[]={{.566,.136},{.222,.562},{.465,.562},
                             {.387,.869},{.783,.439},{.531,.439},{.633,.136}};
    bool inside=false;
    auto last=shape[6];
    for(auto point:shape) {
        if((last.y>y)!=(point.y>y) &&
           x < last.x+(point.x-last.x)*(y-last.y)/(point.y-last.y)) inside=!inside;
        last=point;
    }
    return inside;
}

int main() {
    constexpr std::array<int,7> sizes{16,20,24,28,32,48,64};
    std::ofstream icon("Zap.ico",std::ios::binary);
    auto word=[&](uint32_t n,int count=4) {
        while(count--) { icon.put(char(n&255)); n>>=8; }
    };
    word(0,2); word(1,2); word(sizes.size(),2);
    uint32_t offset=6+16*sizes.size();
    for(int n:sizes) {
        int length=40+n*(4*n+4*((n+31)/32));
        word(n,1); word(n,1); word(0,2); word(1,2); word(32,2);
        word(length); word(offset);
        offset+=length;
    }
    for(int n:sizes) {
        word(40);word(n);word(2*n);word(1,2);word(32,2);
        for(int i=0;i<6;++i) word(0);
        int stride=((n+31)/32)*4;
        std::vector<uint8_t> mask(stride*n);
        for(int y=0;y<n;++y) for(int x=0;x<n;++x) {
            unsigned count=0;
            double total=0;
            for(int row=0;row<8;++row) for(int col=0;col<8;++col) {
                double u=(x+(col+.5)/8)/n,v=1-(y+(row+.5)/8)/n;
                double dx=std::max(0.,std::abs(u-.5)-.26);
                double dy=std::max(0.,std::abs(v-.5)-.26);
                double inset=.23-std::hypot(dx,dy);
                if(inset<0) continue;
                ++count;
                total+=bolt(u,v)?255:inset<.9/n?140-74*v:10+23*(1-v)*(1-v);
            }
            int luma=count?int(total/count+.5):0;
            word(luma*0x010101,3);
            word((count*255+32)/64,1);
            if(!count) mask[y*stride+x/8]|=0x80>>(x%8);
        }
        icon.write(reinterpret_cast<const char*>(mask.data()),mask.size());
    }
    return icon.good()?0:1;
}
