# Exercise the production PowerShell functions against an in-memory adapter.
# No DNS cmdlet, registry operation, scheduled task or elevation is performed.
$ErrorActionPreference = 'Stop'
function Read-ZapScript($file) {
    $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile(
        (Join-Path $PSScriptRoot $file), [ref]$null, [ref]$errors)
    if ($errors) { throw ($errors -join '; ') }
    $ast
}
function Assert-Zap($ok, $name) {
    if (!$ok) { throw ('FAIL ' + $name) }
}
function Assert-ZapRefused([scriptblock]$check, $name) {
    try { & $check | Out-Null } catch { return }
    throw ('Expected rejection: ' + $name)
}
$inspect = Read-ZapScript inspect.ps1
$guard = Read-ZapScript guard.ps1
$automatic = Read-ZapScript automatic.ps1
$null = Read-ZapScript enroll.ps1
foreach ($ast in @($inspect,$guard)) {
    foreach ($node in $ast.EndBlock.Statements) {
        if ($node -is [Management.Automation.Language.FunctionDefinitionAst] -and
            $node.Name -in 'Get-ZapIPv6List','Get-ZapNetwork','Test-ZapListeners','Test-ZapNetwork') {
            . ([scriptblock]::Create($node.Extent.Text))
        }
    }
}
$recovery = $guard.EndBlock.Statements | Where-Object { $_.Extent.Text.StartsWith('$restore = {') }
$recoveryBlock = $recovery.Right.Expression.ScriptBlock.GetScriptBlock()
$restore = {
    $previousPath = $env:PATH
    $previousModules = $env:PSModulePath
    try { & $recoveryBlock } finally {
        $env:PATH = $previousPath
        $env:PSModulePath = $previousModules
    }
}
$activate = $guard.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.TryStatementAst] }
# Stop the production activation sequence at the readiness signal. Never run
# the event loop, process lookup, task registration or system setup code.
$steps = @()
foreach ($node in $activate.Body.Statements) {
    if ($node.Extent.Text.Contains('$ready.Set()')) { break }
    $steps += $node.Extent.Text
}
Assert-Zap ($steps.Count -ge 10) 'activation sequence extracted'
$apply = [scriptblock]::Create($steps -join [Environment]::NewLine)

$adapterID = '{0123abcd-1234-a12d-ffee-7fedcba01234}'
$adapterIndex = 7
$gateway = '192.0.2.1'
$workerID = 222
$owner = $worker = @{HasExited=$false}
$stop = [Threading.ManualResetEvent]::new($false)
$autoSession = $false
$original = '192.0.2.2,192.0.2.3'
$original6 = '2001:db8::53,fe80::53%7'
function Get-CimInstance { @{PartOfDomain=$false} }
function Get-DnsClientNrptPolicy {}
function Get-DnsClientDohServerAddress { if ($sim.doh) { @{ServerAddress=$sim.doh} } }
function Test-Path ($LiteralPath) { $LiteralPath -like '*Tcpip6*' }
function Get-NetAdapter ([switch]$IncludeHidden) {
    [pscustomobject]@{InterfaceGuid=$adapterID;ifIndex=7;Status='Up';HardwareInterface=$true;Virtual=$false}
}
function Get-NetRoute ($AddressFamily) {
    $prefix = if ($AddressFamily -eq 'IPv4') { '0.0.0.0/0' } else { '::/0' }
    @{DestinationPrefix=$prefix;InterfaceIndex=7;NextHop=$gateway}
    if ($sim.split -and $AddressFamily -eq 'IPv6') { @{DestinationPrefix='::/1';InterfaceIndex=8} }
}
function Get-NetIPInterface {}
function Get-ItemProperty ($LiteralPath) {
    $family = if ($LiteralPath -like '*Tcpip6*') { 'IPv6' } else { 'IPv4' }
    @{NameServer=$sim[$family];DhcpNameServer=$sim.auto4}
}
function Get-DnsClientServerAddress ($InterfaceIndex, $AddressFamily) {
    Assert-Zap ($InterfaceIndex -eq 7) 'unexpected adapter'
    $value = $sim[$AddressFamily]
    if (!$value) {
        $value = if ($AddressFamily -eq 'IPv6') { $sim.auto6 } else { $sim.auto4 }
    }
    [pscustomobject]@{Family=$AddressFamily;ServerAddresses=@($value -split ',')}
}
function Set-DnsClientServerAddress {
    [CmdletBinding(SupportsShouldProcess)]
    param([Parameter(ValueFromPipeline)]$InputObject,[string[]]$ServerAddresses,[switch]$ResetServerAddresses)
    process {
        Assert-Zap $sim.registered 'write before recovery registration'
        if ($sim.fail -eq $InputObject.Family) { throw 'Simulated adapter failure.' }
        $sim[$InputObject.Family] = if ($ResetServerAddresses) { '' } else { $ServerAddresses -join ',' }
        $sim.writes += $InputObject.Family
    }
}
function Get-NetUDPEndpoint ($LocalPort) {
    [pscustomobject]@{LocalAddress='127.0.0.1';OwningProcess=222}
    if ($original6) { [pscustomobject]@{LocalAddress='::1';OwningProcess=222} }
}
function Get-NetTCPConnection ($LocalPort,$State) {
    Get-NetUDPEndpoint $LocalPort | ForEach-Object {
        if ($sim.conflict -and $_.LocalAddress -eq '::1') { $_.OwningProcess = 111 }
        $_
    }
}
function Clear-DnsClientCache {}
function Register-ZapRecovery { $sim.registered = $true }
function Unregister-ScheduledTask {
    [CmdletBinding(SupportsShouldProcess)]param($TaskName,$TaskPath)
    $sim.registered = $false
}
function New-ZapFixture {
    $sim = @{auto4=$original;auto6=$original6;IPv4='';IPv6='';registered=$false;writes=@()}
    if ($wasStatic) { $sim.IPv4 = $original }
    if ($wasStatic6) { $sim.IPv6 = $original6 }
    $sim
}
Assert-Zap ((Get-ZapIPv6List @('fec0:0:0:ffff::1%7','fe80::53','fd01::3') 7 $false) -eq 'fe80::53%7,fd01::3') 'scope and placeholders'
foreach ($bad in '::','::1','::ffff:192.0.2.1','ff02::1','fe80::53%8','fd00::1%7','fd00::2;bad','fd00::1%wlan') {
    Assert-ZapRefused { Get-ZapIPv6List @($bad) 7 $false } $bad
}
foreach ($wasStatic in @($false,$true)) {
    foreach ($wasStatic6 in @($false,$true)) {
        $sim = New-ZapFixture
        $before = $sim.Clone()
        & $apply
        Assert-Zap ($sim.IPv4 -eq '127.0.0.1' -and $sim.IPv6 -eq '::1') 'dual-stack redirect'
        & $restore
        Assert-Zap (!$sim.registered -and $sim.IPv4 -eq $before.IPv4 -and $sim.IPv6 -eq $before.IPv6) 'independent restoration'
    }
}
$wasStatic = $wasStatic6 = $false
$sim = New-ZapFixture
# Exercise just the forwarding and recovery argument checks after the
# automatic task has verified the worker identity.
$tail = $automatic.Extent.Text
$offset = $tail.IndexOf('$prior = Get-ZapNetwork')
Assert-Zap ($offset -gt 0) 'automatic guard input'
$validateWorker = [scriptblock]::Create($tail.Substring($offset))
$exe = 'C:\Test Folder\ZapDNS.exe'
$workerInfo = @{ExecutablePath=$exe;CommandLine=('"'+$exe+'" -port 53 -control -upstream '+$original+','+$original6+' -dual-stack -state C:\test')}
. $validateWorker
Assert-Zap ($savedConfig.Contains($original6) -and $savedConfig.Contains('$wasStatic6 = $False')) 'automatic recovery snapshot'
$workerInfo.CommandLine = $workerInfo.CommandLine.Replace(' -dual-stack','')
Assert-ZapRefused { & $validateWorker } 'missing dual-stack flag'
$workerInfo.CommandLine = $workerInfo.CommandLine.Replace($original6,'fd01::bad -dual-stack')
Assert-ZapRefused { & $validateWorker } 'changed worker resolver'
$sim = New-ZapFixture
$sim.fail = 'IPv6'
Assert-ZapRefused { & $apply } 'failed IPv6 write'
Assert-Zap ($sim.registered -and $sim.IPv4 -eq '127.0.0.1') 'partial apply still protected'
& $restore
Assert-Zap (!$sim.registered -and !$sim.IPv4 -and !$sim.IPv6) 'rollback partial apply'
$sim = New-ZapFixture
& $apply
$sim.fail = 'IPv6'
Assert-ZapRefused { & $restore } 'retry failed restoration'
Assert-Zap ($sim.registered -and !$sim.IPv4 -and $sim.IPv6 -eq '::1') 'independent rollback on failure'
$sim.fail = ''
& $restore
Assert-Zap (!$sim.registered -and !$sim.IPv6) 'recovery retry'
$sim = New-ZapFixture
& $apply
$sim.IPv6 = '2001:db8::99'
Assert-ZapRefused { Test-ZapNetwork $true } 'network change'
& $restore
Assert-Zap ($sim.IPv6 -eq '2001:db8::99' -and !$sim.IPv4) 'external replacement preserved'
foreach ($issue in 'doh','conflict','split') {
    $sim = New-ZapFixture
    $sim[$issue] = '2001:db8::53'
    Assert-ZapRefused { & $apply } $issue
    Assert-Zap (!$sim.writes.Count) 'unsafe activation avoided'
}
$original6 = ''
$sim = New-ZapFixture
$sim.auto6 = 'fec0:0:0:ffff::1%7'
& $apply
& $restore
Assert-Zap (($sim.writes -join ',') -eq 'IPv4,IPv4') 'IPv4-only adapter unchanged'
$stop.Dispose()
Write-Output 'PASS Windows adapter validation, dual-stack activation, rollback, conflict and recovery scenarios'
