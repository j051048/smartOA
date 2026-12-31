#requires -Version 7.2
# Internal Windows pilot helpers. No externally supplied host, SQL file or data directory.
param([switch]$TestBackup)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'The pilot backup requires Windows DPAPI.' }
$pilotLocal = Join-Path (Split-Path -Parent $PSScriptRoot) '.local'
$backupDir = Join-Path $pilotLocal $(if ($TestBackup) { 'test-backups' } else { 'backups' })

function Assert-CampusDirectory([string]$Path) {
    $entry = Get-Item -Force -LiteralPath $Path
    if (!$entry.PSIsContainer -or $entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Expected a real local directory, not a link.'
    }
}

function New-CampusProtectedDirectory([string]$Path) {
    # New-Item without -Force prevents selecting an existing recovery instance.
    $null = New-Item -ItemType Directory -Path $Path
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
    [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($Path), $acl)
}

function Invoke-CampusVerifiedInstance([scriptblock]$Operation,[string]$RecoveryId) {
    $status = @{ Action='status' }
    $expectedPort = 13306
    if ($RecoveryId) {
        $status.RestoreTest = $RecoveryId
        $expectedPort = 13376
    } elseif ($TestBackup) {
        $status.WechatTest = $true
        $expectedPort = 13316
    }
    # Reuse the local pilot's credentials checks, executable verification and listener ownership.
    . "$PSScriptRoot/mysql.ps1" @status
    if ($port -ne $expectedPort -or !(Test-CampusMysqlOwner $running)) {
        throw "The expected local pilot is not running on port $expectedPort."
    }
    if (!(Test-Path -LiteralPath $archive -PathType Leaf)) { throw 'Offline MySQL package missing.' }
    Install-CampusMysql
    & $Operation
}

function Invoke-CampusSnapshotClient {
    param([ValidateSet('Dump','Import','Read')][string]$Mode,[IO.Stream]$Stream,[string]$Query)
    if ($Mode -eq 'Import' -and ($port -ne 13376 -or !$RecoveryId -or $cfg.port -ne 13376)) {
        throw 'Import is restricted to the new restore instance.'
    }
    if (!(Test-CampusMysqlOwner $running)) { throw 'MySQL listener no longer belongs to this pilot.' }
    $cmd = [Diagnostics.ProcessStartInfo]::new()
    $cmd.UseShellExecute = $false
    $cmd.CreateNoWindow = $true
    $cmd.FileName = if ($Mode -eq 'Dump') { Join-Path $homeDir 'bin/mysqldump.exe' } else { $client }
    $cmd.WorkingDirectory = $instance
    $cmd.Environment['MYSQL_TEST_LOGIN_FILE'] = Join-Path $instance 'no-login-file'
    $cmd.Environment['MYSQL_PWD'] = $cfg.password
    $cmd.RedirectStandardOutput = $true
    $cmd.RedirectStandardError = $true
    $cmd.RedirectStandardInput = $Mode -eq 'Import'
    $argsList = @('--no-defaults','--no-login-paths','--host=127.0.0.1','--protocol=TCP',"--port=$port",
        '--user=campus_app','--ssl-mode=REQUIRED','--default-character-set=utf8mb4')
    if ($Mode -eq 'Dump') {
        $argsList += @('--single-transaction','--quick','--no-tablespaces','--skip-lock-tables','--skip-add-locks',
            '--hex-blob','--skip-comments','--order-by-primary','--set-gtid-purged=OFF','campus_office')
    } else {
        $argsList += @('--batch','--binary-mode','--skip-column-names','--local-infile=0','--connect-timeout=5','--database=campus_office')
        if ($Mode -eq 'Read') {
            if ($Query -notmatch '^\s*SELECT\s' -or $Query.Contains(';')) { throw 'Unexpected metadata query.' }
            $argsList += @('--execute',$Query)
        }
    }
    foreach ($arg in $argsList) { $cmd.ArgumentList.Add($arg) }
    $copyFailed = $false
    $p = [Diagnostics.Process]::Start($cmd)
    try {
        $err = $p.StandardError.ReadToEndAsync()
        if ($Mode -eq 'Dump') {
            $task = $p.StandardOutput.BaseStream.CopyToAsync($Stream)
        } else {
            $task = $p.StandardOutput.ReadToEndAsync()
            if ($Mode -eq 'Import') {
                try { $Stream.CopyTo($p.StandardInput.BaseStream) }
                catch { $copyFailed = $true }
                finally { $p.StandardInput.Close() }
            }
        }
        if (!$p.WaitForExit(300000)) { throw 'Local MySQL operation timed out.' }
        $errors = $err.GetAwaiter().GetResult()
        if ($p.ExitCode -ne 0 -or $copyFailed) {
            $reason = if ($errors -match '(?i)(?:error |error: |got error: )(\d+)') { "SQL $($Matches[1])" } else { "exit $($p.ExitCode)" }
            throw "MySQL $Mode failed ($reason)."
        }
        if ($Mode -eq 'Read') { return $task.GetAwaiter().GetResult().Trim() }
        $null = $task.GetAwaiter().GetResult()
    } finally {
        if (!$p.HasExited) { $p.Kill() }
        $p.Dispose()
    }
}

function Get-CampusSnapshot {
    $buffer = [IO.MemoryStream]::new()
    $gzip = [IO.Compression.GZipStream]::new($buffer,[IO.Compression.CompressionLevel]::Fastest,$true)
    try {
        Invoke-CampusSnapshotClient -Mode Dump -Stream $gzip
        $gzip.Dispose()
        if ($buffer.Length -lt 512 -or $buffer.Length -gt 128MB) {
            throw 'Unexpected dump size. The Windows pilot supports up to 128 MiB compressed.'
        }
        return ,$buffer.ToArray()
    } finally { $gzip.Dispose(); $buffer.Dispose() }
}

function Get-CampusDumpHash([byte[]]$Bytes) {
    $source = [IO.MemoryStream]::new($Bytes,$false)
    $gzip = [IO.Compression.GZipStream]::new($source,[IO.Compression.CompressionMode]::Decompress)
    try { return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($gzip)) }
    finally { $gzip.Dispose(); $source.Dispose() }
}

function Get-CampusBackupEntropy([string]$Id) {
    $source = if ($TestBackup) { 'wechat-test' } else { 'pilot' }
    return ,[Text.Encoding]::UTF8.GetBytes("campus_office/$source/mysql8.4/v1/$Id")
}

function Read-CampusBackup([string]$Id) {
    if ($Id -cnotmatch '\A\d{8}T\d{6}Z-[0-9a-f]{32}\z') { throw 'Invalid backup ID.' }
    Assert-CampusDirectory $pilotLocal
    Assert-CampusDirectory $backupDir
    $file = Get-Item -LiteralPath (Join-Path $backupDir "$Id.dpapi")
    if ($file.PSIsContainer -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint -or
        $file.Length -lt 512 -or $file.Length -gt 129MB) { throw 'Unexpected backup file.' }
    return ,(Unprotect-CampusBackup $Id ([IO.File]::ReadAllBytes($file.FullName)))
}

function Unprotect-CampusBackup([string]$Id,[byte[]]$Cipher) {
    try {
        return ,[Security.Cryptography.ProtectedData]::Unprotect($Cipher,
            (Get-CampusBackupEntropy $Id),[Security.Cryptography.DataProtectionScope]::CurrentUser)
    } catch { throw 'Backup authentication failed. Check the backup ID, Windows profile and file integrity.' }
}

function Get-CampusArchiveCheck {
    $probe=@'
SELECT (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'
 AND table_name IN ('campus_archive_evidence','campus_archive_part'))+
 (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE()
 AND table_name='campus_archive' AND column_name='evidence_version')
'@
    $objects=Invoke-CampusSnapshotClient -Mode Read -Query $probe
    if($objects -eq '0'){return} # A pre-041 pilot or recovery.
    if($objects -ne '3'){throw 'Incomplete archive evidence schema.'}
    return [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'archive-integrity.sql')).Trim()
}

function Get-CampusPurchaseCheck {
    $probe=@'
SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()
 AND table_name IN ('campus_purchase_allocation','campus_purchase_credit','campus_purchase_credit_part',
                    'campus_purchase_paper','campus_stock_item','campus_stock_move','campus_purchase_share')
'@
    $objects=Invoke-CampusSnapshotClient -Mode Read -Query $probe
    if($objects -eq '0'){return}
    if($objects -ne '7'){throw 'Incomplete purchase and stock schema.'}
    return [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'purchase-integrity.sql')).Trim()
}

function Assert-CampusTravelJournal {
    $probe=@'
SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()
 AND table_name IN ('campus_travel','campus_travel_claim','campus_travel_policy','campus_travel_event',
                    'campus_travel_fund','campus_travel_money','campus_travel_entry')
'@
    $objects=Invoke-CampusSnapshotClient -Mode Read -Query $probe
    if($objects -eq '0'){return}
    if($objects -ne '7'){throw 'Incomplete travel schema.'}
    $sql=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'travel-integrity.sql')).Trim()
    $checks=(Invoke-CampusSnapshotClient -Mode Read -Query $sql) -split '\r?\n'
    $errors=@($checks -notmatch '^bad_travel_\w+\t0$')
    if($checks.Count -ne 8 -or $errors.Count){throw ('Travel reconciliation failed: '+($errors -join ', '))}
}

function Assert-CampusPaymentDispatch {
    $objects=Invoke-CampusSnapshotClient -Mode Read -Query "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND table_name IN ('campus_payment_policy','campus_pay_dispatch')"
    if($objects -eq '0'){return}
    if($objects -ne '2'){throw 'Incomplete payment routing schema.'}
    $sql=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'dispatch-integrity.sql')).Trim()
    $checks=(Invoke-CampusSnapshotClient -Mode Read -Query $sql) -split '\r?\n'
    $errors=@($checks -notmatch '^bad_dispatch_\w+\t0$')
    if($checks.Count -ne 2 -or $errors.Count){throw ('Payment dispatch reconciliation failed: '+($errors -join ', '))}
}

function Assert-CampusPointSimulation {
    $probe=@'
SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'
 AND table_name IN ('campus_point_plan','campus_point_event')
'@
    $objects=Invoke-CampusSnapshotClient -Mode Read -Query $probe
    if($objects -eq '0'){return}
    if($objects -ne '2'){throw 'Incomplete school point schema.'}
    $sql=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'point-integrity.sql')).Trim()
    $checks=(Invoke-CampusSnapshotClient -Mode Read -Query $sql) -split '\r?\n'
    $errors=@($checks -notmatch '^bad_point_\w+\t0$')
    if($checks.Count -ne 4 -or $errors.Count){throw ('School point reconciliation failed: '+($errors -join ', '))}
}

function Get-CampusSnapshotCounts {
    # Read only aggregates. Check the actual attachment payload and every claim-to-upload link.
    $sql = @'
SELECT
 (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'),
 (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='VIEW'),
 (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND engine<>'InnoDB'),
 (SELECT COUNT(*) FROM campus_upload),
 (SELECT COALESCE(SUM(OCTET_LENGTH(payload)),0) FROM campus_upload),
 (SELECT COUNT(*) FROM campus_upload WHERE OCTET_LENGTH(payload)<>file_size OR UNHEX(SHA2(payload,256))<>content_sha256),
 (SELECT COUNT(*) FROM campus_attachment a LEFT JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
    WHERE u.id IS NULL OR u.content_sha256<>a.content_sha256),
 (SELECT COUNT(*) FROM campus_attachment),
 (SELECT COUNT(*) FROM campus_claim_revision),
 (SELECT COUNT(*) FROM campus_archive),
 (SELECT COUNT(*) FROM campus_budget_entry),
 (SELECT COUNT(*) FROM campus_purchase),
 (SELECT COUNT(*) FROM campus_user WHERE display_name REGEXP '[一-龥]'),
 (SELECT COUNT(*) FROM campus_budget_journal),
 (SELECT COUNT(*) FROM campus_purchase_current),
 (SELECT COUNT(*) FROM campus_purchase_batch),
 (SELECT COUNT(*) FROM campus_purchase_invoice),
 (SELECT COUNT(*) FROM campus_agent_run),
 (SELECT COUNT(*) FROM campus_agent_run WHERE state='refunded'),
 (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND table_name IN
   ('campus_pay_batch','campus_pay_item','campus_pay_reference','campus_pay_receipt','campus_pay_voucher','campus_pay_event'))
'@
    $v = (Invoke-CampusSnapshotClient -Mode Read -Query $sql).Split([char]9)
    if ($v.Count -ne 20 -or $v[19] -notin '0','6' -or [int]$v[0] -lt 91 -or [int]$v[1] -lt 6 -or $v[2] -ne '0' -or $v[5] -ne '0' -or
        $v[6] -ne '0' -or $v[11] -ne $v[14]) {
        throw "Schema or attachment check failed. Non-InnoDB=$($v[2]), invalid uploads=$($v[5]), invalid links=$($v[6])."
    }
    # Older backups have no payment tables. Check newly stored originals only when all six exist.
    $payments=@('0','0','0','0')
    if ($v[19] -eq '6') {
        $check=@'
SELECT (SELECT COUNT(*) FROM campus_pay_item),(SELECT COUNT(*) FROM campus_pay_receipt),
 (SELECT COUNT(*) FROM campus_pay_voucher),
 (SELECT COUNT(*) FROM campus_pay_receipt WHERE UNHEX(SHA2(payload,256))<>content_sha256)
'@
        $payments=(Invoke-CampusSnapshotClient -Mode Read -Query $check).Split([char]9)
        if ($payments.Count -ne 4 -or $payments[3] -ne '0') {throw 'Payment receipt check failed.'}
    }
    Assert-CampusTravelJournal
    Assert-CampusPointSimulation
    Assert-CampusPaymentDispatch
    $proc=Get-CampusPurchaseCheck
    if($proc){
        $errors=(Invoke-CampusSnapshotClient -Mode Read -Query $proc) -split '\r?\n'
        if($errors.Count -ne 8 -or ($errors -notmatch '^bad_proc\w*\t0$')){throw 'Purchase or stock reconciliation failed.'}
    }
    $evidence=Get-CampusArchiveCheck
    if($evidence){
        $errors=(Invoke-CampusSnapshotClient -Mode Read -Query $evidence) -split '\r?\n'
        if($errors.Count -ne 4 -or ($errors -notmatch '^bad_evidence\w*\t0$')){throw 'Archive evidence check failed.'}
    }
    return [ordered]@{
        Tables=[int]$v[0]; Views=[int]$v[1]; Uploads=[int]$v[3]; UploadBytes=[long]$v[4]; Attachments=[int]$v[7]
        Claims=[int]$v[8]; Archives=[int]$v[9]; BudgetEntries=[int]$v[10]; Purchases=[int]$v[11]
        ChineseNames=[int]$v[12]; BudgetJournal=[int]$v[13]
        Batches=[int]$v[15]; Invoices=[int]$v[16]; AgentRuns=[int]$v[17]; Refunds=[int]$v[18]
        PaymentItems=[int]$payments[0]; PaymentReceipts=[int]$payments[1]; PaymentVouchers=[int]$payments[2]
    }
}
