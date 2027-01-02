# Sourced by school-check.ps1 only. Ephemeral test identity is never written to disk or added to system trust.
function Test-SchoolHttps($ExpectedProof) {
    $proc=$null
    $rsa=[Security.Cryptography.RSA]::Create(2048)
    try{
        $certReq=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=school.test',$rsa,
            [Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
        $san.AddDnsName('school.test')
        $certReq.CertificateExtensions.Add($san.Build())
        $now=[DateTimeOffset]::UtcNow
        $cert=$certReq.CreateSelfSigned($now.AddMinutes(-2),$now.AddMinutes(20))
        $start=New-SchoolProcess (Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
        $start.ArgumentList.Add((Join-Path $PSScriptRoot 'school-https-check.mjs'))
        $start.RedirectStandardInput=$true
        $start.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
        $proc=[Diagnostics.Process]::Start($start)
        $stdout=$proc.StandardOutput.ReadToEndAsync()
        $stderr=$proc.StandardError.ReadToEndAsync()
        $settings=@{cert=$cert.ExportCertificatePem();key=$rsa.ExportPkcs8PrivateKeyPem();web=$WebRoot;
            admin=$adminSecret;staff=$staffSecret;expected=$ExpectedProof;ui=($OnboardingUI -and !$ExpectedProof);
            fixture=@{signer=$signer;password=$serviceSecret;gateway=$gatewayFixture}}
        $proc.StandardInput.WriteLine(($settings|ConvertTo-Json -Depth 6 -Compress))
        $proc.StandardInput.Close()
        if(!$proc.WaitForExit(180000)){throw 'HTTPS self-check failed during timeout.'}
        if($proc.ExitCode -ne 0){
            $safe=[regex]::Match($stderr.Result,'HTTPS self-check failed during [a-zA-Z0-9 ]+\.').Value
            if($safe){throw $safe}
            throw 'HTTPS self-check failed during startup.'
        }
        $proof=$stdout.Result|ConvertFrom-Json
        if($proof.digest -cnotmatch '^[a-f0-9]{64}$' -or !$proof.id -or !$proof.previous){throw 'HTTPS self-check failed during archive comparison.'}
        Write-Host 'PASS offline license, school cap, leader approval, signed credit replay, monthly freeze and independent reconciliation'
        if(!$ExpectedProof){Write-Host 'PASS first school MFA, forced password change, customer isolation, school HTTPS to service, scoped creation, retries, approval, revocation, reopening, rating and business metrics'}
        Write-Host 'PASS school HTTPS to company gateway, token billing, cached replay, invalid result refund, school ledger and margin'
        if(!$ExpectedProof){Write-Host 'PASS signed files-only install, incomplete setup blocked, school activation, upgrade, receipt, support and replay'}
        if(!$ExpectedProof){Write-Host 'PASS onboarding, XLSX staff, four named approvers, formal material rules, budget, return and replace, finance review, four signatures and archive print data, payment approval, cashier receipt, posting and four-way reconciliation'}
        Write-Host 'PASS draft replay, single return and archive notices, inbox-only delivery, matching message history'
        Write-Host 'PASS quality test set, custom receipt signature label and teacher isolation'
        if($settings.ui){Write-Host "PASS Web onboarding, Excel import, department routing and A4 approval PDF. Artifacts in $homePath/.local"}
        Write-Host "PASS school meeting minutes, acceptance, attachments and task isolation"
        Write-Host "PASS school leave approval, proof download, early return and attendance"
        Write-Host "PASS HTTPS trust, Web, strict host and origin, roles, upload, read-back ($($proof.bytes) bytes), logout"
        return $proof
    }finally{
        if($proc -and !$proc.HasExited){$proc.Kill($true);$proc.WaitForExit()}
        if($cert){$cert.Dispose()}
        $rsa.Dispose()
    }
}
function Test-SchoolRecovery($proof) {
    if(!$proof.bytes){throw 'Original upload required.'}
    $backup=Join-Path $PSScriptRoot 'school-backup.ps1'
    $folder=Join-Path $homePath '.local/snapshots'
    $key=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    # Put the boundary well outside this rehearsal, even if it happens to run at 02:00 in Shanghai.
    $settings=@{CAMPUS_SCHOOL_CODE='schooltest';CAMPUS_SCHOOL_DB_PORT='13386';CAMPUS_SCHOOL_BACKUP_USER='school_read';
        CAMPUS_BACKUP_HOUR=[string][DateTime]::UtcNow.AddHours(14).Hour;CAMPUS_BACKUP_RETENTION_DAYS='7';
        CAMPUS_SCHOOL_BACKUP_PASSWORD=$readSecret;CAMPUS_SCHOOL_BACKUP_KEY=$key}
    $previous=@{}
    foreach($k in $settings.Keys){$previous[$k]=[Environment]::GetEnvironmentVariable($k);[Environment]::SetEnvironmentVariable($k,$settings[$k])}
    try{
        $saved=& $backup -Action backup -Directory $folder
        $firstScheduled=& $backup -Action scheduled -Directory $folder
        $again=& $backup -Action scheduled -Directory $folder
        $scheduledDir=Join-Path $folder 'schooltest'
        if(!$firstScheduled.created -or $again.created -or $firstScheduled.id -cne $again.id -or
            $saved.id -ceq $firstScheduled.id -or @(Get-ChildItem -LiteralPath $scheduledDir -Filter '*.campus' -File).Count -ne 1){
            throw 'Duplicate or missing scheduled school backup.'
        }
        # Prove that post-restore reads cannot accidentally come from the source.
        $env:CAMPUS_SCHOOL_BACKUP_KEY=$null
        $env:CAMPUS_SCHOOL_BACKUP_PASSWORD=$null
        & $mysqlScript -Action stop -SchoolTest $testId
        $health=& $backup -Action health -Directory $folder
        if(!$health.healthy -or $health.id -cne $firstScheduled.id){throw 'Offline backup health check failed.'}
        $env:CAMPUS_SCHOOL_BACKUP_KEY=$key
        $checked=& $backup -Action verify -Directory $scheduledDir -BackupId $firstScheduled.id
        if($checked.hash -cne $health.hash){throw 'Scheduled backup digest mismatch.'}
        Write-Host 'PASS scheduled school backup, same-slot replay, offline health and authenticated read-back'
        # Separate, ACL-protected destination. Never use a live external backup mount in a rehearsal.
        $replica=Join-Path $homePath '.local/replica'
        . "$PSScriptRoot/backup-common.ps1"
        New-CampusProtectedDirectory $replica
        $start=New-SchoolProcess (Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
        $start.ArgumentList.Add((Join-Path $PSScriptRoot 'school-replica.mjs'))
        $start.Environment['CAMPUS_SCHOOL_CODE']='schooltest'
        $start.Environment['CAMPUS_SCHOOL_BACKUP_KEY']=$key
        $start.Environment['CAMPUS_BACKUP_ROOT']=$folder
        $start.Environment['CAMPUS_REPLICA_ROOT']=$replica
        $proc=[Diagnostics.Process]::Start($start)
        try{
            if(!$proc.WaitForExit(120000) -or $proc.ExitCode -ne 0){throw 'Replica verification failed.'}
            $copied=$proc.StandardOutput.ReadToEnd()|ConvertFrom-Json
            if(!$copied.created -or $copied.id -cne $firstScheduled.id){throw 'Unexpected replica identity.'}
        }finally{if(!$proc.HasExited){$proc.Kill($true)};$proc.Dispose()}
        Write-Host 'PASS isolated encrypted replica, no database credentials and two authenticated reads'
        $argsIn=@{Directory=$folder;BackupId=$saved.id}
        $verified=& $backup -Action verify @argsIn
        if($verified.hash -cne $saved.hash){throw 'Read-back failed.'}
        $env:CAMPUS_SCHOOL_BACKUP_KEY=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
        $blocked=$false
        try{$null=& $backup -Action restore @argsIn}catch{if($_.Exception.Message -notlike '*backup authentication*'){throw};$blocked=$true}
        if(!$blocked){throw 'Wrong key accepted.'}
        $env:CAMPUS_SCHOOL_BACKUP_KEY=$key
        $env:CAMPUS_SCHOOL_CODE='another_school'
        $blocked=$false
        try{$null=& $backup -Action verify @argsIn}catch{if($_.Exception.Message -notlike '*backup authentication*'){throw};$blocked=$true}
        if(!$blocked){throw 'Cross-school backup accepted.'}
        $env:CAMPUS_SCHOOL_CODE='schooltest'
        $copy=Join-Path $folder 'damaged'
        $null=New-Item -ItemType Directory -Path $copy
        $name="$($saved.id).campus"
        $bytes=[IO.File]::ReadAllBytes((Join-Path $folder $name))
        $bytes[-1]=$bytes[-1] -bxor 1
        [IO.File]::WriteAllBytes((Join-Path $copy $name),$bytes)
        $blocked=$false
        try{$null=& $backup -Action verify -BackupId $saved.id -Directory $copy}catch{if($_.Exception.Message -notlike '*backup authentication*'){throw};$blocked=$true}
        if(!$blocked){throw 'Damaged copy accepted.'}
        $recovered=& $backup -Action restore -Directory (Join-Path $replica 'schooltest') -BackupId $firstScheduled.id -TestRun $fixtureRun
        $counts=$recovered.counts
        if($recovered.hash -cne $firstScheduled.hash -or $counts.bytes -ne $proof.bytes -or $counts.uploads -ne 7 -or
            $counts.attachments -ne 4 -or $counts.archives -ne 1 -or $counts.ledger -ne 4 -or
            $counts.evidenceRecords -ne 1 -or $counts.evidenceParts -lt 3 -or
            $counts.paymentItems -ne 1 -or $counts.paymentReceipts -ne 1 -or $counts.paymentVouchers -ne 1 -or
            $counts.modules -ne 2 -or !$counts.deliverySchema -or $counts.objects -lt 149 -or
            $counts.migrationVersion -lt 50){throw 'Restored schema, SQL or uploaded bytes differ.'}
        Write-Host "PASS school backup, wrong school, wrong key and tamper rejection, isolated restore, matching SQL and PDF SHA-256. $($counts.objects) objects, $($firstScheduled.protectedBytes) encrypted bytes, $($firstScheduled.elapsedSeconds)s backup, $($recovered.elapsedSeconds)s restore."
        $recoveryId=$recovered.RestoreId
        if($recoveryId -cnotmatch '^[0-9a-f]{32}$'){throw 'Invalid school recovery identity.'}
        $env:CAMPUS_SCHOOL_BACKUP_KEY=$null
        try{
            & $mysqlScript -Action start -SchoolRestore $recoveryId -SchoolRestoreCode schooltest
            Initialize-SchoolDatabase $recoveryId
            Start-SchoolJar 'restored' $proof
            Start-SchoolJar 'mfa'
            Start-SchoolJar 'missing-factor'
            Write-Host 'PASS restart rejected after loss of configured administrator factor'
        }finally{& $mysqlScript -Action stop -SchoolRestore $recoveryId}
    }finally{foreach($k in $previous.Keys){[Environment]::SetEnvironmentVariable($k,$previous[$k])}}
}
