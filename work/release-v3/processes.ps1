# Read-only process guard. Emit only counts, never command lines or environments.
$ErrorActionPreference = 'Stop'
$scope = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:GEMINI_V3_PROCESS_SCOPE)) | ConvertFrom-Json
$rows = @(Get-CimInstance Win32_Process -Filter "Name = 'Antigravity.exe' OR Name = 'agy.exe' OR Name = 'node.exe' OR Name = 'electron.exe' OR Name = 'python.exe' OR Name = 'pythonw.exe'")
$legacy = $rows | Where-Object { $_.ProcessId -eq $scope.legacyLinksPid -and $_.Name -in @('python.exe','pythonw.exe') -and ([string]$_.CommandLine).Replace([char]92,[char]47) -match '(?:^|[\s"])[.][.]/[.][.]/link/broker[.]py(?:$|[\s"])' }
$appCount=0; $cliCount=0; $ownedCount=0; $unverifiedCount=0
foreach($row in $rows) {
    if($row.Name -eq 'Antigravity.exe'){$appCount++;continue}
    if($row.Name -eq 'agy.exe'){$cliCount++;continue}
    $command = ([string]$row.CommandLine).Replace([char]92,[char]47)
    $exe = ([string]$row.ExecutablePath).Replace([char]92,[char]47)
    if($legacy -and ($row.ProcessId -eq $legacy.ProcessId -or ($row.ProcessId -eq $legacy.ParentProcessId -and $exe -eq $scope.legacyLinksPython -and $command -match '(?:^|[\s"])[.][.]/[.][.]/link/broker[.]py(?:$|[\s"])'))){$ownedCount++;continue}
    $owned = $false
    foreach($root in $scope.roots){
        if($command.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0 -or $exe.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)){$owned=$true;break}
    }
    if($owned){$ownedCount++;continue}
    if($scope.recordedPids -contains $row.ProcessId -and !$command){$unverifiedCount++}
}
[pscustomobject]@{appCount=$appCount;cliCount=$cliCount;ownedRuntimeCount=$ownedCount;unverifiedOwnedPidCount=$unverifiedCount} | ConvertTo-Json -Compress
