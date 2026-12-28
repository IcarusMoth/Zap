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
    $v4 = Get-DnsClientServerAddress -InterfaceIndex $index -AddressFamily IPv4
    $key = 'HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\' + $adapterID
    $saved = ([string](Get-ItemProperty -LiteralPath $key).NameServer).Trim()
    if ($saved -eq '127.0.0.1') {
        if ($wasStatic) {
            $v4 | Set-DnsClientServerAddress -ServerAddresses ($original -split ',') -Confirm:$false
        } else {
            $v4 | Set-DnsClientServerAddress -ResetServerAddresses -Confirm:$false
        }
        $actual = (([string](Get-ItemProperty -LiteralPath $key).NameServer).Trim() -split '[,; ]+' -join ',')
        if (($wasStatic -and $actual -ne $original) -or (!$wasStatic -and $actual)) {
            throw 'DNS restoration is pending.'
        }
        Clear-DnsClientCache
    }
    $checked = Get-DnsClientServerAddress -InterfaceIndex $index -AddressFamily IPv4
    if ('127.0.0.1' -in $checked.ServerAddresses) { throw 'DNS restoration is pending.' }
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
    if ($udp.Count -ne 1 -or $tcp.Count -ne 1) { throw 'Conflicting DNS listeners.' }
    foreach ($socket in ($udp + $tcp)) {
        if ($socket.LocalAddress -ne '127.0.0.1' -or $socket.OwningProcess -ne $workerID) {
            throw 'Unexpected port owner.'
        }
    }
}
function Test-ZapNetwork([bool]$active) {
    if ($autoSession -and (Get-ItemProperty -LiteralPath $autoKey -Name Enabled).Enabled -ne 1) {
        throw 'Automatic mode is off.'
    }
    $now = Get-ZapNetwork $active
    if ($now.ID -ne $adapterID -or $now.Gateway -ne $gateway -or $now.Index -ne $adapterIndex -or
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
    $v4 = Get-DnsClientServerAddress -InterfaceIndex $adapterIndex -AddressFamily IPv4
    if (($v4.ServerAddresses -join ',') -ne $original -or $owner.HasExited -or $worker.HasExited -or $stop.WaitOne(0)) {
        throw 'The network or application changed.'
    }
    $v4 | Set-DnsClientServerAddress -ServerAddresses '127.0.0.1' -Confirm:$false
    Clear-DnsClientCache
    Test-ZapNetwork $true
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
