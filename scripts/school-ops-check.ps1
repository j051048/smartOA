# Sourced by school-check.ps1 only. Ephemeral test identity is never written to disk or added to system trust.
function Test-SchoolHttps {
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
        $proc.StandardInput.WriteLine((@{cert=$cert.ExportCertificatePem();key=$rsa.ExportPkcs8PrivateKeyPem();admin=$firstSecret;web=$WebRoot}|ConvertTo-Json -Compress))
        $proc.StandardInput.Close()
        if(!$proc.WaitForExit(45000)){throw 'HTTPS self-check failed during timeout.'}
        if($proc.ExitCode -ne 0){
            $safe=[regex]::Match($stderr.Result,'HTTPS self-check failed during [a-zA-Z ]+\.').Value
            if($safe){throw $safe}
            throw 'HTTPS self-check failed during startup.'
        }
        $proof=$stdout.Result|ConvertFrom-Json
        if($proof.original -notmatch '^[a-f0-9]{64}$'){throw 'HTTPS self-check failed during attachment round trip.'}
        Write-Host "PASS HTTPS trust, Web, strict host and origin, roles, upload, read-back ($($proof.bytes) bytes), logout"
        return $proof
    }finally{
        if($proc -and !$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
        if($cert){$cert.Dispose()}
        $rsa.Dispose()
    }
}
function Test-SchoolRecovery($proof) {
    if(!$proof.bytes){throw 'Original upload required.'}
    $backup=Join-Path $PSScriptRoot 'school-backup.ps1'
    $folder=Join-Path $homePath '.local/snapshots'
    $key=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $settings=@{CAMPUS_SCHOOL_CODE='schooltest';CAMPUS_SCHOOL_DB_PORT='13386';CAMPUS_SCHOOL_BACKUP_USER='school_read';
        CAMPUS_SCHOOL_BACKUP_PASSWORD=$readSecret;CAMPUS_SCHOOL_BACKUP_KEY=$key}
    $previous=@{}
    foreach($k in $settings.Keys){$previous[$k]=[Environment]::GetEnvironmentVariable($k);[Environment]::SetEnvironmentVariable($k,$settings[$k])}
    try{
        $saved=& $backup -Action backup -Directory $folder
        $env:CAMPUS_SCHOOL_BACKUP_PASSWORD=$null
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
        $recovered=& $backup -Action restore @argsIn
        if($recovered.hash -cne $saved.hash -or $recovered.counts.bytes -ne $proof.bytes -or $recovered.counts.uploads -ne 1 -or
            $recovered.counts.modules -ne 1 -or $recovered.counts.original -cne $proof.original){throw 'Restored SQL or uploaded bytes differ.'}
        Write-Host "PASS school backup, wrong school, wrong key and tamper rejection, isolated restore, matching SQL and PDF SHA-256. $($recovered.counts.objects) objects, $($saved.protectedBytes) encrypted bytes, $($saved.elapsedSeconds)s backup, $($recovered.elapsedSeconds)s restore."
    }finally{foreach($k in $previous.Keys){[Environment]::SetEnvironmentVariable($k,$previous[$k])}}
}
