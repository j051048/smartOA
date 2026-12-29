#requires -Version 7.2
[CmdletBinding()]
param([switch]$WechatTest)
. "$PSScriptRoot/backup-common.ps1" -TestBackup:$WechatTest

$watch = [Diagnostics.Stopwatch]::StartNew()
Assert-CampusDirectory $pilotLocal
if (!(Test-Path -LiteralPath $backupDir)) { New-CampusProtectedDirectory $backupDir }
Assert-CampusDirectory $backupDir
$backupId = [datetime]::UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'") + '-' + [Guid]::NewGuid().ToString('N')
Invoke-CampusVerifiedInstance {
    $counts = Get-CampusSnapshotCounts
    $dump = Get-CampusSnapshot
    try {
        $hash = Get-CampusDumpHash $dump
        $cipher = [Security.Cryptography.ProtectedData]::Protect($dump,
            (Get-CampusBackupEntropy $backupId),[Security.Cryptography.DataProtectionScope]::CurrentUser)
    } finally { [Array]::Clear($dump) }
    # CreateNew and a same-directory rename keep partial files out of the restore list.
    $tmp = Join-Path $backupDir "$backupId.tmp"
    $target = Join-Path $backupDir "$backupId.dpapi"
    $writer = [IO.File]::Open($tmp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
    try { $writer.Write($cipher); $writer.Flush($true) } finally { $writer.Dispose() }
    if ((Get-FileHash -LiteralPath $tmp).Hash -cne [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($cipher))) {
        throw 'Backup write verification failed.'
    }
    [IO.File]::Move($tmp,$target)
    [pscustomobject]@{
        BackupId=$backupId; SourcePort=$port; ProtectedBytes=$cipher.Length; DumpSHA256=$hash
        SourcePrecheck=[pscustomobject]$counts; ElapsedSeconds=[math]::Round($watch.Elapsed.TotalSeconds,2)
    }
}
