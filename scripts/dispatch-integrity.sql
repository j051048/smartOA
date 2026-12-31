SELECT 'bad_dispatch_policy',COUNT(*) FROM campus_pay_dispatch d
 LEFT JOIN campus_payment_policy p ON p.school_id=d.school_id AND p.version_no=d.policy_version
 LEFT JOIN campus_pay_batch b ON b.school_id=d.school_id AND b.id=d.batch_id
 LEFT JOIN campus_pay_item i ON i.school_id=d.school_id AND i.batch_id=d.batch_id AND i.revision_id=d.revision_id
 LEFT JOIN campus_approval_record f ON f.school_id=d.school_id AND f.revision_id=d.revision_id AND f.stage=2 AND f.slot=0
 LEFT JOIN campus_approval_record a ON a.school_id=d.school_id AND a.revision_id=d.revision_id AND a.stage=4 AND a.slot=0
 WHERE p.mode IS NULL OR p.mode<>'simple' OR (d.batch_id IS NULL)<>(CHAR_LENGTH(d.reason)>0)
 OR (d.batch_id IS NOT NULL AND (
    i.id IS NULL OR b.state<>'approved' OR b.total_cents<>i.amount_cents
    OR b.request_id<>CONCAT('archive:',d.revision_id) OR NOT (p.cashier_id <=> b.cashier_id)
    OR f.decision IS NULL OR f.decision<>'approved' OR f.actor_id<>b.creator_id
    OR a.decision IS NULL OR a.decision<>'approved' OR a.actor_id<>b.approver_id
    OR NOT (a.actor_id <=> b.decision_by) OR NOT (a.decided_at <=> b.decided_at)
    OR EXISTS(SELECT 1 FROM campus_approval_record s WHERE s.school_id=d.school_id AND s.revision_id=d.revision_id
        AND s.stage IN (2,4) AND s.actor_id=b.cashier_id)
    OR EXISTS(SELECT 1 FROM campus_travel_claim t WHERE t.school_id=d.school_id AND t.revision_id=d.revision_id)))
UNION ALL SELECT 'bad_dispatch_origin',COUNT(*) FROM campus_pay_batch b
 LEFT JOIN campus_pay_dispatch d ON d.school_id=b.school_id AND d.batch_id=b.id
 WHERE b.request_id LIKE 'archive:%' AND d.revision_id IS NULL
