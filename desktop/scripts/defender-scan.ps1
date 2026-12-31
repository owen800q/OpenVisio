# Has Microsoft Defender check files the way it checks a download on someone's computer: newest
# definitions, and the files marked as coming from the internet. Fails if it finds anything, or
# if Defender cannot run. The cloud check takes a while to start on a test machine; the last line
# says if it was used. Meant for a throwaway machine.
param([Parameter(Mandatory)][string[]]$Path)
$ErrorActionPreference = "Stop"
$tool = "$env:ProgramFiles\Windows Defender\MpCmdRun.exe"
Set-Service WinDefend -StartupType Automatic -ErrorAction SilentlyContinue
Start-Service WinDefend -ErrorAction SilentlyContinue
Set-MpPreference -MAPSReporting Advanced -SubmitSamplesConsent NeverSend -CloudBlockLevel High -CloudExtendedTimeout 50 -DisableRealtimeMonitoring $false -DisableIOAVProtection $false -DisableBlockAtFirstSeen $false -PUAProtection Enabled
# Test machines exclude whole drives, which would make every scan pass.
foreach ($kind in "ExclusionPath", "ExclusionProcess", "ExclusionExtension") {
  $values = (Get-MpPreference).$kind
  if ($values) { $arguments = @{ $kind = $values }; Remove-MpPreference @arguments }
}
& $tool -SignatureUpdate | Out-Host
$cloud = $false
for ($i = 0; $i -lt 12 -and -not $cloud; $i++) {
  if ($i) { Start-Sleep 10 }
  $answer = & $tool -ValidateMapsConnection
  $cloud = $LASTEXITCODE -eq 0
}
$answer | Out-Host
$status = Get-MpComputerStatus
Write-Host "engine $($status.AMEngineVersion), definitions $($status.AntivirusSignatureVersion) from $($status.AntivirusSignatureLastUpdated), real-time $($status.RealTimeProtectionEnabled), cloud check $cloud, preference $((Get-MpPreference).MAPSReporting), mode $($status.AMRunningMode)"

# Proves that a scan here can find something: the industry's harmless test file.
$probe = Join-Path $env:RUNNER_TEMP "probe.txt"
[System.IO.File]::WriteAllText($probe, 'X5O!P%@AP[4\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*')
& $tool -Scan -ScanType 3 -File $probe -DisableRemediation | Out-Null
$found = $LASTEXITCODE -eq 2 -or -not (Test-Path $probe)
Write-Host "finds the test file: $found"
Remove-Item $probe -ErrorAction SilentlyContinue
if (-not $found) { throw "Defender does not work on this machine, so its result would mean nothing." }

$bad = @()
foreach ($file in $Path) {
  $file = (Resolve-Path $file).Path
  Set-Content -Path $file -Stream Zone.Identifier -Value "[ZoneTransfer]", "ZoneId=3"
  Write-Host "== $file $((Get-FileHash $file).Hash)"
  & $tool -Scan -ScanType 3 -File $file -DisableRemediation | Out-Host
  if ($LASTEXITCODE -ne 0) { $bad += $file }
}
Get-MpThreat | Where-Object ThreatName -notlike "*EICAR*" | Format-List ThreatName, SeverityID, Resources | Out-Host
if ($bad) { throw "Defender flags: $($bad -join ', ')" }
Write-Host "Defender finds nothing$(if (-not $cloud) { ', but its cloud check could not be used here' })."
exit 0
