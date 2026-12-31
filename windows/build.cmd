@echo off
setlocal
cd /d "%~dp0"
if not exist build mkdir build
if not exist dist mkdir dist
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $sha=[Security.Cryptography.SHA256]::Create(); try { $bytes=$sha.ComputeHash([IO.File]::ReadAllBytes('..\.build\dns\ZapDNS.exe')); [IO.File]::WriteAllText('build\worker.sha256',[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant(),[Text.Encoding]::ASCII) } finally { $sha.Dispose() }" || exit /b 1
rc.exe /nologo /fo build\Zap.res Zap.rc || exit /b 1
cl.exe /nologo /std:c++17 /utf-8 /EHsc /MT /O2 /W4 /permissive- /D_CRT_SECURE_NO_WARNINGS /Fo:build\Zap.obj /Fe:dist\Zap.exe Zap.cpp build\Zap.res /link /MANIFEST:NO /SUBSYSTEM:WINDOWS user32.lib comctl32.lib ole32.lib oleaut32.lib dwmapi.lib uuid.lib advapi32.lib shell32.lib gdi32.lib shcore.lib bcrypt.lib dnsapi.lib || exit /b 1
cl.exe /nologo /std:c++17 /utf-8 /EHsc /MT /W4 /Fo:build\policy_test.obj /Fe:build\policy_test.exe policy_test.cpp || exit /b 1
build\policy_test.exe
