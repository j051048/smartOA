#requires -Version 7.2
# Isolated Windows deployment rehearsal. Never reads a school or daily pilot password.
[CmdletBinding()]
param([switch]$Build,[switch]$Operations,[string]$WebRoot)
$ErrorActionPreference='Stop'
$base=Split-Path $PSScriptRoot -Parent
$testId=[guid]::NewGuid().ToString('N')
$work=Join-Path $base '.local/verification/school'
$jar=Join-Path $work 'target/campus-api.jar'
$homePath=Join-Path $work "$testId/pilot"
$java=Join-Path $base '.local/jdk-25.0.5.1+2/bin/java.exe'
$mysqlScript=Join-Path $PSScriptRoot 'mysql.ps1'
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
        $env:JAVA_HOME=Join-Path $base '.local/jdk-25.0.5.1+2'
        $maven=Join-Path $base '.local/apache-maven-3.9.11/bin/mvn.cmd'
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
        if($key -match '^(CAMPUS_|MYSQL_|SPRING_|JDK_JAVA_OPTIONS|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|LOADER_)'){[void]$start.Environment.Remove($key)}
    }
    return $start
}
function Install-SchoolSchema {
    # Reuse the local helper's process verification before opening a root connection to this new instance.
    . $mysqlScript -Action status -SchoolTest $testId
    if($port -ne 13386 -or !$running -or !(Test-CampusMysqlOwner $running)){throw 'School fixture identity failed.'}
    $start=New-SchoolProcess $client
    $start.Environment['MYSQL_PWD']=$cfg.rootPassword
    $start.RedirectStandardInput=$true
    $start.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
    foreach($arg in @('--no-defaults','--no-login-paths','--host=127.0.0.1','--protocol=TCP','--port=13386','--user=root',
        '--batch','--ssl-mode=REQUIRED','--default-character-set=utf8mb4','--local-infile=0','--database=campus_schooltest')){
        $start.ArgumentList.Add($arg)
    }
    $schema=@(Get-ChildItem -LiteralPath (Join-Path $base 'infra/mysql/init') -Filter '*.sql' -File |Sort-Object Name)
    if($schema.Count -lt 32){throw 'Incomplete schema.'}
    $proc=[Diagnostics.Process]::Start($start)
    $out=$proc.StandardOutput.ReadToEndAsync()
    $err=$proc.StandardError.ReadToEndAsync()
    try{
        foreach($f in $schema){$proc.StandardInput.WriteLine([IO.File]::ReadAllText($f.FullName))}
        $proc.StandardInput.WriteLine("CREATE USER 'school_service'@'127.0.0.1' IDENTIFIED BY '$serviceSecret';")
        $proc.StandardInput.WriteLine('GRANT SELECT,INSERT,UPDATE,DELETE,SHOW VIEW ON `campus\_schooltest`.* TO ''school_service''@''127.0.0.1'';')
        if($Operations){
            $proc.StandardInput.WriteLine("CREATE USER 'school_read'@'127.0.0.1' IDENTIFIED BY '$readSecret';")
            $proc.StandardInput.WriteLine('GRANT SELECT,SHOW VIEW ON `campus\_schooltest`.* TO ''school_read''@''127.0.0.1'';')
        }
        $proc.StandardInput.Close()
        if(!$proc.WaitForExit(60000) -or $proc.ExitCode -ne 0){
            $code=[regex]::Match($err.Result,'ERROR [0-9]+').Value
            throw "School schema setup failed ($code)."
        }
    }finally{ if(!$proc.HasExited){$proc.Kill()} }
}
function Start-SchoolJar([string]$operation){
    $start=New-SchoolProcess $java
    $start.Environment['CAMPUS_SCHOOL_CODE']='schooltest'
    $start.Environment['CAMPUS_SCHOOL_DB_USER']='school_service'
    $start.Environment['CAMPUS_SCHOOL_DB_PASSWORD']=$serviceSecret
    $start.Environment['CAMPUS_SCHOOL_DB_PORT']='13386'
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
        if($operation -in 'setup','duplicate','bad-halls','bad-wechat','empty','no-profile'){
            if(!$proc.WaitForExit(35000)){throw 'Unexpected server start.'}
            $expected=@{'bad-halls'='Duplicate school hall name.';'no-profile'='Use the school profile';setup='School initialized.';duplicate='School already initialized.';'bad-wechat'='Incomplete WeChat';empty='Expected one initialized school'}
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
                if($status.status -eq 'ok' -and $status.mode -eq 'school' -and $status.rulesReady -eq $false){$ready=$true;break}
            }catch{}
            Start-Sleep -Milliseconds 400
        }
        $listener=@(Get-NetTCPConnection -LocalPort $apiPort -State Listen -ErrorAction Stop)
        if(!$ready -or $listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1' -or $listener[0].OwningProcess -ne $proc.Id){throw 'Isolated school API not ready.'}
        if(Test-Path -LiteralPath (Join-Path $homePath '.local/campus-accounts.txt')){throw 'Pilot credentials created.'}
        $opts=@{MaximumRedirection=0;NoProxy=$true;TimeoutSec=5}
        $anonymous=Invoke-WebRequest "$origin/admin/directory" -SkipHttpErrorCheck @opts
        if($anonymous.StatusCode -ne 401){throw 'Unexpected anonymous access.'}
        $login=@{username='school_admin';password=$firstSecret}|ConvertTo-Json -Compress
        $auth=Invoke-RestMethod "$origin/auth/login" -Method Post -ContentType application/json -Body $login @opts
        $headers=@{Authorization='Bearer '+$auth.token}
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
        if($Operations -and $operation -eq 'restart'){$script:sample=Test-SchoolHttps}
        Write-Host "PASS $operation school mode, login, single admin, blocked anonymous access, no demo accounts, pending rules, logout"
    }catch{
        if(!$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
        $diagnostic=($out.Result+$err.Result).Replace($firstSecret,'***').Replace($serviceSecret,'***')
        [IO.File]::WriteAllText((Join-Path $homePath ".local/$operation.log"),$diagnostic)
        if($_.Exception.Message -match '^HTTPS self-check failed during [a-zA-Z ]+\.$'){throw}
        throw "School $operation failed. Inspect the restricted rehearsal log."
    }finally{
        if(!$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
    }
}
$readSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$firstSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
$serviceSecret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
try{
    & $mysqlScript -Action start -SchoolTest $testId
    Install-SchoolSchema
    foreach($operation in 'no-profile','empty','bad-halls','setup','duplicate','bad-wechat','start','restart'){Start-SchoolJar $operation}
    if($Operations){Test-SchoolRecovery $sample}
}finally{
    & $mysqlScript -Action stop -SchoolTest $testId
}
