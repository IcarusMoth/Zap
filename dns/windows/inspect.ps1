$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$env:PSModulePath = $PSHOME + '\Modules'
$env:PATH = [Environment]::SystemDirectory + ';' + $PSHOME
function Get-ZapIPv6List($values, [uint32]$idx, [bool]$active) {
    # DNS servers are numeric adapter data. Only canonical literals may reach
    # the worker arguments and the independently scheduled recovery action.
    $list = @()
    foreach ($value in $values) {
        if (!$value -or $value -match '^fec0:0:0:ffff::[123](%[0-9]+)?$') { continue }
        if ($value -notmatch '\A[0-9a-f:]+(%[1-9][0-9]{0,9})?\z') { throw 'Invalid IPv6 server.' }
        $ip = [Net.IPAddress]::Parse($value)
        if ($ip.AddressFamily -ne 'InterNetworkV6') { throw 'Expected IPv6.' }
        $first = $ip.GetAddressBytes()[0]
        if ($ip.IsIPv6LinkLocal) {
            if ($ip.ScopeId -ne 0 -and $ip.ScopeId -ne $idx) { throw 'Wrong IPv6 interface.' }
            $ip.ScopeId = $idx
        } elseif ($ip.ScopeId -ne 0 -or !(($first -ge 32 -and $first -lt 64) -or
            $first -in @(252,253) -or ($active -and $ip.Equals([Net.IPAddress]::IPv6Loopback)))) {
            throw 'Requires a unicast IPv6 server on this adapter.'
        }
        $name = $ip.ToString()
        if ($name -in $list -or $list.Count -ge 8) { throw 'Duplicate or excess IPv6 servers.' }
        $list += $name
    }
    return ($list -join ',')
}

function Get-ZapNetwork([bool]$Active) {
    if ((Get-CimInstance Win32_ComputerSystem).PartOfDomain -or
        @(Get-DnsClientNrptPolicy -Effective).Count -or
        (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\DNSClient')) {
        throw 'Managed network or DNS policy detected.'
    }
    $adapters = @(Get-NetAdapter | Where-Object Status -eq 'Up')
    $routes = @(Get-NetRoute -AddressFamily IPv4 | Where-Object { $_.DestinationPrefix -in @('0.0.0.0/0','0.0.0.0/1','128.0.0.0/1') })
    if ($adapters.Count -ne 1 -or !$adapters[0].HardwareInterface -or $adapters[0].Virtual -or
        $adapters[0].InterfaceDescription -match 'VPN|TAP-|Tunnel|Wintun|WireGuard|Tailscale|AnyConnect' -or
        $routes.Count -ne 1 -or $routes[0].DestinationPrefix -ne '0.0.0.0/0' -or
        $routes[0].InterfaceIndex -ne $adapters[0].ifIndex) {
        throw 'Requires one physical IPv4 connection and no active VPN or virtual adapters.'
    }
    $idx = $adapters[0].ifIndex
    $other = @(Get-NetIPInterface -AddressFamily IPv4 | Where-Object {
        $_.ConnectionState -eq 'Connected' -and $_.InterfaceIndex -ne 1 -and $_.InterfaceIndex -ne $idx
    })
    if ($other.Count) { throw 'Another connection or VPN is active.' }
    $id = ([guid]$adapters[0].InterfaceGuid).ToString('B')
    $v6 = (Get-DnsClientServerAddress -InterfaceIndex $idx -AddressFamily IPv6).ServerAddresses
    $servers6 = Get-ZapIPv6List $v6 $idx $Active
    $manual6 = ''
    $key6 = 'HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip6\Parameters\Interfaces\' + $id
    if ($servers6 -or (Test-Path -LiteralPath $key6)) {
        $saved6 = ([string](Get-ItemProperty -LiteralPath $key6).NameServer).Trim()
        $manual6 = Get-ZapIPv6List ($saved6 -split '[,; ]+') $idx $Active
        if ($saved6 -and (!$manual6 -or $manual6 -ne $servers6)) { throw 'Ambiguous IPv6 DNS settings.' }
    }
    if ($servers6) {
        $routes6 = @(Get-NetRoute -AddressFamily IPv6 | Where-Object {
            $_.DestinationPrefix -in @('::/0','::/1','8000::/1')
        })
        if (@($routes6 | Where-Object { $_.InterfaceIndex -ne $idx -or $_.DestinationPrefix -ne '::/0' }).Count) {
            throw 'Split IPv6 routing is unsupported.'
        }
    }
    $tcp = Get-ItemProperty -LiteralPath ('HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\' + $id)
    $servers = ((Get-DnsClientServerAddress -InterfaceIndex $idx -AddressFamily IPv4).ServerAddresses -join ',')
    $manual = (([string]$tcp.NameServer).Trim() -split '[,; ]+' -join ',')
    $dhcp = (([string]$tcp.DhcpNameServer).Trim() -split '[,; ]+' -join ',')
    if (!$servers -or ($manual -and $manual -ne $servers) -or (!$manual -and $servers -ne $dhcp)) {
        throw 'DNS configuration is ambiguous.'
    }
    $testServers = $servers + ',' + $servers6
    if ($Active) { $testServers = $original + ',' + $original6 }
    $doh = 'HKLM:\SYSTEM\CurrentControlSet\Services\Dnscache\InterfaceSpecificParameters\' + $id + '\DohInterfaceSettings'
    if ((Test-Path -LiteralPath $doh) -or
        ((Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\Dnscache\Parameters').EnableAutoDoh -gt 0)) {
        throw 'Encrypted DNS settings detected.'
    }
    if (Get-Command -Name Get-DnsClientDohServerAddress -CommandType Function,Cmdlet -ErrorAction SilentlyContinue) {
        $addresses = @($testServers -split ',' | Where-Object { $_ } | ForEach-Object { ($_ -split '%')[0] })
        if (@(Get-DnsClientDohServerAddress | Where-Object { ([Net.IPAddress]$_.ServerAddress).ToString() -in $addresses }).Count) {
            throw 'A configured DNS server has an encrypted DNS template.'
        }
    }
    [pscustomobject]@{
        ID = $id
        Servers = $servers
        Static = [bool]$manual
        Servers6 = $servers6
        Static6 = [bool]$manual6
        Gateway = $routes[0].NextHop
        DHCP = $dhcp
        Index = $idx
    }
}
