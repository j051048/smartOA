[CmdletBinding()]
param([switch]$Offline, [switch]$ApiOnly, [switch]$ReleaseTest)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Push-Location -LiteralPath $root
$priorHome = $env:JAVA_HOME
try {
    if (Test-Path .local/jdk-25.0.5.1+2/bin/java.exe) {
        $env:JAVA_HOME = (Resolve-Path .local/jdk-25.0.5.1+2).Path
    }
    $maven = if (Test-Path .local/apache-maven-3.9.11/bin/mvn.cmd) {
        (Resolve-Path .local/apache-maven-3.9.11/bin/mvn.cmd).Path
    } else { (Get-Command mvn.cmd -ErrorAction Stop).Source }
    $opts = @('-B','-ntp','-f','apps/api/pom.xml',"-Dmaven.repo.local=$root\.local\m2")
    if ($Offline) { $opts += '-o' }
    # Keep the running development server's JAR untouched during a rehearsal.
    if ($ReleaseTest) { $opts += "-Dcampus.build.directory=$root\.local\verification\release\target" }
    & $maven @opts package
    if ($LASTEXITCODE -ne 0) { throw 'Java build or tests failed' }
    if (!$ApiOnly) {
        foreach ($app in 'web','miniapp') {
            Push-Location -LiteralPath "apps/$app"
            try {
                if (!(Test-Path 'node_modules/.bin')) { throw "Install dependencies in apps/$app first" }
                $targets = if ($app -eq 'web') { @('test','build') } else { @('test','typecheck','build:mp-weixin','build:h5') }
                foreach ($target in $targets) {
                    & npm.cmd run $target
                    if ($LASTEXITCODE -ne 0) { throw "$app $target failed" }
                }
            } finally { Pop-Location }
        }
        $python = (Resolve-Path '.local/venv/Scripts/python.exe').Path
        & $python -B scripts/check-sources.py
        if ($LASTEXITCODE -ne 0) { throw 'Upstream verification failed' }
        & $python -B vendor/nexus/verify.py
        if ($LASTEXITCODE -ne 0) { throw 'Nexus verification failed' }
        & $python -B -m pytest -q -p no:cacheprovider services/risk/tests services/paddle_ocr/tests
        if ($LASTEXITCODE -ne 0) { throw 'Python tests failed' }
    }
} finally { $env:JAVA_HOME = $priorHome; Pop-Location }
