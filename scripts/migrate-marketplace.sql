CREATE TABLE IF NOT EXISTS player_sold_items (
    id SERIAL PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    item_id BIGINT NOT NULL,
    price_cp NUMERIC(12,2) NOT NULL,
    sold_at TIMESTAMP DEFAULT NOW(),
    UNIQUE(player_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_player_sold_player ON player_sold_items(player_id);

CREATE TABLE IF NOT EXISTS marketplace_listings (
    id SERIAL PRIMARY KEY,
    seller_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    item_id BIGINT NOT NULL,
    def_index INTEGER NOT NULL,
    paint_kit INTEGER,
    name VARCHAR(128) NOT NULL,
    image_url TEXT,
    rarity VARCHAR(32),
    float_value NUMERIC(10,6),
    pattern_seed INTEGER,
    stat_trak BOOLEAN DEFAULT FALSE,
    price_cp NUMERIC(12,2) NOT NULL,
    status VARCHAR(16) DEFAULT 'active',
    created_at TIMESTAMP DEFAULT NOW(),
    sold_at TIMESTAMP,
    UNIQUE(seller_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_marketplace_status ON marketplace_listings(status);
CREATE INDEX IF NOT EXISTS idx_marketplace_seller ON marketplace_listings(seller_id);
