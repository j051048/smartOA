# Loaded by school-check.ps1 only after comparing the recovered data with the original.
function Test-MaintenanceSchool([hashtable]$AdminHeaders) {
    if($operation -ne 'restored' -or $origin -cne 'http://127.0.0.1:18286/api/v1' -or
        $recoveryId -cnotmatch '^[0-9a-f]{32}$' -or !$AdminHeaders.Authorization) {throw 'Expected an isolated school recovery.'}
    . $mysqlScript -Action status -SchoolRestore $recoveryId
    if($port -ne 13396 -or !$running -or !(Test-CampusMysqlOwner $running)){throw 'Wrong restored MySQL instance.'}
    function Invoke-MaintenanceFixtureSql([string]$sql) {
        if($running.HasExited -or !(Test-CampusMysqlOwner $running)){throw 'Lost restored MySQL instance.'}
        $start=New-SchoolProcess $client
        $start.Environment['MYSQL_PWD']=$serviceSecret
        $start.RedirectStandardInput=$true
        $start.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
        foreach($arg in @('--no-defaults','--no-login-paths','--host=127.0.0.1','--protocol=TCP','--port=13396',
            '--user=school_service','--batch','--skip-column-names','--ssl-mode=REQUIRED','--default-character-set=utf8mb4',
            '--local-infile=0','--database=campus_schooltest')){ $start.ArgumentList.Add($arg) }
        $mysqlProc=[Diagnostics.Process]::Start($start)
        $out=$mysqlProc.StandardOutput.ReadToEndAsync()
        $err=$mysqlProc.StandardError.ReadToEndAsync()
        try {
            $mysqlProc.StandardInput.WriteLine($sql)
            $mysqlProc.StandardInput.Close()
            if(!$mysqlProc.WaitForExit(15000)){throw 'Maintenance fixture SQL timeout.'}
            if($mysqlProc.ExitCode){
                throw "Maintenance fixture failure $([regex]::Match($err.Result,'ERROR [0-9]+ .*?at line [0-9]+').Value)"
            }
            return $out.Result.Trim()
        }finally{if(!$mysqlProc.HasExited){$mysqlProc.Kill()}}
    }
    # Limit lockout tests to a synthetic user after comparing the restored snapshot.
    $badLogin=@{username='qa_other';password=[guid]::NewGuid().ToString('N')}|ConvertTo-Json -Compress
    foreach($i in 1..6){
        $reply=Invoke-WebRequest "$origin/auth/login" -ContentType application/json -Body $badLogin -Method Post -NoProxy -MaximumRedirection 0 -SkipHttpErrorCheck -TimeoutSec 10
        if(($i -lt 6 -and $reply.StatusCode -ne 401) -or ($i -eq 6 -and $reply.StatusCode -ne 429)){throw 'Account lockout missing.'}
    }
    $logged=Invoke-MaintenanceFixtureSql @'
SELECT SUM(event_code='login_failed')>=5 AND SUM(event_code='login_locked')=1 FROM campus_audit a
JOIN campus_user u ON a.school_id=u.school_id AND a.actor_id=u.id WHERE u.staff_code='qa_other';
'@
    if($logged -ne '1'){throw 'Missing failed authentication audit.'}
    Write-Host 'PASS temporary account lockout and failed login audit'
    $options=@{Headers=$AdminHeaders;MaximumRedirection=0;NoProxy=$true;TimeoutSec=12}
    $endpoint="$origin/admin/maintenance"
    function Invoke-MaintenanceAction([string]$action) {
        Invoke-RestMethod $endpoint @options -Method Post -ContentType application/json -Body (@{action=$action}|ConvertTo-Json -Compress)
    }
    $before=Invoke-RestMethod $endpoint @options
    if(!$before.purgeEnabled -or $before.retentionDays -ne 30 -or $before.uploads -or $before.sessions){
        throw 'Expected an empty maintenance queue in a fresh restore.'
    }
    # Only synthetic records on the disposable restore. Age every archived/returned original to exercise key binding.
    $null=Invoke-MaintenanceFixtureSql @'
START TRANSACTION;
SET @owner=(SELECT owner_id FROM campus_submission WHERE school_id=1 LIMIT 1);
SET @old=UTC_TIMESTAMP(3)-INTERVAL 60 DAY;
UPDATE campus_meeting_task SET due_date=DATE(UTC_TIMESTAMP()+INTERVAL 8 HOUR)-INTERVAL 1 DAY
  WHERE school_id=1 AND state='pending';
UPDATE campus_upload u SET u.created_at=@old WHERE u.school_id=1 AND EXISTS
  (SELECT 1 FROM campus_office_file f WHERE f.school_id=u.school_id AND f.upload_id=u.id);
UPDATE campus_upload u SET u.created_at=@old WHERE u.school_id=1 AND EXISTS
  (SELECT 1 FROM campus_attachment a WHERE a.school_id=u.school_id AND a.object_key=u.object_key);
UPDATE campus_upload u SET u.created_at=@old WHERE u.school_id=1 AND EXISTS
  (SELECT 1 FROM campus_leave_file f WHERE f.school_id=u.school_id AND f.upload_id=u.id);
INSERT INTO campus_upload(school_id,owner_id,object_key,file_name,media_type,file_size,content_sha256,payload,created_at)
SELECT 1,@owner,CONCAT('maint-',kind),'qa.pdf','application/pdf',3,UNHEX(SHA2('abc',256)),'abc',IF(kind='recent',UTC_TIMESTAMP(3),@old)
FROM (SELECT 'loose' AS kind UNION ALL SELECT 'cache' UNION ALL SELECT 'recent' UNION ALL SELECT 'draft'
      UNION ALL SELECT 'edited' UNION ALL SELECT 'fresh-cache') kinds;
INSERT INTO campus_claim_draft(school_id,owner_id,form_json)
VALUES(1,@owner,JSON_OBJECT('category','procurement','amountCents',0,'title','','description',''));
INSERT INTO campus_claim_draft_file(draft_id,position_no,upload_id,material_code)
SELECT LAST_INSERT_ID(),1,id,'voucher' FROM campus_upload WHERE school_id=1 AND object_key='maint-draft';
INSERT INTO campus_material_preview(school_id,owner_id,upload_id,content_sha256,material_code,rule_version_id,risk_version,
  engine_version,state,edit_version,created_at,updated_at)
SELECT 1,@owner,id,content_sha256,'voucher',(SELECT MAX(id) FROM campus_rule_version WHERE school_id=1),
  (SELECT MAX(version_no) FROM campus_risk_policy WHERE school_id=1),'fixture','failed',object_key='maint-edited',@old,
  IF(object_key='maint-fresh-cache',UTC_TIMESTAMP(3),@old)
FROM campus_upload WHERE school_id=1 AND object_key IN ('maint-cache','maint-draft','maint-edited','maint-fresh-cache');
INSERT INTO campus_session VALUES(UNHEX(SHA2(UUID(),256)),1,@owner,@old),
  (UNHEX(SHA2(UUID(),256)),1,@owner,UTC_TIMESTAMP(3)-INTERVAL 1 DAY);
SET @start=UTC_TIMESTAMP()+INTERVAL 8 HOUR-INTERVAL 1 DAY;
SET @end=@start+INTERVAL 1 HOUR;
INSERT INTO campus_meeting(school_id,meeting_no,publisher_id,publisher_name,publisher_unit,request_id,request_hash,
  title,place,note,start_at,end_at,opens_at,closes_at)
VALUES(1,'QA-MAINT',@owner,'qa','qa','qa-meeting',UNHEX(SHA2(UUID(),256)),'qa','qa','',@start,@end,@start,@end);
SET @meeting=LAST_INSERT_ID();
INSERT INTO campus_venue(school_id,creator_id,request_id,request_hash,name,location,capacity,note,enabled,hours_json)
VALUES(1,@owner,'qa-site',UNHEX(SHA2(UUID(),256)),'qa-site','qa',10,'',1,JSON_ARRAY());
SET @venue=LAST_INSERT_ID();
INSERT INTO campus_booking(school_id,booking_no,owner_id,applicant,unit_name,request_id,request_hash,venue_id,venue_name,
  location,start_at,end_at,people,purpose,state,meeting_id)
VALUES
  (1,'QA-MAINT-1',@owner,'qa','qa','qa-book-1',UNHEX(SHA2(UUID(),256)),@venue,'qa-site','qa',@start,@end,1,'qa','approved',@meeting),
  (1,'QA-MAINT-2',@owner,'qa','qa','qa-book-2',UNHEX(SHA2(UUID(),256)),@venue,'qa-site','qa',@start,@end,1,'qa','pending',NULL),
  (1,'QA-MAINT-3',@owner,'qa','qa','qa-book-3',UNHEX(SHA2(UUID(),256)),@venue,'qa-site','qa',@start,@end,1,'qa','returned',NULL),
  (1,'QA-MAINT-4',@owner,'qa','qa','qa-book-4',UNHEX(SHA2(UUID(),256)),@venue,'qa-site','qa',@start,@end,1,'qa','cancelled',NULL),
  (1,'QA-MAINT-5',@owner,'qa','qa','qa-book-5',UNHEX(SHA2(UUID(),256)),@venue,'qa-site','qa',@start+INTERVAL 2 DAY,@end+INTERVAL 2 DAY,1,'qa','approved',NULL);
INSERT INTO campus_booking_event(school_id,booking_id,version_no,event_action,actor_id,actor_name,note)
SELECT 1,id,1,'create',@owner,'qa','' FROM campus_booking WHERE school_id=1 AND venue_id=@venue;
COMMIT;
'@
    $preview=Invoke-MaintenanceAction 'preview'
    if(!$preview.last.dryRun -or $preview.last.automatic -or $preview.uploads -ne 2 -or $preview.bytes -ne 6 -or
        $preview.previews -ne 1 -or $preview.sessions -ne 1){throw 'Unsafe maintenance preview.'}
    # Verify the scheduler independently before exercising replay through the admin endpoint.
    $pending=$preview.bookings
    for($i=0;$i -lt 32 -and $pending -gt 0;$i++){
        Start-Sleep -Milliseconds 500
        $pending=(Invoke-RestMethod $endpoint @options).bookings
    }
    if($pending -ne 0){throw 'Scheduled booking transitions did not finish.'}
    for($i=0;$i -lt 20;$i++){
        if((Invoke-MaintenanceFixtureSql 'SELECT COUNT(*) FROM campus_meeting_event WHERE action_code="auto";') -eq '1'){break}
        Start-Sleep -Milliseconds 500
    }
    Start-Sleep -Milliseconds 1200
    $null=Invoke-MaintenanceAction 'sync'
    $synced=Invoke-MaintenanceAction 'sync'
    if($synced.bookings -ne 0 -or $synced.uploads -ne 2){throw 'Unexpected booking sync side effects.'}
    $applied=Invoke-MaintenanceAction 'apply'
    if($applied.last.dryRun -or $applied.last.automatic -or $applied.last.uploads -ne 2 -or $applied.last.previews -ne 1 -or
        $applied.last.sessions -ne 1 -or $applied.last.bytes -ne 6 -or $applied.uploads -or $applied.sessions){
        throw 'Wrong maintenance batch.'
    }
    $again=Invoke-MaintenanceAction 'apply'
    if($again.last.uploads -or $again.last.previews -or $again.last.sessions){throw 'Maintenance replay failed.'}
    $result=Invoke-MaintenanceFixtureSql @'
SELECT COUNT(*)=4 FROM campus_attachment a JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
  AND u.content_sha256=a.content_sha256 AND u.content_sha256=UNHEX(SHA2(u.payload,256)) WHERE a.school_id=1;
SELECT COUNT(*)=3 FROM campus_office_file f JOIN campus_upload u ON u.school_id=f.school_id AND u.id=f.upload_id
  WHERE f.school_id=1 AND u.created_at<UTC_TIMESTAMP(3)-INTERVAL 59 DAY AND u.content_sha256=UNHEX(SHA2(u.payload,256));
SELECT COUNT(*)=1 FROM campus_meeting_task t JOIN campus_meeting_event e ON t.id=e.task_id AND e.version_no=t.version_no
  WHERE t.school_id=1 AND e.action_code='auto' AND t.state='pending' AND t.version_no=2 AND t.remind_count=1 AND t.auto_sent=1
    AND (SELECT COUNT(*) FROM campus_wx_message m WHERE m.module='followup' AND m.object_id=t.id AND m.event_key='task-2')=2;
SELECT COUNT(*)=1 FROM campus_leave_file f JOIN campus_upload u ON u.school_id=f.school_id AND u.id=f.upload_id
  WHERE f.school_id=1 AND u.created_at<UTC_TIMESTAMP(3)-INTERVAL 59 DAY AND u.content_sha256=UNHEX(SHA2(u.payload,256));
SELECT COUNT(*)=4 FROM campus_upload WHERE school_id=1 AND object_key IN ('maint-draft','maint-recent','maint-fresh-cache','maint-edited');
SELECT COUNT(*)=3 FROM campus_material_preview WHERE school_id=1 AND engine_version='fixture';
SELECT COUNT(*)=1 FROM campus_session WHERE school_id=1 AND expires_at<UTC_TIMESTAMP(3);
SELECT GROUP_CONCAT(CONCAT(state,version_no) ORDER BY booking_no)='completed2,expired2,expired2,cancelled1,approved1'
  FROM campus_booking WHERE school_id=1 AND booking_no LIKE 'QA-MAINT-%';
SELECT COUNT(*)=3 FROM campus_booking_event e JOIN campus_booking b ON b.school_id=e.school_id AND b.id=e.booking_id
  WHERE b.school_id=1 AND b.booking_no LIKE 'QA-MAINT-%' AND e.actor_id IS NULL AND e.event_action IN ('complete','expire');
SELECT COUNT(*)=1 FROM campus_booking b JOIN campus_meeting m ON m.school_id=b.school_id AND m.id=b.meeting_id
  WHERE b.school_id=1 AND b.booking_no='QA-MAINT-1' AND m.meeting_no='QA-MAINT';
SELECT COUNT(*)=2 FROM campus_audit a JOIN campus_maintenance_run r ON r.id=a.object_id AND r.school_id=a.school_id
  AND r.actor_id=a.actor_id WHERE a.school_id=1 AND a.event_code='maintenance_apply' AND r.dry_run=0;
'@
    if(($result -split '\r?\n' -join ',') -ne '1,1,1,1,1,1,1,1,1,1,1'){throw "Maintenance evidence failed ($result)."}
    Write-Host 'PASS meeting evidence, exactly one automatic reminder for both parties, isolated cleanup, leave proof, draft and archive protection, audit, scheduled booking transitions, repeat sync, meeting link and terminal state preservation'
}
