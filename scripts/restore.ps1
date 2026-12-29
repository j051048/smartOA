#requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('\A\d{8}T\d{6}Z-[0-9a-f]{32}\z', Options='None')][string]$BackupId,
    [switch]$WechatTest,
    [switch]$VerifyOnly
)
. "$PSScriptRoot/backup-common.ps1" -TestBackup:$WechatTest

$watch = [Diagnostics.Stopwatch]::StartNew()
$dump = Read-CampusBackup $BackupId
try {
    $expected = Get-CampusDumpHash $dump
    if ($VerifyOnly) {
        [pscustomobject]@{ BackupId=$BackupId; DumpSHA256=$expected; Authenticated=$true }
        return
    }
    # Never accept an existing data directory or an operator-selected port.
    $parent = $pilotLocal
    foreach ($section in @('verification','restore')) {
        $parent = Join-Path $parent $section
        if (!(Test-Path -LiteralPath $parent)) { New-CampusProtectedDirectory $parent }
        Assert-CampusDirectory $parent
    }
    $restoreId = [Guid]::NewGuid().ToString('N')
    New-CampusProtectedDirectory (Join-Path $parent $restoreId)
    $mysqlScript = Join-Path $PSScriptRoot 'mysql.ps1'
    try {
        & $mysqlScript -Action start -RestoreTest $restoreId
        $result = Invoke-CampusVerifiedInstance -RecoveryId $restoreId -Operation {
            $empty = Invoke-CampusSnapshotClient -Mode Read -Query @'
SELECT CONCAT(@@port, ':', DATABASE(), ':', COUNT(*))
FROM information_schema.tables WHERE table_schema=DATABASE()
'@
            if ($empty -cne '13376:campus_office:0') { throw 'Restore requires the dedicated empty instance.' }
            $inputBytes = [IO.MemoryStream]::new($dump,$false)
            $sourceStream = [IO.Compression.GZipStream]::new($inputBytes,[IO.Compression.CompressionMode]::Decompress)
            try { Invoke-CampusSnapshotClient -Mode Import -Stream $sourceStream }
            finally { $sourceStream.Dispose(); $inputBytes.Dispose() }

            $counts = Get-CampusSnapshotCounts
            # Re-export in deterministic primary-key order, including schemas, views and every BLOB.
            $replay = Get-CampusSnapshot
            try { $actual = Get-CampusDumpHash $replay }
            finally { [Array]::Clear($replay) }
            if ($expected -cne $actual) { throw 'The isolated restore differs from the source snapshot.' }
            [pscustomobject]@{ RestoreId=$restoreId; Port=$port; Restored=[pscustomobject]$counts; DumpSHA256=$actual }
        }
    } finally {
        & $mysqlScript -Action stop -RestoreTest $restoreId
    }
    $result | Add-Member -NotePropertyName 'ElapsedSeconds' -NotePropertyValue ([math]::Round($watch.Elapsed.TotalSeconds,2))
    $result
} finally { [Array]::Clear($dump) }
