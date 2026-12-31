$autoSession = $true
$autoKey = 'Registry::HKEY_USERS\' + $enrolledSID + '\Software\Zap\DNS'
if ((Get-ItemProperty -LiteralPath $autoKey -Name Enabled).Enabled -ne 1) { throw 'Automatic mode is off.' }

function Get-ZapProcess([uint32]$number, [string]$name, [string]$digest) {
    $process = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId=' + $number)
    if (!$process -or $process.Name -ne $name -or
        (Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid).Sid -ne $enrolledSID) {
        throw 'Unexpected worker or manager identity.'
    }
    $path = [string]$process.ExecutablePath
    if ($path -notmatch '^[a-z]:\\' -or [IO.Path]::GetFileName($path) -ne $name) {
        throw 'A local executable is required.'
    }
    $drive = New-Object 'System.IO.DriveInfo' -ArgumentList ($path.Substring(0,1))
    if ($drive.DriveType -ne 'Fixed') { throw 'Local drive required.' }
    $folder = [IO.Directory]::GetParent($path)
    while ($folder) {
        if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Local folders required.' }
        $folder = $folder.Parent
    }
    $file = Get-Item -LiteralPath $path
    if ($file.Length -gt 33554432 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash -ne $digest) {
        throw 'Re-enable to approve this Zap build.'
    }
    return $process
}

$udp = @(Get-NetUDPEndpoint -LocalPort 53 | Where-Object LocalAddress -eq '127.0.0.1')
if ($udp.Count -ne 1 -or $udp[0].LocalAddress -ne '127.0.0.1') { throw 'Unexpected UDP port owner.' }
$workerID = [uint32]$udp[0].OwningProcess
$workerInfo = Get-ZapProcess $workerID 'ZapDNS.exe' $workerHash
$ownerID = [uint32]$workerInfo.ParentProcessId
$managerInfo = Get-ZapProcess $ownerID 'ZapDNSManager.exe' $managerHash
if ($managerInfo.SessionId -ne $workerInfo.SessionId -or $managerInfo.SessionId -eq 0 -or
    $managerInfo.CreationDate -gt $workerInfo.CreationDate) { throw 'Session mismatch.' }

$prior = Get-ZapNetwork $false
$original = [string]$prior.Servers
$adapterID = ([guid]$prior.ID).ToString('B')
$adapterIndex = [uint32]$prior.Index
$gateway = [string]$prior.Gateway
$wasStatic = [bool]$prior.Static
$original6 = [string]$prior.Servers6
$wasStatic6 = [bool]$prior.Static6
$expected = $original
if ($original6) { $expected += ',' + $original6 + ' -dual-stack' }
# Match the actual flags immediately after the verified worker path. Never
# accept a second, unrelated group of flags inside a path or extra arguments.
$pattern = '\A(?:' + [char]34 + '([^' + [char]34 + ']+)' + [char]34 + '|(\S+)) -port 53 -control -upstream ([0-9a-fA-F.,:%]+(?: -dual-stack)?) -state '
$forwarding = [regex]::Match($workerInfo.CommandLine,$pattern)
if ($original -notmatch '^[0-9.]+(,[0-9.]+){0,7}$' -or
    !$forwarding.Success -or ($forwarding.Groups[1].Value + $forwarding.Groups[2].Value) -ne $workerInfo.ExecutablePath -or
    $forwarding.Groups[3].Value -cne $expected) { throw 'Unexpected forwarding configuration.' }
foreach ($server in ($original -split ',')) {
    $ip = [Net.IPAddress]::Parse($server)
    if ($ip.AddressFamily -ne 'InterNetwork' -or $ip.ToString() -ne $server -or
        [Net.IPAddress]::IsLoopback($ip) -or $ip.GetAddressBytes()[0] -eq 0 -or
        $ip.GetAddressBytes()[0] -ge 224 -or $server -like '169.254.*') { throw 'Not an eligible upstream.' }
}
$savedConfig = '$adapterID = ''' + $adapterID + '''; $original = ''' + $original + '''; $wasStatic = $' + $wasStatic + '; '
$savedConfig += '$original6 = ''' + $original6 + '''; $wasStatic6 = $' + $wasStatic6 + '; '
