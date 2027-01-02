#requires -Version 7.2
# Only the dedicated performance fixture. Reuse the locally built Java artifact.
[CmdletBinding()]
param([switch]$Large,[switch]$SustainedOnly,[switch]$Baseline,[switch]$ProfileOnly,[switch]$People,[switch]$Peak,[ValidateRange(0,60)][int]$Minutes=0)
$ErrorActionPreference='Stop'
. "$PSScriptRoot/test-lifecycle.ps1"
Write-CampusTestSpaceWarning
if(@($Baseline,$ProfileOnly,$People,$Peak | Where-Object { $_ }).Count -gt 1){
    throw 'Choose one load scenario per run.'
}
if($SustainedOnly -and ($Minutes -lt 1 -or $Baseline -or $ProfileOnly -or $People -or $Peak)){throw 'Choose a standalone sustained interval of 1 to 60 minutes.'}
if($Large -and !$Peak -and !$SustainedOnly){throw 'Use -Large with -Peak or -SustainedOnly'}
if($Minutes -gt 0 -and !$Peak -and !$SustainedOnly){throw 'Use -Peak when requesting a sustained interval.'}
Push-Location (Split-Path $PSScriptRoot -Parent)
$mysql=Join-Path $PSScriptRoot 'mysql.ps1'
$lease=$null
try {
    $jar=if($Baseline){'.local/verification/release/bundles/rc3-8256330/api.jar'}else{'.local/verification/release/target/campus-api.jar'}
    if(!(Test-Path -LiteralPath $jar)){throw 'Build the release test JAR first. Baseline requires the retained RC3 bundle.'}
    if(!$Baseline -and !(Test-Path -LiteralPath 'apps/web/dist/index.html')){throw 'Build the Web assets first.'}
    # Protect fixture startup and the compiled JAR/Web from concurrent rebuilds.
    try { $lease=[IO.File]::Open((Join-Path (Get-Location) '.local/verification/pilot-check.lock'),'OpenOrCreate','ReadWrite','None') }
    catch [IO.IOException] { throw 'Another local build or acceptance run is using these files.' }
    if($SustainedOnly){
        Copy-Item -LiteralPath $jar -Destination '.local/verification/scale/sustained-api.jar'
    }
    if(((& $mysql -Action status -ScaleTest) 6>&1|Out-String) -notmatch 'Campus MySQL is not running'){throw 'Scale fixture in use'}
    & $mysql -Action start -ScaleTest
    try {
        if($SustainedOnly){ & node.exe scripts/scale-check.mjs --sustained-only --minutes=$Minutes }
        elseif($Baseline){ & node.exe scripts/scale-check.mjs '--baseline' }
        elseif($ProfileOnly){ & node.exe scripts/scale-check.mjs --profile }
        elseif($People){ & node.exe scripts/scale-check.mjs --people }
        elseif($Large){ & node.exe scripts/scale-check.mjs --peak --large --minutes=$Minutes }
        elseif($Peak){ & node.exe scripts/scale-check.mjs --peak --minutes=$Minutes }
        else { & node.exe scripts/scale-check.mjs }
        if($LASTEXITCODE){throw 'Performance rehearsal failed'}
    } finally { & $mysql -Action stop -ScaleTest }
} finally {
    if($lease){$lease.Dispose()}
    Pop-Location
    Write-CampusTestSpaceWarning
}
