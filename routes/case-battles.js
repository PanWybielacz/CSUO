const crypto = require('crypto');
const { isKnifeItem } = require('../legacy-catalog');
const { choosePriceWeighted } = require('../battle-loot-weights');

const FALLBACK_VALUES = new Map([
    ['consumer', 0.03], ['industrial', 0.08], ['mil-spec', 0.25],
    ['restricted', 1.00], ['classified', 5.00], ['covert', 50.00],
    ['extraordinary', 100.00],
]);

const GC_RARITY = new Map([
    ['consumer', 1], ['industrial', 2], ['mil-spec', 3],
    ['restricted', 4], ['classified', 5], ['covert', 6],
    ['extraordinary', 7],
]);

const WEAR_NAMES = [
    ['Factory New', 0.07],
    ['Minimal Wear', 0.15],
    ['Field-Tested', 0.38],
    ['Well-Worn', 0.45],
];

const CUSTOM_BATTLE_CASES = [
    { def_index: -1001, custom_key: 'knife-rush', name: 'Frostbite · 5% Knife', description: 'An ice-cold case with a 5% chance for a CS:GO Legacy knife.', image_url: '/img/cases/custom-frostbite-case.png', price_cp: 12.00, special_type: 'knife', chance_bp: 500 },
    { def_index: -1002, custom_key: 'lore-jackpot', name: 'Lore Jackpot · 1% Lore', description: '1% chance for a CS:GO Legacy Lore knife.', image_url: '/img/cases/custom-lore-jackpot.svg', price_cp: 25.00, special_type: 'lore', chance_bp: 100 },
    { def_index: -1003, custom_key: 'covert-surge', name: 'Covert Surge · 20% Covert', description: '20% chance for a Covert weapon skin.', image_url: '/img/cases/custom-covert-surge.svg', price_cp: 8.00, special_type: 'covert', chance_bp: 2000 },
    { def_index: -1004, custom_key: 'dragon-cache', name: 'Dragon Cache · 0.1% Dragon Lore BS', description: 'A hand-picked set of affordable CS:GO Legacy AWP skins, plus a 0.1% chance for AWP | Dragon Lore in Battle-Scarred condition.', image_url: '/img/cases/case-icon-dragon-cache.png', price_cp: 25.00, pool_weapon: 'AWP', pool_weapon_def_index: 9, special_type: 'dragon-lore-bs', chance_bp: 10 },
    { def_index: -1005, custom_key: 'wild-bloom', name: 'Wild Bloom · AK-47 Only', description: 'Every drop is a CS:GO Legacy AK-47 skin.', image_url: '/img/cases/case-icon-wild-bloom.png', price_cp: 8.00, pool_weapon: 'AK-47', pool_weapon_def_index: 7 },
    { def_index: -1006, custom_key: 'cold-front', name: 'Cold Front · AWP Only', description: 'Every drop is a CS:GO Legacy AWP skin.', image_url: '/img/cases/case-icon-cold-front.png', price_cp: 8.00, pool_weapon: 'AWP', pool_weapon_def_index: 9 },
    { def_index: -1007, custom_key: 'crimson-alloy', name: 'Crimson Alloy · M4A1-S Only', description: 'Every drop is a CS:GO Legacy M4A1-S skin.', image_url: '/img/cases/case-icon-crimson-alloy.png', price_cp: 8.00, pool_weapon: 'M4A1-S', pool_weapon_def_index: 60 },
];
const CUSTOM_CASE_BY_ID = new Map(CUSTOM_BATTLE_CASES.map(item => [item.def_index, item]));
const BATTLE_BOT_PROFILES = {
    'csuo': { key: 'csuo', nickname: 'CSUO Bot', avatar_url: '/img/logo.png' },
    'pan-wybielacz': { key: 'pan-wybielacz', nickname: 'Pan Wybielacz', avatar_url: '/img/avatars/pan-wybielacz.jpeg' },
    'xyrenql': { key: 'xyrenql', nickname: 'Xyrenql', avatar_url: '/img/avatars/xyrenql.jpg' },
};

function battleBotProfile(key, index = 0) {
    return { ...(BATTLE_BOT_PROFILES[key] || BATTLE_BOT_PROFILES.csuo), is_bot: true, seat_index: index };
}

module.exports = function registerCaseBattles(app, deps) {
    const {
        pool, socialViewer, ensureCsgoStoreCatalog, marketPrices,
        sellableLegacySkinSql, legacyPaintSql, legacyCaseIds, appendMarketplaceReward,
    } = deps;
    let schemaReady = null;
    const deliveryJobs = new Map();
    let settlementRunning = false;

    async function ensureSchema() {
        if (!schemaReady) {
            schemaReady = (async () => {
                await pool.query(`CREATE TABLE IF NOT EXISTS case_battles (
                    id BIGSERIAL PRIMARY KEY,
                    status VARCHAR(16) NOT NULL DEFAULT 'waiting'
                        CHECK (status IN ('waiting', 'rolling', 'finished', 'cancelled')),
                    mode VARCHAR(16) NOT NULL DEFAULT 'classic'
                        CHECK (mode IN ('classic', 'underdog')),
                    max_players SMALLINT NOT NULL CHECK (max_players BETWEEN 2 AND 8),
                    creator_player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                    winner_player_id INTEGER REFERENCES players(id) ON DELETE SET NULL,
                    case_set JSONB NOT NULL,
                    entry_cost NUMERIC(12,2) NOT NULL,
                    bot_count SMALLINT NOT NULL DEFAULT 0,
                    bot_profiles_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    bot_results_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    winner_label VARCHAR(128),
                    countdown_ends_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    started_at TIMESTAMPTZ,
                    roll_ends_at TIMESTAMPTZ,
                    finished_at TIMESTAMPTZ,
                    rewards_delivered_at TIMESTAMPTZ
                )`);
                await pool.query(`CREATE TABLE IF NOT EXISTS case_battle_players (
                    battle_id BIGINT NOT NULL REFERENCES case_battles(id) ON DELETE CASCADE,
                    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                    seat_index SMALLINT NOT NULL,
                    nickname VARCHAR(128) NOT NULL,
                    avatar_url TEXT,
                    entry_paid NUMERIC(12,2) NOT NULL,
                    total_value NUMERIC(12,2),
                    drops_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    PRIMARY KEY (battle_id, player_id),
                    UNIQUE (battle_id, seat_index)
                )`);
                await pool.query('CREATE INDEX IF NOT EXISTS idx_case_battles_status_created ON case_battles(status, created_at DESC)');
                await pool.query(`ALTER TABLE case_battles
                    ADD COLUMN IF NOT EXISTS bot_count SMALLINT NOT NULL DEFAULT 0,
                    ADD COLUMN IF NOT EXISTS bot_profiles_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    ADD COLUMN IF NOT EXISTS bot_results_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    ADD COLUMN IF NOT EXISTS winner_label VARCHAR(128),
                    ADD COLUMN IF NOT EXISTS countdown_ends_at TIMESTAMPTZ,
                    ADD COLUMN IF NOT EXISTS rewards_delivered_at TIMESTAMPTZ`);
                await pool.query('CREATE INDEX IF NOT EXISTS idx_case_battle_players_player ON case_battle_players(player_id, joined_at DESC)');
            })().catch(error => {
                schemaReady = null;
                throw error;
            });
        }
        await schemaReady;
    }

    function fail(message, status = 400) {
        const error = new Error(message);
        error.status = status;
        throw error;
    }

    async function viewerFor(req) {
        try { return await socialViewer(req, true); }
        catch (error) { throw error; }
    }

    async function ensureReady() {
        await ensureSchema();
        await ensureCsgoStoreCatalog();
    }

    async function armCountdownIfReady(client, battleId) {
        const result = await client.query(`SELECT b.max_players, b.bot_count, b.countdown_ends_at,
                (SELECT COUNT(*)::int FROM case_battle_players bp WHERE bp.battle_id = b.id) AS human_count
            FROM case_battles b WHERE b.id = $1 FOR UPDATE`, [battleId]);
        const battle = result.rows[0];
        if (!battle || battle.countdown_ends_at) return battle?.countdown_ends_at || null;
        const humans = Number(battle.human_count) || 0;
        const bots = Number(battle.bot_count) || 0;
        const hasBotOpponent = humans >= 1 && bots >= 1;
        // Battles only begin after a bot is added; filling the lobby with humans
        // alone must never expose a manual or immediate start path.
        if (!hasBotOpponent) return null;
        const armed = await client.query(`UPDATE case_battles
            SET countdown_ends_at = NOW() + INTERVAL '3 seconds'
            WHERE id = $1 AND countdown_ends_at IS NULL
            RETURNING countdown_ends_at`, [battleId]);
        return armed.rows[0]?.countdown_ends_at || null;
    }

    function normalizeMode(value) {
        const mode = String(value || 'classic').toLowerCase();
        if (!['classic', 'underdog'].includes(mode)) fail('Choose Classic or Underdog mode.');
        return mode;
    }

    function wearFor(floatValue) {
        for (const [name, max] of WEAR_NAMES) if (floatValue < max) return name;
        return 'Battle-Scarred';
    }

    function rarityKey(value) {
        return String(value || '').trim().toLowerCase().replace(/\s+/g, '-');
    }

    function chooseLoot(rows) {
        if (!rows.length) fail('This case has no supported CS:GO Legacy drops.', 409);
        return choosePriceWeighted(rows);
    }

    async function attachSelectionPrices(rows, client = pool) {
        if (!rows.length) return rows;
        const prices = await client.query(`SELECT
                regexp_replace(market_hash_name, ' \\((Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\\)$', '') AS name,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY market_price_usd::float8) AS price
            FROM market_price_cache WHERE item_type = 'skin' AND market_price_usd > 0
                AND market_hash_name NOT LIKE 'StatTrak%' AND market_hash_name NOT LIKE 'Souvenir%'
            GROUP BY 1`);
        const byName = new Map(prices.rows.map(row => [row.name, Number(row.price)]));
        return rows.map(row => ({ ...row, selection_price: byName.get(row.name) || null }))
            .filter(row => row.selection_price > 0);
    }

    function customCasePools(definition, rows) {
        if (definition.pool_weapon) {
            const weaponRows = rows.filter(row => Number(row.def_index) === Number(definition.pool_weapon_def_index)
                || String(row.name || '').startsWith(`${definition.pool_weapon} |`));
            if (definition.special_type === 'dragon-lore-bs') {
                const specialRows = weaponRows.filter(row => /\bDragon Lore\b/i.test(row.name || '')
                    && Number(row.max_float) >= 0.45);
                const specialIds = new Set(specialRows.map(row => Number(row.skin_id)));
                const baseRows = weaponRows.filter(row => {
                    if (specialIds.has(Number(row.skin_id))) return false;
                    return Number(row.selection_price) > 0 && Number(row.selection_price) <= 25;
                });
                return { baseRows, specialRows };
            }
            return { baseRows: weaponRows, specialRows: weaponRows };
        }
        const specialRows = rows.filter(row => {
            const rarity = rarityKey(row.loot_rarity || row.rarity);
            const category = String(row.category || '').toLowerCase();
            const isGlove = category === 'glove' || category === 'gloves';
            if (definition.special_type === 'knife') return category === 'knife';
            if (definition.special_type === 'lore') return category === 'knife' && /\blore\b/i.test(row.name || '');
            if (definition.special_type === 'covert') return category !== 'knife' && !isGlove && rarity === 'covert';
            return false;
        });
        const baseRows = rows.filter(row => {
            const category = String(row.category || '').toLowerCase();
            const rarity = rarityKey(row.loot_rarity || row.rarity);
            if (category === 'knife' || category === 'glove' || category === 'gloves' || rarity === 'extraordinary') return false;
            if (definition.special_type === 'covert' && rarity === 'covert') return false;
            return true;
        });
        return { baseRows, specialRows };
    }

    async function loadLegacyBattleSkins(client = pool) {
        const result = await client.query(`SELECT s.id AS skin_id, s.name, s.rarity AS loot_rarity, s.rarity,
                s.weapon_id AS def_index, s.paint_kit, s.image_url,
                s.min_float::float8 AS min_float, s.max_float::float8 AS max_float, s.category
            FROM skins s
            WHERE s.is_legacy_csgo = TRUE AND ${deps.legacyWeaponSql('s')}
            ORDER BY s.name`);
        return attachSelectionPrices(result.rows, client);
    }

    async function getCustomBattleCases(ids = CUSTOM_BATTLE_CASES.map(item => item.def_index), client = pool) {
        const requested = new Set(ids.map(Number));
        if (!CUSTOM_BATTLE_CASES.some(item => requested.has(item.def_index))) return [];
        const rows = await loadLegacyBattleSkins(client);
        return CUSTOM_BATTLE_CASES.filter(item => requested.has(item.def_index)).flatMap(item => {
            const { baseRows, specialRows } = customCasePools(item, rows);
            if (!baseRows.length || !specialRows.length) return [];
            return [{
                def_index: item.def_index, custom_key: item.custom_key, is_custom: true,
                odds_label: item.name.split('·').at(-1).trim(),
                name: item.name, description: `${item.description} Lower-priced skins have higher individual drop chances.`, image_url: item.image_url,
                price_cp: item.price_cp, loot_count: item.pool_weapon && !item.special_type ? baseRows.length : baseRows.length + specialRows.length,
            }];
        });
    }

    function chooseCustomLoot(definition, pools) {
        if (!pools?.baseRows?.length || !pools?.specialRows?.length) fail(`${definition.name} is missing supported CS:GO Legacy drops.`, 409);
        if (definition.pool_weapon && !definition.special_type) return chooseLoot(pools.baseRows);
        const specialHit = crypto.randomInt(10000) < definition.chance_bp;
        const row = specialHit
            ? chooseLoot(pools.specialRows)
            : chooseLoot(pools.baseRows);
        return {
            ...row,
            loot_rarity: row.loot_rarity || row.rarity,
            ...(specialHit && definition.special_type === 'dragon-lore-bs' ? { forced_wear: 'Battle-Scarred' } : {}),
        };
    }

    async function deliveryForBattle(battleId) {
        if (deliveryJobs.has(battleId)) return deliveryJobs.get(battleId);
        const job = (async () => {
            const battleResult = await pool.query(`SELECT status, winner_player_id, bot_results_json, rewards_delivered_at
                FROM case_battles WHERE id = $1`, [battleId]);
            const battle = battleResult.rows[0];
            if (!battle || battle.status !== 'finished' || battle.rewards_delivered_at) return;
            if (!battle.winner_player_id) {
                // A winning bot has no player account; its pooled drops stay in its recorded battle result.
                await pool.query('UPDATE case_battles SET rewards_delivered_at = NOW() WHERE id = $1 AND rewards_delivered_at IS NULL', [battleId]);
                return;
            }

            const winner = await pool.query(`SELECT p.steam_id::text AS steam_id, bp.drops_json
                FROM case_battle_players bp JOIN players p ON p.id = bp.player_id
                WHERE bp.battle_id = $1 AND bp.player_id = $2`, [battleId, battle.winner_player_id]);
            if (!winner.rows.length) return;

            const drops = await pool.query(`SELECT drops_json FROM case_battle_players
                WHERE battle_id = $1 ORDER BY seat_index`, [battleId]);
            const allItems = [
                ...drops.rows.flatMap(row => Array.isArray(row.drops_json) ? row.drops_json : []),
                ...(Array.isArray(battle.bot_results_json) ? battle.bot_results_json.flatMap(bot => Array.isArray(bot.drops) ? bot.drops : []) : []),
            ];
            if (!allItems.length) throw new Error(`Case Battle ${battleId} has no drops to deliver`);
            let rewardIndex = 0;
            for (const item of allItems) {
                appendMarketplaceReward(winner.rows[0].steam_id, {
                    id: `case-battle-${battleId}-${item.drop_id || rewardIndex}`,
                    def_index: item.def_index,
                    paint_kit: item.paint_kit,
                    rarity: item.gc_rarity,
                    quality: item.stat_trak ? 9 : 0,
                    float_value: item.float_value,
                    pattern_seed: item.pattern_seed,
                    stat_trak: item.stat_trak,
                    kill_eater: 0,
                    kill_eater_type: 0,
                    name: item.name,
                    image_url: item.image_url,
                    display_rarity: item.rarity,
                });
                rewardIndex++;
            }
            await pool.query('UPDATE case_battles SET rewards_delivered_at = NOW() WHERE id = $1 AND rewards_delivered_at IS NULL', [battleId]);
            console.log(`[CASE BATTLE] Delivered ${allItems.length} drops from battle ${battleId} to Steam ${winner.rows[0].steam_id}`);
        })().finally(() => deliveryJobs.delete(battleId));
        deliveryJobs.set(battleId, job);
        return job;
    }

    async function finishIfReady(battleId) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await client.query('SELECT status, roll_ends_at FROM case_battles WHERE id = $1 FOR UPDATE', [battleId]);
            const battle = result.rows[0];
            if (battle?.status === 'rolling' && battle.roll_ends_at && new Date(battle.roll_ends_at).getTime() <= Date.now()) {
                await client.query(`UPDATE case_battles SET status = 'finished', finished_at = NOW()
                    WHERE id = $1 AND status = 'rolling'`, [battleId]);
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
        }
        await deliveryForBattle(battleId);
    }

    async function settleDueBattles() {
        if (settlementRunning) return;
        settlementRunning = true;
        try {
            await ensureReady();
            const due = await pool.query(`SELECT id FROM case_battles
                WHERE (status = 'rolling' AND roll_ends_at <= NOW())
                   OR (status = 'finished' AND rewards_delivered_at IS NULL)
                ORDER BY id LIMIT 100`);
            for (const row of due.rows) {
                try {
                    await finishIfReady(row.id);
                } catch (error) {
                    console.warn(`[CASE BATTLE] Settlement retry failed for battle ${row.id}:`, error.message);
                }
            }
        } catch (error) {
            console.warn('[CASE BATTLE] Background settlement unavailable:', error.message);
        } finally {
            settlementRunning = false;
        }
    }

    async function getCasesByIds(ids, client = pool) {
        const regularIds = ids.map(Number).filter(id => id > 0);
        const cases = regularIds.length ? await client.query(`SELECT si.def_index, si.name, si.description, si.image_url,
                    si.price_cp::float8 AS price_cp, COUNT(cl.id)::int AS loot_count
            FROM store_items si
            JOIN case_loot cl ON cl.case_def_index = si.def_index
            JOIN skins s ON s.id = cl.skin_id AND s.is_legacy_csgo = TRUE
            WHERE si.is_active = TRUE AND si.def_index = ANY($1::int[])
              AND si.def_index = ANY($2::int[])
            GROUP BY si.def_index, si.name, si.description, si.image_url, si.price_cp, si.display_order
            ORDER BY si.display_order, si.name`, [regularIds, legacyCaseIds]) : { rows: [] };
        const customCases = await getCustomBattleCases(ids, client);
        return [...customCases, ...cases.rows];
    }

    app.get('/api/case-battles/cases', async (_req, res) => {
        try {
            await ensureReady();
            const cases = await getCasesByIds([...CUSTOM_BATTLE_CASES.map(item => item.def_index), ...legacyCaseIds]);
            res.set('Cache-Control', 'no-store');
            res.json(cases);
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    app.get('/api/case-battles/animation-items', async (req, res) => {
        try {
            await ensureReady();
            let items;
            if (req.query.case_id !== undefined) {
                const caseId = Number(req.query.case_id);
                if (!Number.isInteger(caseId)) fail('Invalid case id.', 400);
                if (caseId < 0) {
                    const definition = CUSTOM_CASE_BY_ID.get(caseId);
                    if (!definition) fail('Unknown custom Battle case.', 404);
                    const rows = await loadLegacyBattleSkins();
                    const { baseRows, specialRows } = customCasePools(definition, rows);
                    items = [...baseRows, ...specialRows];
                } else {
                    if (!legacyCaseIds.includes(caseId)) fail('This is not a CS:GO Legacy case.', 404);
                    const result = await pool.query(`SELECT s.name, s.image_url
                        FROM case_loot cl JOIN skins s ON s.id = cl.skin_id
                        WHERE cl.case_def_index = $1 AND s.is_legacy_csgo = TRUE
                            AND ${deps.legacyWeaponSql('s')} AND COALESCE(s.image_url, '') <> ''
                        ORDER BY s.name`, [caseId]);
                    items = result.rows;
                }
            } else {
                const result = await pool.query(`SELECT s.name, s.image_url
                    FROM skins s
                    WHERE s.is_legacy_csgo = TRUE AND ${deps.legacyWeaponSql('s')}
                        AND COALESCE(s.image_url, '') <> ''
                    ORDER BY random() LIMIT 80`);
                items = result.rows;
            }
            res.set('Cache-Control', 'no-store');
            res.json(items.filter(item => item?.image_url).map(item => ({ name: item.name, image_url: item.image_url, wear: '' })));
        } catch (error) {
            res.status(error.status || 500).json({ error: error.message });
        }
    });

    app.get('/api/case-battles', async (_req, res) => {
        try {
            await ensureReady();
            const needsFinalization = await pool.query(`SELECT id FROM case_battles
                WHERE (status = 'rolling' AND roll_ends_at <= NOW())
                   OR (status = 'finished' AND rewards_delivered_at IS NULL)
                ORDER BY id LIMIT 100`);
            for (const row of needsFinalization.rows) await finishIfReady(row.id);
            const result = await pool.query(`SELECT b.id::text AS id, b.status, b.mode, b.max_players, b.bot_count,
                    b.bot_profiles_json, b.countdown_ends_at,
                    b.case_set, b.entry_cost::float8 AS entry_cost, b.created_at,
                    creator.nickname AS creator_name,
                    ((SELECT COUNT(*)::int FROM case_battle_players bp WHERE bp.battle_id = b.id) + b.bot_count)::int AS player_count,
                    (b.status = 'waiting' AND b.bot_count = 0 AND b.countdown_ends_at IS NULL
                        AND (SELECT COUNT(*)::int FROM case_battle_players bp WHERE bp.battle_id = b.id) < b.max_players - 1) AS can_join,
                    (SELECT COALESCE(json_agg(json_build_object(
                            'steam_id', player.steam_id::text,
                            'nickname', bp.nickname,
                            'avatar_url', bp.avatar_url
                        ) ORDER BY bp.seat_index), '[]'::json)
                     FROM case_battle_players bp
                     JOIN players player ON player.id = bp.player_id
                     WHERE bp.battle_id = b.id) AS players
                FROM case_battles b JOIN players creator ON creator.id = b.creator_player_id
                WHERE b.status IN ('waiting', 'rolling')
                ORDER BY CASE b.status WHEN 'rolling' THEN 0 ELSE 1 END, b.created_at DESC
                LIMIT 50`);
            res.set('Cache-Control', 'no-store');
            res.json(result.rows.map(battle => {
                const botKeys = Array.isArray(battle.bot_profiles_json) ? battle.bot_profiles_json : [];
                const bots = Array.from({ length: Number(battle.bot_count) || 0 }, (_, index) => battleBotProfile(botKeys[index], index));
                return { ...battle, players: [...(battle.players || []).map(player => ({ ...player, is_bot: false })), ...bots], bots };
            }));
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    app.get('/api/case-battles/:id', async (req, res) => {
        try {
            await ensureReady();
            const id = String(req.params.id);
            if (!/^\d{1,18}$/.test(id)) return res.status(400).json({ error: 'Invalid battle ID.' });
            await finishIfReady(id);
            const [battleResult, playersResult, viewer] = await Promise.all([
                pool.query(`SELECT b.id::text AS id, b.status, b.mode, b.max_players, b.bot_count, b.bot_profiles_json, b.creator_player_id,
                        b.winner_player_id, b.winner_label, b.bot_results_json, b.case_set, b.entry_cost::float8 AS entry_cost,
                        b.countdown_ends_at, b.created_at, b.started_at, b.roll_ends_at, b.finished_at,
                        creator.nickname AS creator_name, winner.nickname AS winner_name
                    FROM case_battles b
                    JOIN players creator ON creator.id = b.creator_player_id
                    LEFT JOIN players winner ON winner.id = b.winner_player_id
                    WHERE b.id = $1`, [id]),
                pool.query(`SELECT bp.player_id, bp.seat_index, bp.nickname, bp.avatar_url,
                        bp.total_value::float8 AS total_value, bp.drops_json,
                        p.steam_id::text AS steam_id
                    FROM case_battle_players bp JOIN players p ON p.id = bp.player_id
                    WHERE bp.battle_id = $1 ORDER BY bp.seat_index`, [id]),
                socialViewer(req, false),
            ]);
            const battle = battleResult.rows[0];
            if (!battle) return res.status(404).json({ error: 'Battle not found.' });
            const revealed = battle.status === 'finished';
            const rolling = battle.status === 'rolling';
            const roundCount = Math.max(1, Array.isArray(battle.case_set) ? battle.case_set.length : 1);
            const startedAtMs = battle.started_at ? new Date(battle.started_at).getTime() : Date.now();
            const endsAtMs = battle.roll_ends_at ? new Date(battle.roll_ends_at).getTime() : startedAtMs;
            const totalRollMs = Math.max(7000, endsAtMs - startedAtMs);
            const roundGapMs = 2000;
            const roundDurationMs = Math.max(180, totalRollMs / roundCount - roundGapMs);
            const rollRoundIndex = rolling
                ? Math.min(roundCount - 1, Math.max(0, Math.floor(Math.max(0, Date.now() - startedAtMs) / (roundDurationMs + roundGapMs))))
                : null;
            const toRollTarget = drop => ({
                def_index: drop.def_index, paint_kit: drop.paint_kit,
                name: drop.name, image_url: drop.image_url, rarity: drop.rarity, wear: drop.wear,
                category: drop.category, market_value: Number(drop.market_value) || 0,
            });
            const maskedRollTargets = drops => drops.map((drop, index) => rolling && index <= rollRoundIndex ? toRollTarget(drop) : null);
            const botResults = revealed && Array.isArray(battle.bot_results_json) ? battle.bot_results_json : [];
            const prizePoolDrops = revealed ? [
                ...playersResult.rows.flatMap(player => Array.isArray(player.drops_json) ? player.drops_json : []),
                ...botResults.flatMap(bot => Array.isArray(bot.drops) ? bot.drops : []),
            ] : [];
            const prizePoolValue = prizePoolDrops.reduce((sum, drop) => sum + (Number(drop.market_value) || 0), 0);
            const viewerIsPlayer = Boolean(viewer && playersResult.rows.some(player => Number(player.player_id) === Number(viewer.id)));
            res.set('Cache-Control', 'no-store');
            res.json({
                ...battle,
                bot_results_json: revealed ? battle.bot_results_json : [],
                winner_label: revealed ? battle.winner_label : null,
                winner_player_id: revealed ? battle.winner_player_id : null,
                winner_name: revealed ? (battle.winner_label || battle.winner_name) : null,
                roll_round_index: rollRoundIndex,
                bot_count: Number(battle.bot_count) || 0,
                can_start: false,
                can_auto_start: Boolean(viewerIsPlayer && battle.status === 'waiting' && Number(battle.bot_count) > 0 && battle.countdown_ends_at),
                can_join: Boolean(battle.status === 'waiting' && Number(battle.bot_count) === 0 && !battle.countdown_ends_at && playersResult.rows.length < Number(battle.max_players) - 1),
                can_cancel: Boolean(viewer && Number(viewer.id) === Number(battle.creator_player_id) && battle.status === 'waiting'),
                can_add_bot: Boolean(viewer && Number(viewer.id) === Number(battle.creator_player_id) && battle.status === 'waiting' && !battle.countdown_ends_at && playersResult.rows.length + Number(battle.bot_count || 0) < Number(battle.max_players)),
                players: [ ...playersResult.rows.map(player => ({
                    player_id: player.player_id,
                    steam_id: player.steam_id,
                    seat_index: player.seat_index,
                    nickname: player.nickname,
                    avatar_url: player.avatar_url,
                    total_value: revealed ? (Number(battle.winner_player_id) === Number(player.player_id) ? prizePoolValue : player.total_value) : null,
                    drops: revealed && Array.isArray(player.drops_json) ? player.drops_json : [],
                    won_drops: revealed && Number(battle.winner_player_id) === Number(player.player_id) ? prizePoolDrops : [],
                    won_value: revealed && Number(battle.winner_player_id) === Number(player.player_id) ? prizePoolValue : null,
                    roll_targets: rolling && Array.isArray(player.drops_json) ? maskedRollTargets(player.drops_json) : [],
                })), ...Array.from({ length: Number(battle.bot_count) || 0 }, (_, index) => {
                    const result = revealed && Array.isArray(battle.bot_results_json) ? battle.bot_results_json[index] : null;
                    const rollingResult = rolling && Array.isArray(battle.bot_results_json) ? battle.bot_results_json[index] : null;
                    const botKeys = Array.isArray(battle.bot_profiles_json) ? battle.bot_profiles_json : [];
                    const profile = battleBotProfile(botKeys[index], playersResult.rows.length + index + 1);
                    const nickname = result?.nickname || profile.nickname;
                    const botWon = revealed && !battle.winner_player_id && (battle.winner_label || battle.winner_name) === nickname;
                    return { player_id: null, steam_id: null, seat_index: playersResult.rows.length + index + 1,
                        bot_key: profile.key, nickname, avatar_url: profile.avatar_url,
                        total_value: botWon ? prizePoolValue : result?.total_value ?? null, drops: result?.drops || [],
                        won_drops: botWon ? prizePoolDrops : [], won_value: botWon ? prizePoolValue : null,
                        roll_targets: rollingResult?.drops ? maskedRollTargets(rollingResult.drops) : [],
                        is_bot: true };
                })],
            });
        } catch (error) {
            res.status(error.status || 500).json({ error: error.message });
        }
    });

    app.post('/api/case-battles', async (req, res) => {
        const client = await pool.connect();
        try {
            await ensureReady();
            const viewer = await viewerFor(req);
            const caseIds = Array.isArray(req.body.case_ids) ? req.body.case_ids.map(Number) : [];
            if (caseIds.length < 1 || caseIds.length > 8 || caseIds.some(id =>
                !Number.isSafeInteger(id) || id === 0 ||
                (id < 0 && !CUSTOM_CASE_BY_ID.has(id)) ||
                (id > 0 && !legacyCaseIds.includes(id)))) {
                fail('Choose between 1 and 8 CS:GO Legacy or custom Battle cases.');
            }
            const maxPlayers = Number(req.body.max_players);
            if (![2, 3, 4, 5, 6, 7, 8].includes(maxPlayers)) fail('Choose between 2 and 8 players.');
            const mode = normalizeMode(req.body.mode);
            const uniqueIds = [...new Set(caseIds)];
            const caseRows = await getCasesByIds(uniqueIds);
            const caseMap = new Map(caseRows.map(item => [Number(item.def_index), item]));
            if (caseMap.size !== uniqueIds.length) fail('One of those cases is not available for CS:GO Legacy.');
            const caseSet = caseIds.map(id => {
                const item = caseMap.get(id);
                return { def_index: id, name: item.name, image_url: item.image_url, price_cp: Number(item.price_cp),
                    ...(item.custom_key ? { custom_key: item.custom_key } : {}) };
            });
            const entryCost = Math.round(caseSet.reduce((sum, item) => sum + item.price_cp, 0) * 100) / 100;
            if (!Number.isFinite(entryCost) || entryCost <= 0) fail('The selected case set has an invalid entry price.');

            await client.query('BEGIN');
            const playerResult = await client.query(`SELECT id, steam_id::text AS steam_id, nickname, avatar_url, cp::float8 AS cp
                FROM players WHERE id = $1 FOR UPDATE`, [viewer.id]);
            const player = playerResult.rows[0];
            if (!player) fail('Player account not found.', 404);
            if (Number(player.cp) < entryCost) fail(`Not enough virtual CSUO USD. Entry costs $${entryCost.toFixed(2)}.` , 400);
            const battleResult = await client.query(`INSERT INTO case_battles
                    (mode, max_players, creator_player_id, case_set, entry_cost)
                VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id::text AS id`,
            [mode, maxPlayers, viewer.id, JSON.stringify(caseSet), entryCost]);
            const battleId = battleResult.rows[0].id;
            await client.query('UPDATE players SET cp = cp - $1 WHERE id = $2', [entryCost, viewer.id]);
            await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)',
                [viewer.id, -entryCost, `Case Battle #${battleId} entry`]);
            await client.query(`INSERT INTO case_battle_players
                    (battle_id, player_id, seat_index, nickname, avatar_url, entry_paid)
                VALUES ($1, $2, 1, $3, $4, $5)`,
            [battleId, viewer.id, player.nickname, player.avatar_url, entryCost]);
            await client.query('COMMIT');
            res.status(201).json({ id: battleId, entry_cost: entryCost, status: 'waiting' });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            res.status(error.status || 500).json({ error: error.message });
        } finally {
            client.release();
        }
    });

    app.post('/api/case-battles/:id/join', async (req, res) => {
        const client = await pool.connect();
        try {
            await ensureSchema();
            const viewer = await viewerFor(req);
            const id = String(req.params.id);
            if (!/^\d{1,18}$/.test(id)) fail('Invalid battle ID.');
            await client.query('BEGIN');
            const battleResult = await client.query('SELECT * FROM case_battles WHERE id = $1 FOR UPDATE', [id]);
            const battle = battleResult.rows[0];
            if (!battle) fail('Battle not found.', 404);
            if (battle.status !== 'waiting') fail('This battle has already started.', 409);
            if (battle.countdown_ends_at || Number(battle.bot_count) > 0) fail('A bot has joined and the countdown has begun.', 409);
            const existing = await client.query('SELECT 1 FROM case_battle_players WHERE battle_id = $1 AND player_id = $2', [id, viewer.id]);
            if (existing.rows.length) fail('You are already in this battle.', 409);
            const seats = await client.query('SELECT COUNT(*)::int AS count FROM case_battle_players WHERE battle_id = $1', [id]);
            if (seats.rows[0].count >= Number(battle.max_players) - 1) fail('The final seat is reserved for the free bot that starts the battle.', 409);
            const playerResult = await client.query(`SELECT id, nickname, avatar_url, cp::float8 AS cp
                FROM players WHERE id = $1 FOR UPDATE`, [viewer.id]);
            const player = playerResult.rows[0];
            if (!player) fail('Player account not found.', 404);
            const entryCost = Number(battle.entry_cost);
            if (Number(player.cp) < entryCost) fail(`Not enough virtual CSUO USD. Entry costs $${entryCost.toFixed(2)}.`, 400);
            await client.query('UPDATE players SET cp = cp - $1 WHERE id = $2', [entryCost, viewer.id]);
            await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)',
                [viewer.id, -entryCost, `Case Battle #${id} entry`]);
            await client.query(`INSERT INTO case_battle_players
                    (battle_id, player_id, seat_index, nickname, avatar_url, entry_paid)
                VALUES ($1, $2, $3, $4, $5, $6)`,
            [id, viewer.id, seats.rows[0].count + 1, player.nickname, player.avatar_url, entryCost]);
            const countdownEndsAt = await armCountdownIfReady(client, id);
            await client.query('COMMIT');
            res.json({ status: 'joined', id, entry_cost: entryCost, countdown_ends_at: countdownEndsAt });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            res.status(error.status || 500).json({ error: error.message });
        } finally {
            client.release();
        }
    });

    app.post('/api/case-battles/:id/bots', async (req, res) => {
        const client = await pool.connect();
        try {
            await ensureSchema();
            const viewer = await viewerFor(req);
            const id = String(req.params.id);
            if (!/^\d{1,18}$/.test(id)) fail('Invalid battle ID.');
            await client.query('BEGIN');
            const result = await client.query('SELECT * FROM case_battles WHERE id = $1 FOR UPDATE', [id]);
            const battle = result.rows[0];
            if (!battle) fail('Battle not found.', 404);
            if (battle.status !== 'waiting') fail('This battle has already started.', 409);
            if (battle.countdown_ends_at || Number(battle.bot_count) > 0) fail('A bot is already in the lobby and the countdown has begun.', 409);
            if (Number(viewer.id) !== Number(battle.creator_player_id)) fail('Only the battle creator can add bots.', 403);
            const humans = await client.query('SELECT COUNT(*)::int AS n FROM case_battle_players WHERE battle_id = $1', [id]);
            const occupied = humans.rows[0].n + Number(battle.bot_count || 0);
            if (occupied >= Number(battle.max_players)) fail('The lobby is full.', 409);
            const botKey = String(req.body?.bot_key || 'csuo');
            if (!Object.prototype.hasOwnProperty.call(BATTLE_BOT_PROFILES, botKey)) fail('Choose a supported bot profile.');
            await client.query(`UPDATE case_battles
                SET bot_count = bot_count + 1,
                    bot_profiles_json = COALESCE(bot_profiles_json, '[]'::jsonb) || $2::jsonb
                WHERE id = $1`, [id, JSON.stringify([botKey])]);
            const countdownEndsAt = await armCountdownIfReady(client, id);
            await client.query('COMMIT');
            res.json({ status: 'bot_added', bot_count: Number(battle.bot_count || 0) + 1, free: true, countdown_ends_at: countdownEndsAt });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            res.status(error.status || 500).json({ error: error.message });
        } finally { client.release(); }
    });

    app.post('/api/case-battles/:id/start', async (req, res) => {
        const client = await pool.connect();
        try {
            await ensureReady();
            await marketPrices.ensureMarketPriceSchema();
            const viewer = await viewerFor(req);
            const id = String(req.params.id);
            if (!/^\d{1,18}$/.test(id)) fail('Invalid battle ID.');
            await client.query('BEGIN');
            const battleResult = await client.query('SELECT * FROM case_battles WHERE id = $1 FOR UPDATE', [id]);
            const battle = battleResult.rows[0];
            if (!battle) fail('Battle not found.', 404);
            if (battle.status !== 'waiting') fail('This battle is no longer waiting.', 409);
            if (Number(battle.bot_count) < 1) fail('Add a bot to begin the 3-second countdown.', 409);
            if (!battle.countdown_ends_at) fail('The battle will start automatically after the bot joins and the countdown finishes.', 409);
            if (new Date(battle.countdown_ends_at).getTime() > Date.now()) fail('The 3-second countdown is still running.', 409);
            const participantResult = await client.query(`SELECT bp.player_id, bp.nickname, bp.avatar_url, p.steam_id::text AS steam_id
                FROM case_battle_players bp JOIN players p ON p.id = bp.player_id
                WHERE bp.battle_id = $1 ORDER BY bp.seat_index`, [id]);
            const participants = participantResult.rows;
            if (!participants.some(player => Number(player.player_id) === Number(viewer.id))) fail('Only a player in this battle can trigger its automatic start.', 403);
            const botKeys = Array.isArray(battle.bot_profiles_json) ? battle.bot_profiles_json : [];
            const botPlayers = Array.from({ length: Number(battle.bot_count) || 0 }, (_, index) => {
                const profile = battleBotProfile(botKeys[index], participants.length + index + 1);
                return { player_id: null, nickname: profile.nickname, avatar_url: profile.avatar_url, bot_key: profile.key, steam_id: null, is_bot: true };
            });
            if (participants.length + botPlayers.length < 2) fail('At least two players or one player and a bot are needed.', 409);

            const caseSet = Array.isArray(battle.case_set) ? battle.case_set : JSON.parse(battle.case_set);
            const caseIds = [...new Set(caseSet.map(item => Number(item.def_index)))];
            const regularCaseIds = caseIds.filter(caseId => caseId > 0);
            const customCaseIds = caseIds.filter(caseId => caseId < 0);
            const lootResult = regularCaseIds.length ? await client.query(`SELECT cl.case_def_index, cl.rarity AS loot_rarity,
                    s.id AS skin_id, s.name, s.rarity, s.weapon_id AS def_index, s.paint_kit,
                    s.image_url, s.min_float::float8 AS min_float, s.max_float::float8 AS max_float, s.category
                FROM case_loot cl JOIN skins s ON s.id = cl.skin_id
                WHERE cl.case_def_index = ANY($1::int[]) AND s.is_legacy_csgo = TRUE
                ORDER BY cl.case_def_index, cl.id`, [regularCaseIds]) : { rows: [] };
            const lootByCase = new Map();
            for (const row of await attachSelectionPrices(lootResult.rows, client)) {
                if (!lootByCase.has(Number(row.case_def_index))) lootByCase.set(Number(row.case_def_index), []);
                lootByCase.get(Number(row.case_def_index)).push(row);
            }
            for (const defIndex of regularCaseIds) {
                if (!lootByCase.get(defIndex)?.length) fail(`Case ${defIndex} has no CS:GO Legacy drops.`, 409);
            }
            const customLootByCase = new Map();
            if (customCaseIds.length) {
                const customRows = await loadLegacyBattleSkins(client);
                for (const defIndex of customCaseIds) {
                    const definition = CUSTOM_CASE_BY_ID.get(defIndex);
                    if (!definition) fail('Unknown custom Battle case.', 409);
                    const pools = customCasePools(definition, customRows);
                    if (!pools.baseRows.length || !pools.specialRows.length) fail(`${definition.name} has no supported CS:GO Legacy drops.`, 409);
                    customLootByCase.set(defIndex, pools);
                }
            }

            const outcomes = [...participants, ...botPlayers].map(player => ({ player, drops: [], total: 0 }));
            for (let round = 0; round < caseSet.length; round++) {
                const caseInfo = caseSet[round];
                const caseId = Number(caseInfo.def_index);
                const customDefinition = CUSTOM_CASE_BY_ID.get(caseId);
                const lootRows = lootByCase.get(caseId);
                for (const outcome of outcomes) {
                    const skin = customDefinition
                        ? chooseCustomLoot(customDefinition, customLootByCase.get(caseId))
                        : chooseLoot(lootRows);
                    const lowValue = Number(skin.min_float);
                    const highValue = Number(skin.max_float);
                    let low = Math.max(0, Number.isFinite(lowValue) ? lowValue : 0);
                    const high = Math.min(1, Number.isFinite(highValue) ? highValue : 1);
                    if (skin.forced_wear === 'Battle-Scarred') low = Math.max(low, 0.45);
                    const floatValue = Math.round((low + ((high - low) * (crypto.randomInt(0, 1000001) / 1000000))) * 1000000) / 1000000;
                    const wear = wearFor(floatValue);
                    const statTrak = crypto.randomInt(0, 1000) < 100;
                    const isKnife = isKnifeItem({ def_index: skin.def_index, name: skin.name });
                    const rarity = isKnife ? 'Covert' : (skin.loot_rarity || skin.rarity || 'Mil-Spec');
                    const marketHashName = `${statTrak ? 'StatTrak™ ' : ''}${skin.name} (${wear})`;
                    outcome.drops.push({
                        drop_id: crypto.randomUUID(),
                        round: round + 1,
                        case_name: caseInfo.name,
                        def_index: Number(skin.def_index),
                        paint_kit: Number(skin.paint_kit),
                        name: skin.name,
                        image_url: skin.image_url,
                        category: skin.category || (isKnife ? 'knife' : null),
                        rarity,
                        gc_rarity: isKnife ? 6 : (GC_RARITY.get(rarityKey(rarity)) || 3),
                        float_value: floatValue,
                        wear,
                        pattern_seed: crypto.randomInt(0, 1000),
                        stat_trak: statTrak,
                        market_hash_name: marketHashName,
                    });
                }
            }

            const hashNames = [...new Set(outcomes.flatMap(outcome => outcome.drops.map(drop => drop.market_hash_name)))];
            const priceResult = hashNames.length
                ? await client.query(`SELECT item_key, market_price_usd::float8 AS price
                    FROM market_price_cache WHERE item_type = 'skin' AND item_key = ANY($1::text[])`, [hashNames])
                : { rows: [] };
            const priceMap = new Map(priceResult.rows.map(row => [row.item_key, Number(row.price)]));
            for (const outcome of outcomes) {
                for (const drop of outcome.drops) {
                    const price = priceMap.get(drop.market_hash_name);
                    drop.market_value = Number.isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : FALLBACK_VALUES.get(rarityKey(drop.rarity)) || 0.25;
                    drop.value_estimated = !(Number.isFinite(price) && price > 0);
                    outcome.total += drop.market_value;
                }
                outcome.total = Math.round(outcome.total * 100) / 100;
            }

            const isUnderdog = battle.mode === 'underdog';
            const bestValue = (isUnderdog ? Math.min : Math.max)(...outcomes.map(outcome => outcome.total));
            const tied = outcomes.filter(outcome => outcome.total === bestValue);
            const winner = tied[crypto.randomInt(tied.length)];
            for (const outcome of outcomes.filter(entry => !entry.player.is_bot)) {
                await client.query(`UPDATE case_battle_players SET total_value = $1, drops_json = $2::jsonb
                    WHERE battle_id = $3 AND player_id = $4`,
                [outcome.total, JSON.stringify(outcome.drops), id, outcome.player.player_id]);
            }
            const prizePoolDrops = outcomes.flatMap(entry => entry.drops);
            const botResults = outcomes.filter(entry => entry.player.is_bot).map(entry => ({
                nickname: entry.player.nickname, total_value: entry.total, drops: entry.drops,
                won_drops: winner.player === entry.player ? prizePoolDrops : [],
                won_value: winner.player === entry.player ? prizePoolDrops.reduce((sum, drop) => sum + drop.market_value, 0) : 0,
            }));
            const rollDurationMs = Math.max(16000, caseSet.length * 5200);
            await client.query(`UPDATE case_battles SET status = 'rolling', winner_player_id = $1,
                    winner_label = $2, bot_results_json = $3::jsonb,
                    started_at = NOW(), roll_ends_at = NOW() + ($5::double precision * INTERVAL '1 millisecond')
                WHERE id = $4`, [winner.player.is_bot ? null : winner.player.player_id,
                winner.player.nickname, JSON.stringify(botResults), id, rollDurationMs]);
            await client.query('COMMIT');
            res.json({ status: 'rolling', id, roll_duration_ms: rollDurationMs });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            res.status(error.status || 500).json({ error: error.message });
        } finally {
            client.release();
        }
    });

    app.post('/api/case-battles/:id/cancel', async (req, res) => {
        const client = await pool.connect();
        try {
            await ensureSchema();
            const viewer = await viewerFor(req);
            const id = String(req.params.id);
            if (!/^\d{1,18}$/.test(id)) fail('Invalid battle ID.');
            await client.query('BEGIN');
            const battleResult = await client.query('SELECT * FROM case_battles WHERE id = $1 FOR UPDATE', [id]);
            const battle = battleResult.rows[0];
            if (!battle) fail('Battle not found.', 404);
            if (Number(battle.creator_player_id) !== Number(viewer.id)) fail('Only the battle creator can cancel it.', 403);
            if (battle.status !== 'waiting') fail('Only a waiting battle can be cancelled.', 409);
            const players = await client.query('SELECT player_id, entry_paid::float8 AS entry_paid FROM case_battle_players WHERE battle_id = $1', [id]);
            for (const player of players.rows) {
                await client.query('UPDATE players SET cp = cp + $1 WHERE id = $2', [player.entry_paid, player.player_id]);
                await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)',
                    [player.player_id, player.entry_paid, `Case Battle #${id} refund`]);
            }
            await client.query("UPDATE case_battles SET status = 'cancelled' WHERE id = $1", [id]);
            await client.query('COMMIT');
            res.json({ status: 'cancelled', refunded: players.rows.length });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            res.status(error.status || 500).json({ error: error.message });
        } finally {
            client.release();
        }
    });

    // Finalize completed battles and retry the winner's durable GC reward queue
    // even when nobody has the battle page open.
    const settlementTimer = setInterval(() => { void settleDueBattles(); }, 5000);
    settlementTimer.unref?.();
    setImmediate(() => { void settleDueBattles(); });
};
