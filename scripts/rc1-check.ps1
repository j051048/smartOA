#requires -Version 7.2
# Synthetic Windows fixtures only. Never switch an existing school or daily pilot.
[CmdletBinding()]
param([switch]$SkipSchool,[string]$Compose)
$ErrorActionPreference='Stop'
$previous=$env:CAMPUS_RC_VERIFY
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    $proof=& node.exe scripts/release-baseline.mjs --clean
    if($LASTEXITCODE){throw 'Expected a clean release checkout.'}
    $version=$proof|ConvertFrom-Json
    $env:CAMPUS_RC_VERIFY='1'
    $id='rc1-'+$version.commit.Substring(0,10)+'-'+[guid]::NewGuid().ToString('N').Substring(0,8)
    Write-Host "Checking $($version.release) commit $($version.commit) with bundle $id"
    if($Compose){
        & python -B scripts/container-check.py --compose $Compose
        if($LASTEXITCODE){throw 'Offline Compose check failed.'}
    }else{ Write-Host 'PENDING Compose configuration. Supply -Compose or run on Linux CI.' }
    if(!$SkipSchool){
        & pwsh.exe -NoProfile -File scripts/school-migrate.test.ps1 -GrantsOnly
        if($LASTEXITCODE){throw 'Application privilege rehearsal failed.'}
        & pwsh.exe -NoProfile -File scripts/school-migrate.test.ps1 -RcUpgrades
        if($LASTEXITCODE){throw 'Upgrade rehearsal failed.'}
    }else{Write-Host 'PENDING school, backup and privilege checks.'}
    & "$PSScriptRoot/pilot-check.ps1" -Phase All -ReleaseId $id -WithSchool:(!$SkipSchool)
    $after=& node.exe scripts/release-baseline.mjs --clean
    if($LASTEXITCODE -or $after -cne $proof){throw 'Source changed during the rehearsal.'}
    & node.exe scripts/pilot-package.mjs verify $id
    if($LASTEXITCODE){throw 'Final manifest check failed.'}
    Write-Host "PASS Windows offline suite $id. Docker, devices, school network and offsite recovery are separate."
} finally {
    $env:CAMPUS_RC_VERIFY=$previous
    Pop-Location
}
