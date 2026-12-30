SELECT 'bad_proc_allocation',COUNT(*) FROM campus_purchase_invoice i
 WHERE (i.state<>'returned' AND i.amount_cents<>COALESCE((SELECT SUM(a.amount_cents)
  FROM campus_purchase_allocation a WHERE a.school_id=i.school_id AND a.invoice_id=i.id),0))
 OR NOT EXISTS(SELECT 1 FROM campus_purchase_paper d WHERE d.school_id=i.school_id AND d.invoice_id=i.id
  AND d.kind='blue' AND d.upload_id=i.upload_id AND d.preview_id=i.preview_id AND d.invoice_no=i.invoice_no)
UNION ALL SELECT 'bad_proc_batch',COUNT(*) FROM campus_purchase_batch b
 WHERE EXISTS(SELECT 1 FROM campus_purchase_allocation a WHERE a.batch_id=b.id AND
   (a.school_id<>b.school_id OR a.purchase_id<>b.purchase_id OR b.status<>'accepted'))
 OR b.amount_cents<COALESCE((SELECT SUM(s.applied_cents) FROM campus_purchase_share s
   WHERE s.batch_id=b.id AND s.state<>'returned'),0)
UNION ALL SELECT 'bad_proc_credit',COUNT(*) FROM campus_purchase_credit c
 JOIN campus_purchase p ON p.school_id=c.school_id AND p.id=c.purchase_id
 JOIN campus_purchase_invoice i ON i.school_id=c.school_id AND i.id=c.invoice_id
 WHERE c.amount_cents<>COALESCE((SELECT SUM(x.amount_cents) FROM campus_purchase_credit_part x WHERE x.credit_id=c.id),0)
 OR c.reviewer_id=p.owner_id OR (c.exchange AND i.state<>'settled')
 OR NOT EXISTS(SELECT 1 FROM campus_purchase_paper d WHERE d.credit_id=c.id AND d.kind='red')
 OR c.exchange<>EXISTS(SELECT 1 FROM campus_purchase_paper d WHERE d.credit_id=c.id AND d.kind='replacement')
UNION ALL SELECT 'bad_proc_limit',COUNT(*) FROM campus_purchase_allocation a
 WHERE a.amount_cents<COALESCE((SELECT SUM(x.amount_cents) FROM campus_purchase_credit_part x
 JOIN campus_purchase_credit c ON c.school_id=x.school_id AND c.id=x.credit_id
 WHERE x.school_id=a.school_id AND x.invoice_id=a.invoice_id AND x.batch_id=a.batch_id AND c.state<>'denied'),0)
UNION ALL SELECT 'bad_proc_paper',COUNT(*) FROM campus_purchase_paper d
 JOIN campus_purchase p ON p.school_id=d.school_id AND p.id=d.purchase_id
 JOIN campus_purchase_invoice i ON i.school_id=d.school_id AND i.id=d.invoice_id
 LEFT JOIN campus_purchase_credit c ON c.school_id=d.school_id AND c.id=d.credit_id
 LEFT JOIN campus_upload u ON u.school_id=d.school_id AND u.id=d.upload_id
 LEFT JOIN campus_material_preview v ON v.school_id=d.school_id AND v.id=d.preview_id
 WHERE u.id IS NULL OR u.owner_id<>p.owner_id OR u.content_sha256<>d.file_hash
 OR v.id IS NULL OR v.upload_id<>u.id OR v.material_code<>'invoice' OR v.content_sha256<>d.file_hash
 OR d.active<>IF(d.kind='blue',i.state<>'returned',c.state<>'denied')
 OR (d.kind='blue' AND d.upload_id<>i.upload_id)
UNION ALL SELECT 'bad_proc_debit',COUNT(*) FROM campus_purchase_claim l
 JOIN campus_purchase_invoice i ON i.school_id=l.school_id AND i.id=l.invoice_id
 JOIN campus_claim_revision r ON r.school_id=l.school_id AND r.id=l.revision_id
 WHERE i.amount_cents<>r.amount_cents+COALESCE((SELECT SUM(c.amount_cents) FROM campus_purchase_credit c
 WHERE c.school_id=l.school_id AND c.invoice_id=l.invoice_id AND c.state='approved' AND c.exchange=FALSE AND c.reviewed_at<=r.created_at),0)
UNION ALL SELECT 'bad_proc_stock',COUNT(*) FROM campus_stock_item s
 JOIN campus_purchase_batch b ON b.id=s.batch_id
 WHERE b.school_id<>s.school_id OR b.purchase_id<>s.purchase_id OR b.status<>'accepted'
 OR b.amount_cents<>(SELECT SUM(d.amount_cents) FROM campus_stock_item d WHERE d.batch_id=b.id)
 OR NOT EXISTS(SELECT 1 FROM campus_stock_move m WHERE m.school_id=s.school_id AND m.stock_id=s.id)
UNION ALL SELECT 'bad_proc_move',COUNT(*) FROM
 (SELECT m.*,LAG(m.after_milli) OVER(PARTITION BY m.school_id,m.stock_id ORDER BY m.version_no) AS prior_balance
  FROM campus_stock_move m) t
 JOIN campus_stock_item s ON s.school_id=t.school_id AND s.id=t.stock_id
 LEFT JOIN campus_purchase_event e ON e.school_id=s.school_id AND e.purchase_id=s.purchase_id AND e.version_no=t.version_no
 WHERE e.actor_id IS NULL OR e.actor_id<>t.actor_id OR t.before_milli<>COALESCE(t.prior_balance,0)
 OR (t.prior_balance IS NULL)<>(t.action_code='stockIn')
 OR (t.action_code='stockIn' AND t.after_milli<>s.quantity_milli)
