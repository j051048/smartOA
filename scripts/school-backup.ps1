#requires -Version 7.2
# Backup is strictly read-only on the configured school. Restore has no source DSN or target argument.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('backup','verify','restore')][string]$Action,
      [ValidatePattern('\A\d{8}T\d{6}Z-[a-f0-9]{32}\z',Options='None')][string]$BackupId,
      [string]$Directory)
. "$PSScriptRoot/backup-common.ps1"
$watch=[Diagnostics.Stopwatch]::StartNew()
$code=$env:CAMPUS_SCHOOL_CODE
if($code -cnotmatch '\A[a-z][a-z0-9_]{2,31}\z' -or $code -in 'pilot','office','campus_pilot'){throw 'Dedicated school code required.'}
$backupKey=$env:CAMPUS_SCHOOL_BACKUP_KEY
if(!$backupKey){throw 'School backup key not configured.'}
if(!$Directory){$Directory=Join-Path $pilotLocal 'school-backups'}
if(![IO.Path]::IsPathFullyQualified($Directory) -or $Directory -notmatch '^[A-Z]:[\\/]'){throw 'Use an absolute local backup directory.'}
if($Action -eq 'backup'){
    if($BackupId){throw 'Backup IDs are generated automatically.'}
    $BackupId=[datetime]::UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'")+'-'+[guid]::NewGuid().ToString('N')
    if(!(Test-Path -LiteralPath $Directory)){New-CampusProtectedDirectory $Directory}
}elseif(!$BackupId){throw 'Backup ID required.'}
Assert-CampusDirectory $Directory
$target=Join-Path $Directory "$BackupId.campus"
$mysqlScript=Join-Path $PSScriptRoot 'mysql.ps1'
$restoreId=[guid]::NewGuid().ToString('N')
$rootPath=Join-Path $pilotLocal "verification/school-restore/$restoreId"
function Get-SchoolTools {
    # Status of this as-yet-uncreated instance never targets an existing pilot.
    . $mysqlScript -Action status -SchoolRestore $restoreId 6>$null
    if($port -ne 13396 -or $running -or !(Test-Path -LiteralPath $archive)){throw 'Fresh recovery identity and local MySQL package required.'}
    Install-CampusMysql
    return (Join-Path $homeDir 'bin')
}
function Invoke-SchoolSnapshot([string]$Operation,[string]$RecoveryPassword){
    $start=[Diagnostics.ProcessStartInfo]::new()
    $start.FileName=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
    $start.WorkingDirectory=$PSScriptRoot
    $start.CreateNoWindow=$true
    $start.UseShellExecute=$false
    $start.RedirectStandardOutput=$true
    $start.RedirectStandardError=$true
    $start.Environment.Clear()
    $start.Environment['CAMPUS_SCHOOL_CODE']=$code
    $start.Environment['CAMPUS_SCHOOL_BACKUP_KEY']=$backupKey
    foreach($k in 'SystemRoot','WINDIR','TEMP','TMP'){
        $start.Environment[$k]=[Environment]::GetEnvironmentVariable($k)
    }
    if($Operation -eq 'backup'){
        foreach($k in 'CAMPUS_SCHOOL_DB_PORT','CAMPUS_SCHOOL_BACKUP_USER','CAMPUS_SCHOOL_BACKUP_PASSWORD'){
            $start.Environment[$k]=[Environment]::GetEnvironmentVariable($k)
        }
    }elseif($Operation -eq 'recover'){
        if(!$RecoveryPassword){throw 'Recovery password missing.'}
        $start.Environment['CAMPUS_RECOVERY_PASSWORD']=$RecoveryPassword
    }
    foreach($arg in @((Join-Path $PSScriptRoot 'school-snapshot.mjs'),$Operation,$Directory,$BackupId,$tools)){
        $start.ArgumentList.Add($arg)
    }
    $proc=[Diagnostics.Process]::Start($start)
    try{
        $result=$proc.StandardOutput.ReadToEndAsync()
        $errors=$proc.StandardError.ReadToEndAsync()
        if(!$proc.WaitForExit(3600000)){throw 'School snapshot timed out.'}
        if($proc.ExitCode -ne 0){
            $reason=[regex]::Match($errors.Result,'School snapshot failed during [a-zA-Z -]+\.').Value
            throw "School $Operation failed. $reason"
        }
        $verified=$result.Result|ConvertFrom-Json
        if($verified.code -cne $code -or $verified.id -cne $BackupId -or $verified.hash -cnotmatch '^[a-f0-9]{64}$'){throw 'Invalid snapshot response.'}
        return $verified
    }finally{if(!$proc.HasExited){$proc.Kill($true)};$proc.Dispose()}
}
function Invoke-SchoolRecovery {
    . $mysqlScript -Action status -SchoolRestore $restoreId
    if($port -ne 13396 -or !$running -or !(Test-CampusMysqlOwner $running) -or $cfg.port -ne 13396){
        throw 'Restore requires the new, isolated school instance.'
    }
    Invoke-SchoolSnapshot 'recover' $cfg.password
}
$tools=if($Action -eq 'verify'){'unused'}else{Get-SchoolTools}
if($Action -eq 'backup'){
    if(Test-Path -LiteralPath $target){throw 'Backup already exists.'}
    $result=Invoke-SchoolSnapshot 'backup'
}else{
    $item=Get-Item -LiteralPath $target -Force
    if($item.PSIsContainer -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Regular encrypted backup required.'}
    $lock=[IO.File]::Open($target,'Open','Read','Read')
    try{
        $result=Invoke-SchoolSnapshot 'verify'
        if($Action -eq 'restore'){
            if(Test-Path -LiteralPath $rootPath){throw 'Recovery location already exists.'}
            New-CampusProtectedDirectory $rootPath
            # Neither the local mysqld nor its health checks should inherit the backup key or school credentials.
            $savedEnv=@{}
            try{
                foreach($key in [Environment]::GetEnvironmentVariables().Keys){
                    if($key -match '^(CAMPUS_|MYSQL_)'){
                        $savedEnv[$key]=[Environment]::GetEnvironmentVariable($key)
                        [Environment]::SetEnvironmentVariable($key,$null)
                    }
                }
                try{
                    & $mysqlScript -Action start -SchoolRestore $restoreId -SchoolRestoreCode $code
                    $recovered=Invoke-SchoolRecovery
                    if($recovered.hash -cne $result.hash){throw 'Recovery hash mismatch.'}
                    $result=$recovered
                    $result|Add-Member -NotePropertyName RestoreId -NotePropertyValue $restoreId
                }finally{& $mysqlScript -Action stop -SchoolRestore $restoreId}
            }finally{foreach($key in $savedEnv.Keys){[Environment]::SetEnvironmentVariable($key,$savedEnv[$key])}}
        }
    }finally{$lock.Dispose()}
}
$result|Add-Member -NotePropertyName elapsedSeconds -NotePropertyValue ([math]::Round($watch.Elapsed.TotalSeconds,2))
$result
