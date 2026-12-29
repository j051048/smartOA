-- The user's verified app identity is stored only in the revocable binding.
CREATE TABLE IF NOT EXISTS campus_wx_binding (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    app_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    open_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_wx_account (school_id,user_id),
    UNIQUE KEY uq_wx_identity (app_id,open_id),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_wx_subscription (
    binding_id BIGINT UNSIGNED NOT NULL,
    kind ENUM('todo','progress') NOT NULL,
    template_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    decision ENUM('accept','reject','ban','filter','off') NOT NULL,
    remaining INT UNSIGNED NOT NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (binding_id,kind),
    FOREIGN KEY (binding_id) REFERENCES campus_wx_binding(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_wx_consent (
    binding_id BIGINT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (binding_id,request_id),
    FOREIGN KEY (binding_id) REFERENCES campus_wx_binding(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- A queued message targets a specific binding generation. Never redirect on rebind.
CREATE TABLE IF NOT EXISTS campus_wx_message (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    recipient_id BIGINT UNSIGNED NOT NULL,
    module ENUM('claim','leave','repair','booking','meeting','announcement') NOT NULL,
    object_id BIGINT UNSIGNED NOT NULL,
    event_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    kind ENUM('todo','progress') NOT NULL,
    title VARCHAR(64) NOT NULL,
    summary VARCHAR(120) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    read_at DATETIME(3) NULL,
    binding_id BIGINT UNSIGNED NULL,
    template_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
    delivery ENUM('inbox','queued','sending','retry','sent','failed','skipped','unknown') NOT NULL,
    attempts INT UNSIGNED NOT NULL DEFAULT 0,
    next_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    attempted_at DATETIME(3) NULL,
    sent_at DATETIME(3) NULL,
    last_error VARCHAR(40) NULL,
    UNIQUE KEY uq_wx_event (school_id,recipient_id,module,object_id,event_key),
    KEY ix_wx_inbox (school_id,recipient_id,id),
    KEY ix_wx_due (delivery,next_at,id),
    KEY ix_wx_cancel (binding_id,kind,delivery),
    FOREIGN KEY (school_id,recipient_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;
