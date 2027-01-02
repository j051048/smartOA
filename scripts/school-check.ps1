#requires -Version 7.2
# Isolated Windows deployment rehearsal. Never reads a school or daily pilot password.
[CmdletBinding()]
param([switch]$Build,[switch]$Operations,[switch]$OnboardingUI,[string]$WebRoot)
$ErrorActionPreference='Stop'
$base=Split-Path $PSScriptRoot -Parent
. "$PSScriptRoot/test-lifecycle.ps1"
Write-CampusTestSpaceWarning
$testId=[guid]::NewGuid().ToString('N')
$work=Join-Path $base '.local/verification/school'
$jar=Join-Path $work 'target/campus-api.jar'
$homePath=Join-Path $work "$testId/pilot"
$java=Join-Path $base '.local/jdk-25.0.5.1+2/bin/java.exe'
if(!(Test-Path -LiteralPath $java -PathType Leaf)){
    $java=if($env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin/java.exe') -PathType Leaf)){
        Join-Path $env:JAVA_HOME 'bin/java.exe'
    }else{(Get-Command java.exe -CommandType Application -ErrorAction Stop).Source}
}
$mysqlScript=Join-Path $PSScriptRoot 'mysql.ps1'
if($OnboardingUI){$Operations=$true}
if($Operations){
    if(!$WebRoot){$WebRoot=Join-Path $base 'apps/web/dist'}
    $WebRoot=(Resolve-Path -LiteralPath $WebRoot).Path
    . "$PSScriptRoot/school-ops-check.ps1"
}
$apiPort=18286
$origin="http://127.0.0.1:$apiPort/api/v1"
if($Build){
    $oldJava=$env:JAVA_HOME
    try{
        $jdk=Join-Path $base '.local/jdk-25.0.5.1+2'
        if(Test-Path -LiteralPath (Join-Path $jdk 'bin/java.exe') -PathType Leaf){$env:JAVA_HOME=$jdk}
        $maven=Join-Path $base '.local/apache-maven-3.9.11/bin/mvn.cmd'
        if(!(Test-Path -LiteralPath $maven -PathType Leaf)){
            $maven=(Get-Command mvn.cmd -CommandType Application -ErrorAction Stop).Source
        }
        & $maven -o -B -ntp -f (Join-Path $base 'apps/api/pom.xml') "-Dmaven.repo.local=$base/.local/m2" "-Dcampus.build.directory=$work/target" package
        if($LASTEXITCODE){throw 'Independent school JAR build failed.'}
    }finally{ $env:JAVA_HOME=$oldJava }
}
if(!(Test-Path -LiteralPath $jar)){throw 'Run school-check.ps1 -Build first.'}
if(!(Test-Path -LiteralPath (Join-Path $base '.local/downloads/mysql-8.4.13.1-winx64.zip'))){throw 'Local MySQL package required.'}
if(Test-Path -LiteralPath $homePath){throw 'Expected a fresh test directory.'}
if([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $apiPort){throw 'School test API port is occupied.'}
Write-Host "School test $testId"
function New-SchoolProcess([string]$exe) {
    $start=[Diagnostics.ProcessStartInfo]::new()
    $start.FileName=$exe
    $start.WorkingDirectory=$homePath
    $start.UseShellExecute=$false
    $start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$true
    $start.RedirectStandardError=$true
    foreach($key in @($start.Environment.Keys)){
        if($key -match '^(CAMPUS_|MYSQL_|SPRING_|JDK_JAVA_OPTIONS|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|LOADER_|NODE_OPTIONS)'){[void]$start.Environment.Remove($key)}
    }
    return $start
}
function Invoke-SchoolMigration([string]$Action,[string]$ClientPath) {
    $start=New-SchoolProcess (Get-Command node.exe).Source
    $start.Environment['CAMPUS_SCHOOL_CODE']='schooltest'
    $start.Environment['CAMPUS_SCHOOL_DB_PORT']='13386'
    $start.Environment['CAMPUS_SCHOOL_MIGRATION_USER']='school_migrate'
    $start.Environment['CAMPUS_SCHOOL_MIGRATION_PASSWORD']=$migrationSecret
    $start.Environment['CAMPUS_MYSQL_BIN']=Split-Path $ClientPath -Parent
    $provision=$Action -in 'prepare','activate'
    if($provision){
        $start.Environment['CAMPUS_SCHOOL_DB_ADMIN_USER']='root'
        $start.Environment['CAMPUS_SCHOOL_DB_ADMIN_PASSWORD']=$cfg.rootPassword
        $start.Environment['CAMPUS_SCHOOL_DB_USER']='school_service'
        $start.Environment['CAMPUS_SCHOOL_DB_PASSWORD']=$serviceSecret
        $start.Environment['CAMPUS_SCHOOL_BACKUP_USER']='school_read'
        $start.Environment['CAMPUS_SCHOOL_BACKUP_PASSWORD']=$readSecret
        $start.ArgumentList.Add((Join-Path $PSScriptRoot 'school-grants.mjs'))
    }else{$start.ArgumentList.Add((Join-Path $PSScriptRoot 'school-migrate.mjs'))}
    $start.ArgumentList.Add($Action)
    $proc=[Diagnostics.Process]::Start($start)
    $out=$proc.StandardOutput.ReadToEndAsync()
    $err=$proc.StandardError.ReadToEndAsync()
    try{
        if(!$proc.WaitForExit(120000) -or $proc.ExitCode -ne 0){throw "School migration $Action failed."}
        $result=($out.Result.Trim().Split("`n")[-1]|ConvertFrom-Json)
        if($provision){
            if($result.action -ne $Action -or $result.accounts -ne 3){throw 'Unexpected provisioning result.'}
            Write-Host "PASS school accounts $Action"
            return
        }
        if($result.pending.Count -or $result.latest -lt 46 -or ($Action -eq 'apply' -and $result.applied -ne $result.latest)){
            throw "Unexpected migration result during $Action."
        }
        Write-Host "PASS migration $Action, version $($result.latest), applied $($result.applied)"
    }finally{if(!$proc.HasExited){$proc.Kill()}}
}
function Initialize-SchoolDatabase([string]$RecoveryId) {
    # Recovery has its own server and a restored schema. Only provision the restricted runtime account there.
    if($RecoveryId){
        . $mysqlScript -Action status -SchoolRestore $RecoveryId
    }else{
        . $mysqlScript -Action status -SchoolTest $testId
    }
    $expectedPort=if($RecoveryId){13396}else{13386}
    if($port -ne $expectedPort -or !$running -or !(Test-CampusMysqlOwner $running)){throw 'School fixture identity failed.'}
    if($Operations -and !$RecoveryId){
        Invoke-SchoolMigration prepare $client
        Invoke-SchoolMigration apply $client
        Invoke-SchoolMigration check $client
        Invoke-SchoolMigration activate $client
        return
    }
    $start=New-SchoolProcess $client
    $start.Environment['MYSQL_PWD']=$cfg.rootPassword
    $start.RedirectStandardInput=$true
    $start.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
    foreach($arg in @('--no-defaults','--no-login-paths','--host=127.0.0.1','--protocol=TCP',"--port=$expectedPort",'--user=root',
        '--batch','--ssl-mode=REQUIRED','--default-character-set=utf8mb4','--local-infile=0','--database=campus_schooltest')){
        $start.ArgumentList.Add($arg)
    }
    $schema=@()
    if(!$RecoveryId -and !$Operations){
        $schema=@(Get-ChildItem -LiteralPath (Join-Path $base 'infra/mysql/init') -Filter '*.sql' -File |Sort-Object Name)
        if($schema.Count -lt 50){throw 'Incomplete schema.'}
    }
    # Restores and the quick bootstrap use the same per-table policy as new schools.
    $rights=@(& node (Join-Path $PSScriptRoot 'school-migrate-fixture.mjs'))
    if($LASTEXITCODE -ne 0 -or $rights.Count -lt 113){throw 'School rehearsal grants missing.'}
    $proc=[Diagnostics.Process]::Start($start)
    $out=$proc.StandardOutput.ReadToEndAsync()
    $err=$proc.StandardError.ReadToEndAsync()
    try{
        foreach($f in $schema){$proc.StandardInput.WriteLine([IO.File]::ReadAllText($f.FullName))}
        $proc.StandardInput.WriteLine("CREATE USER 'school_service'@'127.0.0.1' IDENTIFIED BY '$serviceSecret' REQUIRE SSL;")
        foreach($statement in $rights){$proc.StandardInput.WriteLine($statement)}
        $proc.StandardInput.Close()
        if(!$proc.WaitForExit(60000) -or $proc.ExitCode -ne 0){
            $code=[regex]::Match($err.Result,'ERROR [0-9]+').Value
            throw "School schema setup failed ($code)."
        }
    }finally{ if(!$proc.HasExited){$proc.Kill()} }
}
function Start-SchoolJar([string]$operation,$expectedProof){
    $start=New-SchoolProcess $java
    if($Operations){$start.Environment['CAMPUS_LICENSE_PUBLIC_KEY_FILE']=$licensePublic}
    if($Operations -and $operation -in 'restart','restored'){
        $start.Environment['CAMPUS_AI_ENABLED']='1'
        $start.Environment['CAMPUS_COMPANY_AI_URL']='https://127.0.0.1:18487/gateway/v1'
        $start.Environment['CAMPUS_COMPANY_AI_KEY']=$gatewayToken
        $start.Environment['CAMPUS_SERVICE_URL']='https://127.0.0.1:18487/service/v1'
        $start.Environment['CAMPUS_SERVICE_KEY']=$serviceToken
        $start.ArgumentList.Add("-Djavax.net.ssl.trustStore=$gatewayTrust")
        $start.ArgumentList.Add('-Djavax.net.ssl.trustStoreType=PKCS12')
        $start.ArgumentList.Add('-Djavax.net.ssl.trustStorePassword=changeit')
    }
    $start.Environment['CAMPUS_SCHOOL_CODE']='schooltest'
    $start.Environment['CAMPUS_SCHOOL_DB_USER']='school_service'
    $start.Environment['CAMPUS_SCHOOL_DB_PASSWORD']=$serviceSecret
    $start.Environment['CAMPUS_SCHOOL_DB_PORT']=if($operation -in 'restored','mfa','missing-factor'){'13396'}else{'13386'}
    $start.Environment['CAMPUS_RISK_PORT']='18287'
    if($Operations){
        $start.Environment['CAMPUS_ENV']='school'
        $start.Environment['CAMPUS_CONTAINER']='true'
    }
    if($operation -eq 'mfa'){
        # Independent, ephemeral second factor only for the first-run challenge.
        $otpKey=[Security.Cryptography.RandomNumberGenerator]::GetBytes(20)
        $bits=($otpKey | ForEach-Object {[Convert]::ToString($_,2).PadLeft(8,'0')}) -join ''
        $factor=(0..31 | ForEach-Object {'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[[Convert]::ToInt32($bits.Substring($_*5,5),2)]}) -join ''
        $start.Environment['CAMPUS_ADMIN_TOTP_SECRET']=$factor
    }
    if($operation -eq 'restored'){
        $start.Environment['CAMPUS_MAINTENANCE_PURGE']='true'
        $start.Environment['CAMPUS_MAINTENANCE_BOOKING_SCAN_MS']='1000'
        $start.Environment['CAMPUS_MEETING_SCAN_MS']='1000'
    }
    $start.ArgumentList.Add('-jar')
    $start.ArgumentList.Add($jar)
    if($operation -in 'setup','duplicate','bad-halls'){
        $start.Environment['CAMPUS_SCHOOL_HALLS']=if($operation -eq 'bad-halls'){'["验收南区"," 验收南区 "]'}else{'["验收南区","验收北区"]'}
        $start.Environment['CAMPUS_SCHOOL_NAME']='隔离验收学校'
        $start.Environment['CAMPUS_SCHOOL_ADMIN']='school_admin'
        $start.Environment['CAMPUS_SCHOOL_ADMIN_NAME']='配置员'
        $start.Environment['CAMPUS_SCHOOL_INITIAL_PASSWORD']=$firstSecret
        $start.ArgumentList.Add('--initialize-school')
    }else{
        if($operation -ne 'no-profile'){$start.ArgumentList.Add('--spring.profiles.active=school')}
        $start.ArgumentList.Add("--server.port=$apiPort")
        if($operation -eq 'bad-wechat'){$start.Environment['CAMPUS_WECHAT_APP_ID']='incomplete'}
    }
    $proc=[Diagnostics.Process]::Start($start)
    $out=$proc.StandardOutput.ReadToEndAsync()
    $err=$proc.StandardError.ReadToEndAsync()
    try{
        if($operation -in 'setup','duplicate','bad-halls','bad-wechat','empty','no-profile','missing-factor'){
            if(!$proc.WaitForExit(35000)){throw 'Unexpected server start.'}
            $expected=@{'missing-factor'='School administrator TOTP previously active.';'bad-halls'='Duplicate school hall name.';'no-profile'='Use the school profile';setup='School initialized.';duplicate='School already initialized.';'bad-wechat'='Incomplete WeChat';empty='Expected one initialized school'}
            if($Operations){$expected['no-profile']='Deployment environment and active profiles disagree.'}
            if((($proc.ExitCode -eq 0) -ne ($operation -eq 'setup')) -or !($out.Result+$err.Result).Contains($expected[$operation])){
                throw 'Unexpected setup outcome.'
            }
            Write-Host "PASS $operation"
            return
        }
        $ready=$false
        for($i=0;$i -lt 90;$i++){
            if($proc.HasExited){throw 'API stopped early.'}
            try{
                $status=Invoke-RestMethod "$origin/status" -MaximumRedirection 0 -NoProxy -TimeoutSec 2
                if($status.status -eq 'ok' -and $status.mode -eq 'school' -and $status.rulesReady -eq ($operation -in 'restored','mfa')){$ready=$true;break}
            }catch{}
            Start-Sleep -Milliseconds 400
        }
        $listener=@(Get-NetTCPConnection -LocalPort $apiPort -State Listen -ErrorAction Stop)
        if(!$ready -or $listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1' -or $listener[0].OwningProcess -ne $proc.Id){throw 'Isolated school API not ready.'}
        if(Test-Path -LiteralPath (Join-Path $homePath '.local/campus-accounts.txt')){throw 'Pilot credentials created.'}
        $opts=@{MaximumRedirection=0;NoProxy=$true;TimeoutSec=5}
        $login=@{username='school_admin';password=$adminSecret}|ConvertTo-Json -Compress
        if($operation -eq 'start'){
            $fields=@{username='school_admin';password=$firstSecret}
            $challenge=Invoke-RestMethod "$origin/auth/login" -Method Post -ContentType application/json -Body ($fields|ConvertTo-Json -Compress) @opts
            if(!$challenge.passwordChangeRequired -or $challenge.token){throw 'Challenge expected.'}
            $fields.newPassword=$adminSecret
            $login=$fields|ConvertTo-Json -Compress
        }
        if($operation -eq 'mfa'){
            $challenge=Invoke-RestMethod "$origin/auth/login" -Method Post -ContentType application/json -Body $login @opts
            if(!$challenge.otpRequired -or $challenge.token){throw 'OTP challenge expected.'}
            $fields=@{username='school_admin';password=$adminSecret}
            $step=[long][Math]::Floor([DateTimeOffset]::UtcNow.ToUnixTimeSeconds()/30)
            $mac=[Security.Cryptography.HMACSHA1]::HashData($otpKey,[BitConverter]::GetBytes([Net.IPAddress]::HostToNetworkOrder($step)))
            $offset=$mac[-1] -band 15
            $integer=[Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($mac,$offset)) -band 0x7fffffff
            $fields.otp=($integer%1000000).ToString('D6')
            $login=$fields|ConvertTo-Json -Compress
        }
        if($operation -eq 'restored'){
            $result=Test-SchoolHttps $expectedProof
            if($result.digest -cne $expectedProof.digest){throw 'Original and restored business data differ.'}
            Write-Host 'PASS isolated school restart, fresh role logins, archive, approval history, originals and budget after restore'
            . "$PSScriptRoot/maintenance-school.ps1"
            $auth=Invoke-RestMethod "$origin/auth/login" -Method Post -ContentType application/json -Body $login @opts
            $headers=@{Authorization='Bearer '+$auth.token}
            try{Test-MaintenanceSchool -AdminHeaders $headers}
            finally{$null=Invoke-RestMethod "$origin/auth/logout" -Method Post -Headers $headers @opts}
            return
        }
        $anonymous=Invoke-WebRequest "$origin/admin/directory" -SkipHttpErrorCheck @opts
        if($anonymous.StatusCode -ne 401){throw 'Unexpected anonymous access.'}
        $auth=Invoke-RestMethod "$origin/auth/login" -Method Post -ContentType application/json -Body $login @opts
        $headers=@{Authorization='Bearer '+$auth.token}
        if($operation -eq 'mfa'){
            $replay=@{username='school_admin';password=$adminSecret;otp=$fields.otp}|ConvertTo-Json -Compress
            $again=Invoke-WebRequest "$origin/auth/login" -Method Post -ContentType application/json -Body $replay -SkipHttpErrorCheck @opts
            if(!$auth.token -or $again.StatusCode -ne 401){throw 'OTP replay should fail.'}
            $null=Invoke-RestMethod "$origin/auth/logout" -Method Post -Headers $headers @opts
            Write-Host 'PASS administrator second factor and single-use challenge'
            return
        }
        $directory=Invoke-RestMethod "$origin/admin/directory" -Headers $headers @opts
        if($directory.users.Count -ne 1 -or $directory.units.Count -ne 1 -or $directory.users[0].roles[0] -ne 'super_admin' -or
            $directory.units[0].name -ne '隔离验收学校'){throw 'Unexpected initial users.'}
        $modules=Invoke-RestMethod "$origin/auth/modules" -Headers $headers @opts
        if($operation -eq 'start'){
            if($modules.version -ne 1 -or $modules.food -or $modules.meals -or $modules.budgets -or $modules.purchases){throw 'Expected core modules only.'}
            $modules.food=$true
            $modules.meals=$true
            $modules=Invoke-RestMethod "$origin/admin/modules" -Method Post -ContentType application/json -Body ($modules|ConvertTo-Json -Compress) -Headers $headers @opts
        }
        if($modules.version -ne 2 -or !$modules.food -or !$modules.meals -or $modules.budgets -or $modules.purchases){throw 'Unexpected school modules.'}
        Write-Host "PASS $operation school module selection"
        $roles=Invoke-RestMethod "$origin/food/roles" -Headers $headers @opts
        if($roles.halls.Count -ne 2 -or ($roles.halls.name -join ',') -cne '验收南区,验收北区' -or
            ($roles.halls.id -join ',') -ne '1,2' -or $roles.duties.Count -ne 0){throw 'Unexpected school halls or seeded roles.'}
        Write-Host "PASS $operation school halls, no implicit duty grants"
        $policies=Invoke-RestMethod "$origin/admin/material-policies" -Headers $headers @opts
        $risk=Invoke-RestMethod "$origin/risk/current" -Headers $headers @opts
        if($policies.Count -ne 1 -or !$policies[0].formal -or $policies[0].rules.Count -ne 5 -or
            ($policies[0].rules|Where-Object confirmed) -or $risk.thresholdCents -ne 100000 -or $risk.thresholdBasis -ne 'unit_price'){
            throw 'Unexpected school policy.'
        }
        $null=Invoke-RestMethod "$origin/auth/logout" -Method Post -Headers $headers @opts
        $signedOut=Invoke-WebRequest "$origin/auth/me" -Headers $headers -SkipHttpErrorCheck @opts
        if($signedOut.StatusCode -ne 401){throw 'Logout failed.'}
        Write-Host "PASS $operation school mode, login, single admin, blocked anonymous access, no demo accounts, pending rules, logout"
        if($Operations -and $operation -eq 'restart'){$script:sample=Test-SchoolHttps}
    }catch{
        if(!$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
        $diagnostic=($out.Result+$err.Result).Replace($firstSecret,'***').Replace($serviceSecret,'***').Replace($staffSecret,'***').Replace($adminSecret,'***')
        if($factor){$diagnostic=$diagnostic.Replace($factor,'***')}
        if($serviceToken){$diagnostic=$diagnostic.Replace($serviceToken,'***')}
        if($gatewayToken){$diagnostic=$diagnostic.Replace($gatewayToken,'***')}
        [IO.File]::WriteAllText((Join-Path $homePath ".local/$operation.log"),$diagnostic)
        if($_.Exception.Message -match '^HTTPS self-check failed during [a-zA-Z0-9 ]+\.$'){throw}
        if($_.InvocationInfo.ScriptName -like '*maintenance-school.ps1'){
            $line=$_.InvocationInfo.ScriptLineNumber
            $code=[regex]::Match($_.Exception.Message,'ERROR [0-9]+ .*?at line [0-9]+').Value
            throw "School maintenance verification failed on line $line. $code"
        }
        throw "School $operation failed. Inspect the restricted rehearsal log."
    }finally{
        if(!$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
    }
}
$migrationSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$readSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$firstSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
$adminSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
$staffSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$serviceSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$fixtureRun=Start-CampusTestRun $testId $(if($Operations){'full'}else{'test'})
$fixturePassed=$false
try{
    & $mysqlScript -Action start -SchoolTest $testId
    Initialize-SchoolDatabase
    if($Operations){
        # Ephemeral issuer for the isolated rehearsal. Only its public half is mounted by the API.
        $licensePublic=Join-Path $homePath '.local/issuer-public.pem'
        $keyProcess=New-SchoolProcess (Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
        $keyProcess.ArgumentList.Add('-e')
        $keyProcess.ArgumentList.Add(@'
const pair=require('node:crypto').generateKeyPairSync('ed25519')
require('node:fs').writeFileSync(process.argv[1],pair.publicKey.export({format:'pem',type:'spki'}),{flag:'wx'})
process.stdout.write(pair.privateKey.export({format:'pem',type:'pkcs8'}))
'@)
        $keyProcess.ArgumentList.Add($licensePublic)
        $ephemeral=[Diagnostics.Process]::Start($keyProcess)
        $signer=$ephemeral.StandardOutput.ReadToEnd()
        $ephemeral.WaitForExit()
        if($ephemeral.ExitCode -ne 0 -or !$signer){throw 'Could not initialize isolated licensing fixture.'}
        $init=New-SchoolProcess (Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
        $init.ArgumentList.Add((Join-Path $PSScriptRoot 'company-ai-journey.mjs'))
        $init.RedirectStandardInput=$true
        $init.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
        $bootstrap=[Diagnostics.Process]::Start($init)
        $bootstrap.StandardInput.Write($signer)
        $bootstrap.StandardInput.Close()
        $gatewayToken,$serviceToken=$bootstrap.StandardOutput.ReadToEnd().Split("`n")
        $bootstrap.WaitForExit()
        if($bootstrap.ExitCode -ne 0 -or $serviceToken -cnotmatch '^sk_svc_[a-zA-Z0-9_-]{43}$' -or $gatewayToken -cnotmatch '^sk_oa_[a-zA-Z0-9_-]{43}$'){throw 'Company gateway fixture failed'}
        # Only the public certificate enters this JAR's temporary trust store.
        $gatewayTrust=Join-Path $homePath '.local/qa-gateway.p12'
        $gatewayCert=Join-Path $homePath '.local/qa-gateway.crt'
        $rsa=[Security.Cryptography.RSA]::Create(2048)
        try{
            $req=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=127.0.0.1',$rsa,
                [Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
            $names=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
            $names.AddIpAddress([Net.IPAddress]::Loopback)
            $req.CertificateExtensions.Add($names.Build())
            $cert=$req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-3),[DateTimeOffset]::UtcNow.AddHours(1))
            $gatewayFixture=@{cert=$cert.ExportCertificatePem();key=$rsa.ExportPkcs8PrivateKeyPem()}
            [IO.File]::WriteAllText($gatewayCert,$gatewayFixture.cert)
        }finally{$rsa.Dispose()}
        & (Join-Path (Split-Path $java) 'keytool.exe') -importcert -alias qa-gateway -file $gatewayCert -storetype PKCS12 -keystore $gatewayTrust -storepass changeit -noprompt
        if($LASTEXITCODE){throw 'Isolated gateway certificate setup failed'}
    }
    foreach($operation in 'no-profile','empty','bad-halls','setup','duplicate','bad-wechat','start','restart'){Start-SchoolJar $operation}
    if($Operations){Test-SchoolRecovery $sample}
    $fixturePassed=$true
}finally{
    & $mysqlScript -Action stop -SchoolTest $testId
    Complete-CampusTestRun $fixtureRun $fixturePassed
}
