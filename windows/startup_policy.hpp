#pragma once
#include <string>
#include <string_view>

namespace zap::startup {
enum class Login { off, on, conflict, unavailable };
enum class Mode { automatic, enable, disable };

// Use an explicit local file name both for Run and for the DNS companion.
inline bool localExecutable(std::wstring_view path) {
    if(path.size()<8 || path[1]!=L':' || path[2]!=L'\\' ||
       !((path[0]>=L'A' && path[0]<=L'Z') || (path[0]>=L'a' && path[0]<=L'z'))) return false;
    for(size_t i=3;i<path.size();++i)
        if(path[i]<32 || path[i]==L'"' || path[i]==L':' || path[i]==L'/') return false;
    return path.back()!=L'\\';
}

inline std::wstring loginCommand(const std::wstring &exe) {
    if(!localExecutable(exe)) return {};
    auto command=L"\""+exe+L"\" --login";
    return command.size()<=260?command:std::wstring{};
}

inline std::wstring managerCommand(const std::wstring &manager,Mode mode,unsigned long pid) {
    if(!localExecutable(manager)) return {};
    auto command=L"\""+manager+L"\" ";
    if(mode==Mode::disable) return command+L"disable";
    if(!pid) return {};
    return command+(mode==Mode::automatic?L"auto ":L"enable ")+std::to_wstring(pid);
}

inline bool shouldStart(bool enabled,bool approved,bool busy) {
    return enabled && approved && !busy;
}

inline std::string_view expectedDigest(std::string_view text) {
    if(!text.empty() && text.back()=='\n') text.remove_suffix(1);
    if(!text.empty() && text.back()=='\r') text.remove_suffix(1);
    if(text.size()!=64 || text.find_first_not_of("0123456789abcdef")!=std::string_view::npos) return {};
    return text;
}

enum class Pending { wait, commitLogin, cancel };
inline Pending afterApproval(bool enabled,bool exited) {
    // The manager records this preference only after explicit approval.
    if(enabled) return Pending::commitLogin;
    return exited?Pending::cancel:Pending::wait;
}
}
