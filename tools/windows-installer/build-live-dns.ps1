# From an x64 Visual Studio Developer shell with Go 1.27.4 on PATH:
# pwsh -NoProfile -File .\tools\windows-installer\build-live-dns.ps1
# Builds an unsigned development ZIP. Never installs, elevates or changes DNS.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$build = Join-Path $root ('.build\live-dns-' + [guid]::NewGuid().ToString('N'))
$bin = "$build\.build\dns"
$dist = "$root\dist"

function Invoke-ZapGo {
    & go.exe @args
    if ($LASTEXITCODE -ne 0) { throw "go $args failed ($LASTEXITCODE)" }
}

function Get-ZapHash([string]$file) {
    (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Read-ZapImage([string]$file) {
    $bytes = [IO.File]::ReadAllBytes($file)
    $pe = [BitConverter]::ToInt32($bytes, 60)
    if ([BitConverter]::ToUInt16($bytes, 0) -ne 0x5a4d -or
        [BitConverter]::ToUInt32($bytes, $pe) -ne 0x4550 -or
        [BitConverter]::ToUInt16($bytes, $pe + 4) -ne 0x8664) {
        throw "Expected an x64 Windows executable at $file"
    }
    [Text.Encoding]::ASCII.GetString($bytes)
}

foreach ($tool in 'go.exe','cl.exe','rc.exe','link.exe') {
    $null = Get-Command $tool -CommandType Application -ErrorAction Stop
}
# Work in an isolated copy so the release pin and existing binaries stay intact.
foreach ($dir in $bin, $dist, "$build\windows", "$build\shared", "$build\dns\data",
         "$build\dns\windows", "$build\dns\webpolicy", "$build\browser\src", "$build\tmp") {
    $null = [IO.Directory]::CreateDirectory($dir)
}
foreach ($dir in 'windows','shared','dns','dns\windows','dns\webpolicy') {
    Get-ChildItem -LiteralPath "$root\$dir" -File |
        Where-Object { $_.Extension -in '.go','.mod','.sum','.ps1','.hpp','.cpp','.ico',
            '.manifest','.rc','.cmd','.txt','.md' } | Copy-Item -Destination "$build\$dir"
}
Copy-Item -LiteralPath "$root\browser\src\policy.js" -Destination "$build\browser\src"
foreach ($name in 'maximum','expanded','suffixes') {
    Copy-Item -LiteralPath "$build\shared\$name.txt" -Destination "$build\dns\data"
}

$environment = @{
    GOOS='windows'; GOARCH='amd64'; CGO_ENABLED='0'; GOTOOLCHAIN='local'
    GOWORK='off'; GOENV='off'; GOFLAGS=''; GOAMD64='v1'
    GOCACHE="$root\.build\gocache"; GOPATH="$root\.build\gopath"
    GOMODCACHE="$root\.build\gopath\pkg\mod"; ZAP_DNS_BIN=$bin
    LINK='/Brepro'; TEMP="$build\tmp"; TMP="$build\tmp"
}
$saved = @{}
Push-Location -LiteralPath "$build\dns"
try {
    foreach ($key in $environment.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $environment[$key])
    }
    $version = Invoke-ZapGo env GOVERSION
    if ($version -ne 'go1.27.4') { throw "Expected go1.27.4, found $version" }
    $worker = "$bin\ZapDNS.exe"
    $manager = "$bin\ZapDNSManager.exe"
    $desktop = "$bin\Zap.exe"
    Invoke-ZapGo build -mod=readonly -trimpath -buildvcs=false -ldflags '-s -w' -o $worker .
    $workerPin = Get-ZapHash $worker
    Invoke-ZapGo build -mod=readonly -trimpath -buildvcs=false -ldflags "-s -w -X main.workerSHA=$workerPin" -o $manager ./windows
    Invoke-ZapGo mod verify
    $null = Read-ZapImage $worker
    if (!(Read-ZapImage $manager).Contains($workerPin)) { throw 'Incorrect worker pin in manager' }
    $managerPin = Get-ZapHash $manager
    Invoke-ZapGo test -mod=readonly -count=1 -v . ./windows
    Invoke-ZapGo test -mod=readonly -count=20 -run '^TestPolicyConcurrency$' .

    $notices = [IO.File]::ReadAllText("$build\shared\NOTICE.txt")
    $goRoot = Invoke-ZapGo env GOROOT
    $notices += "`n`nGo`n`n" + [IO.File]::ReadAllText("$goRoot\LICENSE")
    foreach ($module in 'github.com/miekg/dns','golang.org/x/net','golang.org/x/sys') {
        $dir = Invoke-ZapGo list -mod=readonly -m -f '{{.Dir}}' $module
        $notices += "`n`n$module`n`n" + [IO.File]::ReadAllText("$dir\LICENSE")
    }
    [IO.File]::WriteAllText("$bin\NOTICE.txt", $notices)
    Copy-Item -LiteralPath "$build\windows\README.md" -Destination $bin
    Copy-Item -LiteralPath "$build\dns\windows\README.md" -Destination "$bin\DNS-README.md"

    Set-Location -LiteralPath "$build\windows"
    [IO.File]::WriteAllText("$build\windows\manager.sha256", $managerPin)
    & .\build.cmd
    if ($LASTEXITCODE -ne 0) { throw 'Windows app build or policy tests failed' }
    Copy-Item -LiteralPath '.\dist\Zap.exe' -Destination $bin
    $tray = Read-ZapImage $desktop
    if (!$tray.Contains($workerPin) -or !$tray.Contains($managerPin) -or
        (Get-ZapHash $manager) -ne $managerPin -or (Get-ZapHash $worker) -ne $workerPin) {
        throw 'The three Windows binaries do not match'
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $name = 'Zap-Windows-x64-Live-DNS.zip'
    $zip = [IO.Compression.ZipFile]::Open("$build\$name", 'Create')
    try {
        foreach ($file in 'Zap.exe','ZapDNS.exe','ZapDNSManager.exe','README.md','DNS-README.md','NOTICE.txt') {
            $entry = $zip.CreateEntry($file)
            $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
            $source = [IO.File]::OpenRead("$bin\$file")
            try {
                $output = $entry.Open()
                try { $source.CopyTo($output) } finally { $output.Dispose() }
            } finally { $source.Dispose() }
        }
    } finally { $zip.Dispose() }
    Copy-Item -LiteralPath "$build\$name" -Destination "$dist\$name" -Force
    foreach ($file in @("$dist\$name", $worker, $manager, $desktop)) {
        Write-Output ('{0}  {1}' -f (Get-ZapHash $file), [IO.Path]::GetFileName($file))
    }
} finally {
    Pop-Location
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
}
