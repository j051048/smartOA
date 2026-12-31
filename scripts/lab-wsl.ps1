#requires -Version 7.0
# Two fixed rehearsal distros, selected explicitly. Never change Docker Desktop settings or another distro.
[CmdletBinding()]
param(
    [ValidateSet('Check','Create','Provision')][string]$Action = 'Check',
    [string]$ConfirmSchool, [string]$UbuntuFile, [string]$Sha256, [switch]$Recovery
)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$lab = if($Recovery){ 'SmartOA-DR2404' } else { 'SmartOA-Lab2404' }
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$target = Join-Path $repo $(if($Recovery){ '.local/wsl-dr2404' }else{ '.local/wsl-lab2404' })
Push-Location -LiteralPath $repo
try {
    $names = @(wsl.exe --list --quiet | ForEach-Object { $_.Replace([char]0, [char]32).Trim() })
    if ($LASTEXITCODE -ne 0) { throw 'WSL list failed' }
    if ($Action -eq 'Check') {
        wsl.exe --list --verbose
        if ($names -notcontains $lab) { Write-Output 'No SmartOA lab installed'; return }
        if ($Recovery) {
            wsl.exe -d $lab -u root --exec bash scripts/lab-run.sh check --confirm schooltest 000000000000
            if ($LASTEXITCODE -ne 0) { throw 'Verify DR dependencies, local Docker socket and absence of active or stopped containers' }
            return
        }
        wsl.exe -d $lab -u root --exec bash -ec 'source /etc/os-release; echo "$PRETTY_NAME"; ps -p 1 -o comm=; df -h /; bash scripts/linux-host-bootstrap.sh --school schooltest --offline'
        if ($LASTEXITCODE -ne 0) { throw 'Review lab prerequisites' }
        return
    }
    if ($ConfirmSchool -cne 'schooltest') { throw 'Add -ConfirmSchool schooltest for lab changes' }
    if ($Action -eq 'Create') {
        if ($names -contains $lab -or (Test-Path -LiteralPath $target)) { throw 'Lab already exists, no overwrite' }
        if ($UbuntuFile) {
            $image = Get-Item -LiteralPath $UbuntuFile
            if ($image.Extension -ne '.wsl' -or $Sha256 -notmatch '^[A-Fa-f0-9]{64}$' -or
                (Get-FileHash -LiteralPath $image.FullName -Algorithm SHA256).Hash -ne $Sha256) { throw 'Verify the official Ubuntu WSL image and SHA256SUMS' }
            wsl.exe --import $lab $target $image.FullName --version 2
        } else {
            if ($Sha256) { throw 'A digest requires -UbuntuFile' }
            wsl.exe --install Ubuntu-24.04 --name $lab --location $target --web-download --no-launch
        }
        if ($LASTEXITCODE -ne 0) { throw 'Lab registration failed' }
        return
    }
    if ($names -notcontains $lab) { throw 'Install the dedicated distro first' }
    $script = @'
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
. /etc/os-release
[[ $WSL_DISTRO_NAME == "$SMARTOA_WSL_EXPECTED" && ( $WSL_DISTRO_NAME == SmartOA-Lab2404 || $WSL_DISTRO_NAME == SmartOA-DR2404 ) && $ID == ubuntu && $VERSION_ID == 24.04 && $(ps -p 1 -o comm=) == systemd ]]
[[ ! -e /srv/smartoa-runs && ! -e /srv/smartoa-dr && ! -e /srv/lab-company && ! -e /srv/smartoa/schooltest && ! -e /var/run/docker.sock && ! -e /var/lib/docker ]]
# Keep the host's port 80 free. The test web service uses the loopback address.
systemctl mask nginx.service
bash scripts/linux-host-bootstrap.sh --school schooltest --apply --confirm schooltest
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-remove --no-install-recommends git python3-openpyxl docker-buildx
docker buildx version
bash scripts/linux-host-bootstrap.sh --school schooltest --offline
'@
    $script | wsl.exe -d $lab -u root --exec env "SMARTOA_WSL_EXPECTED=$lab" bash -c "tr -d '\r' | bash"
    if ($LASTEXITCODE -ne 0) { throw 'Lab provisioning stopped. Review the existing installation before continuing.' }
} finally {
    Pop-Location
}
