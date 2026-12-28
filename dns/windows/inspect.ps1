$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$env:PSModulePath = $PSHOME + '\Modules'
$env:PATH = [Environment]::SystemDirectory + ';' + $PSHOME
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
    if (@($v6 | Where-Object { $_ -and $_ -notmatch '^fec0:0:0:ffff::[123](%[0-9]+)?$' }).Count) {
        throw 'An active IPv6 DNS server is configured.'
    }
    $tcp = Get-ItemProperty -LiteralPath ('HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\' + $id)
    $servers = ((Get-DnsClientServerAddress -InterfaceIndex $idx -AddressFamily IPv4).ServerAddresses -join ',')
    $manual = (([string]$tcp.NameServer).Trim() -split '[,; ]+' -join ',')
    $dhcp = (([string]$tcp.DhcpNameServer).Trim() -split '[,; ]+' -join ',')
    if (!$servers -or ($manual -and $manual -ne $servers) -or (!$manual -and $servers -ne $dhcp)) {
        throw 'DNS configuration is ambiguous.'
    }
    $testServers = $servers
    if ($Active) { $testServers = $original }
    $doh = 'HKLM:\SYSTEM\CurrentControlSet\Services\Dnscache\InterfaceSpecificParameters\' + $id + '\DohInterfaceSettings'
    if ((Test-Path -LiteralPath $doh) -or
        ((Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\Dnscache\Parameters').EnableAutoDoh -gt 0)) {
        throw 'Encrypted DNS settings detected.'
    }
    if (Get-Command -Name Get-DnsClientDohServerAddress -CommandType Function,Cmdlet -ErrorAction SilentlyContinue) {
        if (@(Get-DnsClientDohServerAddress | Where-Object { $_.ServerAddress -in ($testServers -split ',') }).Count) {
            throw 'A configured DNS server has an encrypted DNS template.'
        }
    }
    [pscustomobject]@{
        ID = $id
        Servers = $servers
        Static = [bool]$manual
        Gateway = $routes[0].NextHop
        DHCP = $dhcp
        Index = $idx
    }
}
