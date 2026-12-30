# Windows installer

Run these commands in the repository root on a Mac or Linux build host. Use the same Go and LLVM-MinGW distributions used for the Windows programs so the runtime notices match. Provide `makensis`, `7zz` (or `7z`), `python3` and `go` on PATH. Set `NSISDIR` for an unpacked NSIS toolchain and `SEVENZIP` for a nonstandard 7-Zip path.

```sh
export MINGW_BIN=/path/to/llvm-mingw/bin
python3 -B tools/windows-installer/build.py
python3 -B tools/windows-installer/build.py --verify-only
```

The build reads the Windows and Chromium ZIPs, Firefox XPI and SHA-256 list under `dist`, plus the browser setup guide under `tools/installer`. It writes `dist/Installers/Zap-0.7.2-Windows-x64-Setup.exe` only after checking the generated installer. Verification alone requires Python and 7-Zip. It checks the input digests, native program architecture, embedded digest pins, add-on IDs, installer and uninstaller CRCs, unpacked files and the uninstaller’s own DNS manager.

The initial build used Go 1.27.4, LLVM-MinGW 20261215 UCRT, NSIS 3.13 and 7-Zip 26.06. The temporary macOS Homebrew compiler and test bottles were SHA-256 checked against Homebrew metadata.

| Bottle | SHA-256 |
| --- | --- |
| makensis 3.13 arm64_sequoia | `02605964f5fb05003331867c10cf89dbfa0bf4eeeca7ee397787a4d8084837ac` |
| sevenzip 26.06_1 arm64_sequoia | `fa89c774500f79f27c4d50c5808f5c71b35343100781a0bceb8229c1f5097398` |

## Installation behavior

The standard NSIS Unicode bootstrapper is a 32-bit executable. Setup requires native x64 Windows 10 or later. Zap and both DNS executables are x64. Run setup as a regular user. It installs into `%LOCALAPPDATA%\Programs\Zap` and adds Start shortcuts for Zap, Browser Setup and Add-ons. Windows Settings lists Zap for this account. The personal build is unsigned.

Setup reserves the tray app’s mutex and checks for an active DNS session. It prepares the complete replacement beside the target and switches folders before writing the installed-app registration. Upgrades preserve the fixed app and browser paths. Unknown files or browser-generated metadata can remain under a numbered `Zap.previous-*` folder. Setup chooses vacant staging and backup names on each run. No recursive deletion is used.

## Windows runtime checklist

Run these checks on disposable Windows 10 and 11 x64 profiles before redistributing the installer.

1. Verify cancellation leaves no app registration. Install without administrator privileges, check all three Start shortcuts and use the tray’s offline test window.
2. Follow Browser Setup in Chrome, Edge and Firefox Developer Edition. Check the native browser registration in Startup. Verify sponsor skipping defaults to off.
3. Try updating while Zap is running. Quit Zap, add an unrelated text file in the installation folder, then upgrade twice. Verify the unrelated file survives, the browser folder remains stable and the programs still launch.
4. On an eligible test network, approve Live DNS, stop it and confirm the original DNS settings return. Test cancellation during DNS task removal. Check that the app remains installed after cancellation.
5. Remove browser extensions, automatic and individual host mappings. Quit Zap, uninstall from Windows Settings and approve task removal if prompted. Confirm its Start shortcuts, app registration, task and matching sign-in and browser registrations are gone. Check that local preferences and user-created files remain.
