-- Existing archives remain version zero. Only the final approval transaction
-- can produce a versioned manifest with the evidence that existed at that time.
SET @archive_version_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
        AND table_name='campus_archive' AND column_name='evidence_version'),
    'DO 0',
    'ALTER TABLE campus_archive ADD COLUMN evidence_version INT UNSIGNED NOT NULL DEFAULT 0'
);
PREPARE archive_version FROM @archive_version_sql;
EXECUTE archive_version;
DEALLOCATE PREPARE archive_version;

-- Preserve exact UTF-8 bytes, including member order and numeric precision.
CREATE TABLE IF NOT EXISTS campus_archive_evidence (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    manifest MEDIUMBLOB NOT NULL,
    sha256 BINARY(32) NOT NULL,
    part_count INT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,revision_id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_archive(school_id,revision_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_archive_part (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    part_no INT UNSIGNED NOT NULL,
    payload MEDIUMBLOB NOT NULL,
    sha256 BINARY(32) NOT NULL,
    PRIMARY KEY (school_id,revision_id,part_no),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_archive_evidence(school_id,revision_id),
    CONSTRAINT ck_archive_part_no CHECK (part_no>0)
) ENGINE=InnoDB;
