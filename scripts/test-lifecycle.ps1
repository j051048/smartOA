#requires -Version 7.2
# Dot-source from test runners. Direct invocation is a dry run unless -Apply is explicit.
[CmdletBinding()]
param([switch]$Apply)

function Get-CampusTestRoot {
    Join-Path (Split-Path $PSScriptRoot -Parent) '.local/verification'
}

function Write-CampusTestSpaceWarning([long]$AvailableBytes=-1) {
    try {
        $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($PSScriptRoot))
        $free=if($AvailableBytes -lt 0){$drive.AvailableFreeSpace}else{$AvailableBytes}
        if ($free -lt 50GB) {
            $message='测试盘 {0} 剩余 {1:N2} GiB，低于 50 GiB。请检查验收存储，保留策略不会因空间不足而放宽。' -f $drive.Name,($free/1GB)
            Write-Warning $message
            if($env:GITHUB_ACTIONS -eq 'true'){Write-Host "::warning title=Test storage::$message"}
        }
    } catch { Write-Warning '无法读取测试盘剩余空间，请检查磁盘。' }
}

function Assert-FixturePath([string]$Path) {
    # Check the entire chain, including junctions above the database.
    if ([IO.Path]::GetFullPath($Path) -cne $Path) { throw 'Invalid fixture path' }
    for ($d=[IO.DirectoryInfo]::new($Path); $d; $d=$d.Parent) {
        if (!$d.Exists -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Missing or linked fixture directory' }
    }
}

function Get-FixtureDirectory([string]$Id, [switch]$Recovery) {
    if ($Id -cnotmatch '\A[a-f0-9]{32}\z') { throw 'Invalid test identity' }
    $area=if($Recovery){'school-restore'}else{'school'}
    Join-Path (Get-CampusTestRoot) "$area/$Id"
}

function Read-FixtureFile([string]$Path) {
    $item=Get-Item -Force -LiteralPath $Path -ErrorAction Stop
    if ($item.PSIsContainer -or $item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 65536) {
        throw 'Invalid fixture metadata'
    }
    [IO.File]::ReadAllText($Path)
}

function New-FixtureText([string]$Path,[string]$Text) {
    $stream=[IO.File]::Open($Path,'CreateNew','Write','None')
    try { $bytes=[Text.Encoding]::UTF8.GetBytes($Text);$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true) }
    finally { $stream.Dispose() }
}

function Start-CampusTestRun([string]$Id,[ValidateSet('test','migration','full')][string]$Kind) {
    Write-CampusTestSpaceWarning
    $dir=Get-FixtureDirectory $Id
    $parent=Split-Path $dir -Parent
    [void][IO.Directory]::CreateDirectory($parent)
    Assert-FixturePath $parent
    # No adoption of old databases or user-supplied recovery directories.
    $null=New-Item -ItemType Directory -Path $dir -ErrorAction Stop
    Assert-FixturePath $dir
    $token=[guid]::NewGuid().ToString('N')
    New-FixtureText (Join-Path $dir '.qa-owner') "schooltest-v1/$Kind/$Id/$token/$Id"
    return [pscustomobject]@{Id=$Id;Kind=$Kind;Token=$token;Recovery=[Collections.Generic.List[string]]::new()}
}

function Add-CampusTestRecovery($Run,[string]$Id,[string]$From) {
    $owner=Get-FixtureDirectory $Run.Id
    $dir=Get-FixtureDirectory $Id -Recovery
    Assert-FixturePath $owner
    Assert-FixturePath $dir
    $prefix="schooltest-v1/$($Run.Kind)/$($Run.Id)/$($Run.Token)"
    $source=if($Run.Kind -eq 'migration'){'payment-snapshots'}else{'pilot/.local/replica/schooltest'}
    if ([IO.Path]::GetFullPath($From) -ne (Join-Path $owner $source) -or
        (Read-FixtureFile (Join-Path $owner '.qa-owner')) -cne "$prefix/$($Run.Id)") {throw 'Unrelated restore'}
    New-FixtureText (Join-Path $dir '.qa-owner') "$prefix/$Id"
    $Run.Recovery.Add($Id)
}

function Get-StoppedFixture([string]$Path,[string]$Kind,[switch]$CheckHandles) {
    $instance=Join-Path $Path 'pilot/.local/mysql-instance'
    $data=Join-Path $instance 'data'
    Assert-FixturePath $data
    $identity=Read-FixtureFile (Join-Path $instance 'server.json')
    $server=$identity|ConvertFrom-Json -ErrorAction Stop
    if ($server.pid -le 0 -or !$server.started) {throw 'Missing server identity'}
    $process=Get-Process -Id $server.pid -ErrorAction SilentlyContinue
    if ($process -and (!$process.StartTime -or $process.StartTime.ToUniversalTime().Ticks.ToString() -eq $server.started)) {
        throw 'Server still active'
    }
    $log=Get-Item -Force -LiteralPath (Join-Path $instance 'mysql.log') -ErrorAction Stop
    if ($log.LinkType -or ($log.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Unsafe server log'}
    $tail=(Get-Content -LiteralPath $log.FullName -Tail 40 -ErrorAction Stop) -join ' '
    if ($tail.LastIndexOf('Shutdown complete') -le $tail.LastIndexOf('ready for connections')) {throw 'Shutdown not confirmed'}
    $allowed=@('#innodb_redo','#innodb_temp','campus_office','campus_schooltest','mysql','performance_schema','sys')
    if ($Kind -eq 'migration') { $allowed+='campusxschooltest' }
    $top=[IO.DirectoryInfo]::new($data)
    $areas=$top.GetDirectories()
    foreach($child in $areas) {
        if ($child.Name -cnotin $allowed -or ($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $child.GetDirectories().Count) {
            throw 'Unexpected database or link'
        }
    }
    if ('campus_schooltest' -cnotin $areas.Name -or 'campus_office' -cnotin $areas.Name -or 'mysql' -cnotin $areas.Name) {
        throw 'Not the synthetic school'
    }
    $lines=[Collections.Generic.List[string]]::new()
    $lines.Add($identity)
    $lines.Add($log.LastWriteTimeUtc.Ticks.ToString())
    $bytes=0L
    foreach ($d in (@($top)+$areas)) {
        # NTFS directory listings can lag the last child write. Bind directory
        # identity and every individual file instead of the cached parent mtime.
        $lines.Add("$($d.Name):$($d.CreationTimeUtc.Ticks)")
        foreach ($file in $d.GetFiles()) {
            $file.Refresh()
            $valid=if ($d.FullName -eq $data) {
                $file.Name -cmatch '\A(?:#ib_[0-9_]+\.dblwr|auto\.cnf|(?:ca|client|server)(?:-cert|-key)?\.pem|(?:private|public)_key\.pem|ibdata1|ib_buffer_pool|mysql\.ibd|mysql_upgrade_history|undo_[0-9]+)\z'
            } elseif($d.Name -eq '#innodb_redo') { $file.Name -cmatch '\A#ib_redo[0-9]+(?:_tmp)?\z' }
            elseif($d.Name -eq '#innodb_temp') { $file.Name -cmatch '\Atemp_[0-9]+\.ibt\z' }
            else { $file.Name -cmatch '\A(?:[a-zA-Z0-9_@]+[.](?:ibd|sdi)|(?:general|slow)_log[.](?:CSV|CSM))\z' }
            if (!$valid -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.LinkType) {
                throw 'Unknown, protected or linked file in test database'
            }
            if($CheckHandles){[IO.File]::Open($file.FullName,'Open','Read','None').Dispose()}
            $bytes+=$file.Length
            $lines.Add("$($d.Name)/$($file.Name):$($file.Length):$($file.CreationTimeUtc.Ticks):$($file.LastWriteTimeUtc.Ticks)")
        }
    }
    if (!(Test-Path -LiteralPath (Join-Path $data 'ibdata1') -PathType Leaf)) { throw 'Missing system tablespace' }
    $lines.Sort([StringComparer]::Ordinal)
    $stamp=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($lines -join "|"))))
    [pscustomobject]@{path=$data;stamp=$stamp;bytes=$bytes}
}

function Get-FixtureGroup($Record,[Collections.Generic.List[object]]$Locks,[switch]$CheckHandles) {
    if ($Record.type -cne 'campus-schooltest-v1' -or $Record.kind -cnotin 'migration','test','full' -or
        $Record.token -cnotmatch '\A[a-f0-9]{32}\z' -or $Record.id -cnotmatch '\A[a-f0-9]{32}\z' -or
        $Record.members.Count -lt 1 -or $Record.members[0].id -cne $Record.id -or
        ($Record.kind -eq 'full' -and $Record.success -and $Record.members.Count -lt 2)) {throw 'Invalid run'}
    $seen=@{}
    foreach($member in $Record.members){
        if ($seen[$member.id]) {throw 'Repeated fixture'}
        $seen[$member.id]=$true
        $dir=Get-FixtureDirectory $member.id -Recovery:($member.id -cne $Record.id)
        Assert-FixturePath $dir
        $owner=Join-Path $dir '.qa-owner'
        $expected="schooltest-v1/$($Record.kind)/$($Record.id)/$($Record.token)/$($member.id)"
        if ((Read-FixtureFile $owner) -cne $expected) {throw 'Owner mismatch'}
        # mysql.ps1 holds the same handle during a manual restart.
        $Locks.Add([IO.File]::Open($owner,'Open','Read','None'))
        $state=Get-StoppedFixture $dir $Record.kind -CheckHandles:$CheckHandles
        if($member.stamp -and $member.stamp -cne $state.stamp){throw 'Changed since shutdown'}
        $state
    }
}

function Invoke-CampusTestRetention([switch]$Commit) {
    $journal=Join-Path (Get-CampusTestRoot) 'test-retention'
    if (!(Test-Path -LiteralPath $journal)) {return}
    Assert-FixturePath $journal
    $guardPath=Join-Path $journal 'sweep.lock'
    if (Test-Path -LiteralPath $guardPath) { $null=Read-FixtureFile $guardPath }
    $guard=[IO.File]::Open($guardPath,'OpenOrCreate','ReadWrite','None')
    try {
        $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $records=foreach($file in (Get-Item -LiteralPath $journal).GetFiles('*.json')) {
            if($file.Name -cnotmatch '\A[a-f0-9]{32}\.json\z'){continue}
            try {
                $r=(Read-FixtureFile $file.FullName)|ConvertFrom-Json -ErrorAction Stop
                if ($r.id -cne $file.BaseName -or $r.success -isnot [bool] -or $r.end -isnot [long] -or
                    $r.end -le 0 -or $r.end -gt $now -or $r.members -isnot [array] -or
                    @($r.members|Where-Object {$_.stamp -cnotmatch '\A[A-F0-9]{64}\z'}).Count){throw 'Malformed result'}
                $r
            } catch { Write-Warning "保留无法验证的验收记录 $($file.Name)" }
        }
        $kept=0
        foreach ($r in ($records|Sort-Object end,id -Descending)) {
            $handles=[Collections.Generic.List[object]]::new()
            try {
                $keep=$r.success -and $r.kind -eq 'full' -and $kept -lt 3
                $reason=if(!$r.success){'failed'}elseif($r.kind -eq 'full'){'full'}else{'passed'}
                $young=!$r.success -and (($now-$r.end) -lt [timespan]::FromDays(7).TotalMilliseconds)
                if($young){[pscustomobject]@{id=$r.id;reason=$reason;action='keep';bytes=0};continue}
                $states=@(Get-FixtureGroup $r $handles -CheckHandles:(!$keep))
                $bytes=($states|Measure-Object bytes -Sum).Sum
                if($keep){$kept++;$action='keep'}
                elseif(!$Commit){$action='eligible'}
                else{
                    foreach($state in $states){
                        Assert-FixturePath $state.path
                        Remove-Item -LiteralPath $state.path -Recurse -Force -ErrorAction Stop
                    }
                    $source=Join-Path $journal "$($r.id).json"
                    [IO.File]::Move($source,(Join-Path $journal "$($r.id).retired"))
                    $action='removed'
                }
                [pscustomobject]@{id=$r.id;reason=$reason;action=$action;bytes=$bytes}
            } catch {
                Write-Verbose ("{0} {1}" -f $_.Exception.Message,$_.ScriptStackTrace)
                Write-Warning "跳过占用中、已变更或无法校验的测试库 $($r.id)；检查停库和所有权记录。"
                [pscustomobject]@{id=$r.id;reason='unverified';action='skip';bytes=0}
            } finally { foreach($h in $handles){$h.Dispose()} }
        }
    } finally { $guard.Dispose() }
}

function Complete-CampusTestRun($Run,[bool]$Success) {
    $handles=[Collections.Generic.List[object]]::new()
    try {
        $result=[ordered]@{type='campus-schooltest-v1';id=$Run.Id;kind=$Run.Kind;token=$Run.Token
            end=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();success=$Success
            members=@(foreach ($i in (@($Run.Id)+$Run.Recovery.ToArray())){[ordered]@{id=$i;stamp=''}})}
        $states=@(Get-FixtureGroup $result $handles)
        for($i=0;$i -lt $states.Count;$i++){$result.members[$i].stamp=$states[$i].stamp}
        $journal=Join-Path (Get-CampusTestRoot) 'test-retention'
        [void][IO.Directory]::CreateDirectory($journal)
        Assert-FixturePath $journal
        $pending=Join-Path $journal "$($Run.Id).pending"
        New-FixtureText $pending ($result|ConvertTo-Json -Compress -Depth 5)
        [IO.File]::Move($pending,(Join-Path $journal "$($Run.Id).json"))
    } catch {
        Write-Warning "未能验证完整停库记录，保留测试现场 $($Run.Id)；$($_.Exception.Message)"
    } finally { foreach($h in $handles){$h.Dispose()} }
    Invoke-CampusTestSweep
    Write-CampusTestSpaceWarning
}

function Invoke-CampusTestSweep {
    try {
        Invoke-CampusTestRetention -Commit | Where-Object action -eq 'removed' | ForEach-Object {
            Write-Host "已清理测试库 $($_.id) · $([math]::Round($_.bytes/1MB,1)) MiB"
        }
    } catch {Write-Warning '清理暂不可用，未完成的回收将在下轮重试。'}
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference='Stop'
    Write-CampusTestSpaceWarning
    $items=@(Invoke-CampusTestRetention -Commit:$Apply)
    if(!$items.Count){Write-Host '当前没有已登记且待处理的测试数据库。'}
    else { $items }
}
