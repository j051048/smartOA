#requires -Version 7.2
# Offline Windows regression runner. Existing daily DB and service ports are never chosen as targets.
[CmdletBinding()]
param([ValidateSet('All','Build','Office','Finance','Formal','Accounts','Release')][string]$Phase='All',[switch]$WithSchool,
      [ValidatePattern('\A[A-Za-z0-9][A-Za-z0-9_-]{0,39}\z')][string]$ReleaseId=('pilot-'+(Get-Date -Format yyyyMMdd-HHmmss)))
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
. "$PSScriptRoot/test-lifecycle.ps1"
Write-CampusTestSpaceWarning
$logDir=Join-Path $root ('.local/verification/runs/'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $logDir
$history=[Collections.Generic.List[object]]::new()
$started=[Collections.Generic.List[string]]::new()
$mysql=Join-Path $PSScriptRoot 'mysql.ps1'
# The miniapp compiler recreates dist in place. Do not run another phase against a partial bundle.
$lockPath=Join-Path $root '.local/verification/pilot-check.lock'
try { $lease=[IO.File]::Open($lockPath,'OpenOrCreate','ReadWrite','None') }
catch [IO.IOException] { throw "Cannot lock $lockPath. Finish any other pilot-check run before starting this phase." }
$old=@{}
foreach ($key in 'CAMPUS_QA_BUILD','CAMPUS_SCHEMA_CHECK','CAMPUS_RELEASE_QA','CAMPUS_PORT','CAMPUS_PROJECT_CODE'){
    $old[$key]=[Environment]::GetEnvironmentVariable($key)
    [Environment]::SetEnvironmentVariable($key,$null)
}
$env:CAMPUS_SCHEMA_CHECK='1'
$env:CAMPUS_QA_BUILD='release'
# A status reader on Windows can briefly lock the last complete summary.
# Publish a complete replacement, with bounded retries for a sharing violation.
function Write-PilotSummary {
    $target=Join-Path $logDir 'summary.json'
    $pending=Join-Path $logDir 'summary.pending'
    ConvertTo-Json -InputObject $history -Depth 4 | Set-Content -LiteralPath $pending -Encoding utf8
    for($attempt=0;;$attempt++){
        try { [IO.File]::Move($pending,$target,$true); return }
        catch [UnauthorizedAccessException],[IO.IOException] {
            # Windows may return ACCESS_DENIED for a destination opened without sharing delete.
            if ($attempt -ge 20 -or ($_.Exception.GetBaseException().HResult -band 65535) -notin 5,32,33) { throw }
            Start-Sleep -Milliseconds 100
        }
    }
}
function Invoke-PilotGate([string]$Name,[string]$Command,[string[]]$Parameters){
    Write-CampusTestSpaceWarning
    $file=Join-Path $logDir "$Name.log"
    $watch=[Diagnostics.Stopwatch]::StartNew()
    Write-Host "RUN $Name"
    & $Command @Parameters *> $file
    $rc=$LASTEXITCODE
    $history.Add([ordered]@{case=$Name;exit=$rc;seconds=[math]::Round($watch.Elapsed.TotalSeconds,2)})
    Write-PilotSummary
    if($rc -ne 0){throw "$Name failed ($rc). Details: $file"}
    Write-Host "PASS $Name"
}
function Start-PilotFixture([string]$Kind){
    if($Kind -notin 'WechatTest','DraftTest','FlowTest','PreviewTest','FormalTest','ReviewTest','ReleaseTest'){throw 'Test instance required'}
    $opts=@{}; $opts[$Kind]=$true
    $before=(& $mysql -Action status @opts 6>&1 | Out-String)
    if($before -match 'Campus MySQL is not running'){$started.Add($Kind)}
    & $mysql -Action start @opts
}
function Invoke-PilotScenario([string]$Name,[string[]]$Flags=@()){
    Invoke-PilotGate ($Name+($Flags -join '')) node.exe (@("scripts/$Name.mjs")+$Flags)
}
Push-Location -LiteralPath $root
try{
    Write-Host "Logs: $logDir"
    if ($Phase -in 'All','Build'){
        Invoke-PilotGate 'offline-build' pwsh.exe @('-NoProfile','-File','scripts/build.ps1','-Offline','-ReleaseTest')
        Invoke-PilotGate 'company-build' npm.cmd @('--prefix','apps/web','run','build:company')
        Invoke-PilotGate 'school-service-ui' node.exe @('scripts/school-service-ui.mjs')
        Invoke-PilotGate 'school-settings-ui' node.exe @('apps/web/tests/school-settings-ui.mjs')
        Invoke-PilotGate 'payment-exceptions-ui' node.exe @('apps/web/tests/payment-exceptions-ui.mjs')
        Invoke-PilotGate 'company-demo' node.exe @('scripts/company-demo.mjs','--self-test')
        Invoke-PilotGate 'company-https' node.exe @('scripts/company-https-check.mjs')
        Invoke-PilotGate 'company-gateway-probe' node.exe @('scripts/company-gateway-probe.mjs')
        Invoke-PilotGate 'school-wizard-ui' node.exe @('scripts/school-wizard-ui.mjs')
        Invoke-PilotGate 'company-package-ui' node.exe @('scripts/company-package-ui.mjs')
        Invoke-PilotGate 'company-mfa-ui' node.exe @('scripts/company-mfa-ui.mjs')
        Invoke-PilotGate 'company-ui' node.exe @('scripts/company-ui.mjs')
        # The fast Python suite skips PDF rendering and real inference without the isolated OCR runtime.
        Invoke-PilotGate 'ocr-smoke' pwsh.exe @('-NoProfile','-File','scripts/setup-ocr.ps1','-Offline','-Smoke')
        Invoke-PilotGate 'wechat-package' npm.cmd @('--prefix','apps/miniapp','run','check:mp-weixin')
        Invoke-PilotGate 'invoice-mobile' node.exe @('apps/miniapp/scripts/invoice-editor-ui.mjs')
        Invoke-PilotGate 'meeting-qr' node.exe @('apps/miniapp/scripts/qr-regression.mjs')
        Invoke-PilotGate 'qa' node.exe @('--experimental-strip-types','--test','qa/tests/*.test.mjs','scripts/*.test.mjs')
        # Git for Windows keeps OpenSSL outside PATH. Enable the two disposable
        # CA/hostname checks for this subprocess only, including offline builds.
        $originalPath=$env:PATH
        try {
            if (!(Get-Command openssl.exe -CommandType Application -ErrorAction SilentlyContinue)) {
                foreach ($git in (Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue)) {
                    $tools=Join-Path (Split-Path (Split-Path $git.Source -Parent) -Parent) 'usr/bin'
                    if(Test-Path -LiteralPath (Join-Path $tools 'openssl.exe') -PathType Leaf){
                        $env:PATH+=";$tools"
                        break
                    }
                }
            }
            Invoke-PilotGate 'quality-python' '.local/venv/Scripts/python.exe' @('-B','-m','pytest','-q','-p','no:cacheprovider','qa/python')
        } finally { $env:PATH=$originalPath }
    }
    if (!(Test-Path '.local/verification/release/target/campus-api.jar')) { throw 'Run -Phase Build first.' }
    if ($Phase -in 'All','Office'){
        Start-PilotFixture DraftTest
        Invoke-PilotScenario claim-draft-check @('--ui')
        Start-PilotFixture FlowTest
        if($WithSchool){Invoke-PilotScenario approval-check @('--timer','--flex','--payments')}
        else{Invoke-PilotScenario approval-check @('--flex','--payments')}
        Invoke-PilotGate 'flow-journal' pwsh.exe @('-NoProfile','-File','scripts/reconcile-archives.ps1','-FlowTest')
        Start-PilotFixture PreviewTest
        Invoke-PilotScenario material-preview-check @('--sentences')
    }
    if ($Phase -in 'All','Finance'){
        if($Phase -ne 'All'){Start-PilotFixture PreviewTest}
        Invoke-PilotScenario material-preview-check @('--edges')
        Invoke-PilotScenario material-preview-check @('--scan')
        Invoke-PilotScenario material-preview-check
        Invoke-PilotScenario material-preview-check @('--phone')
        Invoke-PilotScenario material-preview-check @('--desk')
        Invoke-PilotScenario material-preview-check @('--mobile')
        Invoke-PilotScenario material-preview-check @('--multi')
        Invoke-PilotScenario material-preview-check @('--advice')
    }
    if ($Phase -in 'All','Finance','Formal'){
        Start-PilotFixture FormalTest
        Invoke-PilotScenario material-preview-check @('--formal')
        Invoke-PilotScenario material-preview-check @('--formal','--edges')
        Invoke-PilotScenario material-preview-check @('--formal','--ui')
        Invoke-PilotScenario material-preview-check @('--formal','--phone')
        Start-PilotFixture ReviewTest
        Invoke-PilotScenario material-preview-check @('--formal','--web-review')
    }
    if ($Phase -in 'All','Accounts'){
        Start-PilotFixture WechatTest
        Invoke-PilotScenario leave-attendance-check @('--ui')
        Invoke-PilotScenario meeting-tasks-check @('--ui')
        foreach ($case in 'wechat-check','repair-partner-check','food-check','meal-check','agent-check','purchase-check'){
            Invoke-PilotScenario $case
        }
        Invoke-PilotScenario travel-check @('--ui')
        Invoke-PilotScenario settlement-qa
        Invoke-PilotGate 'journal' pwsh.exe @('-NoProfile','-File','scripts/reconcile-archives.ps1','-WechatTest')
    }
    if ($Phase -in 'All','Release'){
        Start-PilotFixture ReleaseTest
        Invoke-PilotGate 'package' node.exe @('scripts/pilot-package.mjs','pack',$ReleaseId)
        Invoke-PilotGate 'deploy' node.exe @('scripts/pilot-release.mjs',$ReleaseId,'run')
        Invoke-PilotGate 'restart' node.exe @('scripts/pilot-release.mjs',$ReleaseId,'verify')
        Write-Host "Verified bundle $ReleaseId"
    }
    if($WithSchool){
        Invoke-PilotGate 'school-delivery' pwsh.exe @('-NoProfile','-File','scripts/school-check.ps1','-Build','-Operations','-OnboardingUI')
    }
} finally {
    foreach ($key in $old.Keys){[Environment]::SetEnvironmentVariable($key,$old[$key])}
    $started.Reverse()
    $stopErrors=@()
    foreach ($kind in $started) {
        try { $opts=@{}; $opts[$kind]=$true; & $mysql -Action stop @opts }
        catch { $stopErrors+=$kind }
    }
    $lease.Dispose()
    Pop-Location
    Write-CampusTestSpaceWarning
    Invoke-CampusTestSweep
    if ($stopErrors.Count){throw ('Check local test instances: '+($stopErrors -join ', '))}
}
