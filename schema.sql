-- ============================================================
-- SUPREMACY — schemat bazy danych
-- ============================================================

-- GRACZE
CREATE TABLE IF NOT EXISTS players (
    id              SERIAL PRIMARY KEY,
    steam_id        BIGINT UNIQUE NOT NULL,
    nickname        VARCHAR(64) NOT NULL,
    avatar_url      TEXT,
    country_code    VARCHAR(2),
    
    -- ranking
    elo             INTEGER NOT NULL DEFAULT 1000,
    wins            INTEGER NOT NULL DEFAULT 0,
    losses          INTEGER NOT NULL DEFAULT 0,
    matches_played  INTEGER NOT NULL DEFAULT 0,
    
    -- statystyki łączne
    total_kills     INTEGER NOT NULL DEFAULT 0,
    total_deaths    INTEGER NOT NULL DEFAULT 0,
    total_assists   INTEGER NOT NULL DEFAULT 0,
    
    -- status
    is_banned       BOOLEAN NOT NULL DEFAULT FALSE,
    is_admin        BOOLEAN NOT NULL DEFAULT FALSE,
    
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    last_seen_at    TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_players_steam_id ON players(steam_id);
CREATE INDEX IF NOT EXISTS idx_players_elo ON players(elo DESC);


-- SERWERY GIER
CREATE TABLE IF NOT EXISTS servers (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR(64) NOT NULL,
    ip              VARCHAR(64) NOT NULL,
    port            INTEGER NOT NULL DEFAULT 27015,
    region          VARCHAR(16) NOT NULL, -- 'eu', 'na', 'asia'
    rcon_password   VARCHAR(64) NOT NULL,
    
    -- status
    status          VARCHAR(16) NOT NULL DEFAULT 'idle', -- 'idle', 'in_use', 'offline'
    current_match_id INTEGER,
    
    last_heartbeat  TIMESTAMP NOT NULL DEFAULT NOW(),
    created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);


-- MECZE
CREATE TABLE IF NOT EXISTS matches (
    id              SERIAL PRIMARY KEY,
    mode            VARCHAR(16) NOT NULL DEFAULT '5v5', -- '5v5', '1v1', '2v2'
    map_name        VARCHAR(32),
    server_id       INTEGER REFERENCES servers(id),
    
    -- status
    status          VARCHAR(16) NOT NULL DEFAULT 'waiting', -- 'waiting', 'live', 'finished', 'cancelled'
    winner_team     VARCHAR(8), -- 'ct', 't', 'draw'
    
    -- timestamps
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    started_at      TIMESTAMP,
    ended_at        TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_matches_status ON matches(status);


-- GRACZE W MECZACH
CREATE TABLE IF NOT EXISTS match_players (
    id              SERIAL PRIMARY KEY,
    match_id        INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    player_id       INTEGER NOT NULL REFERENCES players(id),
    team            VARCHAR(8) NOT NULL, -- 'ct', 't'
    
    -- wynik meczu
    score           INTEGER NOT NULL DEFAULT 0,
    kills           INTEGER NOT NULL DEFAULT 0,
    deaths          INTEGER NOT NULL DEFAULT 0,
    assists         INTEGER NOT NULL DEFAULT 0,
    
    -- ELO przed i po (do historii)
    elo_before      INTEGER,
    elo_after       INTEGER,
    
    UNIQUE(match_id, player_id)
);


-- KOLEJKA GRACZY
CREATE TABLE IF NOT EXISTS queue (
    id              SERIAL PRIMARY KEY,
    player_id       INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    mode            VARCHAR(16) NOT NULL DEFAULT '5v5',
    region          VARCHAR(16) NOT NULL DEFAULT 'eu',
    joined_at       TIMESTAMP NOT NULL DEFAULT NOW(),
    UNIQUE(player_id, mode)
);

CREATE INDEX IF NOT EXISTS idx_queue_mode_region ON queue(mode, region);


-- SEZONY (opcjonalnie)
CREATE TABLE IF NOT EXISTS seasons (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR(64) NOT NULL,
    started_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    ended_at        TIMESTAMP,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE
);


-- BANY
CREATE TABLE IF NOT EXISTS bans (
    id              SERIAL PRIMARY KEY,
    player_id       INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    reason          TEXT NOT NULL,
    banned_by       INTEGER REFERENCES players(id),
    banned_at       TIMESTAMP NOT NULL DEFAULT NOW(),
    expires_at      TIMESTAMP -- NULL = permanent
);


-- LOG KOMEND ADMINA (audyt)
CREATE TABLE IF NOT EXISTS admin_log (
    id              SERIAL PRIMARY KEY,
    admin_id        INTEGER REFERENCES players(id),
    action          VARCHAR(64) NOT NULL,
    target_id       INTEGER,
    details         JSONB,
    created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);