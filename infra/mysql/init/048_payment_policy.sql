-- Append-only, opt-in. Absence of a policy means strict approval.
CREATE TABLE IF NOT EXISTS campus_payment_policy (
    school_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    mode ENUM('strict','simple') NOT NULL,
    cashier_id BIGINT UNSIGNED NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,version_no),
    FOREIGN KEY (school_id) REFERENCES campus_school(id),
    FOREIGN KEY (school_id,cashier_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (version_no>0 AND (mode='strict' OR cashier_id IS NOT NULL))
) ENGINE=InnoDB;

-- At most one automatic decision per archive. Failed or reversed payments require manual review.
CREATE TABLE IF NOT EXISTS campus_pay_dispatch (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    policy_version INT UNSIGNED NOT NULL,
    batch_id BIGINT UNSIGNED NULL,
    reason VARCHAR(160) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,revision_id),
    UNIQUE KEY uq_pay_dispatch_batch (school_id,batch_id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_archive(school_id,revision_id),
    FOREIGN KEY (school_id,policy_version) REFERENCES campus_payment_policy(school_id,version_no),
    FOREIGN KEY (school_id,batch_id) REFERENCES campus_pay_batch(school_id,id),
    CHECK ((batch_id IS NULL)=(CHAR_LENGTH(reason)>0))
) ENGINE=InnoDB;
