#requires -Version 7.2
# Build artifacts are kept separate from the signed, school-specific Docker release.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputFile,[switch]$SchoolTools)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$destination=[IO.Path]::GetFullPath($OutputFile)
if([IO.Path]::GetExtension($destination) -ne '.zip'){throw 'Expected a fresh .zip path'}
if($SchoolTools){
$inputs=@('scripts/school-remote.mjs','scripts/school-backup-plan.mjs','contracts/school-remote.md',
  'deploy/company/smartoa-school-remote.service','deploy/company/smartoa-school-remote.timer',
  'scripts/school-delivery.mjs','scripts/school-acceptance.mjs','scripts/delivery-format.mjs',
  'scripts/school-release.mjs','scripts/version-check.mjs','scripts/school-license.mjs',
  'apps/web/src/school-readiness.mjs','deploy/school.env.example','contracts/commercial-delivery.md',
  'contracts/school-release.md','contracts/school-onboarding.md','contracts/commercial.md')
}else{
$inputs=@('scripts/company-mfa.mjs','contracts/company-mfa.md','contracts/company-isolation.md',
  'scripts/company-recovery.mjs','contracts/company-recovery.md','scripts/company-gateway-probe.mjs','contracts/company-gateway-probe.md',
  'scripts/company-service.mjs','scripts/company-business.mjs','scripts/company-wecom.mjs',
  'deploy/company/smartoa-wecom.service','deploy/company/smartoa-wecom.timer','contracts/company-service.md','contracts/company-wecom.md',
  'scripts/company-remote.mjs','scripts/company-remote-server.mjs','contracts/company-remote.md',
  'deploy/company/smartoa-remote.service','deploy/company/remote.nginx.conf',
  'scripts/company-server.mjs','scripts/company-core.mjs','scripts/company-ledger.mjs',
  'scripts/company-gateway.mjs','scripts/company-inference.mjs','scripts/company-gateway-server.mjs',
  'deploy/company/smartoa-gateway.service','deploy/company/gateway.nginx.conf','contracts/company-ai-gateway.md',
  'scripts/company-http.mjs','scripts/company-sample.mjs','scripts/company-demo.mjs',
  'scripts/school-license.mjs','scripts/statement-check.mjs','apps/web/company/dist/index.html',
  'scripts/company-staff.mjs','scripts/company-review.mjs','scripts/company-reports.mjs',
  'scripts/company-dispatch.mjs','scripts/delivery-format.mjs','contracts/commercial-delivery.md','contracts/school-release.md',
  'contracts/company-operations.md','contracts/company-deployment.md','deploy/license-plan.example.json',
  'deploy/company/smartoa-company.service','deploy/company/smartoa-company-backup.service',
  'deploy/company/smartoa-company-backup.timer','deploy/company/nginx.conf','deploy/company/backup.mjs','deploy/company/check.mjs')
$assets=Join-Path $root 'apps/web/company/dist/assets'
foreach($asset in Get-ChildItem -LiteralPath $assets -File){
    if($asset.Name -notmatch '^[a-zA-Z0-9_-]+\.(css|js|svg|woff2|png|webp)$'){ throw 'Unexpected asset' }
    $inputs+='apps/web/company/dist/assets/'+$asset.Name
}
$launcher=@'
@echo off
setlocal
cd /d "%~dp0"
node scripts\company-demo.mjs --show
if errorlevel 1 pause
'@
}
foreach($relative in $inputs){
    $source=Get-Item -LiteralPath (Join-Path $root $relative)
    if(!$source.Length -or $source.LinkType){throw 'Expected regular build inputs'}
}
$archive=[IO.Compression.ZipFile]::Open($destination,[IO.Compression.ZipArchiveMode]::Create)
try {
    foreach($relative in $inputs){
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,(Join-Path $root $relative),$relative)
    }
    if(!$SchoolTools){
        $file=$archive.CreateEntry('start-demo.cmd')
        $stream=$file.Open()
        try { $stream.Write([Text.Encoding]::ASCII.GetBytes(($launcher -replace "`r?`n","`r`n")+"`r`n")) }
        finally { $stream.Dispose() }
    }
}finally{ $archive.Dispose() }
Write-Host "Package SHA-256 $((Get-FileHash -LiteralPath $destination).Hash)"
