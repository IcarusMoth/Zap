; Per-user NSIS setup. Only the existing Zap DNS manager can request elevation.
Unicode true
RequestExecutionLevel user
ManifestSupportedOS all
ManifestDPIAware true
SetCompressor /SOLID zlib
SetDateSave off
CRCCheck force
Name "Zap"
OutFile "Zap-${VERSION}-Windows-x64-Setup.exe"
AllowSkipFiles off
InstallDir "$LOCALAPPDATA\Programs\Zap"
BrandingText "Zap ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Zap"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "Zap setup for Windows x64"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "See the bundled notices"

!include "MUI2.nsh"
!include "WinVer.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "payload.nsh"
!define APPKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ZapDesktop"
!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define DNSKEY "Software\Zap\DNS"
!define MENU "$SMPROGRAMS\Zap"

!define MUI_ICON "Zap.ico"
!define MUI_UNICON "Zap.ico"
!define MUI_BGCOLOR "0F0F10"
!define MUI_TEXTCOLOR "F5F5F7"
!define MUI_WELCOMEFINISHPAGE_BITMAP "Bolt.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "Bolt.bmp"
!define MUI_WELCOMEPAGE_TITLE "Install Zap ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "Install Zap, Live DNS and the Chrome, Edge and Firefox Developer Edition add-ons for this Windows account.$\r$\n$\r$\nQuit Zap before updating. Enable network protection and browser add-ons after setup.$\r$\n$\r$\n$INSTDIR"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "Zap is installed"
!define MUI_FINISHPAGE_TEXT "Use the lightning icon in the notification area to open Zap. Under Startup, select Enable both for Live DNS and sign-in.$\r$\n$\r$\nBrowser setup and the Add-ons folder are also in Start under Zap."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Zap.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Zap"
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\Browser-Setup.html"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Open browser setup"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW FinishColors
!insertmacro MUI_PAGE_FINISH

!define MUI_WELCOMEPAGE_TITLE "Remove Zap"
!define MUI_WELCOMEPAGE_TEXT "First, remove Zap from your browsers. In Zap, disable automatic protection, remove unwanted host rules and exceptions, then quit.$\r$\n$\r$\nSetup removes the app, add-on files, sign-in entry and browser bridge. Windows may ask to remove the DNS task. Saved preferences and local rules are kept."
!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function FinishColors
  ; Windows themes can override checkbox text against the dark background.
  System::Call 'uxtheme::SetWindowTheme(p$mui.FinishPage.Run,w" ",w" ")'
  System::Call 'uxtheme::SetWindowTheme(p$mui.FinishPage.ShowReadme,w" ",w" ")'
FunctionEnd

Var Guard
Var Upgrading
Var Stage
Var Previous
Var UpdatePID
Var ResumeZap
Var EstimatedKB
Var ExistingVersion
Var ExistingSize

; Resume only the per-user installation whose running process handed off to us.
; A failure before that handoff leaves the original process and DNS untouched.
!macro LaunchInstalledZap arguments
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\Zap.exe") i.r1'
  ${If} $0 & 0x400
  ${OrIf} $1 & 0x400
    SetErrors
  ${Else}
    ClearErrors
    SetOutPath "$INSTDIR"
    Exec '"$INSTDIR\Zap.exe" ${arguments}'
  ${EndIf}
!macroend

!macro StopWith text
  ${If} $ResumeZap == 1
    ${If} $Guard != ""
    ${AndIf} $Guard != 0
      System::Call 'kernel32::CloseHandle(p $Guard)'
    ${EndIf}
    !insertmacro LaunchInstalledZap "--update-failed"
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Could not reopen Zap. Open Zap from Start or run setup again."
    ${EndIf}
  ${EndIf}
  MessageBox MB_OK|MB_ICONEXCLAMATION "${text}" /SD IDOK
  SetErrorLevel 2
  Abort
!macroend

!macro SetContext
  SetShellVarContext current
  SetRegView 64
  ; The browser add-ons, native registration and login entry use fixed paths.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Zap"
  System::Call 'shell32::IsUserAnAdmin() i.r0'
  ${If} $0 != 0
    !insertmacro StopWith "Run Zap setup as a regular user."
  ${EndIf}
!macroend

Function .onInit
  ${IfNot} ${IsNativeAMD64}
  ${OrIfNot} ${AtLeastWin10}
    !insertmacro StopWith "Zap requires Windows 10 or later on an x64 PC."
  ${EndIf}
  !insertmacro SetContext
  StrCpy $0 "$INSTDIR" 3
  System::Call 'kernel32::GetDriveTypeW(w r0) i.r1'
  StrLen $0 "$INSTDIR"
  ${If} $1 != 3
  ${OrIf} $0 > 190
    !insertmacro StopWith "Zap requires a local Windows profile on a fixed drive with a shorter path."
  ${EndIf}
  ${GetParameters} $0
  ${GetOptions} $0 "/ZAPUPDATE=" $1
  ${If} $1 != ""
    ; Require the exact option pair sent by the installed, unelevated tray.
    IntOp $UpdatePID $1 + 0
    ${IfNot} ${Silent}
    ${OrIf} $0 != "/S /ZAPUPDATE=$UpdatePID"
    ${OrIf} $UpdatePID == 0
      !insertmacro StopWith "Invalid automatic update request."
    ${EndIf}
    ReadRegStr $0 HKCU "${APPKEY}" "InstallLocation"
    ReadRegStr $1 HKCU "${APPKEY}" "DisplayVersion"
    ${VersionCompare} "${VERSION}" "$1" $2
    ${If} $0 != $INSTDIR
    ${OrIf} $1 == ""
    ${OrIf} $2 != 1
      !insertmacro StopWith "Automatic updates require an older installed version of Zap."
    ${EndIf}
  ${EndIf}
  ClearErrors
FunctionEnd

Function un.onInit
  !insertmacro SetContext
  ReadRegStr $0 HKCU "${APPKEY}" "InstallLocation"
  ${If} $0 != $INSTDIR
    !insertmacro StopWith "The Zap installation for this account could not be confirmed."
  ${EndIf}
FunctionEnd

; Reserve the same mutex as the tray app until file replacement is complete.
!macro RequireStopped
  System::Call 'kernel32::CreateMutexW(p0,i0,w"Local\ZapDesktop_92382373") p.r0 ?e'
  Pop $1
  StrCpy $Guard $0
  ${If} $0 == 0
  ${OrIf} $1 == 183
    !insertmacro StopWith "Quit Zap from its tray menu, wait for DNS restoration and run setup again."
  ${EndIf}
  System::Call 'kernel32::OpenEventW(i0x100000,i0,w"Local\Zap.DNS.Stop.v1") p.r0'
  ${If} $0 != 0
    System::Call 'kernel32::CloseHandle(p r0)'
    !insertmacro StopWith "Wait for the Live DNS session to finish before running setup."
  ${EndIf}
  ReadRegStr $0 HKCU "${RUNKEY}" "Zap Desktop"
  ${If} $0 != ""
  ${AndIf} $0 != '"$INSTDIR\Zap.exe" --login'
    !insertmacro StopWith "Disable launch at sign-in from your other copy of Zap first."
  ${EndIf}
!macroend

; Chrome can put its own _metadata directory alongside a loaded extension.
; Keep unrecognized files and never reuse a leftover or interrupted directory.
!macro RejectLink dir
  System::Call 'kernel32::GetFileAttributesW(w "${dir}") i.r0'
  ${If} $0 != -1
  ${AndIf} $0 & 0x400
    !insertmacro StopWith "Setup cannot change a folder that points to another location."
  ${EndIf}
!macroend

!macro SelectFolders
  !insertmacro CheckFolders
  StrCpy $0 0
  ${Do}
    IntOp $0 $0 + 1
    StrCpy $Stage "$INSTDIR.installing-$0"
    StrCpy $Previous "$INSTDIR.previous-$0"
    ${IfNot} ${FileExists} "$Stage"
    ${AndIfNot} ${FileExists} "$Previous"
      ${ExitDo}
    ${EndIf}
    ${If} $0 >= 10000
      !insertmacro StopWith "Unable to reserve a new staging directory."
    ${EndIf}
  ${Loop}
!macroend

; Called only after the new files have been completely staged. Open the exact
; registered parent and ask it to exit. Never terminate a process or service.
Function HandoffUpdate
  System::Call 'kernel32::OpenProcess(i 0x101000,i 0,i $UpdatePID) p.r0'
  StrCpy $1 ""
  System::Call 'kernel32::QueryFullProcessImageNameW(p r0,i 0,w .r1,*i ${NSIS_MAX_STRLEN}) i.r2'
  ${If} $0 == 0
  ${OrIf} $2 == 0
  ${OrIf} $1 != "$INSTDIR\Zap.exe"
    Goto rejected
  ${EndIf}
  System::Call 'kernel32::OpenEventW(i 0x2,i 0,w "Local\Zap.Update.Ready.v1.$UpdatePID") p.r1'
  ${If} $1 == 0
    Goto rejected
  ${EndIf}
  System::Call 'kernel32::SetEvent(p r1) i.r2'
  System::Call 'kernel32::CloseHandle(p r1)'
  ${If} $2 == 0
    Goto rejected
  ${EndIf}
  System::Call 'kernel32::WaitForSingleObject(p r0,i 60000) i.r2'
  System::Call 'kernel32::CloseHandle(p r0)'
  ${If} $2 != 0
    Goto rejected
  ${EndIf}
  StrCpy $ResumeZap 1
  ; The DNS guard restores the adapter when its tray process exits.
  StrCpy $1 480
  ${Do}
    System::Call 'kernel32::OpenEventW(i 0x100000,i 0,w "Local\Zap.DNS.Stop.v1") p.r0'
    ${If} $0 == 0
      ClearErrors
      Return
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r0)'
    Sleep 250
    IntOp $1 $1 - 1
  ${LoopUntil} $1 == 0
rejected:
  SetErrors
FunctionEnd

Section "Zap"
  ${If} $UpdatePID == ""
    !insertmacro RequireStopped
  ${EndIf}
  !insertmacro SelectFolders
  StrCpy $Upgrading 0
  ${If} ${FileExists} "$INSTDIR\*.*"
    ReadRegStr $0 HKCU "${APPKEY}" "InstallLocation"
    ${If} $0 != $INSTDIR
      !insertmacro StopWith "A different folder already exists at $INSTDIR. Move that folder aside before installing Zap."
    ${EndIf}
    StrCpy $Upgrading 1
    ReadRegStr $ExistingVersion HKCU "${APPKEY}" "DisplayVersion"
    ReadRegDWORD $ExistingSize HKCU "${APPKEY}" "EstimatedSize"
  ${EndIf}

  ; Prepare the complete set of three pinned executables and add-ons together.
  ClearErrors
  CreateDirectory "$LOCALAPPDATA\Programs"
  System::Call 'kernel32::CreateDirectoryW(w "$Stage", p0) i.r0'
  ${If} $0 == 0
    !insertmacro StopWith "Unable to prepare an installation folder."
  ${EndIf}
  !insertmacro ExtractPayload
  WriteUninstaller "$Stage\Uninstall.exe"
  FileOpen $0 "$Stage\Uninstall.exe" r
  FileSeek $0 0 END $1
  FileClose $0
  IntOp $1 $1 / 1024
  IntOp $EstimatedKB $1 + ${SIZE_KB}
  IfErrors stageError
  SetOutPath "$LOCALAPPDATA\Programs"
  ${If} $UpdatePID != ""
    ${If} $Upgrading != 1
      Goto stageError
    ${EndIf}
    Call HandoffUpdate
    IfErrors stageError
    !insertmacro RequireStopped
    !insertmacro CheckFolders
    ClearErrors
  ${EndIf}
  ${If} $Upgrading == 1
    Rename "$INSTDIR" "$Previous"
    IfErrors stageError
  ${EndIf}
  ClearErrors
  Rename "$Stage" "$INSTDIR"
  ${If} ${Errors}
    ${If} $Upgrading == 1
      Rename "$Previous" "$INSTDIR"
    ${EndIf}
    Goto stageError
  ${EndIf}

  ClearErrors
  WriteRegStr HKCU "${APPKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${APPKEY}" "DisplayName" "Zap"
  WriteRegStr HKCU "${APPKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${APPKEY}" "DisplayIcon" '"$INSTDIR\Zap.exe",0'
  WriteRegStr HKCU "${APPKEY}" "DisplayVersion" "${VERSION}"
  WriteRegDWORD HKCU "${APPKEY}" "EstimatedSize" $EstimatedKB
  WriteRegDWORD HKCU "${APPKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${APPKEY}" "NoRepair" 1
  ${If} ${Errors}
    Rename "$INSTDIR" "$Stage"
    ${If} $Upgrading == 1
      Rename "$Previous" "$INSTDIR"
      WriteRegStr HKCU "${APPKEY}" "DisplayVersion" "$ExistingVersion"
      WriteRegDWORD HKCU "${APPKEY}" "EstimatedSize" $ExistingSize
    ${Else}
      DeleteRegKey HKCU "${APPKEY}"
    ${EndIf}
    Goto stageError
  ${EndIf}
  SetOutPath "$INSTDIR"
  ClearErrors
  CreateDirectory "${MENU}"
  CreateShortCut "${MENU}\Zap.lnk" "$INSTDIR\Zap.exe"
  CreateShortCut "${MENU}\Zap Browser Setup.lnk" "$INSTDIR\Browser-Setup.html" "" "$INSTDIR\Zap.exe"
  CreateShortCut "${MENU}\Zap Add-ons.lnk" "$INSTDIR\Add-ons"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONEXCLAMATION "Open Zap and Browser-Setup.html directly in $INSTDIR. Some Start shortcuts could not be created." /SD IDOK
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p $Guard)'
  StrCpy $Guard ""
  ${If} $ResumeZap == 1
    !insertmacro LaunchInstalledZap "--updated"
    ${If} ${Errors}
      ; Keep the old build until Windows accepts the launch of the new one.
      ; Reserve the path again before trying to restore the old installation.
      SetOutPath "$LOCALAPPDATA\Programs"
      !insertmacro RequireStopped
      ClearErrors
      Rename "$INSTDIR" "$Stage"
      IfErrors stageError
      Rename "$Previous" "$INSTDIR"
      IfErrors stageError
      WriteRegStr HKCU "${APPKEY}" "DisplayVersion" "$ExistingVersion"
      WriteRegDWORD HKCU "${APPKEY}" "EstimatedSize" $ExistingSize
      Goto stageError
    ${EndIf}
    StrCpy $ResumeZap 0
  ${EndIf}
  ${If} $Upgrading == 1
    !insertmacro RemovePayload "$Previous"
  ${EndIf}
  Goto done
stageError:
  SetOutPath "$TEMP"
  !insertmacro RemovePayload "$Stage"
  !insertmacro StopWith "Could not install Zap. Check disk space and close Zap and browsers before retrying."
done:
SectionEnd

Section "Uninstall"
  !insertmacro RequireStopped
  !insertmacro SelectFolders
  SetOutPath "$TEMP"
  ; Detect persistent hosts rules without editing any network settings.
  nsExec::Exec '"$SYSDIR\findstr.exe" /L /M /C:"# Zap automatic v1" /C:"# Zap learned v1" /C:"# Zap exception v1" /C:"# Zap v1" "$WINDIR\System32\drivers\etc\hosts"'
  Pop $0
  ${If} $0 != 1
    MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONEXCLAMATION "Persistent Zap hosts rules may remain. Continue and leave those rules in place? To undo them, cancel and use Zap first." /SD IDNO IDYES keepRules
    SetErrorLevel 2
    Abort
keepRules:
  ${EndIf}

  ; Use the installer copy of the verified manager even if a sibling changed.
  InitPluginsDir
  File "/oname=$PLUGINSDIR\ZapDNSManager.exe" "payload\ZapDNSManager.exe"
  ReadRegStr $0 HKCU "${DNSKEY}" "ApprovedManagerSHA256"
  ReadRegDWORD $1 HKCU "${DNSKEY}" "Enabled"
  ${If} $0 != ""
  ${OrIf} $1 == 1
    nsExec::Exec '"$PLUGINSDIR\ZapDNSManager.exe" remove'
    Pop $0
    ${If} $0 != 0
      !insertmacro StopWith "Zap was kept because Windows did not confirm DNS task removal."
    ${EndIf}
    DeleteRegValue HKCU "${DNSKEY}" "ApprovedManagerSHA256"
  ${EndIf}
  nsExec::Exec '"$PLUGINSDIR\ZapDNSManager.exe" unbridge'
  Pop $0
  ${If} $0 != 0
    !insertmacro StopWith "Zap was kept because its native browser registration could not be removed."
  ${EndIf}
  ReadRegStr $0 HKCU "${RUNKEY}" "Zap Desktop"
  ${If} $0 == '"$INSTDIR\Zap.exe" --login'
    ClearErrors
    DeleteRegValue HKCU "${RUNKEY}" "Zap Desktop"
    ${If} ${Errors}
      !insertmacro StopWith "Could not remove the matching Zap startup entry."
    ${EndIf}
  ${EndIf}
  ClearErrors
  Rename "$INSTDIR" "$Previous"
  ${If} ${Errors}
    !insertmacro StopWith "Close Zap and any open browsers, then try uninstalling again."
  ${EndIf}
  Delete "${MENU}\Zap.lnk"
  Delete "${MENU}\Zap Browser Setup.lnk"
  Delete "${MENU}\Zap Add-ons.lnk"
  RMDir "${MENU}"
  !insertmacro RemovePayload "$Previous"
  DeleteRegKey HKCU "${APPKEY}"
SectionEnd
