#requires -Version 7.2
[CmdletBinding()]
param([ValidateSet('start','stop','status')][string]$Action='start',[switch]$WechatTest,[switch]$DraftTest,[switch]$FlowTest,[switch]$PreviewTest,[switch]$FormalTest,[switch]$ReviewTest,
    [switch]$ReleaseTest,[switch]$ScaleTest,[ValidatePattern('\A[0-9a-f]{32}\z', Options='None')][string]$SchoolTest,
    [ValidatePattern('\A[0-9a-f]{32}\z', Options='None')][string]$SchoolRestore,
    [ValidatePattern('\A[a-z][a-z0-9_]{2,31}\z', Options='None')][string]$SchoolRestoreCode,
    [ValidatePattern('\A[0-9a-f]{32}\z', Options='None')][string]$RestoreTest)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$local = Join-Path $root '.local'
$package = 'mysql-8.4.13.1-winx64'
$homeDir = Join-Path $local $package
$archive = Join-Path $local "downloads/$package.zip"
$selected = @($WechatTest,$DraftTest,$FlowTest,$PreviewTest,$FormalTest,$ReviewTest,$ReleaseTest,$ScaleTest,$RestoreTest,$SchoolTest,$SchoolRestore) | Where-Object { $_ }
if (@($selected).Count -gt 1) { throw 'Choose one test instance.' }
if ($SchoolRestoreCode -and !$SchoolRestore) { throw 'School restore identity required.' }
if ($SchoolRestore -and $Action -eq 'start' -and (!$SchoolRestoreCode -or $SchoolRestoreCode -in 'pilot','office','campus_pilot')) {
    throw 'Dedicated recovery school code required.'
}
if ($selected) {
    $scenario = if ($ScaleTest) { 'scale' } elseif ($SchoolRestore) { "school-restore/$SchoolRestore" } elseif ($SchoolTest) { "school/$SchoolTest" } elseif ($RestoreTest) { "restore/$RestoreTest" } elseif ($ReleaseTest) { 'release' } elseif ($ReviewTest) {
        $folder = & node.exe (Join-Path $PSScriptRoot 'review-fixture.mjs')
        if ($LASTEXITCODE -ne 0 -or $folder -cnotmatch '^review/ocr-[0-9a-f]{16}$') { throw 'Review fixture identity unavailable.' }
        $folder
    } elseif ($FormalTest) { 'formal' } elseif ($PreviewTest) { 'previews' } elseif ($FlowTest) { 'approvals' } elseif ($DraftTest) { 'drafts' } else { 'wechat' }
    $local = Join-Path $local "verification/$scenario/pilot/.local"
    if ($Action -eq 'start') { $null = New-Item -ItemType Directory -Force -Path $local }
}
$instance = Join-Path $local 'mysql-instance'
$data = Join-Path $instance 'data'
$credentials = Join-Path $local 'mysql-local.json'
$identity = Join-Path $instance 'server.json'
$daemon = Join-Path $homeDir 'bin/mysqld.exe'
$client = Join-Path $homeDir 'bin/mysql.exe'
$port = if ($ScaleTest) { 13416 } elseif ($SchoolRestore) { 13396 } elseif ($SchoolTest) { 13386 } elseif ($RestoreTest) { 13376 } elseif ($ReleaseTest) { 13366 } elseif ($ReviewTest) { 13406 } elseif ($FormalTest) { 13356 } elseif ($WechatTest) { 13316 } elseif ($DraftTest) { 13326 } elseif ($FlowTest) { 13336 } elseif ($PreviewTest) { 13346 } else { 13306 }
$expectedSha = 'b96b13299bd0e74deaf543ae77d7aea5dac57bfae24ae30902d8899912a43382'

function Install-CampusMysql {
    if (!(Test-Path -LiteralPath $archive)) {
        $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $archive)
        $url = "https://cdn.mysql.com/Downloads/MySQL-8.4/$package.zip"
        & curl.exe --fail --show-error --silent --retry 3 --connect-timeout 15 --proto '=https' --output $archive $url
        if ($LASTEXITCODE -ne 0) { throw 'MySQL archive download failed.' }
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expectedSha) {
        throw 'The MySQL archive failed verification. Existing files are unchanged.'
    }
    if (!(Test-Path -LiteralPath $homeDir)) {
        [IO.Compression.ZipFile]::ExtractToDirectory($archive, (Split-Path $homeDir -Parent))
    }
    # Reject a replaced executable even when the archive itself is intact.
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        foreach ($exe in @('mysqld.exe','mysql.exe','mysqldump.exe')) {
            $inputStream = $zip.GetEntry("$package/bin/$exe").Open()
            try { $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($inputStream)) }
            finally { $inputStream.Dispose() }
            if ($digest -ne (Get-FileHash -LiteralPath (Join-Path $homeDir "bin/$exe")).Hash) {
                throw "Unexpected executable in $package/bin."
            }
        }
    } finally { $zip.Dispose() }
}

function Find-CampusMysql {
    if (!(Test-Path -LiteralPath $identity)) { return }
    $record = Get-Content -LiteralPath $identity -Raw | ConvertFrom-Json
    $existing = Get-Process -Id $record.pid -ErrorAction SilentlyContinue
    if ($existing -and $existing.Path -eq $daemon -and
        $existing.StartTime.ToUniversalTime().Ticks.ToString() -eq $record.started) {
        return $existing
    }
}

function Test-CampusMysqlOwner($Process) {
    if (!$Process -or $Process.HasExited) { return $false }
    $listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    return ($listeners.Count -eq 1 -and $listeners[0].OwningProcess -eq $Process.Id -and
        $listeners[0].LocalAddress -eq '127.0.0.1')
}

function Invoke-CampusMysqlClient($Config, [switch]$Shutdown) {
    $p = [Diagnostics.ProcessStartInfo]::new()
    $p.UseShellExecute = $false
    $p.FileName = $client
    $p.WorkingDirectory = $instance
    $p.CreateNoWindow = $true
    $p.RedirectStandardOutput = $true
    $p.RedirectStandardError = $true
    $p.Environment['MYSQL_TEST_LOGIN_FILE'] = Join-Path $instance 'no-login-file'
    $p.Environment['MYSQL_PWD'] = if ($Shutdown) { $Config.rootPassword } else { $Config.password }
    $account = if ($Shutdown) { 'root' } else { 'campus_app' }
    $sql = if ($Shutdown) { 'SHUTDOWN' } else {
        "SELECT CONCAT(@@port, ':', DATABASE(), ':', @@version, ':', COUNT(*)) FROM information_schema.tables WHERE table_schema=DATABASE()"
    }
    foreach ($item in @('--no-defaults','--no-login-paths','--protocol=TCP','--host=127.0.0.1',
        "--port=$port","--user=$account",'--connect-timeout=4','--ssl-mode=REQUIRED',
        '--batch','--skip-column-names','--database=campus_office','--execute',$sql)) {
        $p.ArgumentList.Add($item)
    }
    $proc = [Diagnostics.Process]::Start($p)
    $response = $proc.StandardOutput.ReadToEnd().Trim()
    $errorText = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    if ($proc.ExitCode -ne 0) {
        $reason = if ($errorText -match 'ERROR ([0-9]+)') { "SQL error $($Matches[1])" } else { "client exit $($proc.ExitCode)" }
        throw "Campus MySQL client failed ($reason)."
    }
    if (!$Shutdown) {
        if ($response -notmatch ('^' + $port + ':campus_office:(8\.4\.[0-9.]+):([0-9]+)$')) {
            throw 'Unexpected MySQL instance.'
        }
        Write-Host "MySQL $($Matches[1]); application tables: $($Matches[2])"
    }
}

function Read-CampusMysqlConfig {
    $cfg = Get-Content -LiteralPath $credentials -Raw | ConvertFrom-Json
    if ($cfg.port -ne $port -or $cfg.database -cne 'campus_office' -or $cfg.username -cne 'campus_app' -or
        $cfg.password -cnotmatch '^[A-F0-9]{64}$' -or $cfg.rootPassword -cnotmatch '^[A-F0-9]{64}$') {
        throw 'Unexpected local configuration. No changes were made.'
    }
    return $cfg
}

function Set-CampusPrivateDirectory([string]$Directory) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $existing = Get-Acl -LiteralPath $Directory
    if ($existing.AreAccessRulesProtected -and $existing.Access.Count -eq 1 -and
        $existing.Access[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]) -eq $sid -and
        $existing.Access[0].AccessControlType -eq 'Allow' -and
        $existing.Access[0].FileSystemRights -eq 'FullControl' -and
        $existing.Access[0].InheritanceFlags -eq 'ContainerInherit, ObjectInherit') { return }
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
    [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($Directory), $acl)
}

# Serialize starting a managed fixture against removal. This never marks a
# daily database, shared test server or real school recovery as disposable.
$fixtureLease=$null
try {
if (($SchoolTest -or $SchoolRestore) -and $Action -eq 'start') {
    $fixtureOwner=Join-Path $root ".local/verification/$scenario/.qa-owner"
    if (Test-Path -LiteralPath $fixtureOwner -PathType Leaf) {
        $fixtureLease=[IO.File]::Open($fixtureOwner,'Open','Read','None')
    }
}
if (($ScaleTest -or $ReleaseTest -or $SchoolTest -or $SchoolRestore) -and $Action -eq 'start') { Set-CampusPrivateDirectory $local }

$running = Find-CampusMysql
if ($running) {
    if (!(Test-CampusMysqlOwner $running)) { throw 'Local server identity does not match loopback port ownership.' }
    $cfg = Read-CampusMysqlConfig
    if ($Action -eq 'stop') {
        Invoke-CampusMysqlClient $cfg -Shutdown
        if (!$running.WaitForExit(30000)) { throw 'MySQL shutdown is still pending.' }
        Write-Host 'Campus MySQL stopped.'
    } else {
        Invoke-CampusMysqlClient $cfg
        Write-Host "Campus MySQL ready at 127.0.0.1:$port (campus_office)."
    }
    return
}
if ($Action -ne 'start') { Write-Host 'Campus MySQL is not running.'; return }

$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $port)
$listener.ExclusiveAddressUse = $true
try { $listener.Start() } catch { throw "Port $port is busy. No existing instance was touched." }
finally { $listener.Stop() }

Install-CampusMysql
$initFile = Join-Path $instance 'first-start.sql'
$baseOptions = @(
    '--no-defaults','--console',
    ('"--basedir=' + $homeDir.Replace('\','/') + '"'),
    ('"--datadir=' + $data.Replace('\','/') + '"')
)
# On Windows, keep the original Unicode command line and one verified process.
$serverOptions = $baseOptions + @(
    '--no-monitor','--bind-address=127.0.0.1',"--port=$port",'--mysqlx=OFF',
    '--skip-log-bin','--local-infile=OFF','--secure-file-priv=NULL','--default-time-zone=+00:00',
    '--character-set-server=utf8mb4','--collation-server=utf8mb4_0900_ai_ci'
)
if (!(Test-Path -LiteralPath $credentials)) {
    if (Test-Path -LiteralPath $instance) { throw 'Existing data directory without credentials; refusing initialization.' }
    $null = New-Item -ItemType Directory -Path $instance
    Set-CampusPrivateDirectory $instance
    # The temporary bootstrap password is never displayed. First normal startup resets it.
    $initLog = Join-Path $instance 'setup.tmp'
    try {
        $initArgs = $baseOptions + '--initialize'
        $setup = Start-Process -FilePath $daemon -ArgumentList $initArgs -WindowStyle Hidden -Wait -PassThru -WorkingDirectory $instance -RedirectStandardError $initLog
        if ($setup.ExitCode -ne 0) {
            $codes = [regex]::Matches([IO.File]::ReadAllText($initLog), 'MY-[0-9]+') | ForEach-Object { $_.Value }
            throw "MySQL initialization failed ($codes)."
        }
    } finally {
        if (Test-Path -LiteralPath $initLog) { Remove-Item -LiteralPath $initLog -Force }
    }
    $tempConfig = Join-Path $instance 'app-settings.tmp'
    @{
        port = $port; database = 'campus_office'; username = 'campus_app'
        password = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
        rootPassword = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    } | ConvertTo-Json | Set-Content -LiteralPath $tempConfig -Encoding utf8NoBOM
    $acl = Get-Acl -LiteralPath $tempConfig
    $acl.SetAccessRuleProtection($true, $true)
    Set-Acl -LiteralPath $tempConfig -AclObject $acl
    [IO.File]::Move($tempConfig, $credentials)
    New-Item -ItemType File -Path (Join-Path $instance 'pending') | Out-Null
}
if (!(Test-Path -LiteralPath (Join-Path $data 'auto.cnf'))) { throw 'The local server data folder is missing.' }
$cfg = Read-CampusMysqlConfig
$pending = Join-Path $instance 'pending'
if (Test-Path -LiteralPath $pending) {
    @(
        "ALTER USER 'root'@'localhost' IDENTIFIED BY '$($cfg.rootPassword)';"
        if ($SchoolTest) { 'CREATE DATABASE campus_schooltest CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;' }
        'CREATE DATABASE IF NOT EXISTS campus_office CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;'
        "CREATE USER IF NOT EXISTS 'campus_app'@'127.0.0.1' IDENTIFIED BY '$($cfg.password)';"
        'GRANT ALL PRIVILEGES ON `campus\_office`.* TO ''campus_app''@''127.0.0.1'';'
        if ($SchoolRestore) {
            $dbGrant=("campus_"+$SchoolRestoreCode).Replace('_','\_')
            "CREATE DATABASE campus_$SchoolRestoreCode CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
            ('GRANT ALL PRIVILEGES ON `'+$dbGrant+'`.* TO ''campus_app''@''127.0.0.1'';')
        }
    ) | Set-Content -LiteralPath $initFile -Encoding utf8NoBOM
    $serverOptions += ('"--init-file=' + $initFile.Replace('\','/') + '"')
}
try {
    $server = Start-Process -FilePath $daemon -ArgumentList $serverOptions -WindowStyle Hidden -PassThru -WorkingDirectory $instance -RedirectStandardError (Join-Path $instance 'mysql.log')
    @{ pid=$server.Id; started=$server.StartTime.ToUniversalTime().Ticks.ToString() } |
        ConvertTo-Json | Set-Content -LiteralPath $identity -Encoding utf8NoBOM
    for ($i=0; $i -lt 60; $i++) {
        if ($server.HasExited) { throw 'MySQL stopped during startup. Check local server error codes.' }
        if (Test-CampusMysqlOwner $server) {
            Invoke-CampusMysqlClient $cfg
            if (Test-Path -LiteralPath $pending) { Remove-Item -LiteralPath $pending -Force }
            Write-Host "Campus MySQL ready at 127.0.0.1:$port (campus_office)."
            return
        }
        Start-Sleep -Milliseconds 500
    }
    throw 'Campus MySQL did not become ready in time.'
} finally {
    if (Test-Path -LiteralPath $initFile) { Remove-Item -LiteralPath $initFile -Force }
}
} finally {
    if ($fixtureLease) { $fixtureLease.Dispose() }
}
