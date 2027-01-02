#include "policy.hpp"
#include "reticle.hpp"
#include "panel_layout.hpp"
#include "surface.hpp"
#include "exceptions.hpp"
#include "startup_policy.hpp"
#include "updates_policy.hpp"
#include <fstream>
#include <iterator>
#include <cassert>
#include <climits>
#include <iostream>
using namespace zap;

std::string readPack(const std::string &name) {
    std::ifstream source("shared/"+name,std::ios::binary);
    if(!source) source.open("../shared/"+name,std::ios::binary);
    assert(source);
    return std::string(std::istreambuf_iterator<char>(source),{});
}

void checkSwitches(const std::string &base,const std::string &expanded) {
    constexpr auto off=Protection::disabled;
    constexpr auto basic=Protection::base;
    constexpr auto full=Protection::expanded;
    auto clean=planProtection("",base,expanded);
    assert(clean.changes(full) && clean.changes(basic) && !clean.changes(off));
    assert(clean.expanded.domains.size()>clean.base.domains.size());
    assert(clean.token(full)!=clean.token(basic));
    assert(clean.token(off).empty());

    // An older build's base section, with external rules added
    // later. Switching back to base should return the identical original file.
    std::string old=planAutomatic("# first line",base).revised;
    old+="127.0.0.1 custom.local\r\n";
    auto upgrade=planProtection(old,base,expanded);
    assert(upgrade.changes(full) && !upgrade.changes(basic) && upgrade.changes(off));
    assert(!upgrade.token(full).empty() && upgrade.token(full)!=clean.token(full));
    assert(upgrade.token(full)!=upgrade.token(off));
    assert(upgrade.expanded.revised.find("# Zap automatic v1 +\r\n")!=std::string::npos);
    assert(upgrade.expanded.revised.find("127.0.0.1 custom.local\r\n")>upgrade.expanded.recordsBegin);
    auto downgrade=planProtection(upgrade.expanded.revised,base,expanded);
    assert(downgrade.changes(basic) && !downgrade.changes(full) && downgrade.changes(off));
    assert(downgrade.base.revised==old);
    assert(downgrade.installed.revised==upgrade.installed.revised);
    assert(downgrade.installed.revised=="# first line\r\n127.0.0.1 custom.local\r\n");

    std::string manual="127.0.0.1 keep.local";
    assert(change(manual,hosts[0],true));
    auto initial=planProtection(manual,base,expanded);
    assert(initial.expanded.skipped==1 && initial.base.skipped==1);
    assert(initial.token(full)!=clean.token(full));
    auto switchBase=planProtection(initial.expanded.revised,base,expanded);
    assert(switchBase.changes(basic) && switchBase.base.revised==initial.base.revised);
    assert(switchBase.installed.revised==manual && managed(switchBase.base.revised,hosts[0]));

    auto stale=planProtection(old+"# Zap automatic",base,expanded);
    for(auto choice:{basic,full,off}) assert(!stale.changes(choice) && stale.token(choice).empty());
    // A broken or absent new bundle must not prevent undoing a verified section.
    auto missing=planProtection(upgrade.expanded.revised,"","bad\ndomain");
    assert(missing.changes(off) && !missing.changes(full) && !missing.changes(basic));
    assert(missing.installed.revised==downgrade.installed.revised);
}

void checkLearning(const std::string &base,const std::string &expanded) {
    auto exact=readPack("maximum.txt"),suffixes=readPack("suffixes.txt");
    auto maximum=parseList(exact),networks=parseList(suffixes);
    assert(maximum.size()>50000 && networks.size()>40000);
    assert(std::is_sorted(maximum.begin(),maximum.end()));
    assert(std::is_sorted(networks.begin(),networks.end()));
    for(auto &item:maximum) assert(inPack(exact,item));
    for(auto &item:networks) assert(inPack(suffixes,item));
    assert(inPack("aa.co\r\nbb.co\r\ncc.co\r\n","bb.co"));
    assert(!inPack(suffixes,"pubmatic.com.my-example.net"));
    assert(!inPack(suffixes,"ubmatic.com"));
    assert(!inPack(suffixes,"pubmatic.co"));
    auto learn=[&](std::wstring_view link){return learnableLink(link,exact,suffixes);};
    assert(learn(L"https://NEW-BID-428.OPENX.NET./asset?id=5#fragment")=="new-bid-428.openx.net");
    assert(learn(L"http://ads.pubmatic.com/")=="ads.pubmatic.com");
    assert(learn(L"https://securepubads.g.doubleclick.net/")=="securepubads.g.doubleclick.net");
    assert(learn(L"https://new-auction.81.adsrvr.org/")=="new-auction.81.adsrvr.org");
    assert(learn(L"HTTPS://AdServer.New-Publisher.com./show?slot=123")=="adserver.new-publisher.com");
    assert(learn(L"hTtP://video-ads.new-publisher.co.uk/ad")=="video-ads.new-publisher.co.uk");
    assert(learn(L"https://ads.new-publisher.com/")=="ads.new-publisher.com");
    assert(learn(L"https://imasdk.googleapis.com/js/sdkloader/ima3.js")=="imasdk.googleapis.com");
    assert(learn(L"https://adservice.google.com/")=="adservice.google.com");
    assert(!eligibleAdHost("imasdk.googleapis.com","",""));
    for(auto name:{"ads","ads.co.uk","ads.com.au","ads.new-publisher.internal","ads.new-publisher.home",
            "ads.new-publisher.edu","ads.gov.uk","ads.checkout.new-publisher.com","ads.api.new-publisher.com",
            "adserver.new-publisher.pages.dev","googleads.firebaseapp.com","static.imasdk.googleapis.com",
            "ads.googlevideo.com","ads.apple.com","ads.microsoft.com","ads.office.com","ads.curseforge.com",
            "adserver1.login.new-publisher.com","prebid.github.io","ads.new-publisher.com:443",
            "img.new-publisher.com","adserverless.new-publisher.com","downloads.new-publisher.com",
            "myads.new-publisher.com","ads-new.new-publisher.com","www.ads.new-publisher.com"})
        assert(!eligibleAdHost(name,"",""));
    assert(learn(L"https://new-publisher.com/path?src=https://ads.new-publisher.com").empty());
    for(auto link:{L"file://ads.pubmatic.com/index",L"https://login.openx.net/",L"https://www.openx.net",
                   L"https://cdn.openx.net",L"https://status.openx.net",L"https://account-north.pubmatic.com",
                   L"https://privacy.ads.pubmatic.com",L"https://updates.openx.net/app",L"https://consent.openx.net/",
                   L"https://download.g.doubleclick.net",L"https://api.amazon-adsystem.com/",
                   L"https://abc.openx.net@ordinary.example.org",L"https://site.com/?next=ads.pubmatic.com",
                   L"https://site.com@ads.pubmatic.com/ad",L"https://fakeopenx.net",L"https://ads.pubmatic.com:443",
                   L"https://ads.pubmatic.com.evil.example.org",L"https://ad.microsoft.com",L"https://ads.akamai.net",
                   L"https://app.curseforge.com/",L"https://curseforge.com",L"https://store.steampowered.com/",
                   L"https://1.2.3.4",L"https://developer.adsrvr.org",L"https://ads.pubmatic.com../",L"https://abc.openx.net\n"})
        assert(learn(link).empty());
    std::string first="new-bid-428.openx.net",second="new-creative-521.pubmatic.com";
    std::string original="# standalone";
    auto apply=[&](std::string &s,std::string_view host,bool enable){
        return changeLearned(s,host,enable,exact,suffixes);
    };
    auto file=original;
    assert(apply(file,first,true) && apply(file,second,true));
    auto snapshot=file;
    assert(!apply(file,first,true) && file==snapshot);
    assert(!apply(file,"login.openx.net",true) && file==snapshot);
    assert(!apply(file,"other.site",false) && file==snapshot);
    assert(learnedSection(file).domains.size()==2);
    assert(activeState(file,learnedTags)==Automatic::on && activeState(file)==Automatic::off);
    assert(hasEntry(file,first) && !hasEntry(file,"openx.net"));
    assert(apply(file,second,false) && !hasEntry(file,second));
    assert(apply(file,first,false) && file==original);
    auto changed=snapshot;
    changed[changed.find(first)]='u';
    assert(!apply(changed,first,false) && !apply(changed,"unseen.openx.net",true));
    auto duplicated=snapshot+snapshot;
    assert(!apply(duplicated,first,false));
    auto external="127.0.0.1\t"+first;
    assert(!apply(external,first,true));
    // Profile switching must preserve learned hosts and manual edits even
    // when the requested profile includes an individually blocked domain.
    file=original;
    assert(apply(file,"ads.pubmatic.com",true));
    assert(change(file,hosts[0],true));
    auto options=planProtection(file,base,expanded,exact);
    assert(options.maximum.ready() && options.maximum.skipped==2);
    assert(options.maximum.domains.size()+2==maximum.size());
    assert(options.changes(Protection::maximum));
    auto on=planProtection(options.maximum.revised,base,expanded,exact);
    assert(activeState(options.maximum.revised)==Automatic::on);
    assert(on.changes(Protection::base) && on.changes(Protection::expanded));
    assert(on.changes(Protection::disabled) && !on.changes(Protection::maximum));
    assert(on.installed.revised==file && on.expanded.revised==options.expanded.revised);
    auto back=planProtection(on.expanded.revised,base,expanded,exact);
    assert(back.changes(Protection::maximum) && back.maximum.revised==options.maximum.revised);
    assert(apply(file,"ads.pubmatic.com",false) && change(file,hosts[0],false) && file==original);
    file=original;
    assert(change(file,hosts[0],true));
    assert(apply(file,first,true) && change(file,hosts[0],false));
    assert(apply(file,first,false) && file==original);
    auto installed=planAutomatic(original,base);
    assert(apply(installed.revised,first,true));
    auto removed=planAutomatic(installed.revised,base).revised;
    assert(apply(removed,first,false) && removed==original);
    std::cout<<"Maximum passed for "<<maximum.size()<<" hosts, "<<networks.size()
             <<" suffixes and "<<planAutomatic("",exact).revised.size()<<" bytes of mappings\n";
}

void checkStartup() {
    using namespace zap::startup;
    const std::wstring path=L"C:\\Apps & Tools\\Zap ü\\Zap.exe";
    assert(loginCommand(path)==L"\"C:\\Apps & Tools\\Zap ü\\Zap.exe\" --login");
    auto longPath=L"C:\\"+std::wstring(239,L'a')+L"\\Zap.exe";
    assert(loginCommand(longPath).size()==260);
    assert(loginCommand(longPath+L"a").empty());
    for(const auto bad:{L"",L"Zap.exe",L"\\\\share\\Zap.exe",L"X:/Zap.exe",L"X:\\bad\nZap.exe",
                        L"C:\\Zap.exe\" --enable-maximum",L"C:\\Zap.exe:other"}) {
        assert(loginCommand(bad).empty());
        assert(managerCommand(bad,Mode::enable,1).empty());
    }
    const std::wstring manager=L"C:\\Zap Desktop\\ZapDNSManager.exe";
    assert(managerCommand(manager,Mode::automatic,123)==L"\"C:\\Zap Desktop\\ZapDNSManager.exe\" auto 123");
    assert(managerCommand(manager,Mode::enable,99)==L"\"C:\\Zap Desktop\\ZapDNSManager.exe\" enable 99");
    assert(managerCommand(manager,Mode::disable,123)==L"\"C:\\Zap Desktop\\ZapDNSManager.exe\" disable");
    assert(managerCommand(manager,Mode::automatic,0).empty());
    assert(!shouldStart(false,false,false) && !shouldStart(false,true,false));
    assert(!shouldStart(true,false,false) && !shouldStart(true,true,true) && shouldStart(true,true,false));
    assert(afterApproval(false,false)==Pending::wait);
    assert(afterApproval(false,true)==Pending::cancel);
    assert(afterApproval(true,false)==Pending::commitLogin);
    assert(afterApproval(true,true)==Pending::commitLogin);
    const std::string pin(64,'a');
    assert(expectedDigest(pin)==pin && expectedDigest(pin+"\r\n")==pin && expectedDigest(pin+"\n")==pin);
    assert(expectedDigest("").empty() && expectedDigest(pin+"x").empty());
    assert(expectedDigest(std::string(64,'z')).empty() && expectedDigest(pin.substr(1)).empty());
    std::cout<<"Startup command, opt-in, cancellation and companion pin tests passed\n";
}

void checkUpdates() {
    using namespace zap::updates;
    const std::wstring worker=L"C:\\Apps & Tools\\Zap ü\\ZapDNS.exe";
    assert(command(worker,Mode::automatic)==L"\"C:\\Apps & Tools\\Zap ü\\ZapDNS.exe\" --updates auto");
    assert(command(worker,Mode::check)==L"\"C:\\Apps & Tools\\Zap ü\\ZapDNS.exe\" --updates check");
    assert(command(worker,Mode::status)==L"\"C:\\Apps & Tools\\Zap ü\\ZapDNS.exe\" --updates status");
    for(auto path:{L"",L"ZapDNS.exe",L"\\\\host\\ZapDNS.exe",L"C:\\bad\" --updates check",L"file:///ZapDNS.exe"})
        assert(command(path,Mode::automatic).empty());
    const std::string sha(64,'b');
    const auto row=[&](std::string version,std::string hash){
        return "ok\t1800000000\t"+version+"\t"+hash+"\t"+sha+"\t"+sha+"\t"+sha+"\t"+sha+"\t1800000001\n";
    };
    auto cached=parse("ok\t-\t-\t-\t-\t-\t-\t-\t-\n");
    assert(cached.state==State::ok && !cached.ready() && cached.filename().empty());
    auto current=parse(row("-","-"));
    assert(current.state==State::ok && !current.ready() &&
           current.filters==1800000000 && current.checked==1800000001);
    auto release=row("0.8.2",sha);
    auto offer=parse(release);
    assert(offer.ready() && offer.filename()==L"Zap-0.8.2-Windows-x64-Setup.exe");
    assert(canAutomate(offer,true,true,"") && canAutomate(offer,true,true,"0.8.1"));
    assert(!canAutomate(offer,true,true,"0.8.2") && !canAutomate(offer,false,true,""));
    assert(!canAutomate(offer,true,false,"") && !canAutomate(current,true,true,""));
    assert(canApply(offer,parse(release)) && !canApply(offer,current));
    assert(!canApply(offer,parse(row("0.8.3",sha))));
    assert(!canApply(offer,parse(row("0.8.2",std::string(64,'a')))));
    for(auto status:{"offline","error","unconfigured"}) {
        auto result=parse(status+release.substr(2));
        assert(result.state!=State::invalid && !result.ready() && !canApply(offer,result));
    }
    assert(semver("9999.9999.9999") && semver("0.0.0"));
    for(auto version:{"-","v1.2.3","1.2.3.exe","10000.1.2","01.02.03","0.5","1.2.-1",
                      "1.2.3/..","1.2.3 --arg","1.2.3\n","1.2.3\t4","../1.2.3","1.2.3-beta"})
        assert(parse(row(version,sha)).state==State::invalid);
    for(auto bad:{sha.substr(1),sha+"0",sha+"\r",std::string(64,'x'),std::string(64,'\0'),std::string("-")})
        assert(parse(row("1.2.3",bad)).state==State::invalid);
    assert(parse(release+release).state==State::invalid);
    assert(parse(release.substr(0,release.size()-1)).state==State::invalid);
    assert(parse("ok\t1\t-\t-\t-\t-\t-\t-\t-\n").state==State::invalid);
    assert(parse("ok\t-\t-\t-\t-\t-\t-\t-\t-1\n").state==State::invalid);
    assert(parse("ok\t-\t-\t-\t-\t-\t-\t-\t-\t-\n").state==State::invalid);
    assert(parse("ok\t-\t-\t-\t-\t-\t-\t-\t-\r\n").state==State::ok);
    assert(parse(std::string(maxReply,'x')+"\n").state==State::invalid);
    std::cout<<"Signed-worker replies, installer paths, opt-out, repeat-attempt and changed-offer tests passed\n";
}

void checkExceptions() {
    assert(exceptionHost(L" ADS.New-Publisher.com. ")=="ads.new-publisher.com");
    for(auto bad:{L"foo",L"*.domain.net",L"foo..org",L"foo.net:80",L"foo.net/index",L"foo.net\n",L"127.0.0.1",L"ä.com"})
        assert(exceptionHost(bad).empty());
    Exceptions active;
    assert(readExceptionList("static.net\nexpire.net 10\r\ntimed.org 12\n",10,active));
    assert(active.size()==2 && active.at("static.net")==0 && active.at("timed.org")==12);
    for(auto bad:{"x.com 12x","foo.com 123456789012","x.com\nx.com","x.com\n*.bad.net","a.net -100","b.net  1","ab.com extra spaces"})
        assert(!readExceptionList(bad,0,active));
    assert(exceptionList(active)=="static.net\ntimed.org 12\n");
    assert(readExceptionList(exceptionList(active),12,active) && active.size()==1);
    std::string base="a.com\nb.com\n",extended=base+"c.com\n",maximum=extended+"d.com\n";
    auto apply=[&](std::string &file,std::string_view host,bool add) {
        return changeHostException(file,host,add,base,extended,maximum,"");
    };
    std::string original="# keep my original data";
    for(const auto &domain:{"a.com","b.com","d.com"}) {
        auto installed=planAutomatic(original,maximum).revised;
        auto prior=installed;
        assert(apply(installed,domain,true) && !hasEntry(installed,domain));
        assert(!apply(installed,domain,true));
        assert(!planProtection(installed,base,extended,maximum).changes(Protection::maximum));
        assert(apply(installed,domain,false) && installed==prior);
    }
    // Exceptions survive profile changes and disabling automatic protection.
    auto file=planAutomatic(original,maximum).revised;
    assert(apply(file,"d.com",true));
    file=planProtection(file,base,extended,maximum).base.revised;
    assert(!hasEntry(file,"d.com"));
    assert(apply(file,"d.com",false) && !hasEntry(file,"d.com"));
    assert(apply(file,"a.com",true));
    file=planProtection(file,base,extended,maximum).maximum.revised;
    assert(!hasEntry(file,"a.com") && hasEntry(file,"d.com"));
    file=activeSection(file,true).revised;
    assert(apply(file,"a.com",false) && file==original);
    assert(apply(file,"b.com",true));
    assert(apply(file,"d.com",true));
    assert(apply(file,"b.com",false));
    assert(apply(file,"d.com",false) && file==original);
    // Manual and independently learned rules round-trip.
    assert(change(file,hosts[1],true));
    auto prior=file;
    assert(apply(file,hosts[1],true) && !hasEntry(file,hosts[1]));
    assert(apply(file,hosts[1],false) && file==prior);
    assert(changeLearned(file,"edge-adserver9.domain.org",true,maximum,""));
    prior=file;
    assert(apply(file,"edge-adserver9.domain.org",true));
    assert(!hasEntry(file,"edge-adserver9.domain.org"));
    assert(apply(file,"edge-adserver9.domain.org",false) && file==prior);
    std::string conflicts=prior+"10.0.0.1 edge-adserver9.domain.org\n";
    auto saved=conflicts;
    assert(!apply(conflicts,"edge-adserver9.domain.org",true) && conflicts==saved);
    auto stale=prior+"# Zap exception v1 A bad\n";
    assert(!apply(stale,hosts[1],true));
    assert(!apply(file,"outside.example.org",true));
    assert(!apply(file,"a.com\n127.0.0.1 x.com",true));
    auto realBase=readPack("automatic.txt"),realExpanded=readPack("expanded.txt");
    auto real=readPack("maximum.txt"),suffixes=readPack("suffixes.txt");
    auto large=planAutomatic(original,real).revised;
    auto before=large;
    assert(changeHostException(large,hosts[0],true,realBase,realExpanded,real,suffixes));
    assert(activeSection(large).domains.size()+1==parseList(real).size());
    assert(!hasEntry(large,hosts[0]) && hasEntry(large,hosts[1]));
    assert(changeHostException(large,hosts[0],false,realBase,realExpanded,real,suffixes) && large==before);
    for(auto good:{"edge-adserver2","ads-us-east-901","cdn-video-ads12","headerbidding","doubleclick1234"})
        assert(pickerDelivery(good));
    for(auto bad:{"my-adserver","headlines","updates-ads","cdn-adserverx","ads12345","promo-doubleclick","-"})
        assert(!pickerDelivery(bad));
    std::cout<<"Exact and timed exceptions, switched profiles, reversal and adaptive picker tests passed\n";
}

void checkYouTubeSkips() {
    using S=YouTubeSkips;
    for(auto invalid:{"","on","off","ON\n","on\r\n","selfpromo","both","both\n\n","on\noff\n","yes\n"}) {
        auto skips=S::parse(invalid);
        assert(!skips.enabled() && skips.serialize()=="off\n");
    }
    assert(!S::parse(std::string("on\n\0",4)).enabled());
    for(bool paid:{false,true}) for(bool promotions:{false,true}) {
        auto text=S{paid,promotions}.serialize();
        assert(text==(paid?(promotions?"both\n":"on\n"):(promotions?"selfpromo\n":"off\n")));
        auto skips=S::parse(text);
        assert(skips.paid==paid && skips.promotions==promotions);
        assert(skips.enabled()==(paid||promotions));
        skips.paid=!paid;
        auto changed=S::parse(skips.serialize());
        assert(changed.promotions==promotions && changed.paid!=paid);
        changed.promotions=!promotions;
        changed=S::parse(changed.serialize());
        assert(changed.promotions!=promotions && changed.paid!=paid);
    }
    std::cout<<"YouTube sponsor and creator promotion preference tests passed\n";
}

int main() {
    {
        const std::string original="# preserved\r\n127.0.0.1 local.test\r\n";
        const auto standard=readPack("automatic.txt"),expanded=readPack("expanded.txt"),maximum=readPack("maximum.txt");
        auto published=planProtection(original,standard,expanded,maximum);
        for(auto level:{Protection::base,Protection::expanded,Protection::maximum}) {
            const auto &prior=published.batch(level);
            auto old=planProtection(prior.revised,standard,expanded,maximum);
            assert(old.currentLevel()==level);
            auto delegated=planProtection(prior.revised,standard,expanded,maximum,true);
            auto &moved=delegated.batch(level);
            assert(moved.ready() && moved.domains.size()+2==prior.domains.size());
            auto names=prior.domains;
            names.erase(std::remove_if(names.begin(),names.end(),playerHost),names.end());
            assert(names==moved.domains);
            assert(planProtection(moved.revised,standard,expanded,maximum,true).currentLevel()==level);
            assert(planProtection(moved.revised,standard,expanded,maximum).batch(level).revised==prior.revised);
            auto edit=moved.revised;
            assert(changeHostException(edit,"ads.pubmatic.com",true,standard,expanded,maximum,"",true));
            assert(changeHostException(edit,"ads.pubmatic.com",false,standard,expanded,maximum,"",true));
            assert(edit==moved.revised);
        }
        assert(!playerHost("securepubads.g.doubleclick.net") && !playerHost("ads.imasdk.googleapis.com"));
        assert(planProtection(original,standard,expanded,maximum,true).currentLevel()==Protection::disabled);
    }
    checkUpdates();
    checkYouTubeSkips();
    checkExceptions();
    checkStartup();
    auto monochrome=[](uint32_t pixel) {
        unsigned b=pixel&255;
        return ((pixel>>8)&255)==b && ((pixel>>16)&255)==b;
    };
    for(int size:{90,120,150,180,240,360,600}) {
        for(int state=0;state<=3;++state) {
            auto ring=ui::armFace(size,state==1,state==2,state==3);
            assert(ring.size()==size_t(size*size));
            assert(ring[0]==ui::graphite && ring[size/2*size+size/2]==0x0c0c0c);
            assert(ring[size/5*size+size/2]>0xb0b0b0);
            for(auto pixel:ring) assert(monochrome(pixel));
        }
    }
    // Dark surface, white primary, upper edge, rounded corners and hover.
    auto standard=ui::appearance(false,false,false,false);
    auto primary=ui::appearance(true,false,false,false);
    assert(ui::appearance(false,false,true,false).top>standard.top);
    assert(ui::appearance(true,false,true,true).top<primary.top);
    assert(ui::buttonSurface(0,36,9,standard).empty());
    for(int scale:{1,2,3,4,5}) {
        int w=144*scale,h=36*scale;
        for(auto style:{standard,primary,ui::appearance(false,true,false,false)}) {
            auto pixels=ui::buttonSurface(w,h,9*scale,style);
            for(auto pixel:pixels) assert(monochrome(pixel));
            assert(pixels.size()==size_t(w*h) && pixels[0]==ui::graphite);
            assert(pixels[w/2]==style.rim && pixels[(h-1)*w+w/2]==style.edge);
            assert(pixels[2*w+w/2]>pixels[(h-3)*w+w/2]);
            for(int y=0;y<h;++y) for(int x=0;x<w/2;++x)
                assert(pixels[y*w+x]==pixels[y*w+w-1-x]);
        }
    }
    // Negative display origins, 100–500% scaling, compact work areas and a
    // preview which would obscure the selected element if centered.
    for(auto work:{Box{-1366,-100,1366,728},Box{0,0,1024,560},Box{0,0,3840,2090}}) {
        for(int dpi:{96,120,144,168,192,288,480}) {
            auto scale=panelDpi(dpi,work);
            assert(scale<=dpi && scale>=96);
            int width=448*scale/96,height=540*scale/96;
            auto bounds=panelPosition(work,width,height,12);
            assert(bounds.x>=work.x && bounds.x+width<=work.x+work.w);
            assert(bounds.y>=work.y && bounds.y+height<=work.y+work.h);
            assert(work.w/2-(bounds.x-work.x+width/2)<=1);
            Box avoid{work.x+12,work.y+12,80,40};
            auto preview=panelPosition(work,width,300*scale/96,12,avoid);
            assert(!overlaps(preview,avoid));
            assert(preview.x>=work.x && preview.x+preview.w<=work.x+work.w);
            assert(preview.y>=work.y && preview.y+preview.h<=work.y+work.h);
        }
    }
    for(int size:{32,40,48,64,96,160}) {
        int c=size/2;
        assert(reticlePixel(c,c,size)==0xffffffff);
        assert(reticlePixel(0,0,size)==0);
        assert(reticlePixel(0,c,size)==0);
        assert(reticlePixel(c+size*9/32,c,size)==0xffffffff);
        assert(reticlePixel(c,c-size*12/32,size)==0xffffffff);
        for(int y=0;y<size;y++) for(int x=0;x<size;x++) {
            uint32_t px=reticlePixel(x,y,size);
            assert(monochrome(px));
            for(int shift:{0,8,16}) assert(((px>>shift)&0xff)<=(px>>24));
        }
    }
    auto a=drag(100,120,40,80);
    assert(a.x==40 && a.y==80 && a.w==60 && a.h==40);
    assert(sensible(a,100,120));
    assert(!fits(a,99,120));
    assert(!fits({INT_MAX,0,20,30},100,100));
    assert(!sensible({0,0,100,100},100,100));
    assert(!validCover({0,0,100,71},100,100));
    assert(validCover({0,0,100,70},100,100));
    auto moved=anchor({70,60,20,30},100,100,240,300);
    assert(moved.x==210 && moved.y==260 && moved.w==20 && moved.h==30);
    auto stationary=anchor({5,10,20,30},100,100,240,300);
    assert(stationary.x==5 && stationary.y==10);
    assert(!validCover(anchor({30,40,50,50},100,100,32,32),32,32));
    assert(safeAnchor({70,60,20,30},100,100,110,105).x==80);
    assert(safeAnchor({70,60,20,30},100,100,151,105).w==0);
    assert(safeAnchor({70,60,20,30},100,100,108,66).w==0);
    assert(safeAnchor({39,5,20,10},100,100,80,105).w==0);
    assert(safeAnchor({0,0,100,72},100,100,140,140).w==0);
    assert(overlaps(a,{90,60,70,80}));
    assert(!overlaps(a,{100,80,20,40}));
    assert(dismissName(L"CLOSE AD"));
    assert(dismissName(L"Dismiss advertisement"));
    assert(!dismissName(L"Close"));
    assert(!dismissName(L"Close account"));
    assert(!dismissName(L"Close ad settings"));
    assert(providerHint(L"adsjumbo-ad")==L"AdsJumbo");
    assert(providerHint(L"OWAdView_123")==L"Overwolf");
    assert(providerHint(L"google_ads_iframe_2026")==L"Google Publisher Tag");
    assert(providerHint(L"adviverse_x")==L"Adviverse");
    assert(providerHint(L"Pubfinity.placement")==L"Pubfinity");
    assert(providerHint(L"unknown-adsjumbo").empty());
    assert(providerHint(L"pubfinitymanager").empty());
    assert(providerHint(L"frame").empty());
    assert(hostHint(L"https://SERVE.adviverse.com./x?a=b")=="serve.adviverse.com");
    assert(hostHint(L"https://serve.adviverse.com@unrelated.example/").empty());
    assert(hostHint(L"https://other.site/pagead2.googlesyndication.com").empty());
    assert(hostHint(L"file://ib.adnxs.com/").empty());
    assert(hostHint(L"https://ib.adnxs.com.extra/").empty());
    assert(hostHint(L"https://other.ib.adnxs.com/").empty());
    for (auto initial : {"", "# preserved", "# preserved\n", "127.0.0.1 localhost\r\n\r\n"}) {
        std::string t(initial);
        assert(!change(t,"example.com",true));
        for(auto h:hosts) {
            assert(change(t,h,true) && managed(t,h));
            assert(!change(t,h,true));
        }
        assert(manualCount(t)==hosts.size());
        for(auto h:hosts) {
            assert(change(t,h,false) && !managed(t,h));
            assert(!change(t,h,false));
        }
        assert(t==initial && manualCount(t)==0);
    }
    {
        // An earlier copy in a comment never grants ownership of that text
        // and must not mask a real, separately owned pair below it.
        const auto pair=record(hosts[0],false);
        const auto comment="# "+pair;
        auto s=comment+pair;
        assert(manualCount(comment)==0 && manualCount(s)==1);
        assert(change(s,hosts[0],false) && s==comment);
        assert(!change(s,hosts[0],false));
    }
    std::string t="127.0.0.1 example.org SERVE.ADVIVERSE.COM. # keep\n";
    assert(!change(t,hosts[3],true));
    assert(!change(t,hosts[3],false));
    assert(change(t,hosts[0],true));
    t+="127.0.0.1 extra.example\n";
    assert(change(t,hosts[0],false));
    assert(t=="127.0.0.1 example.org SERVE.ADVIVERSE.COM. # keep\n127.0.0.1 extra.example\n");
    assert(!change(t,"serve.adviverse.com\r\n127.0.0.1 x",true));
    std::string bad(10,'\0');
    assert(!change(bad,hosts[0],true));
    // Batches use the same immutable list as the resource compiled into Zap.
    auto bundle=readPack("automatic.txt");
    auto expanded=readPack("expanded.txt");
    checkSwitches(bundle,expanded);
    checkLearning(bundle,expanded);
    auto wider=planAutomatic("",expanded);
    assert(wider.ready() && wider.domains.size()>10000 && wider.domains.size()<=maxDomains);
    auto expandedSet=std::unordered_set<std::string>(wider.domains.begin(),wider.domains.end());
    for(auto host:{"overwolf-d.openx.net","google-bidout-d.openx.net","dis.criteo.com",
                   "client.aps.amazon-adsystem.com","web-banner.ads.aps.amazon-adsystem.com"})
        assert(expandedSet.count(host));
    for(auto host:{"www.curseforge.com","api.curseforge.com","curseforge.com","overwolf.com","forgecdn.net"})
        assert(!expandedSet.count(host));
    std::cout<<"Expanded rules passed for "<<wider.domains.size()<<" bundled hosts, "
             <<wider.revised.size()<<" bytes of mappings\n";
    auto plan=planAutomatic("",bundle);
    assert(plan.ready() && plan.state==Automatic::off && plan.skipped==0);
    assert(plan.domains.size()>=700 && plan.domains.size()<=maxDomains);
    for(auto &name:plan.domains) assert(expandedSet.count(name));
    for(auto name:hosts) assert(hasEntry(plan.revised,name));
    assert(hasEntry(plan.revised,"overwolf-d.openx.net"));
    for(auto name:{"www.curseforge.com","api.curseforge.com","curseforge.com","overwolf.com","forgecdn.net"})
        assert(!hasEntry(plan.revised,name));
    auto toggleOff=planAutomatic(plan.revised,"");
    assert(toggleOff.state==Automatic::on && toggleOff.ready() && toggleOff.revised.empty());
    assert(toggleOff.domains==plan.domains && toggleOff.check==plan.check);
    std::cout<<"Automatic rules passed for "<<plan.domains.size()<<" bundled hosts, "
             <<plan.revised.size()<<" bytes of mappings\n";
    for(auto bad:{"","localhost","127.0.0.1","host.local","host.invalid","ads.test.123","ads.com\r",
                  "*.example.com","one..two","-bad.com","bad-.com","host\tname.com","\n",
                  "foo.com\n\nbar.com","foo.com\nfoo.com","ads.com#bad","# comment","ADS.COM",
                  "1.2.3.4\tads.example.com\n","a.com\r\n\r\nb.com"}) {
        assert(!planAutomatic("",bad).ready());
    }
    assert(parseList(std::string(64,'x')+".com").empty());
    assert(parseList(std::string(maxListBytes+1,'x')).empty());
    assert(parseList("a.com\r\nb.com\r\n").size()==2);
    assert(parseList("b.com\na.com\nb.com\n").empty());
    assert(parseList("a.com\na.com\nb.com\n").empty());
    for(auto list:{"b.com\na.com\nc.com\n","a.com\nb.com\nc.com\n"}) {
        auto old=planAutomatic("1.2.3.4 B.COM. c.com\n",list);
        assert(old.ready() && old.skipped==2 && old.domains==DomainList{"a.com"});
        auto all=planAutomatic("",list);
        assert(activeSection(all.revised).domains==parseList(list));
        assert(activeState(all.revised)==Automatic::on);
        assert(!manualCount(all.revised));
    }
    for(const auto &raw:{mappings({"a.com","a.com"}),mappings({"b.com","a.com","b.com"}),
                       mappings({"ads.example.com","bad-.com"}),std::string("0.0.0.0\ta.com\r\n::\tb.com\r\n"),
                       std::string("0.0.0.0\ta.com\r\n::\ta.com\r")}) {
        auto section=std::string(autoBegin)+raw+std::string(automaticTags.end)+sectionCheck(raw)+"\r\n";
        auto rejected=activeSection(section,true);
        assert(rejected.state==Automatic::damaged && rejected.domains.empty() && rejected.revised.empty());
        assert(activeState(section)==Automatic::damaged);
    }
    std::string limit;
    for(unsigned i=0;i<maxDomains;++i) limit+="ads"+std::to_string(i)+".example.com\n";
    auto maximum=planAutomatic("# other",limit);
    assert(maximum.ready() && maximum.domains.size()==maxDomains);
    assert(planAutomatic(maximum.revised,bundle).revised=="# other");
    assert(parseList(limit+"another.example.com\n").empty());
    std::string pack="ads.example.com\noverwoLf.example.com\n";
    assert(!planAutomatic("",pack).ready());
    pack="ads.example.com\nsecond.example.com\n";
    const std::string baseline="127.0.0.1\tlocalhost ADS.EXAMPLE.COM. # second.example.com\n";
    auto filtered=planAutomatic(baseline,pack);
    assert(filtered.ready() && filtered.skipped==1 && filtered.domains.size()==1);
    assert(filtered.domains[0]=="second.example.com" && filtered.revised.find("0.0.0.0\tads.example.com")==std::string::npos);
    assert(filtered.check!=planAutomatic("",pack).check);
    auto allTaken=planAutomatic(baseline+":: second.example.com",pack);
    assert(!allTaken.ready() && allTaken.skipped==2 && allTaken.revised.empty());
    assert(planAutomatic(filtered.revised,"older.bundle\n").revised==baseline);
    for(auto extra:{"# another user entry\r\n","127.0.0.1 keep.example.com","\n\n"})
        assert(planAutomatic(filtered.revised+extra,pack).revised==baseline+extra);
    for(auto original:{"","# not terminated","# existing\n","127.0.0.1 localhost\r\n"}) {
        // Manual first, automatic first, and out-of-order removal after both.
        std::string mixed=original;
        assert(change(mixed,hosts[0],true));
        auto combined=planAutomatic(mixed,bundle);
        assert(combined.ready() && combined.skipped==1 && managed(combined.revised,hosts[0]));
        assert(planAutomatic(combined.revised,bundle).revised==mixed);
        assert(change(combined.revised,hosts[0],false));
        assert(planAutomatic(combined.revised,bundle).revised==original);
        auto autoFirst=planAutomatic(original,pack);
        assert(change(autoFirst.revised,hosts[1],true));
        auto manualLeft=planAutomatic(autoFirst.revised,pack);
        assert(change(manualLeft.revised,hosts[1],false) && manualLeft.revised==original);
    }
    auto active=filtered.revised;
    auto edited=active;
    edited.replace(edited.find("::\tsecond"),2,"::1");
    for(auto broken:{edited,active+active,active.substr(0,active.size()-2),
                     std::string(autoBegin),std::string(automaticTags.end),std::string(2,'\0')}) {
        auto refused=planAutomatic(broken,bundle);
        assert(!refused.ready() && refused.state==Automatic::damaged && refused.revised.empty());
        assert(activeState(broken)==Automatic::damaged);
    }
    assert(!planAutomatic(std::string(maxHostsBytes,'#'),pack).ready());
    std::cout << "Windows policy tests passed.\n";
}
