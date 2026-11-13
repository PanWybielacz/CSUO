'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const XP_PER_LEVEL = 5000;
const PLACEMENT_WINS = 10;
const RANKS = ['Unranked', 'Silver I', 'Silver II', 'Silver III', 'Silver IV',
    'Silver Elite', 'Silver Elite Master', 'Gold Nova I', 'Gold Nova II', 'Gold Nova III',
    'Gold Nova Master', 'Master Guardian I', 'Master Guardian II', 'Master Guardian Elite',
    'Distinguished Master Guardian', 'Legendary Eagle', 'Legendary Eagle Master',
    'Supreme Master First Class', 'The Global Elite'];
const THRESHOLDS = [0, 850, 950, 1050, 1150, 1250, 1350, 1450, 1550,
    1650, 1750, 1850, 1950, 2050, 2150, 2250, 2400, 2600];
// Native Legacy case definitions. No knives, paid balance, or custom music kits.
const DROP_POOL = [
    { def_index: 4880, name: 'Revolution Case' },
    { def_index: 4846, name: 'Recoil Case' },
    { def_index: 4818, name: 'Dreams & Nightmares Case' },
    { def_index: 4698, name: 'Fracture Case' },
    { def_index: 4695, name: 'Prisma 2 Case' },
];

function profileView(row) {
    const xp = Number(row.total_xp || 0);
    const wins = Number(row.ranked_wins || 0);
    const elo = Number(row.ranked_elo || 1000);
    const rank = wins < PLACEMENT_WINS ? 0 : THRESHOLDS.filter(value => elo >= value).length;
    return {
        steamId: String(row.steam_id), revision: Number(row.revision || 0),
        level: Math.min(40, 1 + Math.floor(xp / XP_PER_LEVEL)), xp: xp % XP_PER_LEVEL,
        totalXp: xp, xpPerLevel: XP_PER_LEVEL, elo, rank, rankName: RANKS[rank], wins,
        placementWinsRemaining: Math.max(0, PLACEMENT_WINS - wins),
        matches: Number(row.ranked_matches || 0), lastMatchId: Number(row.last_match_id || 0),
        lastXpGain: Number(row.last_xp_gain || 0), lastDropWeek: row.last_drop_week || null,
    };
}

function weekKey(date) {
    const d = new Date(date);
    const daysSinceMonday = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - daysSinceMonday);
    return d.toISOString().slice(0, 10);
}

function fail(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    throw error;
}

function createProgression({ pool, gcDir, afterMatch, now = () => new Date() }) {
    let schemaReady;
    let flushJob;
    async function ensureSchema() {
        if (!schemaReady) schemaReady = pool.query(`
            CREATE TABLE IF NOT EXISTS csuo_progression (
                player_id INTEGER PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
                total_xp BIGINT NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
                ranked_elo INTEGER NOT NULL DEFAULT 1000 CHECK (ranked_elo >= 100),
                ranked_wins INTEGER NOT NULL DEFAULT 0,
                ranked_matches INTEGER NOT NULL DEFAULT 0,
                revision INTEGER NOT NULL DEFAULT 0,
                last_match_id INTEGER, last_xp_gain INTEGER NOT NULL DEFAULT 0,
                last_drop_week TEXT,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            CREATE TABLE IF NOT EXISTS csuo_match_results (
                match_id INTEGER PRIMARY KEY REFERENCES matches(id),
                result_hash TEXT NOT NULL,
                response JSONB NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            CREATE TABLE IF NOT EXISTS csuo_progression_drops (
                id TEXT PRIMARY KEY,
                player_id INTEGER NOT NULL REFERENCES players(id),
                match_id INTEGER NOT NULL REFERENCES matches(id),
                week TEXT NOT NULL,
                item JSONB NOT NULL,
                queued_at TIMESTAMPTZ,
                UNIQUE(player_id, week)
            );
            CREATE TABLE IF NOT EXISTS csuo_result_servers (
                server_id INTEGER PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
                key_hash CHAR(64) NOT NULL UNIQUE,
                enabled BOOLEAN NOT NULL DEFAULT TRUE
            );
        `).catch(error => { schemaReady = null; throw error; });
        await schemaReady;
    }

    async function authenticate(key) {
        if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) fail('Trusted game server authentication required.', 401);
        await ensureSchema();
        const { rows } = await pool.query(`SELECT server_id FROM csuo_result_servers
            WHERE key_hash = $1 AND enabled = TRUE`, [crypto.createHash('sha256').update(key).digest('hex')]);
        if (!rows.length) fail('Unrecognized game server.', 401);
        return rows[0].server_id;
    }

    async function getProfile(steamId) {
        if (!/^\d{17}$/.test(String(steamId))) fail('Invalid Steam ID.');
        await ensureSchema();
        const { rows } = await pool.query(`SELECT p.steam_id::text, cp.* FROM players p
            LEFT JOIN csuo_progression cp ON cp.player_id = p.id WHERE p.steam_id = $1::bigint`, [steamId]);
        if (!rows.length) fail('Player not found.', 404);
        return profileView(rows[0]);
    }

    async function settleMatch(matchId, serverId, input) {
        if (!Number.isSafeInteger(matchId) || matchId < 1) fail('Invalid match ID.');
        const { winner, scoreCT, scoreT } = input || {};
        if (!['ct', 't', 'draw'].includes(winner)
            || !Number.isInteger(scoreCT) || !Number.isInteger(scoreT)
            || scoreCT < 0 || scoreT < 0 || scoreCT > 100 || scoreT > 100
            || scoreCT + scoreT < 8
            || (winner === 'ct' && scoreCT <= scoreT)
            || (winner === 't' && scoreT <= scoreCT)
            || (winner === 'draw' && scoreCT !== scoreT)) fail('Invalid final match score.');
        const resultHash = crypto.createHash('sha256').update(JSON.stringify([winner, scoreCT, scoreT])).digest('hex');
        await ensureSchema();
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { rows: matches } = await client.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [matchId]);
            const match = matches[0];
            if (!match) fail('Match not found.', 404);
            if (match.server_id !== serverId) fail('This server does not own this match.', 403);
            const previous = await client.query('SELECT result_hash, response FROM csuo_match_results WHERE match_id = $1', [matchId]);
            if (previous.rows.length) {
                if (previous.rows[0].result_hash !== resultHash) fail('A different result was already recorded.', 409);
                await client.query('COMMIT');
                return { ...previous.rows[0].response, duplicate: true };
            }
            if (match.status !== 'live' || match.mode !== '5v5') fail('Only live CSUO competitive matches award progression.', 409);
            const time = now();
            if (!match.started_at || time - new Date(match.started_at) < 300000) fail('The match is too short to award progression.', 409);
            const { rows: players } = await client.query(`SELECT mp.id AS match_player_id, mp.team,
                p.id AS player_id, p.steam_id::text, p.is_banned
                FROM match_players mp JOIN players p ON p.id = mp.player_id
                WHERE mp.match_id = $1 ORDER BY p.id FOR UPDATE OF p`, [matchId]);
            if (players.length !== 10 || ['ct', 't'].some(team => players.filter(p => p.team === team).length !== 5)) {
                fail('Ranked progression requires a registered 5v5 human roster.', 409);
            }
            for (const player of players) {
                await client.query('INSERT INTO csuo_progression(player_id) VALUES($1) ON CONFLICT DO NOTHING', [player.player_id]);
                const { rows } = await client.query('SELECT * FROM csuo_progression WHERE player_id = $1 FOR UPDATE', [player.player_id]);
                player.progression = rows[0];
            }
            const average = team => players.filter(p => p.team === team).reduce((sum, p) => sum + p.progression.ranked_elo, 0) / 5;
            const avg = { ct: average('ct'), t: average('t') };
            const results = [];
            const week = weekKey(time);
            for (const p of players) {
                if (p.is_banned) continue;
                const before = profileView({ ...p.progression, steam_id: p.steam_id });
                const won = winner === p.team;
                const draw = winner === 'draw';
                const expected = 1 / (1 + Math.pow(10, (avg[p.team === 'ct' ? 't' : 'ct'] - avg[p.team]) / 400));
                const delta = Math.round(32 * ((draw ? 0.5 : won ? 1 : 0) - expected));
                const elo = Math.max(100, before.elo + delta);
                const xpGain = won ? 500 : draw ? 400 : 300;
                const totalXp = before.totalXp + xpGain;
                const earnedDrop = Math.floor(totalXp / XP_PER_LEVEL) > Math.floor(before.totalXp / XP_PER_LEVEL)
                    && p.progression.last_drop_week !== week;
                let drop = null;
                if (earnedDrop) {
                    const item = DROP_POOL[crypto.randomInt(DROP_POOL.length)];
                    drop = { id: `weekly-${p.steam_id}-${week}`, ...item };
                    await client.query(`INSERT INTO csuo_progression_drops(id, player_id, match_id, week, item)
                        VALUES($1, $2, $3, $4, $5::jsonb)`, [drop.id, p.player_id, matchId, week, JSON.stringify(item)]);
                }
                const { rows } = await client.query(`UPDATE csuo_progression SET total_xp=$2, ranked_elo=$3,
                    ranked_wins=ranked_wins+$4, ranked_matches=ranked_matches+1, revision=revision+1,
                    last_match_id=$5, last_xp_gain=$6, last_drop_week=COALESCE($7, last_drop_week), updated_at=NOW()
                    WHERE player_id=$1 RETURNING *`, [p.player_id, totalXp, elo, won ? 1 : 0, matchId, xpGain, earnedDrop ? week : null]);
                const cpEarned = won ? 25 : 10;
                await client.query(`UPDATE players SET elo=$2, wins=wins+$3, losses=losses+$4,
                    matches_played=matches_played+1, cp=cp+$5, total_cp_earned=total_cp_earned+$5 WHERE id=$1`,
                    [p.player_id, elo, won ? 1 : 0, !draw && !won ? 1 : 0, cpEarned]);
                await client.query('UPDATE match_players SET elo_after=$2 WHERE id=$1', [p.match_player_id, elo]);
                await client.query('INSERT INTO cp_transactions(player_id, amount, reason) VALUES($1,$2,$3)',
                    [p.player_id, cpEarned, `Match #${matchId} ${draw ? 'draw' : won ? 'win' : 'loss'}`]);
                if (afterMatch) {
                    // Optional operation missions must not poison the result transaction.
                    await client.query('SAVEPOINT mission_award');
                    try { await afterMatch(client, p.player_id, { won, newElo: elo, mapName: match.map_name || 'unknown' }); }
                    catch (error) {
                        await client.query('ROLLBACK TO SAVEPOINT mission_award');
                        console.warn('[PROGRESSION] Optional mission update failed:', error.message);
                    }
                    await client.query('RELEASE SAVEPOINT mission_award');
                }
                results.push({ before, after: profileView({ ...rows[0], steam_id: p.steam_id }), xpGain, eloDelta: elo - before.elo, drop });
            }
            const response = { status: 'finished', matchId, winner, scoreCT, scoreT, players: results };
            await client.query(`INSERT INTO csuo_match_results(match_id,result_hash,response) VALUES($1,$2,$3::jsonb)`,
                [matchId, resultHash, JSON.stringify(response)]);
            await client.query("UPDATE matches SET status='finished', winner_team=$2, ended_at=NOW() WHERE id=$1", [matchId, winner]);
            await client.query("UPDATE servers SET status='idle', current_match_id=NULL WHERE id=$1 AND current_match_id=$2", [serverId, matchId]);
            await client.query('COMMIT');
            return response;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally { client.release(); }
    }

    async function atomicWrite(file, content) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        try { if (await fs.readFile(file, 'utf8') === content) return; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        const temp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(temp, content);
        await fs.rename(temp, file);
    }

    async function flush() {
        if (flushJob) return flushJob;
        flushJob = (async () => {
            await ensureSchema();
            const { rows } = await pool.query(`SELECT p.steam_id::text, cp.* FROM players p
                LEFT JOIN csuo_progression cp ON cp.player_id=p.id WHERE p.is_banned=FALSE`);
            for (const row of rows) {
                const p = profileView(row);
                if (!/^\d{17}$/.test(p.steamId)) continue;
                // Fixed integer protocol: GC never executes values from this snapshot.
                const content = `CSUO_PROFILE_V1 ${p.steamId} ${p.revision} ${p.level} ${p.xp} ${p.rank} ${p.wins} ${p.elo} ${p.lastMatchId} ${p.lastXpGain}\n`;
                await atomicWrite(path.join(gcDir, 'progression', `${p.steamId}.txt`), content);
            }
            const pending = await pool.query(`SELECT d.*, p.steam_id::text FROM csuo_progression_drops d
                JOIN players p ON p.id=d.player_id WHERE d.queued_at IS NULL ORDER BY d.id`);
            for (const drop of pending.rows) {
                const content = `CSUO_DROP_V1 ${drop.steam_id} ${drop.id} ${drop.item.def_index}\n`;
                await atomicWrite(path.join(gcDir, 'progression', 'rewards', drop.steam_id, `${drop.id}.txt`), content);
                // GC persists the receipt with the item, so re-enqueuing after a crash is safe.
                await pool.query('UPDATE csuo_progression_drops SET queued_at=NOW() WHERE id=$1', [drop.id]);
            }
        })().finally(() => { flushJob = null; });
        return flushJob;
    }

    function registerRoutes(app) {
        app.get('/api/progression/:steamId', async (req, res) => {
            try { res.set('Cache-Control', 'no-store').json(await getProfile(req.params.steamId)); }
            catch (error) { res.status(error.status || 503).json({ error: error.status ? error.message : 'Progression is temporarily unavailable.' }); }
        });
        app.post('/api/matches/:id/finish', async (req, res) => {
            try {
                const serverId = await authenticate(req.headers['x-csuo-server-key']);
                const result = await settleMatch(Number(req.params.id), serverId, req.body);
                res.json(result);
                flush().catch(error => console.warn('[PROGRESSION] Delivery will retry:', error.message));
            } catch (error) {
                if (!error.status) console.error('[PROGRESSION] Settlement failed:', error.message);
                res.status(error.status || 503).json({ error: error.status ? error.message : 'Match results could not be saved. Retry the same result.' });
            }
        });
    }

    function start() {
        let warned = false;
        const run = () => flush().then(() => { warned = false; }).catch(error => {
            if (!warned) console.warn('[PROGRESSION] Waiting for database/delivery:', error.message);
            warned = true;
        });
        run();
        const timer = setInterval(run, 5000);
        timer.unref();
        return timer;
    }
    return { ensureSchema, authenticate, getProfile, settleMatch, flush, registerRoutes, start };
}

module.exports = { createProgression, profileView, weekKey, DROP_POOL, XP_PER_LEVEL, PLACEMENT_WINS };
