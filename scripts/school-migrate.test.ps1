#requires -Version 7.2
# Local offline rehearsal. Only fresh dedicated school fixtures on 13386.
[CmdletBinding()]
param([switch]$GrantsOnly,[switch]$RcUpgrades,[switch]$ApprovalOnly,[switch]$PaymentOnly)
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
function New-PaymentArchive {
    # A legacy two-stage claim with a budget spend. No payment rows exist in schema 038.
    $null=Invoke-IsolatedSql @'
INSERT INTO campus_org_unit(id,school_id,code,name) VALUES(1,1,'QA','QA');
INSERT INTO campus_user(id,school_id,home_unit_id,staff_code,display_name) VALUES
 (1,1,1,'A','A'),(2,1,1,'B','B'),(3,1,1,'C','C'),(4,1,1,'D','D'),(5,1,1,'E','E');
INSERT INTO campus_rule_version(id,school_id,version_no,receipt_limit_cents,policy_json,published_by)
 VALUES(1,1,1,100,JSON_OBJECT(),1);
INSERT INTO campus_claim_revision(id,school_id,claim_no,revision_no,submitter_id,unit_id,rule_version_id,category,amount_cents,state,current_stage)
 VALUES(1,1,'B-PAY',1,1,1,1,'service',12345,'approved',2);
INSERT INTO campus_submission(school_id,revision_id,owner_id,request_id,request_hash,submitter_name,unit_name,title,description)
 VALUES(1,1,1,'QA',UNHEX(SHA2('QA',256)),'A','QA','QA','QA');
INSERT INTO campus_upload(school_id,owner_id,object_key,file_name,media_type,file_size,content_sha256,payload)
 VALUES(1,1,'QA','QA.pdf','application/pdf',2,UNHEX(SHA2('QA',256)),'QA');
INSERT INTO campus_attachment(school_id,revision_id,material_code,object_key,content_sha256)
 VALUES(1,1,'invoice','QA',UNHEX(SHA2('QA',256)));
INSERT INTO campus_flow_snapshot(school_id,revision_id,version_no,rule_name,stages_json,co_json)
 VALUES(1,1,1,'QA',JSON_ARRAY(1,2),JSON_ARRAY());
INSERT INTO campus_assignment(school_id,revision_id,stage,user_id,actor_name) VALUES(1,1,1,5,'E'),(1,1,2,2,'B');
INSERT INTO campus_approval_record(school_id,revision_id,stage,actor_id,decision) VALUES(1,1,1,5,'approved'),(1,1,2,2,'approved');
INSERT INTO campus_archive(school_id,revision_id,claim_no,archive_no) VALUES(1,1,'B-PAY','D-PAY');
INSERT INTO campus_budget_plan(school_id,budget_year,version_no,limit_cents,warning_percent,reason,actor_id,actor_name)
 VALUES(1,2026,1,50000,90,'QA',2,'B');
INSERT INTO campus_budget_unit VALUES(1,2026,1,1,'QA',50000);
INSERT INTO campus_budget_project VALUES(1,2026,1,1,'QA','QA',50000,0,0);
INSERT INTO campus_budget_entry(school_id,revision_id,phase,kind,budget_year,version_no,project_code,actor_id,actor_name,available_after_cents,warning)
 VALUES(1,1,1,'hold',2026,1,'QA',1,'A',37655,0),(1,1,2,'spend',2026,1,'QA',2,'B',37655,0);
'@
}
function Test-PaymentJournal {
    $source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'reconcile-archives.ps1'))
    $checks=[regex]::Match($source,"(?s)SELECT 'claims',.*?(?=\r?\n'@)").Value
    if(!$checks -or $checks.Contains(';') -or !$checks.Contains('bad_payment_book')){throw 'Expected one aggregate payment query.'}
    $null=Invoke-IsolatedSql @'
INSERT INTO campus_pay_batch(id,school_id,batch_no,unit_id,creator_id,cashier_id,approver_id,decision_by,request_id,request_hash,total_cents,state,decided_at)
 VALUES(1,1,'B1',1,2,3,4,4,'R1',UNHEX(SHA2('R1',256)),12345,'approved',UTC_TIMESTAMP(3)),
       (2,1,'B2',1,2,3,4,4,'R2',UNHEX(SHA2('R2',256)),12345,'approved',UTC_TIMESTAMP(3));
INSERT INTO campus_pay_item(id,school_id,batch_id,revision_id,active_revision,amount_cents,state,paid_on,reverse_reason,reverse_by,reverse_on)
 VALUES(1,1,1,1,NULL,12345,'reversed','2026-01-01','QA',3,'2026-01-02'),
       (2,1,2,1,1,12345,'posted','2026-01-03',NULL,NULL,NULL);
INSERT INTO campus_pay_reference(school_id,item_id,kind,bank_ref,amount_cents,actor_id)
 VALUES(1,1,'payment','P1',12345,3),(1,1,'reversal','P2',12345,4),(1,2,'payment','P3',12345,3);
INSERT INTO campus_pay_receipt(item_id,school_id,file_name,content_sha256,payload,actor_id)
 VALUES(1,1,'R1.pdf',UNHEX(SHA2('R1',256)),'R1',3),(2,1,'R2.pdf',UNHEX(SHA2('R2',256)),'R2',3);
INSERT INTO campus_pay_voucher(id,school_id,item_id,voucher_no,entry_date,direction,amount_cents,debit_code,credit_code,summary,actor_id,original_id)
 VALUES(1,1,1,'J1','2026-01-01',1,12345,'A','B','QA',2,NULL),
       (2,1,1,'J2','2026-01-02',-1,12345,'A','B','QA',4,1),
       (3,1,2,'J3','2026-01-03',1,12345,'A','B','QA',2,NULL);
'@
    $rows=Invoke-IsolatedSql $checks
    if($rows -match "bad_\w+`t[1-9]" -or $rows -notmatch "payment_vouchers`t3"){throw 'Valid payment and red voucher failed reconciliation.'}
    $change="START TRANSACTION; UPDATE campus_pay_item SET amount_cents=12346 WHERE id=2;"
    $rows=Invoke-IsolatedSql "$change $checks; ROLLBACK;"
    foreach($key in 'batch','source','book'){
        if($rows -notmatch "bad_payment_$key`t1"){throw "Missed payment mismatch in $key."}
    }
    $rows=Invoke-IsolatedSql "START TRANSACTION; UPDATE campus_pay_voucher SET amount_cents=12344 WHERE id=2; $checks; ROLLBACK;"
    if($rows -notmatch "bad_payment_book`t1"){throw 'Missed red voucher mismatch.'}
    foreach($ref in 'P2','P3'){
        $rows=Invoke-IsolatedSql "START TRANSACTION; UPDATE campus_pay_reference SET amount_cents=12344 WHERE bank_ref='$ref'; $checks; ROLLBACK;"
        if($rows -notmatch "bad_payment_book`t1"){throw "Missed bank amount mismatch in $ref."}
    }
    Write-Host 'PASS legacy archive, reversal and retry, one-cent discrepancies in item, bank payment, bank reversal and red voucher detected'

    # Keep the read-only backup account and ephemeral key confined to this synthetic school.
    $null=Invoke-IsolatedSql ("CREATE USER 'payment_read'@'127.0.0.1' IDENTIFIED BY '$readOnlySecret' REQUIRE SSL;" +
      'GRANT SELECT,SHOW VIEW ON `campus\_schooltest`.* TO ''payment_read''@''127.0.0.1'';')
    $backup=Join-Path $PSScriptRoot 'school-backup.ps1'
    $folder=Join-Path $base ".local/verification/school/$schoolId/payment-snapshots"
    $settings=@{CAMPUS_SCHOOL_CODE='schooltest';CAMPUS_SCHOOL_DB_PORT='13386';CAMPUS_SCHOOL_BACKUP_USER='payment_read'
        CAMPUS_SCHOOL_BACKUP_PASSWORD=$readOnlySecret;CAMPUS_SCHOOL_DB_CA=$null;CAMPUS_SCHOOL_DB_TLS=$null
        CAMPUS_SCHOOL_BACKUP_KEY=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))}
    $old=@{}
    foreach($k in $settings.Keys){$old[$k]=[Environment]::GetEnvironmentVariable($k);[Environment]::SetEnvironmentVariable($k,$settings[$k])}
    try{
        $saved=& $backup -Action backup -Directory $folder
        $rows=Invoke-IsolatedSql "UPDATE campus_pay_receipt SET payload='damaged' WHERE item_id=1; $checks;"
        if($rows -notmatch "bad_payment_book`t1"){throw 'Damaged receipt missed by reconciliation.'}
        $blocked=$false
        try{$null=& $backup -Action backup -Directory $folder}catch{
            if($_.Exception.Message -notlike '*school and original checks*'){throw}
            $blocked=$true
        }
        if(!$blocked){throw 'Damaged receipt accepted by backup.'}
        $env:CAMPUS_SCHOOL_BACKUP_PASSWORD=$null
        $restored=& $backup -Action restore -Directory $folder -BackupId $saved.id
        if($restored.hash -cne $saved.hash -or $restored.counts.paymentItems -ne 2 -or
           $restored.counts.paymentReceipts -ne 2 -or $restored.counts.paymentVouchers -ne 3 -or
           $restored.counts.archives -ne 1 -or $restored.counts.ledger -ne 2){throw 'Payment evidence recovery failed.'}
        Write-Host 'PASS damaged original blocked by reconciliation and backup, isolated restore hash matched, 2 receipts and 3 vouchers'
    }finally{foreach($k in $old.Keys){[Environment]::SetEnvironmentVariable($k,$old[$k])}}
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
            foreach($table in 'campus_audit','campus_model_policy','campus_archive','campus_approval_record','campus_budget_entry','campus_flow_snapshot',
                             'campus_pay_event','campus_pay_reference','campus_pay_receipt','campus_pay_voucher'){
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
            foreach($table in @('campus_quality_sample','campus_quality_run','campus_quality_charge','campus_flow_rule','campus_pay_batch','campus_pay_item')){
                $null=Invoke-IsolatedSql "SELECT * FROM $table; INSERT INTO $table SELECT * FROM $table WHERE FALSE;" school_service $service
                Invoke-IsolatedSql "DELETE FROM $table WHERE FALSE;" school_service $service -Denied
                Invoke-IsolatedSql "INSERT INTO $table SELECT * FROM $table WHERE FALSE;" school_read $readOnlySecret -Denied
            }
            $null=Invoke-IsolatedSql "UPDATE campus_pay_batch SET version_no=version_no WHERE FALSE; UPDATE campus_pay_item SET version_no=version_no WHERE FALSE;" school_service $service
            Write-Host 'PASS payment permissions: append-only bank references, receipts, vouchers and events'
            $null=Invoke-IsolatedSql "UPDATE campus_flow_rule SET enabled=enabled WHERE FALSE; UPDATE campus_quality_sample SET active=active WHERE FALSE; UPDATE campus_quality_run SET state=state WHERE FALSE;" school_service $service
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
            if($Version -eq 37){
                # A partially signed four-stage claim from RC1 must remain usable after migration.
                $null=Invoke-IsolatedSql @'
INSERT INTO campus_org_unit(id,school_id,code,name) VALUES(1,1,'QA','QA');
INSERT INTO campus_user(id,school_id,home_unit_id,staff_code,display_name) VALUES
 (1,1,1,'A','A'),(2,1,1,'B','B'),(3,1,1,'C','C'),(4,1,1,'D','D'),(5,1,1,'E','E'),(6,1,1,'F','F'),(7,1,1,'G','G');
INSERT INTO campus_rule_version(id,school_id,version_no,receipt_limit_cents,policy_json,published_by)
 VALUES(1,1,1,100,JSON_OBJECT(),1);
INSERT INTO campus_claim_revision(id,school_id,claim_no,revision_no,submitter_id,unit_id,rule_version_id,category,amount_cents,state,current_stage)
 VALUES(1,1,'B-QA',1,1,1,1,'service',200,'in_review',2);
INSERT INTO campus_assignment(school_id,revision_id,stage,user_id,actor_name)
 VALUES(1,1,1,2,'B'),(1,1,2,3,'C'),(1,1,3,4,'D'),(1,1,4,5,'E');
INSERT INTO campus_approval_record(school_id,revision_id,stage,actor_id,decision,opinion)
 VALUES(1,1,1,2,'approved','RC1');
'@
            }
            if($Version -eq 36){
                $null=Invoke-IsolatedSql @'
INSERT INTO campus_org_unit(id,school_id,code,name) VALUES(1,1,'QA','QA');
INSERT INTO campus_user(id,school_id,home_unit_id,staff_code,display_name) VALUES(1,1,1,'QA','QA');
INSERT INTO campus_model_call(school_id,actor_id,attempt,scene,provider_slot,provider_name,model_name,version_no,
  month_start,input_price,output_price,cost_units,input_tokens,output_tokens,status_code,finished_at)
VALUES(1,1,1,'probe','a','QA','sample',2,'2026-01-01',120,360,20400,137,11,'OK',UTC_TIMESTAMP(3));
'@
            }
            if($Version -eq 38){New-PaymentArchive}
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
            # Reuse the production ledger checks against synthetic legacy and shortened routes.
            $source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'reconcile-archives.ps1'))
            $checks=[regex]::Match($source,"(?s)SELECT 'bad_route',.*?(?=UNION ALL SELECT 'bad_source')").Value
            if(!$checks -or $checks.Contains(';')){throw 'Expected one aggregate ledger query.'}
            $clean="bad_route`t0`nbad_decisions`t0`nbad_archive`t0"
            $null=Invoke-IsolatedSql ([IO.File]::ReadAllText($files[37].FullName))
            if((Invoke-IsolatedSql "SELECT COUNT(*) FROM campus_flow_assignment WHERE slot=0 AND kind='primary' AND signed=(stage=1);") -ne 4 -or
               (Invoke-IsolatedSql "SELECT COUNT(*) FROM campus_approval_record WHERE slot=0 AND opinion='RC1' AND actor_id=2;") -ne 1){
                throw 'Legacy assignments or signature changed.'
            }
            if((Invoke-IsolatedSql $checks).Replace("`r",'') -ne $clean){throw 'Legacy in-flight ledger rejected.'}
            $null=Invoke-IsolatedSql @'
INSERT INTO campus_flow_snapshot(school_id,revision_id,rule_id,version_no,rule_name,stages_json,co_json)
 VALUES(1,1,NULL,1,'QA',JSON_ARRAY(1,2,3,4),JSON_ARRAY(JSON_OBJECT('stage',2,'userId',6)));
INSERT INTO campus_assignment(school_id,revision_id,stage,slot,user_id,actor_name,kind) VALUES(1,1,2,1,6,'F','co');
INSERT INTO campus_flow_delegate(school_id,unit_id,stage,user_id,agent_id,starts_at,ends_at,reason)
 VALUES(1,1,2,6,7,UTC_TIMESTAMP()-INTERVAL 1 MINUTE,UTC_TIMESTAMP()+INTERVAL 1 HOUR,'QA');
'@
            if((Invoke-IsolatedSql "SELECT user_id FROM campus_flow_assignment WHERE stage=2 AND slot=1;") -ne 7){throw 'Expected temporary delegate.'}
            $null=Invoke-IsolatedSql "UPDATE campus_flow_delegate SET agent_id=3 WHERE user_id=6;"
            if((Invoke-IsolatedSql "SELECT user_id FROM campus_flow_assignment WHERE stage=2 AND slot=1;") -ne 6){throw 'Duplicate actor permitted.'}
            $null=Invoke-IsolatedSql @'
INSERT INTO campus_approval_record(school_id,revision_id,stage,slot,actor_id,decision) VALUES(1,1,2,1,6,'approved');
UPDATE campus_flow_delegate SET agent_id=7 WHERE user_id=6;
'@
            if((Invoke-IsolatedSql "SELECT user_id FROM campus_flow_assignment WHERE stage=2 AND signed;") -ne 6){throw 'Signed slot delegated.'}
            Write-Host 'PASS RC1 in-flight signature, replay, co-sign and delegated identity isolation'
            $null=Invoke-IsolatedSql @'
INSERT INTO campus_claim_revision(id,school_id,claim_no,revision_no,submitter_id,unit_id,rule_version_id,category,amount_cents,state,current_stage)
 VALUES(2,1,'B-FAST',1,1,1,1,'service',200,'approved',2);
INSERT INTO campus_flow_snapshot(school_id,revision_id,rule_id,version_no,rule_name,stages_json,co_json)
 VALUES(1,2,NULL,1,'QA',JSON_ARRAY(1,2),JSON_ARRAY());
INSERT INTO campus_assignment(school_id,revision_id,stage,user_id,actor_name)
 VALUES(1,2,1,2,'B'),(1,2,2,3,'C');
INSERT INTO campus_assignment(school_id,revision_id,stage,slot,user_id,actor_name,kind,reason)
 VALUES(1,2,2,1,7,'G','added','QA');
INSERT INTO campus_flow_history(school_id,actor_id,actor_name,action_label,detail,reason,module,object_id)
 VALUES(1,3,'C','报账加签','QA','QA','claim',2);
INSERT INTO campus_approval_record(school_id,revision_id,stage,actor_id,decision)
 VALUES(1,2,1,2,'approved'),(1,2,2,3,'approved');
INSERT INTO campus_archive(school_id,revision_id,claim_no,archive_no) VALUES(1,2,'B-FAST','DA-FAST');
'@
            if((Invoke-IsolatedSql $checks) -notmatch "bad_decisions`t1"){throw 'Ledger allowed archive with an unsigned added slot.'}
            $null=Invoke-IsolatedSql "INSERT INTO campus_approval_record(school_id,revision_id,stage,slot,actor_id,decision) VALUES(1,2,2,1,7,'approved');"
            if((Invoke-IsolatedSql $checks).Replace("`r",'') -ne $clean){throw 'Ledger rejected valid routes.'}
            Write-Host 'PASS partial co-sign, two-stage archive ledger and missing added signature rejection'
            $null=Invoke-IsolatedSql "ALTER TABLE campus_quality_sample DROP INDEX uq_sample;"
            Test-Run 'check' '' 'quality index drift'
        }
        if($Version -eq 39){
            $null=Invoke-IsolatedSql ([IO.File]::ReadAllText($files[38].FullName))
            Test-Run 'check'
            $null=Invoke-IsolatedSql "ALTER TABLE campus_pay_item DROP INDEX uq_pay_active;"
            Test-Run 'check' '' 'payment index drift'
            $null=Invoke-IsolatedSql "ALTER TABLE campus_pay_item ADD UNIQUE KEY uq_pay_active (school_id,active_revision), DROP CHECK ck_pay_active;"
            Test-Run 'check' '' 'payment constraint drift'
            Write-Host 'PASS payment replay and rejection of duplicate-payment guard drift'
        }
        if($Version -eq 38){
            if((Invoke-IsolatedSql "SELECT COUNT(*) FROM campus_pay_item;") -ne 0){throw 'Unexpected payment created by migration.'}
            Test-PaymentJournal
            $null=Invoke-IsolatedSql "ALTER TABLE campus_approval_record DROP INDEX uq_flow_signature;"
            Test-Run 'check' '' 'approval index drift'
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
if(@($GrantsOnly,$RcUpgrades,$ApprovalOnly,$PaymentOnly | Where-Object { $_ }).Count -gt 1){
    throw 'Choose only one subset.'
}
if($PaymentOnly){
    Test-MigrationScenario 38
    Test-MigrationScenario 39
    return
}
if($ApprovalOnly){
    Test-MigrationScenario 37
    return
}
if($RcUpgrades){
    Test-MigrationScenario 35
    Test-MigrationScenario 36
    Test-MigrationScenario 37
    Test-MigrationScenario 38
    Test-MigrationScenario 39
    return
}
Test-MigrationScenario 0
if($GrantsOnly){return}
Test-MigrationScenario 32
Test-MigrationScenario 34
Test-MigrationScenario 35
Test-MigrationScenario 36
Test-MigrationScenario 37
Test-MigrationScenario 38
Test-MigrationScenario 39
Test-MigrationScenario 32 -DenyAlter
