#requires -Version 7.2
# Aggregate checks only. A single consistent MySQL SELECT covers pre-budget claims as well.
[CmdletBinding()]
param([switch]$WechatTest,[switch]$FlowTest)
$ErrorActionPreference='Stop'
if ($WechatTest -and $FlowTest) { throw 'Choose one isolated pilot.' }
$expectedPort=if ($WechatTest) {13316} elseif ($FlowTest) {13336} else {13306}
. "$PSScriptRoot/backup-common.ps1"
. "$PSScriptRoot/mysql.ps1" -Action status -WechatTest:$WechatTest -FlowTest:$FlowTest
if ($port -ne $expectedPort -or !$running -or !(Test-CampusMysqlOwner $running)) {
    throw "Verified local pilot required on $expectedPort."
}
if (!(Test-Path -LiteralPath $archive -PathType Leaf)) { throw 'Offline MySQL package missing.' }
Install-CampusMysql

# The connection helper accepts only SELECT, with no user-provided host, query or account.
$sql=@'
SELECT 'claims',COUNT(*) FROM campus_claim_revision
UNION ALL SELECT 'pending',COUNT(*) FROM campus_claim_revision WHERE state='in_review'
UNION ALL SELECT 'rejected',COUNT(*) FROM campus_claim_revision WHERE state='rejected'
UNION ALL SELECT 'archives',COUNT(*) FROM campus_archive
UNION ALL SELECT 'prebudget_archives',COUNT(*) FROM campus_archive a
 WHERE NOT EXISTS(SELECT 1 FROM campus_budget_entry h WHERE h.school_id=a.school_id AND h.revision_id=a.revision_id)
UNION ALL SELECT 'approvals',COUNT(*) FROM campus_approval_record
UNION ALL SELECT 'attachments',COUNT(*) FROM campus_attachment
UNION ALL SELECT 'purchases',COUNT(*) FROM campus_purchase
UNION ALL SELECT 'batches',COUNT(*) FROM campus_purchase_batch
UNION ALL SELECT 'invoices',COUNT(*) FROM campus_purchase_invoice
UNION ALL SELECT 'payment_items',COUNT(*) FROM campus_pay_item
UNION ALL SELECT 'payment_receipts',COUNT(*) FROM campus_pay_receipt
UNION ALL SELECT 'payment_vouchers',COUNT(*) FROM campus_pay_voucher
UNION ALL SELECT 'agent_runs',COUNT(*) FROM campus_agent_run
UNION ALL SELECT 'refunds',COUNT(*) FROM campus_agent_run WHERE state='refunded'
UNION ALL SELECT 'bad_owner_or_revision',COUNT(*) FROM campus_claim_revision c
 LEFT JOIN campus_submission s ON s.school_id=c.school_id AND s.revision_id=c.id
 LEFT JOIN campus_claim_revision prior ON prior.school_id=s.school_id AND prior.id=s.previous_id
 WHERE c.state<>'draft' AND (s.owner_id IS NULL OR s.owner_id<>c.submitter_id OR c.amount_cents<=0
   OR (c.revision_no=1)<>(s.previous_id IS NULL)
   OR (s.previous_id IS NOT NULL AND (prior.id IS NULL OR prior.revision_no+1<>c.revision_no
       OR prior.state<>'rejected' OR prior.claim_no<>c.claim_no OR prior.submitter_id<>c.submitter_id)))
UNION ALL SELECT 'bad_route',COUNT(*) FROM campus_claim_revision c
 LEFT JOIN campus_flow_snapshot s ON s.school_id=c.school_id AND s.revision_id=c.id
 LEFT JOIN campus_flow_requirement req ON req.school_id=s.school_id AND req.version_no=s.required_version
 WHERE c.state<>'draft' AND (
   (s.required_version>0 AND (req.version_no IS NULL OR NOT JSON_CONTAINS(s.stages_json, req.stages_json))) OR
   COALESCE(REPLACE(CAST(s.stages_json AS CHAR),' ',''),'[1,2,3,4]') NOT IN ('[1,2]','[1,2,3]','[1,2,4]','[1,2,3,4]')
   OR NOT (COALESCE(REPLACE(CAST(s.stages_json AS CHAR),' ',''),'[1,2,3,4]') <=>
     (SELECT CONCAT('[',GROUP_CONCAT(a.stage ORDER BY a.stage),']') FROM campus_assignment a
       WHERE a.school_id=c.school_id AND a.revision_id=c.id AND a.kind='primary'))
   OR NOT EXISTS(SELECT 1 FROM campus_assignment a WHERE a.school_id=c.school_id AND a.revision_id=c.id
       AND a.stage=c.current_stage AND a.kind='primary')
   OR (SELECT COUNT(*) FROM campus_flow_history h WHERE h.school_id=c.school_id
         AND h.module='claim' AND h.object_id=c.id AND h.action_label='报账加签')<>
      (SELECT COUNT(*) FROM campus_assignment a WHERE a.school_id=c.school_id AND a.revision_id=c.id AND a.kind='added')
   OR COALESCE(JSON_LENGTH(s.co_json),0)<>(SELECT COUNT(*) FROM campus_assignment a
       WHERE a.school_id=c.school_id AND a.revision_id=c.id AND a.kind='co')
   OR EXISTS(SELECT 1 FROM campus_assignment a
     WHERE a.school_id=c.school_id AND a.revision_id=c.id AND (
       a.user_id=c.submitter_id OR (a.kind='added' AND TRIM(a.reason)='')
       OR NOT EXISTS(SELECT 1 FROM campus_assignment b WHERE b.school_id=a.school_id AND b.revision_id=a.revision_id
         AND b.stage=a.stage AND b.kind='primary')
       OR (a.kind='co' AND a.slot>(SELECT COUNT(*) FROM JSON_TABLE(s.co_json,'$[*]' COLUMNS(
          level_no INT PATH '$.stage')) AS j WHERE j.level_no=a.stage)))))
UNION ALL SELECT 'bad_decisions',COUNT(*) FROM campus_claim_revision c
 WHERE c.state<>'draft' AND (
   EXISTS(SELECT 1 FROM campus_assignment a
     LEFT JOIN campus_approval_record r ON r.school_id=a.school_id AND r.revision_id=a.revision_id AND r.stage=a.stage AND r.slot=a.slot
     WHERE a.school_id=c.school_id AND a.revision_id=c.id AND (
       ((a.stage<c.current_stage OR c.state='approved') AND NOT (r.decision <=> 'approved'))
       OR (a.stage>c.current_stage AND r.actor_id IS NOT NULL)
       OR (r.actor_id IS NOT NULL AND (r.actor_id<>a.user_id OR r.actor_id=c.submitter_id))))
   OR EXISTS(SELECT 1 FROM campus_approval_record r
     LEFT JOIN campus_assignment a ON a.school_id=r.school_id AND a.revision_id=r.revision_id AND a.stage=r.stage AND a.slot=r.slot
     WHERE r.school_id=c.school_id AND r.revision_id=c.id AND a.user_id IS NULL)
   OR (SELECT COUNT(*) FROM campus_approval_record r WHERE r.school_id=c.school_id
       AND r.revision_id=c.id AND r.decision='rejected')<>(c.state='rejected')
   OR (c.state='in_review' AND NOT EXISTS(SELECT 1 FROM campus_flow_assignment v
       WHERE v.school_id=c.school_id AND v.revision_id=c.id AND v.stage=c.current_stage AND NOT v.signed)))
UNION ALL SELECT 'bad_archive',COUNT(*) FROM campus_claim_revision c
 LEFT JOIN campus_archive a ON a.school_id=c.school_id AND a.revision_id=c.id
 WHERE (c.state='approved')<>(a.revision_id IS NOT NULL) OR a.claim_no<>c.claim_no
   OR (c.state='approved' AND (c.current_stage<>(SELECT MAX(b.stage) FROM campus_assignment b
       WHERE b.school_id=c.school_id AND b.revision_id=c.id) OR a.archive_no='' OR
     (SELECT COUNT(*) FROM campus_archive v WHERE v.school_id=c.school_id AND v.claim_no=c.claim_no)<>1))
UNION ALL SELECT 'bad_source',COUNT(*) FROM campus_claim_revision c
 WHERE c.state<>'draft' AND (SELECT COUNT(*) FROM campus_attachment t
    WHERE t.school_id=c.school_id AND t.revision_id=c.id) NOT BETWEEN 1 AND 8
UNION ALL SELECT 'bad_attachment',COUNT(*) FROM campus_attachment a
 LEFT JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
 LEFT JOIN campus_claim_revision c ON c.school_id=a.school_id AND c.id=a.revision_id
 WHERE c.id IS NULL OR u.id IS NULL OR u.owner_id<>c.submitter_id OR u.content_sha256<>a.content_sha256
UNION ALL SELECT 'bad_upload',COUNT(*) FROM campus_upload
 WHERE file_size<>OCTET_LENGTH(payload) OR UNHEX(SHA2(payload,256))<>content_sha256
UNION ALL SELECT 'bad_finance_link',COUNT(*) FROM campus_finance_review r
 LEFT JOIN campus_attachment a ON a.school_id=r.school_id AND a.id=r.attachment_id
 WHERE a.id IS NULL OR a.revision_id<>r.revision_id OR a.content_sha256<>r.content_sha256 OR a.material_code<>r.material_code
UNION ALL SELECT 'bad_budget_phase',COUNT(*) FROM campus_claim_revision c
 LEFT JOIN campus_budget_entry h ON h.school_id=c.school_id AND h.revision_id=c.id AND h.phase=1
 LEFT JOIN campus_budget_entry t ON t.school_id=c.school_id AND t.revision_id=c.id AND t.phase=2
 LEFT JOIN campus_budget_project p ON p.school_id=h.school_id AND p.budget_year=h.budget_year
   AND p.version_no=h.version_no AND p.project_code=h.project_code
 WHERE (h.id IS NULL AND (t.id IS NOT NULL OR (c.state<>'draft' AND EXISTS(
    SELECT 1 FROM campus_budget_plan d WHERE d.school_id=c.school_id AND d.created_at<c.created_at
      AND d.budget_year<=YEAR(c.created_at+INTERVAL 8 HOUR)))))
   OR (h.id IS NOT NULL AND (h.kind<>'hold' OR h.actor_id<>c.submitter_id OR p.unit_id IS NULL OR p.unit_id<>c.unit_id
     OR NOT (t.kind <=> CASE c.state WHEN 'approved' THEN 'spend' WHEN 'rejected' THEN 'release' ELSE NULL END)
     OR t.budget_year<>h.budget_year OR t.version_no<>h.version_no OR t.project_code<>h.project_code))
UNION ALL SELECT 'bad_payment_batch',COUNT(*) FROM campus_pay_batch b
 LEFT JOIN (SELECT school_id,batch_id,COUNT(*) n,SUM(amount_cents) total FROM campus_pay_item
   GROUP BY school_id,batch_id) i ON i.school_id=b.school_id AND i.batch_id=b.id
 WHERE i.n IS NULL OR i.n>50 OR b.total_cents<>i.total OR b.creator_id=b.cashier_id
    OR b.approver_id IN (b.creator_id,b.cashier_id) OR b.decision_by IN (b.creator_id,b.cashier_id)
    OR (b.state='pending')<>(b.decision_by IS NULL)
UNION ALL SELECT 'bad_payment_source',COUNT(*) FROM campus_pay_item i
 JOIN campus_pay_batch b ON b.school_id=i.school_id AND b.id=i.batch_id
 JOIN campus_claim_revision c ON c.school_id=i.school_id AND c.id=i.revision_id
 LEFT JOIN campus_archive a ON a.school_id=i.school_id AND a.revision_id=i.revision_id
 LEFT JOIN campus_budget_entry p ON p.school_id=i.school_id AND p.revision_id=i.revision_id AND p.phase=2
 WHERE a.revision_id IS NULL OR c.state<>'approved' OR p.id IS NULL OR p.kind<>'spend'
    OR c.amount_cents<>i.amount_cents OR c.unit_id<>b.unit_id
    OR c.submitter_id IN (b.creator_id,b.cashier_id,b.approver_id,b.decision_by)
    OR (b.state='pending')<>(i.state='pending') OR (b.state='rejected')<>(i.state='rejected')
    OR NOT (i.active_revision <=> IF(i.state IN ('rejected','failed','reversed'),NULL,i.revision_id))
UNION ALL SELECT 'bad_payment_book',COUNT(*) FROM campus_pay_item i
 JOIN campus_pay_batch b ON b.school_id=i.school_id AND b.id=i.batch_id
 JOIN campus_claim_revision c ON c.school_id=i.school_id AND c.id=i.revision_id
 LEFT JOIN campus_pay_reference p ON p.school_id=i.school_id AND p.item_id=i.id AND p.kind='payment'
 LEFT JOIN campus_pay_reference r ON r.school_id=i.school_id AND r.item_id=i.id AND r.kind='reversal'
 LEFT JOIN campus_pay_receipt t ON t.school_id=i.school_id AND t.item_id=i.id
 LEFT JOIN campus_pay_voucher v ON v.school_id=i.school_id AND v.item_id=i.id AND v.direction=1
 LEFT JOIN campus_pay_voucher x ON x.school_id=i.school_id AND x.item_id=i.id AND x.direction=-1
 WHERE (p.id IS NOT NULL)<>(i.state IN ('paid','posted','reversing','reversed'))
    OR (p.id IS NULL)<>(i.paid_on IS NULL) OR p.actor_id<>b.cashier_id
    OR p.amount_cents<>i.amount_cents OR r.amount_cents<>p.amount_cents
    OR (t.item_id IS NOT NULL AND (p.id IS NULL OR t.actor_id<>b.cashier_id OR UNHEX(SHA2(t.payload,256))<>t.content_sha256))
    OR (i.state='posted' AND v.id IS NULL)
    OR (v.id IS NOT NULL AND (i.state NOT IN ('posted','reversing','reversed') OR t.item_id IS NULL
        OR v.actor_id IN (b.cashier_id,b.decision_by,b.approver_id,c.submitter_id)
        OR v.amount_cents<>i.amount_cents OR v.entry_date<i.paid_on))
    OR (r.id IS NOT NULL)<>(i.state='reversed') OR (r.id IS NULL)<>(i.reverse_on IS NULL)
    OR (i.state IN ('reversing','reversed') AND (i.reverse_by IS NULL OR COALESCE(i.reverse_reason,'')=''))
    OR r.actor_id IN (i.reverse_by,b.cashier_id,b.creator_id,c.submitter_id)
    OR (x.id IS NOT NULL)<>(i.state='reversed' AND v.id IS NOT NULL)
    OR (x.id IS NOT NULL AND (x.original_id<>v.id OR x.amount_cents<>v.amount_cents
        OR x.debit_code<>v.debit_code OR x.credit_code<>v.credit_code OR x.entry_date<>i.reverse_on))
UNION ALL SELECT 'bad_purchase',COUNT(*) FROM campus_purchase_current p
 WHERE p.held_cents<>COALESCE((SELECT SUM(CASE f.kind WHEN 'hold' THEN CAST(f.amount_cents AS SIGNED)
   ELSE -CAST(f.amount_cents AS SIGNED) END) FROM campus_purchase_fund f WHERE f.school_id=p.school_id AND f.purchase_id=p.id),0)
   OR (p.state NOT IN ('rejected','cancelled','closed') AND p.amount_cents<>p.claiming+p.spent+p.held_cents)
   OR p.accepted+COALESCE((SELECT SUM(b.amount_cents) FROM campus_purchase_batch b WHERE b.school_id=p.school_id
      AND b.purchase_id=p.id AND b.status='pending'),0)>p.amount_cents
   OR p.spent+p.claiming>p.accepted
   OR (p.state IN ('rejected','cancelled','closed') AND (p.held_cents<>0 OR p.claiming<>0 OR p.accepted<>p.spent))
   OR (p.state='closed' AND p.spent=0)
   OR (p.state IN ('rejected','cancelled') AND p.spent<>0)
UNION ALL SELECT 'bad_batch',COUNT(*) FROM campus_purchase_batch b
 JOIN campus_purchase p ON p.school_id=b.school_id AND p.id=b.purchase_id
 LEFT JOIN campus_upload u ON u.school_id=p.school_id AND u.id=b.receipt_id
 LEFT JOIN campus_material_preview v ON v.school_id=p.school_id AND v.id=b.receipt_preview
 WHERE u.id IS NULL OR u.content_sha256<>b.receipt_hash OR u.owner_id<>p.owner_id OR v.id IS NULL
   OR v.upload_id<>u.id OR v.material_code<>'receipt' OR v.content_sha256<>u.content_sha256
   OR (b.invoice_id IS NOT NULL AND b.status<>'accepted') OR (b.status='pending' AND p.state<>'active')
UNION ALL SELECT 'bad_invoice',COUNT(*) FROM campus_purchase_invoice i
 JOIN campus_purchase p ON p.school_id=i.school_id AND p.id=i.purchase_id
 LEFT JOIN campus_upload u ON u.school_id=p.school_id AND u.id=i.upload_id
 LEFT JOIN campus_material_preview v ON v.school_id=p.school_id AND v.id=i.preview_id
 LEFT JOIN campus_purchase_claim l ON l.school_id=i.school_id AND l.purchase_id=i.purchase_id AND l.invoice_id=i.id
     AND l.revision_id=i.current_claim
 LEFT JOIN campus_claim_revision c ON c.school_id=l.school_id AND c.id=l.revision_id
 WHERE u.id IS NULL OR u.content_sha256<>i.file_hash OR u.owner_id<>p.owner_id OR v.id IS NULL OR v.upload_id<>u.id
   OR v.content_sha256<>u.content_sha256 OR v.material_code<>'invoice'
   OR (i.state IN ('claimed','settled','rejected'))<>(i.current_claim IS NOT NULL)
   OR NOT (c.state <=> CASE i.state WHEN 'claimed' THEN 'in_review' WHEN 'settled' THEN 'approved'
      WHEN 'rejected' THEN 'rejected' ELSE NULL END)
UNION ALL SELECT 'bad_purchase_debit',COUNT(*) FROM campus_purchase_claim l
 JOIN campus_purchase_invoice i ON i.school_id=l.school_id AND i.purchase_id=l.purchase_id AND i.id=l.invoice_id
 JOIN campus_purchase p ON p.school_id=l.school_id AND p.id=l.purchase_id
 JOIN campus_claim_revision c ON c.school_id=l.school_id AND c.id=l.revision_id
 LEFT JOIN campus_budget_entry h ON h.school_id=c.school_id AND h.revision_id=c.id AND h.phase=1
 WHERE c.submitter_id<>p.owner_id OR c.unit_id<>p.unit_id OR c.category<>'procurement' OR c.amount_cents>i.amount_cents
    OR h.id IS NULL OR h.project_code<>p.project_code OR h.budget_year<>p.budget_year OR h.version_no<>p.budget_version
    OR (c.state<>'rejected' AND NOT (i.current_claim <=> c.id))
    OR NOT EXISTS(SELECT 1 FROM campus_attachment a WHERE a.school_id=c.school_id AND a.revision_id=c.id
       AND a.content_sha256=i.file_hash)
UNION ALL SELECT 'bad_agent_run',COUNT(*) FROM campus_agent_run r
 LEFT JOIN campus_agent_month m ON m.school_id=r.school_id AND m.user_id=r.user_id AND m.month_start=r.month_start
 WHERE m.user_id IS NULL OR r.charged=0 OR (r.state='running')<>(r.finished_at IS NULL)
    OR NOT EXISTS(SELECT 1 FROM campus_agent_request q WHERE q.school_id=r.school_id AND q.user_id=r.user_id AND q.run_id=r.id)
UNION ALL SELECT 'bad_agent_ledger',COUNT(*) FROM campus_agent_month m
 LEFT JOIN (SELECT school_id,user_id,month_start,SUM(charged) charged,SUM(IF(state='refunded',charged,0)) refunded
   FROM campus_agent_run GROUP BY school_id,user_id,month_start) r USING(school_id,user_id,month_start)
 WHERE m.charged<>COALESCE(r.charged,0) OR m.refunded<>COALESCE(r.refunded,0) OR m.refunded>m.charged
   OR m.bonus<>COALESCE((SELECT SUM(ch.points) FROM campus_agent_change ch WHERE ch.school_id=m.school_id
      AND ch.action_code='bonus' AND ch.scope_key=CAST(m.user_id AS CHAR)
      AND EXTRACT(YEAR_MONTH FROM ch.created_at+INTERVAL 8 HOUR)=EXTRACT(YEAR_MONTH FROM m.month_start)),0)
'@
Assert-CampusTravelJournal
Assert-CampusPaymentDispatch
$proc=Get-CampusPurchaseCheck
if(!$proc){
    $proc=@'
SELECT 'bad_proc_legacy',COUNT(*) FROM campus_purchase_invoice i
 WHERE IF(i.state='returned',0,i.amount_cents)<>COALESCE((SELECT SUM(b.amount_cents) FROM campus_purchase_batch b
       WHERE b.school_id=i.school_id AND b.purchase_id=i.purchase_id AND b.invoice_id=i.id AND b.status='accepted'),0)
 OR EXISTS(SELECT 1 FROM campus_purchase_claim l JOIN campus_claim_revision r ON r.school_id=l.school_id AND r.id=l.revision_id
       WHERE l.school_id=i.school_id AND l.invoice_id=i.id AND r.amount_cents<>i.amount_cents)
'@
}
$sql+="`nUNION ALL "+$proc
$evidence=Get-CampusArchiveCheck
if($evidence){$sql+="`nUNION ALL "+$evidence}
$rows=(Invoke-CampusSnapshotClient -Mode Read -Query $sql) -split '\r?\n'
$counts=[ordered]@{}
foreach ($line in $rows) {
    if ($line -cnotmatch '^([a-z_]+)\t([0-9]+)$' -or $counts.Contains($Matches[1])) { throw 'Unexpected reconciliation response.' }
    $counts[$Matches[1]]=[long]$Matches[2]
}
if ($counts.Count -ne ([regex]::Matches($sql,"(?m)^(?:UNION ALL )?SELECT '")).Count) { throw 'Incomplete reconciliation.' }
$invalid=@($counts.Keys | Where-Object { $_.StartsWith('bad_') -and $counts[$_] -gt 0 })
if ($invalid.Count) { throw ('Reconciliation failed: '+(($invalid | ForEach-Object { "$_=$($counts[$_])" }) -join ', ')) }
$summary=($counts.Keys | Where-Object { !$_.StartsWith('bad_') } | ForEach-Object { "$_=$($counts[$_])" }) -join ', '
Write-Output "PASS local archive, payment, travel, procurement and credit ledger $port ($summary)"
