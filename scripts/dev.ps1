#requires -Version 7.2
[CmdletBinding()]
param([ValidateSet('start','stop','status')][string]$Action='start',[switch]$KeepDatabase)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$stateDir = Join-Path $root '.local/run'
$databaseScript = Join-Path $PSScriptRoot 'mysql.ps1'
$null = New-Item -ItemType Directory -Path $stateDir -Force
$java = Join-Path $root '.local/jdk-25.0.5.1+2/bin/java.exe'
if (!(Test-Path -LiteralPath $java)) { $java = (Get-Command java.exe).Source }
$plans = @(
    @{ Name='risk'; Port=8010; Health='/health'; Cmd="$root/.local/venv/Scripts/python.exe"; Dir=$root;
       Params=@('-B','-m','uvicorn','services.risk.app:app','--host','127.0.0.1','--port','8010','--no-access-log') },
    @{ Name='api'; Port=8080; Health='/api/v1/status'; Cmd=$java; Dir=$root;
       Params=@('-jar','apps/api/target/campus-api.jar','--spring.profiles.active=local','--server.address=127.0.0.1','--server.port=8080','--campus.risk.port=8010') },
    @{ Name='web'; Port=5173; Health='/'; Cmd=(Get-Command node.exe).Source; Dir="$root/apps/web";
       Params=@('node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5173','--strictPort') }
    @{ Name='mobile'; Port=5174; Health='/'; Cmd=(Get-Command node.exe).Source; Dir="$root/apps/web";
       Params=@('node_modules/vite/bin/vite.js','preview','--outDir','../miniapp/dist/build/h5','--host','127.0.0.1','--port','5174','--strictPort') }
)
function Find-CampusProcess($spec) {
    $item = Join-Path $stateDir ($spec.Name + '.json')
    if (Test-Path -LiteralPath $item) {
        $record = Get-Content -LiteralPath $item -Raw | ConvertFrom-Json
        $p = Get-Process -Id $record.id -ErrorAction SilentlyContinue
        if ($p -and $p.StartTime.ToUniversalTime().Ticks.ToString() -eq $record.created -and
            $p.Path -eq $record.path -and $p.Path -eq [IO.Path]::GetFullPath($spec.Cmd)) { return $p }
    }
}
function Stop-CampusProcess($spec) {
    $p = Find-CampusProcess $spec
    if ($null -ne $p) {
        $p.Kill($true)
        [void]$p.WaitForExit(5000)
        Write-Host "$($spec.Name) stopped"
    }
}
if ($Action -eq 'stop') {
    [array]::Reverse($plans)
    foreach ($spec in $plans) { Stop-CampusProcess $spec }
    if (!$KeepDatabase) { & $databaseScript stop }
    return
}
& $databaseScript $Action
$started = @()
try {
    foreach ($spec in $plans) {
        $name = $spec.Name
        $url = "http://127.0.0.1:$($spec.Port)"
        $p = Find-CampusProcess $spec
        if ($name -eq 'mobile' -and !$p -and !(Test-Path -LiteralPath "$root/apps/miniapp/dist/build/h5/index.html")) {
            Write-Host "Optional mobile preview not built."
            continue
        }
        if (!$p -and $Action -eq 'status') { Write-Host "$name not running"; continue }
        if (!$p) {
            $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$spec.Port)
            $listener.ExclusiveAddressUse = $true
            try { $listener.Start() } catch { throw "Port $($spec.Port) is in use; leaving existing applications untouched." }
            finally { $listener.Stop() }
            $saved = $env:CAMPUS_MYSQL_PASSWORD
            try {
                if ($name -eq 'api') {
                    $env:CAMPUS_MYSQL_PASSWORD = (Get-Content -LiteralPath (Join-Path $root '.local/mysql-local.json') -Raw | ConvertFrom-Json).password
                }
                $p = Start-Process -FilePath $spec.Cmd -ArgumentList $spec.Params -WorkingDirectory $spec.Dir -WindowStyle Hidden -PassThru -RedirectStandardOutput "$stateDir/$name.log" -RedirectStandardError "$stateDir/$name.err.log"
            } finally { $env:CAMPUS_MYSQL_PASSWORD = $saved }
            $entry = @{id=$p.Id; created=$p.StartTime.ToUniversalTime().Ticks.ToString(); path=[IO.Path]::GetFullPath($spec.Cmd)}
            $entry | ConvertTo-Json | Set-Content -LiteralPath "$stateDir/$name.json" -Encoding UTF8
            $started += $spec
        }
        $ready = $false
        for ($i = 0; $i -lt 80; $i++) {
            if ($p.HasExited) { break }
            try {
                $result = Invoke-WebRequest -Uri ($url + $spec.Health) -TimeoutSec 2 -NoProxy
                if ($result.StatusCode -eq 200) { $ready = $true; break }
            } catch { if ($Action -eq 'status') { break }; Start-Sleep -Milliseconds 400 }
        }
        if (!$ready) { throw "$name not ready. See .local/run/$name.log and $name.err.log" }
        if ($name -eq 'api' -and $Action -eq 'start') {
            $accounts = Join-Path $root '.local/campus-accounts.txt'
            if (Test-Path -LiteralPath $accounts) {
                $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
                $current = Get-Acl -LiteralPath $accounts
                if (!$current.AreAccessRulesProtected -or $current.Access.Count -ne 1 -or
                    $current.Access[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]) -ne $sid) {
                    $acl = [Security.AccessControl.FileSecurity]::new()
                    $acl.SetAccessRuleProtection($true, $false)
                    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
                    Set-Acl -LiteralPath $accounts -AclObject $acl
                }
            }
        }
        Write-Host "$name ready  $url"
    }
} catch {
    foreach ($spec in $started) { Stop-CampusProcess $spec }
    throw
}
