SELECT 'bad_evidence',COUNT(*) FROM campus_archive a
 LEFT JOIN campus_archive_evidence e USING(school_id,revision_id)
 LEFT JOIN campus_claim_revision c ON c.school_id=a.school_id AND c.id=a.revision_id
 WHERE a.evidence_version NOT IN (0,1)
    OR (a.evidence_version=0 AND e.revision_id IS NOT NULL)
    OR (a.evidence_version=1 AND (e.revision_id IS NULL OR c.id IS NULL OR c.claim_no<>a.claim_no
      OR e.sha256<>UNHEX(SHA2(e.manifest,256))
      OR NOT JSON_VALID(CONVERT(e.manifest USING utf8mb4))
      OR NOT COALESCE(
        JSON_CONTAINS(CONVERT(e.manifest USING utf8mb4),JSON_OBJECT(
          'format',1,'revisionId',a.revision_id,'archiveNo',a.archive_no,
          'claim',JSON_OBJECT('id',a.revision_id,'claimNo',a.claim_no,'archiveNo',a.archive_no,
            'state','archived','amountCents',c.amount_cents)))
        AND JSON_CONTAINS(CONVERT(e.manifest USING utf8mb4),JSON_OBJECT('kind','reviews'),'$.parts')
        AND JSON_TYPE(JSON_EXTRACT(CONVERT(e.manifest USING utf8mb4),'$.parts'))='ARRAY'
        AND JSON_LENGTH(CONVERT(e.manifest USING utf8mb4),'$.parts')=e.part_count,0)
      OR e.part_count<>(SELECT COUNT(*) FROM campus_archive_part p
          WHERE p.school_id=e.school_id AND p.revision_id=e.revision_id)))
UNION ALL SELECT 'bad_evidence_links',COUNT(*) FROM campus_archive_evidence e
 LEFT JOIN campus_archive a USING(school_id,revision_id) WHERE a.revision_id IS NULL
UNION ALL SELECT 'bad_evidence_parts',COUNT(*) FROM campus_archive_part p
 LEFT JOIN campus_archive_evidence e USING(school_id,revision_id)
 WHERE e.revision_id IS NULL OR p.part_no<1 OR p.part_no>e.part_count OR p.sha256<>UNHEX(SHA2(p.payload,256))
UNION ALL SELECT 'bad_evidence_index',COUNT(*) FROM campus_archive_evidence e
 JOIN JSON_TABLE(IF(JSON_VALID(CONVERT(e.manifest USING utf8mb4)),CONVERT(e.manifest USING utf8mb4),'{}'),
      '$.parts[*]' COLUMNS (seq FOR ORDINALITY,part_id INT UNSIGNED PATH '$.no',
        byte_count INT UNSIGNED PATH '$.size',part_hash VARCHAR(66) PATH '$.sha256')) j ON TRUE
 LEFT JOIN campus_archive_part p ON p.school_id=e.school_id AND p.revision_id=e.revision_id AND p.part_no=j.seq
 WHERE p.revision_id IS NULL OR NOT COALESCE(j.part_id=j.seq AND j.byte_count>0 AND j.byte_count=OCTET_LENGTH(p.payload)
   AND CAST(j.part_hash AS BINARY)=CAST(LOWER(HEX(p.sha256)) AS BINARY),0)
