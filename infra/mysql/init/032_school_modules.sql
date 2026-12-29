-- Each school keeps a complete history. No row means original pilot defaults or new school core.
CREATE TABLE IF NOT EXISTS campus_school_modules (
    school_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    food BOOLEAN NOT NULL,
    meals BOOLEAN NOT NULL,
    purchases BOOLEAN NOT NULL,
    budgets BOOLEAN NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,version_no),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (food OR NOT meals),
    CHECK (budgets OR NOT purchases)
) ENGINE=InnoDB;
