$taskName = 'Zap DNS Recovery'
$prefix = 'Local\Zap.DNS.'
if ($autoSession) { $prefix = 'Global\Zap.DNS.' + $ownerID + '.' }
$stop = [Threading.EventWaitHandle]::OpenExisting($prefix + 'Stop.v1')
$ready = [Threading.EventWaitHandle]::OpenExisting($prefix + 'Ready.v1')
$done = [Threading.EventWaitHandle]::OpenExisting($prefix + 'Restored.v1')
if ($autoSession) {
    $pulse = [Threading.EventWaitHandle]::OpenExisting($prefix + 'Pulse.v1')
    $closed = [Threading.EventWaitHandle]::OpenExisting($prefix + 'Closed.v1')
}
$owner = Get-Process -Id $ownerID
$worker = Get-Process -Id $workerID
$restore = {
    $ErrorActionPreference = 'Stop'
    $env:PSModulePath = $PSHOME + '\Modules'
    $env:PATH = [Environment]::SystemDirectory + ';' + $PSHOME
    $adapter = @(Get-NetAdapter -IncludeHidden | Where-Object { ([guid]$_.InterfaceGuid) -eq [guid]$adapterID })
    if ($adapter.Count -ne 1) { throw 'Original adapter is unavailable.' }
    $index = $adapter[0].ifIndex
    # This block also runs by itself after a crash. Attempt both restorations
    # even if one fails. Never replace a newer administrator configuration.
    function Restore-ZapFamily($family, $service, $loop, $prior, $manual) {
        $key = 'HKLM:\SYSTEM\CurrentControlSet\Services\' + $service + '\Parameters\Interfaces\' + $adapterID
        $record = Get-DnsClientServerAddress -InterfaceIndex $index -AddressFamily $family
        $saved = ([string](Get-ItemProperty -LiteralPath $key).NameServer).Trim()
        if (($family -eq 'IPv4' -and $saved -eq '127.0.0.1') -or
            ($family -eq 'IPv6' -and $saved -and $saved -notmatch '[,; ]' -and [ipaddress]$saved -eq [ipaddress]'::1')) {
            if ($manual) {
                $values = $prior -split ','
                if ($family -eq 'IPv6') {
                    $values = @($values | ForEach-Object { $_ -replace '%[0-9]+$', ('%' + $index) })
                }
                $record | Set-DnsClientServerAddress -ServerAddresses $values -Confirm:$false
            } else {
                $record | Set-DnsClientServerAddress -ResetServerAddresses -Confirm:$false
            }
            $actual = ([string](Get-ItemProperty -LiteralPath $key).NameServer).Trim()
            if (!$manual -and $actual) { throw 'Automatic DNS restoration is pending.' }
            if ($manual) {
                $current = @($actual -split '[,; ]+' | ForEach-Object { ([ipaddress]$_).ToString() -replace '%[0-9]+$','' })
                if (($current -join ',') -ne ($prior -replace '%[0-9]+','')) { throw 'Static DNS restoration is pending.' }
            }
            Clear-DnsClientCache
        }
        $checked = Get-DnsClientServerAddress -InterfaceIndex $index -AddressFamily $family
        if ($loop -in $checked.ServerAddresses) { throw 'DNS restoration is pending.' }
    }
    $pending = $false
    if ($original6) {
        try { Restore-ZapFamily IPv6 Tcpip6 '::1' $original6 $wasStatic6 } catch { $pending = $true }
    }
    try { Restore-ZapFamily IPv4 Tcpip '127.0.0.1' $original $wasStatic } catch { $pending = $true }
    if ($pending) { throw 'DNS restoration is pending.' }
    Unregister-ScheduledTask -TaskName 'Zap DNS Recovery' -TaskPath '\' -Confirm:$false
}
function Register-ZapRecovery {
    $scheduler = New-Object -ComObject 'Schedule.Service'
    $scheduler.Connect()
    $definition = $scheduler.NewTask(0)
    $definition.RegistrationInfo.Description = 'Restore the original DNS settings if Zap exits unexpectedly.'
    $definition.Settings.DisallowStartIfOnBatteries = $false
    $definition.Settings.StopIfGoingOnBatteries = $false
    $definition.Settings.StartWhenAvailable = $true
    $definition.Settings.ExecutionTimeLimit = 'PT2M'
    $boot = $definition.Triggers.Create(8)
    $boot.Delay = 'PT10S'
    $watch = $definition.Triggers.Create(1)
    $watch.StartBoundary = (Get-Date).AddMinutes(1).ToString('s')
    $watch.Repetition.Interval = 'PT1M'
    $action = $definition.Actions.Create(0)
    $action.Path = $PSHOME + '\powershell.exe'
    $action.WorkingDirectory = $PSHOME
    $stamp = (Get-Process -Id $PID).StartTime.ToFileTimeUtc()
    $head = '$guard = Get-Process -Id ' + $PID + ' -ErrorAction SilentlyContinue; if ($guard -and $guard.StartTime.ToFileTimeUtc() -eq ' + $stamp + ') { exit 0 }; '
    $action.Arguments = '-NoProfile -NonInteractive -Command ' + [char]34 + $head + $savedConfig + $restore.ToString() + [char]34
    if ($action.Arguments.Length -gt 30000) { throw 'Unexpected recovery command length.' }
    $folder = $scheduler.GetFolder('\')
    $acl = 'O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)'
    $null = $folder.RegisterTaskDefinition($taskName, $definition, 2, 'SYSTEM', $null, 5, $acl)
}
function Test-ZapListeners {
    $udp = @(Get-NetUDPEndpoint -LocalPort 53)
    $tcp = @(Get-NetTCPConnection -LocalPort 53 -State Listen)
    $expected = @('127.0.0.1')
    if ($original6) { $expected += '::1' }
    foreach ($sockets in @($udp, $tcp)) {
        if ($sockets.Count -ne $expected.Count) { throw 'Conflicting DNS listeners.' }
        foreach ($address in $expected) {
            if (@($sockets | Where-Object { $_.LocalAddress -eq $address -and $_.OwningProcess -eq $workerID }).Count -ne 1) {
                throw 'Unexpected port owner.'
            }
        }
    }
}
function Test-ZapNetwork([bool]$active) {
    if ($autoSession -and (Get-ItemProperty -LiteralPath $autoKey -Name Enabled).Enabled -ne 1) {
        throw 'Automatic mode is off.'
    }
    $now = Get-ZapNetwork $active
    $expect6 = $original6
    $static6 = $wasStatic6
    if ($active -and $original6) { $expect6 = '::1'; $static6 = $true }
    if ($now.ID -ne $adapterID -or $now.Gateway -ne $gateway -or $now.Index -ne $adapterIndex -or
        $now.Servers6 -ne $expect6 -or $now.Static6 -ne $static6 -or
        (!$active -and ($now.Servers -ne $original -or $now.Static -ne $wasStatic)) -or
        ($active -and ($now.Servers -ne '127.0.0.1' -or !$now.Static)) -or
        (!$wasStatic -and $now.DHCP -ne $original)) { throw 'The network changed.' }
}
$armed = $false
$code = 0
try {
    Test-ZapNetwork $false
    Test-ZapListeners
    if ($owner.HasExited -or $worker.HasExited -or $stop.WaitOne(0)) { throw 'Start cancelled.' }
    Register-ZapRecovery
    $armed = $true
    Test-ZapNetwork $false
    Test-ZapListeners
    $v4 = Get-DnsClientServerAddress -InterfaceIndex $adapterIndex -AddressFamily IPv4
    if (($v4.ServerAddresses -join ',') -ne $original -or $owner.HasExited -or $worker.HasExited -or $stop.WaitOne(0)) {
        throw 'The network or application changed.'
    }
    $v4 | Set-DnsClientServerAddress -ServerAddresses '127.0.0.1' -Confirm:$false
    if ($original6) {
        $v6 = Get-DnsClientServerAddress -InterfaceIndex $adapterIndex -AddressFamily IPv6
        if ((Get-ZapIPv6List $v6.ServerAddresses $adapterIndex $false) -ne $original6 -or
            $owner.HasExited -or $worker.HasExited -or $stop.WaitOne(0)) { throw 'The IPv6 network changed.' }
        $v6 | Set-DnsClientServerAddress -ServerAddresses '::1' -Confirm:$false
    }
    Clear-DnsClientCache
    Test-ZapNetwork $true
    Test-ZapListeners
    $null = $ready.Set()
    $next = [datetime]::UtcNow.AddSeconds(15)
    while (!$owner.HasExited -and !$worker.HasExited -and !$stop.WaitOne(1000)) {
        if ($autoSession) { $null = $pulse.Set() }
        if ([datetime]::UtcNow -ge $next) {
            Test-ZapNetwork $true
            Test-ZapListeners
            $next = [datetime]::UtcNow.AddSeconds(15)
        }
    }
    if ($worker.HasExited) { $code = 4 }
} catch {
    $code = 2
} finally {
    if ($armed) {
        try { & $restore; $null = $done.Set() } catch { $code = 3 }
    }
    if ($autoSession) { $null = $closed.Set() }
}
exit $code
