SELECT 'bad_travel_hold',COUNT(*) FROM campus_travel t
 LEFT JOIN (SELECT school_id,travel_id,SUM(IF(kind='hold',amount_cents,0)) held,
  SUM(IF(kind='release',amount_cents,0)) released FROM campus_travel_fund GROUP BY school_id,travel_id) f
  ON f.school_id=t.school_id AND f.travel_id=t.id
 LEFT JOIN campus_claim_revision c ON c.school_id=t.school_id AND c.id=t.current_claim
 WHERE f.held IS NULL OR f.held<>f.released+t.held_cents
 OR f.held<>t.amount_cents+COALESCE((SELECT SUM(r.amount_cents) FROM campus_travel_claim l
  JOIN campus_claim_revision r ON r.school_id=l.school_id AND r.id=l.revision_id
  WHERE l.school_id=t.school_id AND l.travel_id=t.id AND r.state='rejected'),0)
 OR t.held_cents+IF(t.state='reviewing',c.amount_cents,0)<>IF(t.state IN ('pending','finance','leader','advance','active','reviewing','returned')
  OR (t.abandoned AND t.state IN ('refund','verifyRefund')),t.amount_cents,0)
UNION ALL SELECT 'bad_travel_state',COUNT(*) FROM campus_travel t
 LEFT JOIN campus_travel_policy p ON p.school_id=t.school_id AND p.version_no=t.policy_version
 LEFT JOIN campus_claim_revision c ON c.school_id=t.school_id AND c.id=t.current_claim
 LEFT JOIN campus_travel_claim l ON l.school_id=t.school_id AND l.travel_id=t.id AND l.revision_id=t.current_claim
 WHERE p.version_no IS NULL OR t.advance_cents*100>t.amount_cents*p.advance_percent
 OR DATEDIFF(t.end_day,t.start_day)>=p.max_days OR CAST(t.origin AS BINARY)=CAST(t.destination AS BINARY)
 OR (t.state NOT IN ('pending','finance','rejected','cancelled') AND t.cashier_id IS NULL)
 OR (t.state IN ('leader','advance') AND t.advance_cents=0)
 OR (t.abandoned AND (t.state NOT IN ('refund','verifyRefund','posting','closed') OR t.advance_cents=0))
 OR (t.current_claim IS NOT NULL AND l.revision_id IS NULL)
 OR NOT (c.state <=> CASE WHEN t.abandoned OR t.state='cancelled' THEN IF(t.current_claim IS NULL,NULL,'rejected')
  WHEN t.state='reviewing' THEN 'in_review' WHEN t.state='returned' THEN 'rejected'
  WHEN t.state IN ('supplement','refund','verifyRefund','posting','closed') THEN 'approved' ELSE NULL END)
 OR t.version_no<>(SELECT COUNT(*) FROM campus_travel_event e WHERE e.school_id=t.school_id AND e.travel_id=t.id)
UNION ALL SELECT 'bad_travel_claim',COUNT(*) FROM campus_travel_claim l
 JOIN campus_travel t ON t.school_id=l.school_id AND t.id=l.travel_id
 JOIN campus_claim_revision c ON c.school_id=l.school_id AND c.id=l.revision_id
 LEFT JOIN campus_archive a ON a.school_id=c.school_id AND a.revision_id=c.id
 LEFT JOIN campus_budget_entry h ON h.school_id=c.school_id AND h.revision_id=c.id AND h.phase=1
 LEFT JOIN campus_budget_entry f ON f.school_id=c.school_id AND f.revision_id=c.id AND f.phase=2
 WHERE c.category<>'travel' OR c.submitter_id<>t.owner_id OR c.unit_id<>t.unit_id OR c.amount_cents>t.amount_cents
 OR (c.state<>'rejected' AND NOT (t.current_claim <=> c.id))
 OR (c.state='approved')<>(a.revision_id IS NOT NULL)
 OR h.id IS NULL OR h.kind<>'hold' OR h.budget_year<>t.budget_year OR h.version_no<>t.budget_version OR h.project_code<>t.project_code
 OR NOT (f.kind <=> CASE c.state WHEN 'approved' THEN 'spend' WHEN 'rejected' THEN 'release' ELSE NULL END)
 OR f.budget_year<>h.budget_year OR f.version_no<>h.version_no OR f.project_code<>h.project_code
 OR EXISTS(SELECT 1 FROM campus_pay_item i WHERE i.school_id=c.school_id AND i.revision_id=c.id)
UNION ALL SELECT 'bad_travel_expense',COUNT(*) FROM campus_travel_claim l
 JOIN campus_claim_revision c ON c.school_id=l.school_id AND c.id=l.revision_id
 JOIN campus_travel t ON t.school_id=l.school_id AND t.id=l.travel_id
 JOIN campus_travel_policy p ON p.school_id=t.school_id AND p.version_no=t.policy_version
 JOIN JSON_TABLE(l.expense_json,'$' COLUMNS(lodging BIGINT PATH '$.lodgingCents',
  meal BIGINT PATH '$.mealCents',local_fee BIGINT PATH '$.localCents')) d ON TRUE
 WHERE d.lodging NOT BETWEEN 0 AND p.lodging_cents*DATEDIFF(t.end_day,t.start_day)
 OR d.meal NOT BETWEEN 0 AND p.meal_cents*(DATEDIFF(t.end_day,t.start_day)+1)
 OR d.local_fee NOT BETWEEN 0 AND p.local_cents*(DATEDIFF(t.end_day,t.start_day)+1)
 OR NOT (c.amount_cents <=> d.lodging+d.meal+d.local_fee+(SELECT IF(COUNT(*) BETWEEN 2 AND 20
  AND COUNT(*)=COUNT(x.fare) AND MIN(x.fare)>=0,SUM(x.fare),NULL)
  FROM JSON_TABLE(l.expense_json,'$.legs[*]' COLUMNS(fare BIGINT PATH '$.amountCents')) x))
UNION ALL SELECT 'bad_travel_receipt',COUNT(*) FROM campus_travel_money m
 JOIN campus_travel t ON t.school_id=m.school_id AND t.id=m.travel_id
 LEFT JOIN campus_upload u ON u.school_id=m.school_id AND u.id=m.upload_id
 WHERE u.id IS NULL OR u.owner_id<>m.actor_id OR u.content_sha256<>m.file_hash OR m.file_hash<>UNHEX(SHA2(u.payload,256))
 OR NOT (m.actor_id <=> IF(m.kind='refund',t.owner_id,t.cashier_id))
 OR EXISTS(SELECT 1 FROM campus_pay_reference b WHERE b.school_id=m.school_id AND UPPER(b.bank_ref)=m.active_ref)
 OR EXISTS(SELECT 1 FROM campus_pay_receipt b WHERE b.school_id=m.school_id AND b.content_sha256=m.active_hash)
UNION ALL SELECT 'bad_travel_cash',COUNT(*) FROM campus_travel t
 LEFT JOIN campus_claim_revision c ON c.school_id=t.school_id AND c.id=t.current_claim
 LEFT JOIN campus_travel_money a ON a.school_id=t.school_id AND a.travel_id=t.id AND a.active_kind='advance'
 LEFT JOIN campus_travel_money b ON b.school_id=t.school_id AND b.travel_id=t.id AND b.active_kind='supplement'
 LEFT JOIN campus_travel_money r ON r.school_id=t.school_id AND r.travel_id=t.id AND r.active_kind='refund'
 WHERE COALESCE(a.amount_cents,0)<>IF(t.state IN ('pending','finance','leader','advance','rejected','cancelled'),0,t.advance_cents)
 OR (t.state='supplement' AND c.amount_cents<=t.advance_cents)
 OR (t.state IN ('refund','verifyRefund') AND IF(t.abandoned,0,c.amount_cents)>=t.advance_cents)
 OR (t.state='verifyRefund')<>COALESCE(r.state='pending',FALSE)
 OR (t.state='verifyRefund' AND r.amount_cents+IF(t.abandoned,0,c.amount_cents)<>t.advance_cents)
 OR (b.id IS NOT NULL AND r.id IS NOT NULL)
 OR (t.state NOT IN ('posting','closed') AND (b.id IS NOT NULL OR r.state='confirmed'))
 OR (t.state IN ('posting','closed') AND COALESCE(a.amount_cents,0)+COALESCE(b.amount_cents,0)
      <>IF(t.abandoned,0,c.amount_cents)+COALESCE(r.amount_cents,0))
UNION ALL SELECT 'bad_travel_entries',COUNT(*) FROM campus_travel t
 LEFT JOIN campus_claim_revision c ON c.school_id=t.school_id AND c.id=t.current_claim
 LEFT JOIN campus_travel_entry a ON a.school_id=t.school_id AND a.travel_id=t.id AND a.kind='advance'
 LEFT JOIN campus_travel_entry o ON o.school_id=t.school_id AND o.travel_id=t.id AND o.kind='offset'
 LEFT JOIN campus_travel_entry b ON b.school_id=t.school_id AND b.travel_id=t.id AND b.kind='supplement'
 LEFT JOIN campus_travel_entry r ON r.school_id=t.school_id AND r.travel_id=t.id AND r.kind='refund'
 WHERE COALESCE(a.amount_cents,0)<>IF(t.state='closed',t.advance_cents,0)
 OR COALESCE(o.amount_cents,0)<>IF(t.state='closed' AND NOT t.abandoned,LEAST(c.amount_cents,t.advance_cents),0)
 OR COALESCE(b.amount_cents,0)+COALESCE(o.amount_cents,0)<>IF(t.state='closed' AND NOT t.abandoned,c.amount_cents,0)
 OR COALESCE(r.amount_cents,0)+COALESCE(o.amount_cents,0)<>COALESCE(a.amount_cents,0)
 OR a.debit_code<>o.credit_code OR a.credit_code<>b.credit_code OR a.credit_code<>r.debit_code
 OR a.debit_code<>r.credit_code OR o.debit_code<>b.debit_code OR o.debit_code=a.credit_code
UNION ALL SELECT 'bad_travel_posting',COUNT(*) FROM campus_travel_entry e
 JOIN campus_travel t ON t.school_id=e.school_id AND t.id=e.travel_id
 LEFT JOIN campus_travel_event v ON v.school_id=t.school_id AND v.travel_id=t.id AND v.version_no=t.version_no
 WHERE v.actor_id IS NULL OR e.actor_id<>v.actor_id OR e.actor_id IN (t.owner_id,t.cashier_id)
 OR e.debit_code=e.credit_code OR EXISTS(SELECT 1 FROM campus_travel_money m
    WHERE m.school_id=e.school_id AND m.travel_id=e.travel_id AND m.state='confirmed' AND m.bank_day>e.entry_date)
