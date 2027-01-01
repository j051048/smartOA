#requires -Version 7.2
param([switch]$ReleaseTest)
$ErrorActionPreference = 'Stop'
$api = if ($ReleaseTest) { 'http://127.0.0.1:15173/api/v1' } else { 'http://127.0.0.1:5173/api/v1' }
$auth = @{}
$contract = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../contracts/campus-api.openapi.json') -Encoding utf8 | ConvertFrom-Json -AsHashtable
function Test-CampusRequest([string]$Route, [string]$Body, [int]$Expected = 200) {
    $opts = @{ Uri="$api/$Route"; NoProxy=$true; TimeoutSec=8; SkipHttpErrorCheck=$true; Headers=$auth }
    if ($Body) { $opts.Body = $Body; $opts.Method='POST'; $opts.ContentType='application/json' }
    $response = Invoke-WebRequest @opts
    if ([int]$response.StatusCode -ne $Expected) { throw "$Route expected HTTP $Expected but got $($response.StatusCode)" }
    if ($Expected -in 200,400) {
        $method = if ($Body) { 'post' } else { 'get' }
        $path = $Route.Split('?')[0]
        $operation = $contract.paths["/api/v1/$path"][$method]
        $definition = $operation.responses[[string]$Expected]
        if ($definition['$ref']) { $definition = $contract.components.responses[$definition['$ref'].Split('/')[-1]] }
        $schema = $definition.content['application/json'].schema
        if (!$schema) { throw "Missing response schema: $method $path $Expected" }
        # Inline response objects may contain local references in nested properties too.
        # Keep local resolution available without fetching a remote schema.
        $schema = @{ allOf=@($schema); components=$contract.components }
        if (!(Test-Json -Json $response.Content -Schema ($schema | ConvertTo-Json -Depth 20))) {
            throw "OpenAPI mismatch: $Route $Expected"
        }
    }
    if ($Expected -eq 200) { return ($response.Content | ConvertFrom-Json) }
}
if ((Test-CampusRequest 'status').service -ne 'campus-office') { throw 'Unexpected API' }
Test-CampusRequest 'auth/me' '' 401
Test-CampusRequest 'workbench' '' 401
Test-CampusRequest 'food' '' 401
Test-CampusRequest 'food' '{}' 401
Test-CampusRequest 'food/1' '' 401
Test-CampusRequest 'food/1/actions' '{}' 401
Test-CampusRequest 'food/publish' '{}' 401
Test-CampusRequest 'food/roles' '' 401
Test-CampusRequest 'food/roles' '{}' 401
Test-CampusRequest 'meals' '' 401
Test-CampusRequest 'meals' '{}' 401
Test-CampusRequest 'meals/1' '' 401
Test-CampusRequest 'purchases' '' 401
Test-CampusRequest 'purchases' '{}' 401
Test-CampusRequest 'purchases/1' '' 401
Test-CampusRequest 'purchases/1/actions' '{}' 401
foreach ($path in 'agents','agents/runs/1','agents/usage','admin/agents') { Test-CampusRequest $path '' 401 }
Test-CampusRequest 'agents/runs' '{}' 401
Test-CampusRequest 'admin/agents' '{}' 401
foreach ($action in 'change','cancel','submit','remind') { Test-CampusRequest "meals/1/$action" '{}' 401 }
Test-CampusRequest 'material-previews' '{}' 401
Test-CampusRequest 'material-previews/1/corrections' '{}' 401
Test-CampusRequest 'material-previews/1/pages/1' '' 401
Test-CampusRequest 'claims/1/material-previews' '' 401
Test-CampusRequest 'claims/1/resubmissions' '' 401
Test-CampusRequest 'claims/1/clearance' '' 401
Test-CampusRequest 'claims/1/clearance' '{}' 401
foreach ($path in 'admin/approval-center','admin/staff-import/template') { Test-CampusRequest $path '' 401 }
foreach ($path in 'routes','delegates','delegates/1/revoke','handover') { Test-CampusRequest "admin/approval-center/$path" '{}' 401 }
foreach ($path in 'preview','confirm') { Test-CampusRequest "admin/staff-import/$path" '{}' 401 }
foreach ($path in 'claim-drafts','claim-drafts/1') { Test-CampusRequest $path '' 401 }
foreach ($path in 'claim-drafts','claim-drafts/1','claim-drafts/1/submit','claim-drafts/1/discard') { Test-CampusRequest $path '{}' 401 }
$null = Test-CampusRequest 'auth/wechat/config' ''
Test-CampusRequest 'auth/wechat/login' '{"openid":"spoof"}' 400
foreach ($path in 'auth/wechat','messages','admin/wechat/overview') { Test-CampusRequest $path '' 401 }
foreach ($path in 'auth/wechat/bind','auth/wechat/unbind','auth/wechat/subscribe','auth/wechat/disable','messages/1/read') { Test-CampusRequest $path '{}' 401 }
foreach ($path in 'venues','venues/1/availability?date=2028-01-01','bookings','bookings/1') { Test-CampusRequest $path '' 401 }
foreach ($path in 'venues','venues/1','bookings','bookings/check','bookings/1/actions') { Test-CampusRequest $path '{}' 401 }
Test-CampusRequest 'meetings' '{}' 401
foreach ($path in 'mine','audience','hosted','1','1/attendance') { Test-CampusRequest "meetings/$path" '' 401 }
foreach ($path in 'code','check-in','export') { Test-CampusRequest "meetings/1/$path" '{}' 401 }
Test-CampusRequest 'announcements' '{}' 401
foreach ($path in 'inbox','audience','sent','1') { Test-CampusRequest "announcements/$path" '' 401 }
foreach ($path in 'ack','open','remind','export') { Test-CampusRequest "announcements/1/$path" '{}' 401 }
Test-CampusRequest 'leaves' '' 401
Test-CampusRequest 'leaves' '{}' 401
Test-CampusRequest 'leaves/check' '{}' 401
Test-CampusRequest 'leaves/1/actions' '{}' 401
Test-CampusRequest 'repairs' '' 401
Test-CampusRequest 'repairs' '{}' 401
Test-CampusRequest 'repairs/1/actions' '{}' 401
Test-CampusRequest 'repairs/1/draft' '' 401
Test-CampusRequest 'repairs/providers' '' 401
Test-CampusRequest 'schedules' '' 401
Test-CampusRequest 'schedules' '{}' 401
Test-CampusRequest 'schedules/1/state' '{}' 401
Test-CampusRequest 'schedules/1' '{}' 401
Test-CampusRequest 'budgets' '' 401
Test-CampusRequest 'budgets' '{}' 401
Test-CampusRequest 'budgets/options' '' 401
Test-CampusRequest 'budgets/ledger?year=2026' '' 401
Test-CampusRequest 'claims?scope=mine' '' 401
Test-CampusRequest 'notifications' '' 401
Test-CampusRequest 'notifications/unread' '' 401
Test-CampusRequest 'claims/1/review' '' 401
Test-CampusRequest 'claims/1/joint-review' '' 401
Test-CampusRequest 'claims/1/joint-review' '{}' 401
Test-CampusRequest 'claims/1/joint-review/confirm' '{}' 401
Test-CampusRequest 'claims/1/joint-review/1/pages/1' '' 401
Test-CampusRequest 'claims/1/review/1/pages/1' '' 401
Test-CampusRequest 'claims/1/review/export' '' 401
Test-CampusRequest 'claims/1/review/preview' '{}' 401
Test-CampusRequest 'claims/1/review/corrections' '{}' 401
Test-CampusRequest 'claims/1/contracts' '' 401
Test-CampusRequest 'admin/material-policies' '' 401
Test-CampusRequest 'admin/risk-policies' '' 401
Test-CampusRequest 'risk/current' '' 401
Test-CampusRequest 'risk/center' '' 401
Test-CampusRequest 'claims/archive/export' '{"ids":[1]}' 401
Test-CampusRequest 'reimbursements/precheck' '{}' 401
$accounts = Join-Path $PSScriptRoot $(if ($ReleaseTest) { '../.local/verification/release/pilot/.local/campus-accounts.txt' } else { '../.local/campus-accounts.txt' })
if (!(Test-Path -LiteralPath $accounts)) { throw 'Pilot account file missing, authenticated checks skipped.' }
$entry = Get-Content -LiteralPath $accounts -Encoding utf8 | Where-Object { $_.StartsWith("teacher`t") } | Select-Object -First 1
if (!$entry) { throw 'Teacher fixture missing' }
$body = @{ username='teacher'; password=($entry -split "`t")[1] } | ConvertTo-Json
try {
    $login = Invoke-RestMethod -Method Post -NoProxy -TimeoutSec 8 -Uri "$api/auth/login" -Body $body -ContentType 'application/json'
} catch { throw 'Pilot login failed. Check local teacher account, without retrying a changed password.' }
$auth = @{Authorization="Bearer $($login.token)"}
try {
Test-CampusRequest 'admin/directory' '' 403
Test-CampusRequest 'material-previews' '{}' 400
Test-CampusRequest 'claims/1/material-previews' '' 403
Test-CampusRequest 'admin/approval-center' '' 403
Test-CampusRequest 'admin/staff-import/template' '' 403
foreach ($path in 'routes','delegates','delegates/1/revoke','handover') { Test-CampusRequest "admin/approval-center/$path" '{}' 403 }
Test-CampusRequest 'admin/wechat/overview' '' 403
$null = Test-CampusRequest 'auth/wechat' ''
$null = Test-CampusRequest 'messages' ''
$null = Test-CampusRequest 'claim-drafts' ''
Test-CampusRequest 'claim-drafts' '{"ownerId":1}' 400
Test-CampusRequest 'budgets' '' 403
Test-CampusRequest 'budgets' '{}' 403
Test-CampusRequest 'budgets/ledger?year=2026' '' 403
$options = Test-CampusRequest 'budgets/options' '' 200
if ($options.unitId -lt 1) { throw 'Missing budget unit' }
$desk = Test-CampusRequest 'workbench'
$food = Test-CampusRequest 'food'
Test-CampusRequest 'food/roles' '' 403
$meals = Test-CampusRequest 'meals'
$purchases = Test-CampusRequest 'purchases'
if (!$purchases.canApply -or !$purchases.halls.Count -or $purchases.today -ne $desk.today) {
    throw 'Missing purchase entry, dining halls or unexpected service day'
}
if (@($desk.purchases | Where-Object { !$_.mine -and !$_.todo }).Count) { throw 'Unexpected purchase workbench scope' }
Test-CampusRequest 'purchases' '{}' 400
$agents = Test-CampusRequest 'agents'
if (!$agents.agents.Count -or $agents.canManage -or $agents.today -ne $desk.today -or
    $agents.wallet.balance -ne $desk.agentWallet.balance) { throw 'Inconsistent agent catalog or wallet' }
Test-CampusRequest 'admin/agents' '' 403
Test-CampusRequest 'agents/runs' '{}' 400
$null = Test-CampusRequest 'agents/usage'
if (!$meals.halls.Count -or $meals.today -ne $desk.today) { throw 'Missing meal halls or unexpected service day' }
if (@($desk.meals | Where-Object { !$_.mine -or !$_.todo -or $_.date -ne $desk.today }).Count) { throw 'Unexpected meal workbench scope' }
if (!$food.halls.Count -or $food.today -ne $desk.today) { throw 'Missing food halls or unexpected service day' }
if (@($desk.food | Where-Object { !$_.mine -and !$_.todo }).Count) { throw 'Unexpected food workbench scope' }
$catalog = Test-CampusRequest 'venues'
Test-CampusRequest 'venues' '{}' 403
Test-CampusRequest 'venues/1' '{}' 403
$bookings = @(Test-CampusRequest 'bookings')
if ($bookings.Count -ne @($desk.bookings).Count -or @($bookings | Where-Object { !$_.mine }).Count) { throw 'Unexpected booking scope' }
$meetings = @(Test-CampusRequest 'meetings/mine')
Test-CampusRequest 'meetings/audience' '' 403
Test-CampusRequest 'meetings/hosted' '' 403
Test-CampusRequest 'meetings' '{}' 403
if (@($desk.meetings | Where-Object { $_.status -ne 'pending' }).Count) { throw 'Unexpected meeting in workbench' }
$messages = @(Test-CampusRequest 'announcements/inbox')
Test-CampusRequest 'announcements/audience' '' 403
Test-CampusRequest 'announcements/sent' '' 403
Test-CampusRequest 'announcements' '{}' 403
if (@($messages | Where-Object { !$_.ackAt }).Count -ne @($desk.announcements).Count) {
    throw 'Unexpected pending announcement count'
}
$leaveItems = @(Test-CampusRequest 'leaves')
if (@($leaveItems | Where-Object { $_.mine }).Count -ne @($desk.leaves | Where-Object { $_.mine }).Count) {
    throw 'Unexpected leave count'
}
$jobs = @(Test-CampusRequest 'repairs')
Test-CampusRequest 'repairs/providers' '' 403
if (@($jobs | Where-Object { $_.mine }).Count -ne @($desk.repairs | Where-Object { $_.mine }).Count) {
    throw 'Unexpected repair application count'
}
$todayItems = @(Test-CampusRequest "schedules?from=$($desk.today)&to=$($desk.today)")
if ($desk.todayCount -ne $todayItems.Count) { throw 'Unexpected calendar count' }
Test-CampusRequest 'admin/material-policies' '' 403
Test-CampusRequest 'admin/risk-policies' '' 403
Test-CampusRequest 'risk/center' '' 403
Test-CampusRequest 'claims/1/review' '' 403
Test-CampusRequest 'claims/1/joint-review' '' 403
Test-CampusRequest 'claims/1/joint-review' '{}' 403
Test-CampusRequest 'claims/1/joint-review/confirm' '{}' 403
Test-CampusRequest 'claims/1/joint-review/1/pages/1' '' 403
Test-CampusRequest 'claims/1/review' '{}' 403
Test-CampusRequest 'claims/1/review/1/pages/1' '' 403
Test-CampusRequest 'claims/1/review/export' '' 403
Test-CampusRequest 'claims/1/review/preview' '{}' 403
Test-CampusRequest 'claims/1/review/corrections' '{}' 403
Test-CampusRequest 'claims/1/contracts' '{}' 403
Test-CampusRequest 'claims/archive/export' '{"ids":[1]}' 403
Test-CampusRequest 'claims?scope=pending' '' 403
foreach ($category in 'procurement','service','rental','travel','repair') {
    $result = Test-CampusRequest 'reimbursements/precheck' (@{category=$category;amountCents=1000000}|ConvertTo-Json)
    if ($result.band -ne 'boundary' -or $result.category -ne $category -or
        $result.approvalSteps.Count -ne 4 -or $result.canSubmit -ne $false -or !$result.reviewRequired -or
        $result.ruleVersion -lt 1 -or !$result.policyName -or $result.requirements.Count -lt 1 -or
        $result.fromCents -gt 1000000 -or $result.toCents -lt 1000000 -or (!$result.formal -and $result.confirmed)) {
        throw "Unexpected precheck for $category"
    }
}
foreach ($invalid in '0','-30','true','"100"','1.001','100000000000','null') {
    Test-CampusRequest 'reimbursements/precheck' ('{"category":"travel","amountCents":'+$invalid+'}') 400
}
Test-CampusRequest 'reimbursements/precheck' '{"category":"other","amountCents":100}' 400
Test-CampusRequest 'reimbursements/precheck' '{"category":"travel","amountCents":200,"amountCents":100}' 400
Test-CampusRequest 'reimbursements/precheck' '{"category":"travel","amountCents":1,"approved":true}' 400
Test-CampusRequest 'internal' '' 403
$riskPolicy = Test-CampusRequest 'risk/current'
$limit = [long]$riskPolicy.thresholdCents
$amountField = if ($riskPolicy.thresholdBasis -eq 'line_amount') { 'lineAmountCents' } else { 'unitPriceCents' }
foreach ($cents in @([Math]::Max(1L, $limit-1),$limit,[Math]::Min(99999999999L, $limit+1))) {
    $result = Test-CampusRequest 'risk/receipt-preview' (@{$amountField=$cents}|ConvertTo-Json)
    $expected = if ($cents -ge $limit) {'warning'} else {'manual_review'}
    if ($result.status -ne $expected -or !$result.requiresManualReview -or $result.thresholdCents -ne $limit) {
        throw "Wrong preview at $cents fen for the published threshold."
    }
}
} finally {
    $null = Invoke-RestMethod -Method Post -NoProxy -TimeoutSec 8 -Uri "$api/auth/logout" -Headers $auth
}
Test-CampusRequest 'auth/me' '' 401
Write-Host 'PASS Web proxy, OpenAPI responses, pilot login, roles, logout, 5 categories, 10 bad requests and 3 receipt boundaries.'
