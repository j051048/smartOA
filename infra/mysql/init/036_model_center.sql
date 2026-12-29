-- Append-only policy snapshots reference server-side slots. No endpoints, prompts or credentials.
CREATE TABLE IF NOT EXISTS campus_model_policy (
    school_id BIGINT UNSIGNED NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    policy_json JSON NOT NULL,
    reason VARCHAR(160) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,version_no),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

-- Rates in fen per million tokens. Cost units are one millionth of a fen.
CREATE TABLE IF NOT EXISTS campus_model_call (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    advice_id BIGINT UNSIGNED NULL,
    attempt TINYINT UNSIGNED NOT NULL,
    scene ENUM('guide','contract','voucher','supplement','probe') NOT NULL,
    provider_slot VARCHAR(16) NOT NULL,
    provider_name VARCHAR(40) NOT NULL,
    model_name VARCHAR(128) NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    month_start DATE NOT NULL,
    input_price INT UNSIGNED NOT NULL,
    output_price INT UNSIGNED NOT NULL,
    reserved_units BIGINT UNSIGNED NOT NULL DEFAULT 0,
    cost_units BIGINT UNSIGNED NOT NULL DEFAULT 0,
    input_tokens INT UNSIGNED NOT NULL DEFAULT 0,
    output_tokens INT UNSIGNED NOT NULL DEFAULT 0,
    status_code VARCHAR(20) NOT NULL,
    latency_ms INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    finished_at DATETIME(3) NULL,
    UNIQUE KEY uq_model_attempt (school_id,advice_id,attempt),
    KEY ix_model_month (school_id,month_start,id),
    KEY ix_model_lease (school_id,status_code,created_at),
    KEY ix_model_actor (school_id,actor_id,scene,created_at),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (advice_id) REFERENCES campus_ai_advice(id),
    CHECK ((status_code='RUNNING') = (finished_at IS NULL)),
    CHECK (status_code='RUNNING' OR reserved_units=0),
    CHECK ((scene='probe') = (advice_id IS NULL))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_ai_feedback (
    school_id BIGINT UNSIGNED NOT NULL,
    advice_id BIGINT UNSIGNED NOT NULL,
    rating VARCHAR(16) NOT NULL,
    feedback_reason VARCHAR(16) NULL,
    feedback_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,advice_id),
    FOREIGN KEY (advice_id) REFERENCES campus_ai_advice(id),
    CHECK (rating IN ('accurate','partial','wrong')),
    CHECK (feedback_reason IS NULL OR feedback_reason IN ('amount','material','logic','other'))
) ENGINE=InnoDB;

-- 035 knows verified usage but has no per-attempt origin, prices or latency.
INSERT INTO campus_model_call
    (school_id,actor_id,advice_id,attempt,scene,provider_slot,provider_name,model_name,version_no,month_start,
     input_price,output_price,input_tokens,output_tokens,status_code,created_at,finished_at)
SELECT a.school_id,a.actor_id,a.id,a.attempt,a.scene,'default','历史用量（未定价）','legacy',0,
       DATE_FORMAT(TIMESTAMPADD(HOUR,8,a.created_at),'%Y-%m-01'),0,0,a.input_tokens,a.output_tokens,'OK',a.created_at,a.updated_at
FROM campus_ai_advice a
WHERE a.state='ready' AND NOT EXISTS (SELECT 1 FROM campus_model_call m WHERE m.school_id=a.school_id AND m.advice_id=a.id);
