-- A short-lived OAuth exchange, never a login session. Reissuing the link invalidates the previous one.
CREATE TABLE IF NOT EXISTS campus_official_oauth (
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    provider_version BIGINT UNSIGNED NOT NULL,
    app_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state_hash BINARY(32) NOT NULL,
    session_hash BINARY(32) NOT NULL,
    claimed BOOLEAN NOT NULL DEFAULT FALSE,
    open_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin,
    challenge_hash VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin,
    attempts INT UNSIGNED NOT NULL DEFAULT 0,
    expires_at DATETIME(3) NOT NULL,
    PRIMARY KEY (school_id,user_id),
    UNIQUE KEY uq_official_state (state_hash),
    KEY ix_official_expiry (expires_at),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_official_binding (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    provider_version BIGINT UNSIGNED NOT NULL,
    app_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    open_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_official_account (school_id,user_id),
    UNIQUE KEY uq_official_identity (app_id,open_id),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

-- Preserve the binding generation after unbinding. Neither OpenID nor the OAuth code enters the outbox.
CREATE TABLE IF NOT EXISTS campus_official_delivery (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    recipient_id BIGINT UNSIGNED NOT NULL,
    repair_id BIGINT UNSIGNED NOT NULL,
    assignment INT UNSIGNED NOT NULL,
    repair_version INT UNSIGNED NOT NULL,
    event_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    binding_id BIGINT UNSIGNED,
    template_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin,
    delivery ENUM('inbox','queued','sending','retry','sent','failed','denied','skipped','unknown') NOT NULL,
    attempts INT UNSIGNED NOT NULL DEFAULT 0,
    next_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    attempted_at DATETIME(3),
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    last_error VARCHAR(40),
    UNIQUE KEY uq_official_event (school_id,repair_id,assignment,event_key),
    KEY ix_official_due (delivery,next_at,id),
    KEY ix_official_binding (binding_id,delivery),
    KEY ix_official_current (school_id,repair_id,assignment,id),
    FOREIGN KEY (school_id,recipient_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,repair_id) REFERENCES campus_repair(school_id,id)
) ENGINE=InnoDB;
