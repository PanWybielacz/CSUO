-- ═══════════════════════════════════════════════════════════
-- OPERATIONS
-- ═══════════════════════════════════════════════════════════

-- operations — lista operacji
CREATE TABLE IF NOT EXISTS operations (
    id SERIAL PRIMARY KEY,
    name VARCHAR(64) NOT NULL,
    description TEXT,
    image_url TEXT,
    pass_price_cp INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    started_at TIMESTAMP DEFAULT NOW(),
    ends_at TIMESTAMP,
    display_order INTEGER DEFAULT 0
);

-- missions — misje per operacja
CREATE TABLE IF NOT EXISTS missions (
    id SERIAL PRIMARY KEY,
    operation_id INTEGER NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    description TEXT,
    mission_type VARCHAR(32) NOT NULL, -- 'matches_won', 'matches_played', 'elo_reach', 'win_streak', 'maps_played', 'kills', 'headshots', 'awp_kills', 'pistol_kills', 'assists'
    target_count INTEGER NOT NULL DEFAULT 1,
    reward_coins INTEGER NOT NULL DEFAULT 50,
    display_order INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_missions_operation ON missions(operation_id);

-- player_operations — stan gracza w operacji
CREATE TABLE IF NOT EXISTS player_operations (
    id SERIAL PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    operation_id INTEGER NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
    has_pass BOOLEAN NOT NULL DEFAULT FALSE,
    coins INTEGER NOT NULL DEFAULT 0,
    joined_at TIMESTAMP DEFAULT NOW(),
    UNIQUE(player_id, operation_id)
);

CREATE INDEX IF NOT EXISTS idx_player_ops_player ON player_operations(player_id);

-- player_missions — progress misji
CREATE TABLE IF NOT EXISTS player_missions (
    id SERIAL PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    mission_id INTEGER NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    progress INTEGER NOT NULL DEFAULT 0,
    completed BOOLEAN NOT NULL DEFAULT FALSE,
    completed_at TIMESTAMP,
    UNIQUE(player_id, mission_id)
);

CREATE INDEX IF NOT EXISTS idx_player_missions_player ON player_missions(player_id);

-- operation_boxes — skrzynki operacji
CREATE TABLE IF NOT EXISTS operation_boxes (
    id SERIAL PRIMARY KEY,
    operation_id INTEGER NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
    def_index INTEGER NOT NULL UNIQUE,
    name VARCHAR(128) NOT NULL,
    description TEXT,
    price_coins INTEGER NOT NULL,
    image_url TEXT,
    display_order INTEGER DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX IF NOT EXISTS idx_op_boxes_operation ON operation_boxes(operation_id);

-- operation_box_loot — loot table skrzynek (link do skins)
CREATE TABLE IF NOT EXISTS operation_box_loot (
    id SERIAL PRIMARY KEY,
    box_id INTEGER NOT NULL REFERENCES operation_boxes(id) ON DELETE CASCADE,
    skin_id INTEGER NOT NULL REFERENCES skins(id) ON DELETE CASCADE,
    UNIQUE(box_id, skin_id)
);

CREATE INDEX IF NOT EXISTS idx_op_loot_box ON operation_box_loot(box_id);

-- ═══════════════════════════════════════════════════════════
-- SEED: Operation Clutch
-- ═══════════════════════════════════════════════════════════

INSERT INTO operations (name, description, pass_price_cp, is_active, display_order)
VALUES (
    'Operation Clutch',
    'Permanentna operacja Project Clutch. Wykonuj misje, zdobywaj Clutch Coins i otwieraj ekskluzywne skrzynki.',
    500,
    TRUE,
    1
) ON CONFLICT DO NOTHING;

-- Misje (10) - zakladamy ze Operation Clutch ma id=1
INSERT INTO missions (operation_id, name, description, mission_type, target_count, reward_coins, display_order) VALUES
    (1, 'Pierwsze kroki', 'Wygraj 3 mecze',                  'matches_won',    3,   50, 1),
    (1, 'Weteran',       'Zagraj 10 meczów',                 'matches_played', 10,  80, 2),
    (1, 'Snajper ELO',   'Osiągnij 1100 ELO',                'elo_reach',      1100, 100, 3),
    (1, 'Passa',         'Wygraj 3 mecze z rzędu',           'win_streak',     3,   120, 4),
    (1, 'Tour de Map',   'Zagraj na 5 różnych mapach',       'maps_played',    5,   150, 5),
    (1, 'Fragman',       'Zabij 50 graczy',                  'kills',          50,  60, 6),
    (1, 'Celownik',      'Zdobądź 20 headshotów',            'headshots',      20,  80, 7),
    (1, 'AWP Master',    'Zabij 15 graczy z AWP',            'awp_kills',      15,  120, 8),
    (1, 'Pistolero',     'Zabij 10 graczy z pistoletów',     'pistol_kills',   10,  90, 9),
    (1, 'Support',       'Zdobądź 30 asyst',                 'assists',        30,  70, 10)
ON CONFLICT DO NOTHING;

-- Skrzynki (5)
INSERT INTO operation_boxes (operation_id, def_index, name, description, price_coins, display_order) VALUES
    (1, 5001, 'Clutch Bronze Case',   'Zawiera Mil-Spec skiny broni.',     50,   1),
    (1, 5002, 'Clutch Silver Case',   'Zawiera Restricted skiny broni.',   100,  2),
    (1, 5003, 'Clutch Gold Case',     'Zawiera Classified skiny broni.',   250,  3),
    (1, 5004, 'Clutch Platinum Case', 'Zawiera Covert skiny broni.',       500,  4),
    (1, 5005, 'Clutch Diamond Case',  'Najrzadsze skiny broni.',           1000, 5)
ON CONFLICT (def_index) DO NOTHING;