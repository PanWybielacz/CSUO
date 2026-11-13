-- ============================================================
-- PROJECT CLUTCH — PLAYER INVENTORY
-- ============================================================

CREATE TABLE IF NOT EXISTS player_inventory (
    id              SERIAL PRIMARY KEY,
    player_id       INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    def_index       INTEGER NOT NULL,
    name            VARCHAR(128) NOT NULL,
    image_url       TEXT,
    rarity          VARCHAR(16) DEFAULT 'common',
    quality         VARCHAR(32) DEFAULT 'normal',
    float_value     NUMERIC(6, 4) DEFAULT 0.0,
    pattern_seed    INTEGER DEFAULT 0,
    stat_trak       BOOLEAN DEFAULT FALSE,
    stat_trak_value INTEGER DEFAULT 0,
    source          VARCHAR(32),
    acquired_at     TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_player_inventory_player ON player_inventory(player_id);
CREATE INDEX IF NOT EXISTS idx_player_inventory_def ON player_inventory(def_index);