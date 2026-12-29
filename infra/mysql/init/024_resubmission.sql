-- Only the response to the reviewer is new. Reconstruct changes from immutable original submissions.
CREATE TABLE IF NOT EXISTS campus_resubmission_note (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    note VARCHAR(1000) NOT NULL,
    PRIMARY KEY (school_id,revision_id),
    CHECK (CHAR_LENGTH(TRIM(note)) > 0),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_submission(school_id,revision_id)
) ENGINE=InnoDB;
