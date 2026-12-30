SELECT 'bad_point_plans',COUNT(*) FROM campus_point_plan p
 LEFT JOIN campus_point_plan prior ON prior.school_id=p.school_id AND prior.month_start=p.month_start
   AND prior.version_no=p.version_no-1
 WHERE p.school_id<>1 OR (p.version_no>1 AND prior.version_no IS NULL)
   OR (p.action_code='plan' AND (p.base_points<>p.amount OR p.extra_points<>COALESCE(prior.extra_points,0)))
   OR (p.action_code='add' AND (prior.version_no IS NULL OR p.base_points<>prior.base_points
       OR p.extra_points<>prior.extra_points+p.amount OR p.input_price<>prior.input_price
       OR p.output_price<>prior.output_price OR p.guide_price<>prior.guide_price
       OR p.invoice_price<>prior.invoice_price OR p.receipt_price<>prior.receipt_price
       OR p.contract_price<>prior.contract_price))
UNION ALL SELECT 'bad_point_versions',COUNT(*) FROM campus_point_event e
 LEFT JOIN campus_point_plan p ON p.school_id=e.school_id AND p.month_start=e.month_start AND p.version_no=e.version_no
 WHERE p.version_no IS NULL
UNION ALL SELECT 'bad_point_agents',COUNT(*) FROM campus_point_event e
 LEFT JOIN campus_agent_run r ON r.school_id=e.school_id AND r.id=e.source_id
 WHERE e.source_type='agent' AND (r.id IS NULL OR r.month_start<>e.month_start OR r.user_id<>e.user_id
   OR r.unit_id<>e.unit_id OR r.agent_code<>e.service_code OR e.model_name<>'' OR e.expected_fields<>0)
UNION ALL SELECT 'bad_point_models',COUNT(*) FROM campus_point_event e
 LEFT JOIN campus_ai_advice a ON a.school_id=e.school_id AND a.id=e.source_id
 LEFT JOIN campus_model_call m ON m.school_id=e.school_id AND m.advice_id=e.source_id AND m.attempt=1
 WHERE e.source_type='model' AND (a.id IS NULL OR m.id IS NULL OR m.status_code='BUDGET'
   OR a.actor_id<>e.user_id OR a.scene<>e.service_code OR m.actor_id<>e.user_id OR m.scene<>e.service_code
   OR m.month_start<>e.month_start OR m.model_name<>e.model_name OR e.expected_fields=0)
