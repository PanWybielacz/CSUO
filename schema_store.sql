-- ============================================================
-- PROJECT CLUTCH — STORE + CP
-- ============================================================

-- CP w tabeli graczy
ALTER TABLE players ADD COLUMN IF NOT EXISTS cp NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN IF NOT EXISTS total_cp_earned NUMERIC(14,2) NOT NULL DEFAULT 0;

-- Log transakcji CP
CREATE TABLE IF NOT EXISTS cp_transactions (
    id              SERIAL PRIMARY KEY,
    player_id       INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    amount          NUMERIC(14,2) NOT NULL,
    reason          VARCHAR(128) NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cp_transactions_player ON cp_transactions(player_id);

-- Store items
CREATE TABLE IF NOT EXISTS store_items (
    id              SERIAL PRIMARY KEY,
    def_index       INTEGER NOT NULL UNIQUE,
    name            VARCHAR(64) NOT NULL,
    description     TEXT,
    price_cp        NUMERIC(12,2) NOT NULL,
    rarity          VARCHAR(16) DEFAULT 'common',
    emoji           VARCHAR(8) DEFAULT '📦',
    color_1         VARCHAR(16) DEFAULT '#4A9EFF',
    color_2         VARCHAR(16) DEFAULT '#7C5CFF',
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    display_order   INTEGER DEFAULT 0
);

-- Domyslne skrzynki
INSERT INTO store_items (def_index, name, description, price_cp, rarity, emoji, color_1, color_2, display_order)
SELECT 4001, 'CS:GO Weapon Case', 'The classic. Contains 20+ community weapon skins.', 100, 'common', '📦', '#4A9EFF', '#7C5CFF', 1
WHERE NOT EXISTS (SELECT 1 FROM store_items WHERE def_index = 4001);

INSERT INTO store_items (def_index, name, description, price_cp, rarity, emoji, color_1, color_2, display_order)
SELECT 4002, 'eSports 2013 Case', 'Vintage case from the first CS:GO eSports season.', 150, 'uncommon', '🎁', '#00D9C0', '#4A9EFF', 2
WHERE NOT EXISTS (SELECT 1 FROM store_items WHERE def_index = 4002);

INSERT INTO store_items (def_index, name, description, price_cp, rarity, emoji, color_1, color_2, display_order)
SELECT 4017, 'Huntsman Weapon Case', 'Community case featuring the Huntsman Knife.', 250, 'rare', '💎', '#7C5CFF', '#FF6B9D', 3
WHERE NOT EXISTS (SELECT 1 FROM store_items WHERE def_index = 4017);

INSERT INTO store_items (def_index, name, description, price_cp, rarity, emoji, color_1, color_2, display_order)
SELECT 4011, 'Chroma Case', 'Features Chroma finishes and rare knives.', 300, 'rare', '🌈', '#FF6B9D', '#7C5CFF', 4
WHERE NOT EXISTS (SELECT 1 FROM store_items WHERE def_index = 4011);

INSERT INTO store_items (def_index, name, description, price_cp, rarity, emoji, color_1, color_2, display_order)
SELECT 4030, 'Shattered Web Case', 'Operation Shattered Web case.', 400, 'mythical', '🕸️', '#00D9C0', '#FF6B9D', 5
WHERE NOT EXISTS (SELECT 1 FROM store_items WHERE def_index = 4030);
