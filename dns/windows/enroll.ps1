$ErrorActionPreference = 'Stop'
$env:PSModulePath = $PSHOME + '\Modules'
$env:PATH = [Environment]::SystemDirectory + ';' + $PSHOME
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$folder = $service.GetFolder('\')
$name = 'Zap DNS Automatic ' + $enrolledSID
$label = 'Zap DNS settings guard for ' + $enrolledSID
$existing = @($folder.GetTasks(1) | Where-Object Name -eq $name)
if ($existing.Count) {
    if ($existing.Count -ne 1 -or $existing[0].Definition.RegistrationInfo.Description -ne $label) {
        throw 'The task name is already in use.'
    }
    if ($existing[0].State -eq 4) { throw 'Stop automatic DNS before changing registration.' }
    $folder.DeleteTask($name,0)
}
if ($removeOnly) { exit 0 }

$definition = $service.NewTask(0)
$definition.RegistrationInfo.Description = $label
$definition.Settings.AllowDemandStart = $true
$definition.Settings.DisallowStartIfOnBatteries = $false
$definition.Settings.StopIfGoingOnBatteries = $false
$definition.Settings.ExecutionTimeLimit = 'PT0S'
$definition.Settings.MultipleInstances = 2
$action = $definition.Actions.Create(0)
$action.Path = $PSHOME + '\powershell.exe'
$action.WorkingDirectory = $PSHOME
$expected = '-NoProfile -NonInteractive -Command ' + [char]34 + $body + [char]34
$action.Arguments = $expected
$acl = 'O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGX;;;' + $enrolledSID + ')'
$registered = $folder.RegisterTaskDefinition($name, $definition, 2, 'SYSTEM', $null, 5, $acl)
$actual = $registered.Definition.Actions.Item(1)
if ($actual.Path -ne $action.Path -or $actual.Arguments.Replace([string][char]13,'') -cne $expected.Replace([string][char]13,'')) {
    $folder.DeleteTask($name,0)
    throw 'Windows did not save the complete DNS action.'
}
