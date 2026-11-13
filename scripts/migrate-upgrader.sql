-- upgrader_history — historia spinów
CREATE TABLE IF NOT EXISTS upgrader_history (
    id SERIAL PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    source_item_id BIGINT NOT NULL,
    source_name VARCHAR(128),
    source_image TEXT,
    source_value NUMERIC(12,2) NOT NULL,
    target_skin_id INTEGER REFERENCES skins(id),
    target_name VARCHAR(128),
    target_image TEXT,
    target_value NUMERIC(12,2) NOT NULL,
    chance NUMERIC(5,2) NOT NULL,
    won BOOLEAN NOT NULL,
    mode VARCHAR(16) NOT NULL DEFAULT 'classic',
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_upgrader_player ON upgrader_history(player_id);
CREATE INDEX IF NOT EXISTS idx_upgrader_created ON upgrader_history(created_at DESC);

CREATE TABLE IF NOT EXISTS upgrader_outbox (
    history_id INTEGER PRIMARY KEY REFERENCES upgrader_history(id) ON DELETE CASCADE,
    steam_id VARCHAR(17) NOT NULL,
    source_item_id BIGINT NOT NULL,
    reward_payload JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    delivered_at TIMESTAMPTZ
);
