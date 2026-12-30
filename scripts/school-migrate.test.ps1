#requires -Version 7.2
# Local offline rehearsal. Only fresh dedicated school fixtures on 13386.
[CmdletBinding()]
param([switch]$GrantsOnly,[switch]$RcUpgrades)
$ErrorActionPreference='Stop'
$base=Split-Path $PSScriptRoot -Parent
$launcher=Join-Path $PSScriptRoot 'mysql.ps1'
$migration=Join-Path $PSScriptRoot 'school-migrate.mjs'
$node=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
if(!(Test-Path -LiteralPath "$base/.local/downloads/mysql-8.4.13.1-winx64.zip")){throw 'Offline MySQL installer required.'}

function New-MigrationProcess([string]$exe) {
    if($port -ne 13386 -or !$running -or $running.HasExited -or !(Test-CampusMysqlOwner $running)){throw 'Expected owned school fixture.'}
    $p=[Diagnostics.ProcessStartInfo]::new($exe)
    $p.UseShellExecute=$false
    $p.CreateNoWindow=$true
    $p.RedirectStandardOutput=$true
    $p.RedirectStandardError=$true
    foreach($key in @($p.Environment.Keys)){
        if($key -match '^(CAMPUS_|MYSQL_|NODE_OPTIONS)'){[void]$p.Environment.Remove($key)}
    }
    return $p
}
function Start-IsolatedClient([string]$Account='root',[string]$Password=$cfg.rootPassword) {
    $p=New-MigrationProcess $client
    $p.RedirectStandardInput=$true
    $p.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
    $p.Environment['MYSQL_PWD']=$Password
    foreach($arg in @('--no-defaults','--no-login-paths','--protocol=TCP','--host=127.0.0.1','--port=13386',
          "--user=$Account",'--batch','--skip-column-names','--local-infile=0','--unbuffered','--ssl-mode=REQUIRED',
          '--default-character-set=utf8mb4','--database=campus_schooltest')){
        $p.ArgumentList.Add($arg)
    }
    return [Diagnostics.Process]::Start($p)
}
function Invoke-IsolatedSql([string]$SQL,[string]$Account='root',[string]$Password=$cfg.rootPassword,[switch]$Denied){
    $proc=Start-IsolatedClient $Account $Password
    try {
        $out=$proc.StandardOutput.ReadToEndAsync()
        $err=$proc.StandardError.ReadToEndAsync()
        $proc.StandardInput.WriteLine($SQL)
        $proc.StandardInput.Close()
        if(!$proc.WaitForExit(45000)){throw 'Fixture SQL timeout.'}
        if($Denied){
            if(!$proc.ExitCode -or $err.Result -notmatch 'ERROR (1142|1044)'){throw 'Expected table access denial.'}
            return
        }
        if($proc.ExitCode){
            throw ('Fixture setup failed '+[regex]::Match($err.Result,'ERROR [0-9]+').Value)
        }
        return $out.Result.Trim()
    }finally{if(!$proc.HasExited){$proc.Kill()}}
}
function Test-Run([string]$Mode,[string]$Baseline,[string]$Failure,[int]$Applied=-1){
    $p=New-MigrationProcess $node
    $p.Environment['CAMPUS_SCHOOL_CODE']='schooltest'
    $p.Environment['CAMPUS_SCHOOL_DB_PORT']='13386'
    $p.Environment['CAMPUS_SCHOOL_MIGRATION_USER']='school_migrate'
    $p.Environment['CAMPUS_SCHOOL_MIGRATION_PASSWORD']=$secret
    $p.Environment['CAMPUS_MYSQL_BIN']=Split-Path $client -Parent
    $provision=$Mode -in 'prepare','activate','audit','harden'
    if($provision){
        $p.Environment['CAMPUS_SCHOOL_DB_ADMIN_USER']='root'
        $p.Environment['CAMPUS_SCHOOL_DB_ADMIN_PASSWORD']=$cfg.rootPassword
        $p.Environment['CAMPUS_SCHOOL_DB_USER']='school_service'
        $p.Environment['CAMPUS_SCHOOL_DB_PASSWORD']=$service
        $p.Environment['CAMPUS_SCHOOL_BACKUP_USER']='school_read'
        $p.Environment['CAMPUS_SCHOOL_BACKUP_PASSWORD']=$readOnlySecret
        $p.ArgumentList.Add((Join-Path $PSScriptRoot 'school-grants.mjs'))
    }else{$p.ArgumentList.Add($migration)}
    $p.ArgumentList.Add($Mode)
    if($Mode -eq 'harden'){$p.ArgumentList.Add('--confirm=campus_schooltest')}
    if($Baseline){$p.ArgumentList.Add("--baseline=$Baseline")}
    $proc=[Diagnostics.Process]::Start($p)
    try {
        $out=$proc.StandardOutput.ReadToEndAsync()
        $err=$proc.StandardError.ReadToEndAsync()
        if(!$proc.WaitForExit(40000)){throw 'Migration process timeout.'}
        foreach($item in @($secret,$service,$readOnlySecret,$cfg.rootPassword)){
            if($err.Result.Contains($item) -or $out.Result.Contains($item)){throw 'Secret leaked.'}
        }
        if($Failure){
            if(!$proc.ExitCode -or !$err.Result.Contains($Failure)){throw "Expected $Failure, got $($err.Result)"}
        }else{
            if($proc.ExitCode){throw "Unexpected $Mode failure $($err.Result)"}
            $result=($out.Result.Trim() -split '\r?\n')[-1] | ConvertFrom-Json
            if($result.action -cne $Mode -or ($Applied -ge 0 -and $result.applied -ne $Applied)){throw 'Unexpected migration count.'}
        }
    }finally{if(!$proc.HasExited){$proc.Kill($true)}}
}
function Test-MigrationScenario([int]$Version,[switch]$DenyAlter){
    $schoolId=[guid]::NewGuid().ToString('N')
    Write-Host "Fresh migration fixture $schoolId"
    if(Test-Path -LiteralPath "$base/.local/verification/school/$schoolId"){throw 'Expected fresh fixture.'}
    $secret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $service=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))+"'\#;"
    $readOnlySecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    try{
        & $launcher -Action start -SchoolTest $schoolId
        . $launcher -Action status -SchoolTest $schoolId
        $grants='CREATE,SELECT,INSERT,UPDATE,REFERENCES,CREATE VIEW,DROP,SHOW VIEW'
        if(!$DenyAlter){$grants+=',INDEX,ALTER'}
        if($Version){
            $null=Invoke-IsolatedSql ("CREATE USER 'school_migrate'@'127.0.0.1' IDENTIFIED BY '$secret';" +
              ('GRANT '+$grants+' ON `campus\_schooltest`.* TO ''school_migrate''@''127.0.0.1'';'))
        }else{Test-Run 'prepare'}
        $files=@(Get-ChildItem "$base/infra/mysql/init/*.sql" -File|Sort-Object Name)
        if(!$Version){
            Test-Run 'plan'
            Test-Run 'check' '' 'migration required'
            $lock=Start-IsolatedClient
            try{
                $lock.StandardInput.WriteLine("SELECT GET_LOCK('school-migrate:campus_schooltest',0);")
                $lock.StandardInput.Flush()
                $read=$lock.StandardOutput.ReadLineAsync()
                if(!$read.Wait(5000) -or $read.Result -ne '1'){throw 'Unable to take migration lock.'}
                Test-Run 'apply' '' 'another migration'
            }finally{
                $lock.StandardInput.Close()
                if(!$lock.WaitForExit(5000)){$lock.Kill()}
            }
            Test-Run 'apply' '' '' $files.Count
            Test-Run 'prepare' '' 'empty database'
            Test-Run 'activate'
            Test-Run 'activate' '' 'fresh app'
            Test-Run 'audit'
            foreach($table in 'campus_audit','campus_model_policy','campus_archive','campus_approval_record','campus_budget_entry'){
                $null=Invoke-IsolatedSql "SELECT * FROM $table; INSERT INTO $table SELECT * FROM $table WHERE FALSE;" school_service $service
                Invoke-IsolatedSql "UPDATE $table SET school_id=school_id WHERE FALSE;" school_service $service -Denied
                Invoke-IsolatedSql "DELETE FROM $table WHERE FALSE;" school_service $service -Denied
                Invoke-IsolatedSql "INSERT INTO $table SELECT * FROM $table WHERE FALSE;" school_read $readOnlySecret -Denied
            }
            $null=Invoke-IsolatedSql "GRANT UPDATE,DELETE ON campus_schooltest.campus_audit TO 'school_service'@'127.0.0.1'; GRANT DELETE ON campus_schooltest.campus_model_policy TO 'school_service'@'127.0.0.1';"
            Test-Run 'audit' '' 'excess writes on 2'
            $null=Invoke-IsolatedSql "UPDATE campus_audit SET school_id=school_id WHERE FALSE;" school_service $service
            Test-Run 'harden'
            Test-Run 'harden'
            Test-Run 'audit'
            Invoke-IsolatedSql "DELETE FROM campus_model_policy WHERE FALSE;" school_service $service -Denied
            Invoke-IsolatedSql "UPDATE campus_audit SET school_id=school_id WHERE FALSE;" school_service $service -Denied
            Write-Host 'PASS append-only history, existing grant drift detected, idempotent hardening and verification'
            $null=Invoke-IsolatedSql "SELECT * FROM campus_schema_history; UPDATE campus_school SET code=code WHERE 1=0;" school_service $service
            $null=Invoke-IsolatedSql "SELECT * FROM campus_schema_history; SHOW CREATE VIEW campus_flow_assignment;" school_read $readOnlySecret
            # Exercise the queue's table grants without creating a school, a user or a job.
            $null=Invoke-IsolatedSql "SELECT id FROM campus_ai_advice; INSERT INTO campus_ai_advice(school_id,actor_id,scene,input_hash,request_json) SELECT 1,1,'guide',UNHEX(REPEAT('00',32)),JSON_OBJECT() WHERE FALSE; UPDATE campus_ai_advice SET state=state WHERE FALSE;" school_service $service
            Invoke-IsolatedSql "UPDATE campus_ai_advice SET state=state WHERE FALSE;" school_read $readOnlySecret -Denied
            $null=Invoke-IsolatedSql "SELECT * FROM campus_model_policy; SELECT * FROM campus_ai_feedback; UPDATE campus_model_call SET status_code=status_code WHERE FALSE;" school_service $service
            Invoke-IsolatedSql "UPDATE campus_model_call SET status_code=status_code WHERE FALSE;" school_read $readOnlySecret -Denied
            Write-Host 'PASS advice queue and model operations grants, backup account cannot write'
            foreach($table in @('campus_quality_sample','campus_quality_run','campus_quality_charge')){
                $null=Invoke-IsolatedSql "SELECT * FROM $table; INSERT INTO $table SELECT * FROM $table WHERE FALSE;" school_service $service
                Invoke-IsolatedSql "DELETE FROM $table WHERE FALSE;" school_service $service -Denied
                Invoke-IsolatedSql "INSERT INTO $table SELECT * FROM $table WHERE FALSE;" school_read $readOnlySecret -Denied
            }
            $null=Invoke-IsolatedSql "UPDATE campus_quality_sample SET active=active WHERE FALSE; UPDATE campus_quality_run SET state=state WHERE FALSE;" school_service $service
            Invoke-IsolatedSql "UPDATE campus_quality_charge SET candidate=candidate WHERE FALSE;" school_service $service -Denied
            Write-Host 'PASS quality sample and run update, append-only charge links, read-only backup'
            Invoke-IsolatedSql "UPDATE campus_schema_history SET sha256=sha256 WHERE 1=0;" school_service $service -Denied
            Invoke-IsolatedSql "UPDATE campus_school SET code=code WHERE 1=0;" school_read $readOnlySecret -Denied
            $null=Invoke-IsolatedSql "CREATE DATABASE campusXschooltest;"
            Invoke-IsolatedSql "CREATE TABLE campusXschooltest.drift (id INT);" school_migrate $secret -Denied
            Write-Host 'PASS isolated accounts, read-only journal and backup, literal database underscore'
        }else{
            $sql=($files|Select-Object -First $Version|ForEach-Object {[IO.File]::ReadAllText($_.FullName)}) -join "`n"
            $null=Invoke-IsolatedSql ($sql+"`nINSERT INTO campus_school(id,code,name) VALUES(1,'schooltest','Migration QA');")
            if($Version -eq 36){
                $null=Invoke-IsolatedSql @'
INSERT INTO campus_org_unit(id,school_id,code,name) VALUES(1,1,'QA','QA');
INSERT INTO campus_user(id,school_id,home_unit_id,staff_code,display_name) VALUES(1,1,1,'QA','QA');
INSERT INTO campus_model_call(school_id,actor_id,attempt,scene,provider_slot,provider_name,model_name,version_no,
  month_start,input_price,output_price,cost_units,input_tokens,output_tokens,status_code,finished_at)
VALUES(1,1,1,'probe','a','QA','sample',2,'2026-01-01',120,360,20400,137,11,'OK',UTC_TIMESTAMP(3));
'@
            }
            Test-Run 'apply' '' 'untracked schema'
            $prefix='{0:D3}' -f $Version
            if($Version -eq 32){Test-Run 'apply' '034' 'table or view set'}
            if($DenyAlter){
                Test-Run 'apply' $prefix 'MySQL client stopped'
                if((Invoke-IsolatedSql "SELECT state FROM campus_schema_history WHERE version_no=34;") -ne 'running'){throw 'Expected incomplete journal entry.'}
                Test-Run 'apply' '' 'incomplete migration 034'
                Write-Host 'PASS interrupted DDL leaves a non-replayable running entry'
                return
            }
            Test-Run 'apply' $prefix '' ($files.Count-$Version)
            if((Invoke-IsolatedSql 'SELECT name FROM campus_school WHERE id=1;') -ne 'Migration QA'){throw 'School changed.'}
        }
        Test-Run 'check'
        Test-Run 'apply' '' '' 0
        if($Version -eq 36){
            $count=Invoke-IsolatedSql "SELECT COUNT(*) FROM campus_model_call WHERE scene='probe' AND cost_units=20400 AND input_tokens=137 AND output_tokens=11;"
            if($count -ne 1 -or (Invoke-IsolatedSql "SELECT COUNT(*) FROM campus_quality_charge;") -ne 0){throw 'Existing probe reclassified.'}
            Write-Host 'PASS historical probe cost and tokens preserved without evaluation charge'
        }
        if($Version -eq 37){
            $null=Invoke-IsolatedSql "ALTER TABLE campus_quality_sample DROP INDEX uq_sample;"
            Test-Run 'check' '' 'quality index drift'
        }
        if($Version -eq 34){
            $null=Invoke-IsolatedSql "ALTER TABLE campus_maintenance_run ADD COLUMN unexpected INT NULL;"
            Test-Run 'check' '' 'column drift'
        }
        if(!$Version){
            $null=Invoke-IsolatedSql "INSERT INTO campus_school(id,code,name) VALUES(1,'wrongcode','Migration QA');"
            Test-Run 'apply' '' 'school identity mismatch'
            $null=Invoke-IsolatedSql "UPDATE campus_school SET code='schooltest' WHERE id=1; UPDATE campus_schema_history SET sha256=REPEAT('0',64) WHERE version_no=1;"
            Test-Run 'check' '' 'checksum mismatch'
        }
        Write-Host "PASS migration from $Version, verified history and no-op rerun"
    }finally {& $launcher -Action stop -SchoolTest $schoolId}
}
if($RcUpgrades){
    if($GrantsOnly){throw 'Choose either GrantsOnly or RcUpgrades.'}
    Test-MigrationScenario 35
    Test-MigrationScenario 36
    return
}
Test-MigrationScenario 0
if($GrantsOnly){return}
Test-MigrationScenario 32
Test-MigrationScenario 34
Test-MigrationScenario 35
Test-MigrationScenario 36
Test-MigrationScenario 37
Test-MigrationScenario 32 -DenyAlter
