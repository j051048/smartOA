#requires -Version 7.2
# Integration tests always load a copy of the code into an empty private root.
$ErrorActionPreference='Stop'
$testBase=Join-Path ([IO.Path]::GetTempPath()) ('campus-retention-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $testBase
$null=New-Item -ItemType Directory -Path (Join-Path $testBase 'scripts')
$scriptFile=Join-Path $testBase 'scripts/test-lifecycle.ps1'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'test-lifecycle.ps1') -Destination $scriptFile
. $scriptFile
function Assert-That($Value,$Message) { if(!$Value){throw "Assertion failed: $Message"} }
function Add-SyntheticData($Dir) {
    $instance=Join-Path $Dir 'pilot/.local/mysql-instance'
    $data=Join-Path $instance 'data'
    foreach($schema in 'campus_schooltest','mysql','campus_office','#innodb_redo') {
        [void][IO.Directory]::CreateDirectory((Join-Path $data $schema))
    }
    New-FixtureText (Join-Path $instance 'mysql.log') "ready for connections; Shutdown complete"
    New-FixtureText (Join-Path $instance 'server.json') '{"pid":2147483646,"started":"1"}'
    New-FixtureText (Join-Path $data 'ibdata1') 'synthetic'
    New-FixtureText (Join-Path $data 'campus_schooltest/fixture.ibd') 'synthetic'
    New-FixtureText (Join-Path $Dir 'evidence.pdf') 'keep'
    New-FixtureText (Join-Path $Dir 'backup.campus') 'keep'
}
function New-SyntheticRun([string]$Kind='test') {
    $r=Start-CampusTestRun ([guid]::NewGuid().ToString('N')) $Kind
    $d=Get-FixtureDirectory $r.id
    Add-SyntheticData $d
    if ($Kind -eq 'full') {
        $child=[guid]::NewGuid().ToString('N')
        $c=Get-FixtureDirectory $child -Recovery
        [void][IO.Directory]::CreateDirectory($c)
        Add-CampusTestRecovery $r $child (Join-Path $d 'pilot/.local/replica/schooltest')
        Add-SyntheticData $c
    }
    return $r
}
function Test-Data($r,[switch]$Child) {
    $where=if($Child){Get-FixtureDirectory $r.Recovery[0] -Recovery}else{Get-FixtureDirectory $r.Id}
    Test-Path -LiteralPath (Join-Path $where 'pilot/.local/mysql-instance/data/ibdata1')
}
function Set-CompletionTime($r,[int]$Seconds) {
    $file=Join-Path (Get-CampusTestRoot) "test-retention/$($r.Id).json"
    $meta=Get-Content $file -Raw | ConvertFrom-Json
    $meta.end=[DateTimeOffset]::UtcNow.AddSeconds(-$Seconds).ToUnixTimeMilliseconds()
    $meta|ConvertTo-Json -Depth 5|Set-Content -LiteralPath $file
}
try {
    Assert-That ((Get-CampusTestRoot) -ceq (Join-Path $testBase '.local/verification')) 'isolated copy'
    $low=(Write-CampusTestSpaceWarning (50GB - 1) 3>&1|Out-String)
    $ok=(Write-CampusTestSpaceWarning 50GB 3>&1|Out-String)
    Assert-That ($low.Contains('低于 50 GiB') -and !$ok) 'disk warning boundary'
    $active=New-SyntheticRun
    $daily=Join-Path $testBase '.local/mysql-instance/data'
    [void][IO.Directory]::CreateDirectory($daily)
    New-FixtureText (Join-Path $daily 'ibdata1') 'protected'
    $ordinary=New-SyntheticRun migration
    $original=Get-FixtureDirectory $ordinary.Id
    Complete-CampusTestRun $ordinary $true
    Assert-That (!(Test-Data $ordinary)) 'ordinary pass must be cleaned'
    foreach($name in 'evidence.pdf','backup.campus','pilot/.local/mysql-instance/mysql.log'){
        Assert-That (Test-Path -LiteralPath (Join-Path $original $name)) 'artifacts preserved'
    }
    $full=@(foreach($j in 1..4){
        $r=New-SyntheticRun full
        Complete-CampusTestRun $r $true
        $r
    })
    Assert-That (!(Test-Data $full[0]) -and !(Test-Data $full[0] -Child)) 'oldest pair removed'
    foreach($r in $full[1..3]) {
        Assert-That ((Test-Data $r) -and (Test-Data $r -Child)) 'three most recent source/restore pairs retained'
    }
    $failure=New-SyntheticRun full
    Complete-CampusTestRun $failure $false
    Set-CompletionTime $failure 604700
    $null=Invoke-CampusTestRetention -Commit
    Assert-That ((Test-Data $failure) -and (Test-Data $failure -Child)) 'failure retained for seven days'
    Set-CompletionTime $failure 604801
    $plan=Invoke-CampusTestRetention
    Assert-That ((Test-Data $failure) -and $failure.Id -in @($plan|Where-Object action -eq eligible).id) 'dry run'
    $locked=Join-Path (Get-FixtureDirectory $failure.Recovery[0] -Recovery) '.qa-owner'
    $lease=[IO.File]::Open($locked,'Open','Read','None')
    try {
        $null=Invoke-CampusTestRetention -Commit -WarningAction SilentlyContinue
        Assert-That ((Test-Data $failure) -and (Test-Data $failure -Child)) 'active member protects both'
    }finally{$lease.Dispose()}
    $null=Invoke-CampusTestRetention -Commit
    Assert-That (!(Test-Data $failure) -and !(Test-Data $failure -Child)) 'expired pair reclaimed'
    $linked=New-SyntheticRun
    Complete-CampusTestRun $linked $false
    Set-CompletionTime $linked 700000
    $fixtureFile=Join-Path (Get-FixtureDirectory $linked.Id) 'pilot/.local/mysql-instance/data/ibdata1'
    $alias=Join-Path $testBase 'protected-link'
    $null=New-Item -ItemType HardLink -Path $alias -Target $fixtureFile
    $null=Invoke-CampusTestRetention -Commit
    Assert-That ((Test-Data $linked) -and (Test-Path -LiteralPath $alias)) 'hard-linked data is protected'
    $wrongOwner=New-SyntheticRun
    Complete-CampusTestRun $wrongOwner $false
    Set-CompletionTime $wrongOwner 700000
    Set-Content -LiteralPath (Join-Path (Get-FixtureDirectory $wrongOwner.Id) '.qa-owner') 'unknown'
    $null=Invoke-CampusTestRetention -Commit
    Assert-That (Test-Data $wrongOwner) 'wrong owner'
    $unsafe=New-SyntheticRun
    Complete-CampusTestRun $unsafe $false
    Set-CompletionTime $unsafe 700000
    $unsafeDir=Join-Path (Get-FixtureDirectory $unsafe.Id) 'pilot/.local/mysql-instance/data'
    New-FixtureText (Join-Path $unsafeDir 'user-backup.campus') 'protected'
    $other=New-SyntheticRun
    Complete-CampusTestRun $other $false
    Set-CompletionTime $other 800000
    Add-Content -LiteralPath (Join-Path (Get-FixtureDirectory $other.Id) 'pilot/.local/mysql-instance/data/ibdata1') 'changed'
    $foreign=Get-FixtureDirectory ([guid]::NewGuid().ToString('N'))
    Add-SyntheticData $foreign
    $null=Invoke-CampusTestRetention -Commit
    Assert-That ((Test-Data $unsafe) -and (Test-Data $other) -and (Test-Data $active)) 'foreign, changed and unfinished'
    foreach($file in @((Join-Path $daily 'ibdata1'),(Join-Path $foreign 'pilot/.local/mysql-instance/data/ibdata1'))) {
        Assert-That (Test-Path -LiteralPath $file) 'unmanaged database'
    }
    Write-Host 'PASS managed lifecycle, retention, restore pair, locks, changes, dry run, evidence and daily data'
} finally {
    $actual=(Resolve-Path -LiteralPath $testBase).ProviderPath
    if($actual -ceq $testBase -and (Split-Path $actual -Leaf) -cmatch '^campus-retention-[a-f0-9]{32}$'){
        Remove-Item -LiteralPath $actual -Recurse -Force
    }
}
