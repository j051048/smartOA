-- Payments start at an immutable archive. They never create a second budget charge.
CREATE TABLE IF NOT EXISTS campus_pay_batch (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    batch_no VARCHAR(64) NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    creator_id BIGINT UNSIGNED NOT NULL,
    cashier_id BIGINT UNSIGNED NOT NULL,
    approver_id BIGINT UNSIGNED NOT NULL,
    decision_by BIGINT UNSIGNED NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    total_cents BIGINT UNSIGNED NOT NULL,
    state ENUM('pending','approved','rejected') NOT NULL,
    version_no INT UNSIGNED NOT NULL DEFAULT 1,
    note VARCHAR(200) NOT NULL DEFAULT '',
    opinion VARCHAR(200) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    decided_at DATETIME(3) NULL,
    UNIQUE KEY uq_pay_batch (school_id,id),
    UNIQUE KEY uq_pay_batch_no (school_id,batch_no),
    UNIQUE KEY uq_pay_request (school_id,request_id),
    KEY ix_pay_approval (school_id,state,approver_id),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id),
    FOREIGN KEY (school_id,creator_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,cashier_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,approver_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,decision_by) REFERENCES campus_user(school_id,id),
    CHECK (total_cents>0 AND version_no>0),
    CONSTRAINT ck_pay_separation CHECK (
        creator_id<>cashier_id AND approver_id NOT IN (creator_id,cashier_id)
        AND (decision_by IS NULL OR decision_by NOT IN (creator_id,cashier_id))
    ),
    CHECK ((state='pending')=(decision_by IS NULL) AND (state='pending')=(decided_at IS NULL))
) ENGINE=InnoDB;

-- A non-null reservation survives payment and posting. Failed, rejected and reversed
-- attempts remain in history while MySQL permits a new attempt for the archive.
CREATE TABLE IF NOT EXISTS campus_pay_item (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    batch_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    active_revision BIGINT UNSIGNED NULL,
    amount_cents BIGINT UNSIGNED NOT NULL,
    state ENUM('pending','ready','rejected','failed','paid','posted','reversing','reversed') NOT NULL,
    version_no INT UNSIGNED NOT NULL DEFAULT 1,
    paid_on DATE NULL,
    reverse_reason VARCHAR(200) NULL,
    reverse_by BIGINT UNSIGNED NULL,
    reverse_on DATE NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_pay_item (school_id,id),
    UNIQUE KEY uq_pay_event_item (school_id,batch_id,id),
    UNIQUE KEY uq_pay_active (school_id,active_revision),
    UNIQUE KEY uq_pay_batch_archive (school_id,batch_id,revision_id),
    FOREIGN KEY (school_id,batch_id) REFERENCES campus_pay_batch(school_id,id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_archive(school_id,revision_id),
    FOREIGN KEY (school_id,reverse_by) REFERENCES campus_user(school_id,id),
    CHECK (amount_cents>0 AND version_no>0),
    CONSTRAINT ck_pay_active CHECK (
        (active_revision IS NULL)=(state IN ('rejected','failed','reversed'))
        AND (active_revision IS NULL OR active_revision=revision_id)
    ),
    CHECK ((paid_on IS NOT NULL)=(state IN ('paid','posted','reversing','reversed'))),
    CHECK (reverse_on IS NULL OR (paid_on IS NOT NULL AND reverse_on>=paid_on))
) ENGINE=InnoDB;

-- The school service can only read and append the following four ledgers.
CREATE TABLE IF NOT EXISTS campus_pay_reference (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    item_id BIGINT UNSIGNED NOT NULL,
    kind ENUM('payment','reversal') NOT NULL,
    bank_ref VARCHAR(64) NOT NULL,
    amount_cents BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_pay_ref (school_id,bank_ref),
    UNIQUE KEY uq_pay_ref_kind (school_id,item_id,kind),
    FOREIGN KEY (school_id,item_id) REFERENCES campus_pay_item(school_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CONSTRAINT ck_pay_reference_amount CHECK (amount_cents>0),
    CHECK (CHAR_LENGTH(TRIM(bank_ref))>0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_pay_receipt (
    item_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    file_name VARCHAR(180) NOT NULL,
    content_sha256 BINARY(32) NOT NULL,
    payload MEDIUMBLOB NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_pay_sha (school_id,content_sha256),
    FOREIGN KEY (school_id,item_id) REFERENCES campus_pay_item(school_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (OCTET_LENGTH(payload) BETWEEN 1 AND 5242880)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_pay_voucher (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    item_id BIGINT UNSIGNED NOT NULL,
    voucher_no VARCHAR(64) NOT NULL,
    entry_date DATE NOT NULL,
    direction SMALLINT NOT NULL,
    amount_cents BIGINT UNSIGNED NOT NULL,
    debit_code VARCHAR(80) NOT NULL,
    credit_code VARCHAR(80) NOT NULL,
    summary VARCHAR(200) NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    original_id BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_pay_voucher_no (school_id,voucher_no),
    UNIQUE KEY uq_pay_direction (school_id,item_id,direction),
    UNIQUE KEY uq_pay_origin (school_id,item_id,id),
    FOREIGN KEY (school_id,item_id) REFERENCES campus_pay_item(school_id,id),
    FOREIGN KEY (school_id,item_id,original_id) REFERENCES campus_pay_voucher(school_id,item_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (amount_cents>0 AND debit_code<>credit_code),
    CONSTRAINT ck_pay_direction CHECK (
        (direction=1 AND original_id IS NULL) OR (direction=-1 AND original_id IS NOT NULL)
    )
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_pay_event (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    batch_id BIGINT UNSIGNED NOT NULL,
    item_id BIGINT UNSIGNED NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    action VARCHAR(40) NOT NULL,
    note VARCHAR(200) NOT NULL DEFAULT '',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY (school_id,batch_id) REFERENCES campus_pay_batch(school_id,id),
    FOREIGN KEY (school_id,batch_id,item_id) REFERENCES campus_pay_item(school_id,batch_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;
