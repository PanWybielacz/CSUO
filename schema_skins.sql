-- ============================================================
-- PROJECT CLUTCH — SKINS + CASE LOOT
-- ============================================================

-- Wszystkie skiny
CREATE TABLE IF NOT EXISTS skins (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR(128) NOT NULL UNIQUE,
    description     TEXT,
    rarity          VARCHAR(16),
    paint_kit       INTEGER,
    weapon          VARCHAR(64),
    category        VARCHAR(32), -- 'rifle', 'pistol', 'knife', 'glove', 'smg', 'heavy', 'other'
    image_url       TEXT,
    min_float       NUMERIC(6,4) DEFAULT 0,
    max_float       NUMERIC(6,4) DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_skins_name ON skins(name);
CREATE INDEX IF NOT EXISTS idx_skins_rarity ON skins(rarity);
CREATE INDEX IF NOT EXISTS idx_skins_category ON skins(category);

-- Loot per skrzynka
CREATE TABLE IF NOT EXISTS case_loot (
    id              SERIAL PRIMARY KEY,
    case_def_index  INTEGER NOT NULL,
    skin_id         INTEGER NOT NULL REFERENCES skins(id) ON DELETE CASCADE,
    rarity          VARCHAR(16),
    UNIQUE(case_def_index, skin_id)
);

CREATE INDEX IF NOT EXISTS idx_case_loot_case ON case_loot(case_def_index);