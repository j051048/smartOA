#requires -Version 7.2
# Run on a verified build machine. Distribute separate artifacts, never the working directory.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$WithSsh,[switch]$ToolsOnly)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$dest=[IO.Path]::GetFullPath($OutputDirectory)
$assets=Join-Path $dest 'handbooks'
if((Test-Path -LiteralPath $dest) -and (Get-ChildItem -LiteralPath $dest -Force)){throw 'Use a fresh output directory'}
if(!(Test-Path -LiteralPath $dest)){[void](New-Item -ItemType Directory -Path $dest)}
Push-Location -LiteralPath $root
try {
    python -B -X utf8 scripts/delivery-guides.py --output-directory $assets
    if($LASTEXITCODE){throw 'Guide build failed'}
    & "$PSScriptRoot/company-pack.ps1" -OutputFile (Join-Path $dest '知行校园-学校安装与运维工具V9.zip') -SchoolTools -IncludeGuides -GuideDirectory $assets
    & "$PSScriptRoot/company-pack.ps1" -OutputFile (Join-Path $dest '知行校园-公司运营中心V9.zip') -IncludeGuides -GuideDirectory $assets
    if(!$ToolsOnly){
        node scripts/customer-demo.mjs --verify
        if($LASTEXITCODE){throw 'Demo verification failed'}
        $demoDir=Join-Path $root 'output/标准化交付与客户演示/客户演示数据'
        $demo=[IO.Compression.ZipFile]::Open((Join-Path $dest '知行校园-客户演示数据V9.zip'),[IO.Compression.ZipArchiveMode]::Create)
        try {
            $files=@(Get-ChildItem -LiteralPath $demoDir -File -Force)
            if($files.Count -ne 10){throw 'Unexpected demo file count'}
            $files+=Get-Item -LiteralPath (Join-Path $assets '05-客户演示步骤.html')
            foreach($entry in $files){
                if($entry.LinkType -or !$entry.Length){throw 'Expected regular demonstration material'}
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($demo,$entry.FullName,$entry.Name)
            }
        } finally { $demo.Dispose() }
    }
    $options=@()
    if($WithSsh){$options+='--with-ssh'}
    python -B -X utf8 scripts/delivery-tools.py $dest @options
    if($LASTEXITCODE){throw 'Delivery tools failed offline verification'}
    $hashes=foreach($f in Get-ChildItem -LiteralPath $dest -File -Filter '*.zip'|Sort-Object Name){
        (Get-FileHash -LiteralPath $f.FullName).Hash.ToLowerInvariant()+'  '+$f.Name
    }
    if($hashes.Count -ne (2 + [int]$WithSsh.IsPresent + [int](!$ToolsOnly))){throw 'Unexpected archive count'}
    $hashes|Set-Content -LiteralPath (Join-Path $dest 'SHA256SUMS.txt') -Encoding utf8NoBOM
} finally { Pop-Location }
