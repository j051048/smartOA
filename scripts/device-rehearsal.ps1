#requires -Version 7.2
<#
  Windows-only offline rehearsal. No school configuration, account or developer tools.
  Build the regular device target in an independent copy. Keep only the check summary.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!$IsWindows) { throw 'This rehearsal uses the Windows Node and npm installation.' }
$root = (Resolve-Path -LiteralPath (Split-Path $PSScriptRoot -Parent)).Path
$source = Join-Path $root 'apps/miniapp'
$shared = Join-Path $root 'apps/shared'
$verification = Join-Path $root '.local/verification'
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$nodeHome = Split-Path $node -Parent
$npmHome = Split-Path (Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source -Parent
$npm = Join-Path $npmHome 'node_modules/npm/bin/npm-cli.js'
if (!(Test-Path -LiteralPath $npm -PathType Leaf) -or
    !(Test-Path -LiteralPath (Join-Path $source 'node_modules/.bin/uni.cmd') -PathType Leaf)) {
    throw 'Expected local Node, npm and installed apps/miniapp dependencies. No downloads attempted.'
}
if (!( (& $node --help) -match '--allow-net' )) {
    throw 'Use Node with --permission and network permissions, such as Node 26.'
}

function Assert-PlainFolder([string]$Folder) {
    $dir = Get-Item -LiteralPath $Folder -Force
    if (!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'A regular folder is required for this isolated rehearsal.'
    }
}
foreach ($base in @((Join-Path $root '.local'), $verification)) {
    if (!(Test-Path -LiteralPath $base)) { $null = New-Item -ItemType Directory -Path $base }
    Assert-PlainFolder $base
}
$job = 'device-rehearsal-' + [guid]::NewGuid().ToString('N')
$run = (New-Item -ItemType Directory -Path (Join-Path $verification $job)).FullName
$stage = (New-Item -ItemType Directory -Path (Join-Path $run 'scratch')).FullName
$mini = Join-Path $stage 'apps/miniapp'
$bundle = Join-Path $mini 'dist/device/mp-weixin'
$report = [ordered]@{
    mode = 'offline-sample-only'
    status = 'failed'
    realDeviceTested = $false
    started = [datetime]::UtcNow.ToString('o')
    checks = [Collections.Generic.List[string]]::new()
}
function Invoke-DeviceCheck([string]$Task, [string]$Expected) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $node
    $start.WorkingDirectory = $mini
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    # Only the example settings reach Vite. Neither the parent shell nor an installed
    # developer tool can supply VITE_*, UNI_*, credentials, npmrc or NODE_OPTIONS.
    $vars = $start.Environment
    $vars.Clear()
    foreach ($name in 'SystemRoot','ComSpec','PATHEXT','SystemDrive','WINDIR','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE') {
        $vars[$name] = [Environment]::GetEnvironmentVariable($name)
    }
    $vars['Path'] = "$nodeHome;$npmHome;$env:SystemRoot\System32;$env:SystemRoot"
    foreach ($name in 'TEMP','TMP','HOME','USERPROFILE','APPDATA','LOCALAPPDATA') { $vars[$name] = $stage }
    $vars['CI'] = 'true'
    $vars['npm_config_offline'] = 'true'
    $vars['npm_config_audit'] = 'false'
    $vars['npm_config_update_notifier'] = 'false'
    $vars['npm_config_cache'] = Join-Path $stage 'npm-cache'
    $vars['npm_config_userconfig'] = Join-Path $stage 'user.npmrc'
    $vars['npm_config_globalconfig'] = Join-Path $stage 'global.npmrc'
    # NODE_OPTIONS treats backslashes inside quotes as escapes.
    $writeRoot = $stage.Replace('\','/')
    $vars['NODE_OPTIONS'] = "--permission --allow-fs-read=* --allow-fs-write=""$writeRoot"" --allow-child-process --allow-addons --allow-worker"
    $vars['VITE_CAMPUS_WECHAT_APP_ID'] = 'wxRehearsalOnly123'
    $vars['VITE_CAMPUS_API_BASE_URL'] = 'https://campus-rehearsal.example.org'
    $vars['CAMPUS_DEVICE_REHEARSAL'] = '1'
    foreach ($arg in @($npm, 'run', $Task)) { $start.ArgumentList.Add($arg) }
    $process = [Diagnostics.Process]::Start($start)
    try {
        $out = $process.StandardOutput.ReadToEndAsync()
        $err = $process.StandardError.ReadToEndAsync()
        $process.WaitForExit()
        $text = $out.Result + $err.Result
        if ($Expected) {
            if ($process.ExitCode -eq 0 -or !$text.Contains($Expected)) {
                throw 'The device check did not reject the disabled domain check as expected.'
            }
            $report.checks.Add('reject-disabled-url-check')
            Write-Host 'PASS private config cannot disable domain validation'
        } else {
            if ($process.ExitCode -ne 0 -or
                $text -notmatch 'PASS WeChat bundle (\d+) pages, (\d+) tabs, (\d+) bytes, HTTPS \+ URL validation' -or
                !$text.Contains('PASS compiled upload/download') -or
                !$text.Contains('PASS compiled mismatched photo and chat PDF suffixes')) {
                $kind = [regex]::Match($text,'\b(?:ERR_[A-Z_]+|AssertionError|SyntaxError|TypeError|ENOENT|EPERM|EACCES)\b').Value
                throw "$Task failed in isolated copy ($($process.ExitCode)). $kind"
            }
            $report.pages = [int]$Matches[1]
            $report.tabs = [int]$Matches[2]
            $report.bytes = [int]$Matches[3]
            $report.checks.Add($Task)
            Write-Host "PASS $Task ($($report.pages) pages, $($report.tabs) tabs, $($report.bytes) bytes, offline callbacks)"
        }
    } finally { $process.Dispose() }
}

try {
    Write-Host 'Preparing an isolated source and dependency snapshot...'
    $null = New-Item -ItemType Directory -Path (Join-Path $mini 'scripts') -Force
    foreach ($folder in @($shared, (Join-Path $source 'src'), (Join-Path $source 'node_modules'))) {
        Assert-PlainFolder $folder
        if (Get-ChildItem -LiteralPath $folder -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1) {
            throw 'Source and installed dependencies must be regular files for this copy.'
        }
        $dest = if ($folder -eq $shared) { Join-Path $stage 'apps' } else { $mini }
        if ($folder -eq (Join-Path $source 'node_modules')) {
            # An independent copy also isolates uni's cache from a simultaneous H5 or tourist build.
            & robocopy.exe $folder (Join-Path $dest 'node_modules') /E /MT:8 /XJ /R:0 /W:0 /XF '.env*' '.npmrc' 'project.private.config.json' /NFL /NDL /NJH /NJS /NP | Out-Null
            if ($LASTEXITCODE -ge 8) { throw 'Cannot copy the installed dependencies.' }
        } else {
            Copy-Item -LiteralPath $folder -Destination $dest -Recurse -Force -Exclude '.env*','.npmrc','project.private.config.json'
        }
    }
    foreach ($file in 'package.json','tsconfig.json','index.html','vite.config.cts',
             'scripts/check-device.mjs','scripts/device-config.ts','scripts/compiled-client.mjs') {
        Copy-Item -LiteralPath (Join-Path $source $file) -Destination (Join-Path $mini $file)
    }
    Invoke-DeviceCheck 'build:device' ''
    $private = Join-Path $bundle 'project.private.config.json'
    if (Test-Path -LiteralPath $private) { throw 'Unexpected private configuration in the isolated package.' }
    Set-Content -LiteralPath $private -Value '{"setting":{"urlCheck":false}}' -Encoding utf8
    Invoke-DeviceCheck 'check:device' '关闭了域名检查'
    Remove-Item -LiteralPath $private -Force
    Invoke-DeviceCheck 'check:device' ''
    $report.status = 'passed'
} finally {
    # Delete only this invocation's private scratch folder, never any apps/miniapp path.
    foreach ($dir in @((Join-Path $root '.local'), $verification, $run, $stage)) { Assert-PlainFolder $dir }
    $resolved = (Resolve-Path -LiteralPath $stage).Path
    if ($resolved -ne [IO.Path]::GetFullPath((Join-Path $verification "$job/scratch")) -or
        $job -notmatch '^device-rehearsal-[0-9a-f]{32}$') { throw 'Unexpected rehearsal path. Cleanup stopped.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
    $report.finished = [datetime]::UtcNow.ToString('o')
    $report | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $run 'result.json') -Encoding utf8
    Write-Host "Summary: .local/verification/$job/result.json"
}
# Robocopy uses 1 for successfully copied files. Report the outcome of the whole rehearsal.
exit 0
