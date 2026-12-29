#requires -Version 7.2
[CmdletBinding()]
param([Parameter(Mandatory)][string]$BackupId,[switch]$WechatTest)
. "$PSScriptRoot/backup-common.ps1" -TestBackup:$WechatTest

function Assert-CampusRejection([scriptblock]$Operation,[string]$Match) {
    try { $null = & $Operation }
    catch {
        if ($_.Exception.Message -notlike "$Match*") { throw }
        return
    }
    throw 'Expected a rejected operation.'
}

$check = & "$PSScriptRoot/restore.ps1" -BackupId $BackupId -WechatTest:$WechatTest -VerifyOnly
if (!$check.Authenticated -or $check.DumpSHA256.Length -ne 64) { throw 'Cannot verify backup.' }
# Damage a memory copy only. Never replace the actual backup on disk.
$bytes = [IO.File]::ReadAllBytes((Join-Path $backupDir "$BackupId.dpapi"))
Assert-CampusRejection { Unprotect-CampusBackup "other-$BackupId" $bytes } 'Backup authentication failed'
$index = [int]($bytes.Length/2)
$bytes[$index] = $bytes[$index] -bxor 1
Assert-CampusRejection { Unprotect-CampusBackup $BackupId $bytes } 'Backup authentication failed'
Assert-CampusRejection { Read-CampusBackup "../$BackupId" } 'Invalid backup ID'
Write-Host 'PASS backup DPAPI, compressed stream, changed ID, one-bit corruption and path rejection'
# No process, credentials or input stream are opened by these test cases.
foreach ($port in @(13306,13316,13326,13336,13346,13356,13366,13376)) {
    $RecoveryId = $null
    Assert-CampusRejection { Invoke-CampusSnapshotClient -Mode Import } 'Import is restricted'
}
Write-Host 'PASS import refuses daily/test ports and missing restore identity'
