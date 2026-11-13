const pool = require('./db');

const CHECK_INTERVAL_MS = 5000;
const PLAYERS_PER_TEAM = 5;
const PLAYERS_PER_MATCH = PLAYERS_PER_TEAM * 2;
const ELO_RANGE = 500;

async function tryCreateMatch(mode, region) {
    const queueResult = await pool.query(
        `SELECT q.player_id, q.joined_at, p.elo, p.nickname
         FROM queue q
         JOIN players p ON p.id = q.player_id
         WHERE q.mode = $1 AND q.region = $2
         ORDER BY q.joined_at ASC`,
        [mode, region]
    );

    const players = queueResult.rows;
    if (players.length < PLAYERS_PER_MATCH) return null;

    const selected = [];
    for (const p of players) {
        if (selected.length >= PLAYERS_PER_MATCH) break;
        if (selected.length === 0 || Math.abs(p.elo - selected[0].elo) <= ELO_RANGE) {
            selected.push(p);
        }
    }

    if (selected.length < PLAYERS_PER_MATCH) return null;

    const serverResult = await pool.query(
        `SELECT * FROM servers
         WHERE status = 'idle' AND region = $1
         ORDER BY id LIMIT 1`,
        [region]
    );

    if (serverResult.rows.length === 0) {
        console.log(`[CLUTCH] Brak wolnych serwerów w regionie ${region}`);
        return null;
    }

    const server = serverResult.rows[0];

    selected.sort((a, b) => b.elo - a.elo);

    const teamCT = [];
    const teamT = [];

    for (const player of selected) {
        const ctElo = teamCT.reduce((s, p) => s + p.elo, 0);
        const tElo = teamT.reduce((s, p) => s + p.elo, 0);

        if (teamCT.length >= PLAYERS_PER_TEAM) {
            teamT.push(player);
        } else if (teamT.length >= PLAYERS_PER_TEAM) {
            teamCT.push(player);
        } else if (ctElo <= tElo) {
            teamCT.push(player);
        } else {
            teamT.push(player);
        }
    }

    const matchResult = await pool.query(
        `INSERT INTO matches (mode, status, server_id, created_at)
         VALUES ($1, 'waiting', $2, NOW()) RETURNING id`,
        [mode, server.id]
    );

    const matchId = matchResult.rows[0].id;

    await pool.query(
        `UPDATE servers SET status = 'in_use', current_match_id = $1 WHERE id = $2`,
        [matchId, server.id]
    );

    for (const p of teamCT) {
        await pool.query(
            `INSERT INTO match_players (match_id, player_id, team, elo_before)
             VALUES ($1, $2, 'ct', $3)`,
            [matchId, p.player_id, p.elo]
        );
    }

    for (const p of teamT) {
        await pool.query(
            `INSERT INTO match_players (match_id, player_id, team, elo_before)
             VALUES ($1, $2, 't', $3)`,
            [matchId, p.player_id, p.elo]
        );
    }

    const playerIds = selected.map(p => p.player_id);
    await pool.query(`DELETE FROM queue WHERE player_id = ANY($1::int[])`, [playerIds]);

    const avgCT = Math.round(teamCT.reduce((s, p) => s + p.elo, 0) / teamCT.length);
    const avgT = Math.round(teamT.reduce((s, p) => s + p.elo, 0) / teamT.length);

    console.log(`[CLUTCH] ✅ Mecz #${matchId} (${mode}/${region}) na serwerze ${server.name}`);
    console.log(`         CT (avg ${avgCT}): ${teamCT.map(p => `${p.nickname}(${p.elo})`).join(', ')}`);
    console.log(`         T  (avg ${avgT}): ${teamT.map(p => `${p.nickname}(${p.elo})`).join(', ')}`);

    return matchId;
}

async function matchmakerLoop() {
    try {
        const modesResult = await pool.query(`SELECT DISTINCT mode, region FROM queue`);
        for (const row of modesResult.rows) {
            await tryCreateMatch(row.mode, row.region);
        }
    } catch (err) {
        console.error('[CLUTCH] Matchmaker błąd:', err.message);
    }
}

function start() {
    console.log('[CLUTCH] Matchmaker uruchomiony (check co 5s)');
    setInterval(matchmakerLoop, CHECK_INTERVAL_MS);
}

// ═══════════════════════════════════════════════════════════
// SANDBOX MATCHMAKING WATCHER
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const path = require('path');

const CSGO_GC_DIR = 'D:\\Programy\\Steam\\steamapps\\common\\csgo legacy\\csgo_gc';
const MM_REQUEST = path.join(CSGO_GC_DIR, 'matchmaking.request');
const MM_RESPONSE = path.join(CSGO_GC_DIR, 'matchmaking.response');

async function createSandboxMatch(steamId) {
    let player = await pool.query(
        'SELECT id, elo, nickname FROM players WHERE steam_id = $1::bigint',
        [steamId]
    );

    // Auto-register jesli gracz nie istnieje
    if (player.rows.length === 0) {
        console.log(`[SANDBOX] Auto-register gracza ${steamId}`);
        const created = await pool.query(
            `INSERT INTO players (steam_id, nickname, elo, cp)
             VALUES ($1, $2, 1000, 0) RETURNING id, elo, nickname`,
            [steamId, 'Player_' + steamId.slice(-6)]
        );
        player = { rows: created.rows };
    }

    const me = player.rows[0];

    // Wybierz serwer
    const server = await pool.query(
        `SELECT * FROM servers WHERE status IN ('idle','in_use') ORDER BY id LIMIT 1`
    );
    if (server.rows.length === 0) throw new Error('No servers');
    const srv = server.rows[0];

    // Utworz match
    const matchResult = await pool.query(
        `INSERT INTO matches (mode, status, server_id, map_name, created_at, started_at)
         VALUES ('5v5', 'live', $1, 'de_dust2', NOW(), NOW()) RETURNING id`,
        [srv.id]
    );
    const matchId = matchResult.rows[0].id;

    // Ja jako CT
    await pool.query(
        `INSERT INTO match_players (match_id, player_id, team, elo_before)
         VALUES ($1, $2, 'ct', $3)`,
        [matchId, me.id, me.elo]
    );

    await pool.query(
        `UPDATE servers SET status = 'in_use', current_match_id = $1 WHERE id = $2`,
        [matchId, srv.id]
    );

    console.log(`[SANDBOX] Match #${matchId} utworzony na ${srv.ip}:${srv.port}`);
    return { matchId, ip: srv.ip, port: srv.port, server: srv };
}

let mmInProgress = false;

async function watcherLoop() {
    if (mmInProgress) return;
    if (!fs.existsSync(MM_REQUEST)) return;
    if (fs.existsSync(MM_RESPONSE)) return;

    mmInProgress = true;
    try {
        const req = JSON.parse(fs.readFileSync(MM_REQUEST, 'utf8'));
        const steamId = String(req.steamId);
        console.log(`[SANDBOX] request od ${steamId}`);

        const { matchId, ip, port, server } = await createSandboxMatch(steamId);

        // RCON: dodaj boty
        try {
            const rcon = require('./rcon');
            await rcon.sendRconCommand(server, 'sv_password ""');
            await rcon.sendRconCommand(server, 'mp_warmup_end');
            await rcon.sendRconCommand(server, 'bot_kick all');
            await new Promise(r => setTimeout(r, 500));
            for (let i = 0; i < 4; i++) {
                await rcon.sendRconCommand(server, 'bot_add_ct');
            }
            for (let i = 0; i < 5; i++) {
                await rcon.sendRconCommand(server, 'bot_add_t');
            }
            console.log(`[SANDBOX] boty dodane na serwerze`);
        } catch (e) {
            console.warn(`[SANDBOX] RCON fail: ${e.message}`);
        }

        // Zapisz response dla csgo_gc
        const response = { ip, port, matchId };
        fs.writeFileSync(MM_RESPONSE, JSON.stringify(response), 'utf8');
        console.log(`[SANDBOX] response zapisany: ${ip}:${port} match ${matchId}`);
    } catch (e) {
        console.error(`[SANDBOX] watcher error: ${e.message}`);
        try { fs.unlinkSync(MM_REQUEST); } catch (_) {}
    } finally {
        mmInProgress = false;
    }
}

function startSandboxWatcher() {
    console.log('[SANDBOX] Watcher uruchomiony (co 1s)');
    setInterval(watcherLoop, 1000);
}

async function startSandboxMatch(steamId) {
    let player = await pool.query(
        'SELECT id, elo, nickname FROM players WHERE steam_id = $1::bigint',
        [steamId]
    );
    if (player.rows.length === 0) {
        const created = await pool.query(
            `INSERT INTO players (steam_id, nickname, elo, cp)
             VALUES ($1::bigint, $2, 1000, 0) RETURNING id, elo, nickname`,
            [steamId, 'Player_' + steamId.slice(-6)]
        );
        player = { rows: created.rows };
    }
    const me = player.rows[0];

    const srvResult = await pool.query(
        `SELECT * FROM servers ORDER BY id LIMIT 1`
    );
    if (srvResult.rows.length === 0) throw new Error('No servers');
    const srv = srvResult.rows[0];

    const m = await pool.query(
        `INSERT INTO matches (mode, status, server_id, map_name, created_at, started_at)
         VALUES ('5v5', 'live', $1, 'de_dust2', NOW(), NOW()) RETURNING id`,
        [srv.id]
    );
    const matchId = m.rows[0].id;

    await pool.query(
        `INSERT INTO match_players (match_id, player_id, team, elo_before)
         VALUES ($1, $2, 'ct', $3)`,
        [matchId, me.id, me.elo]
    );

    await pool.query(
        `UPDATE servers SET status = 'in_use', current_match_id = $1 WHERE id = $2`,
        [matchId, srv.id]
    );

    const rcon = require('./rcon');
    await rcon.sendRconCommand(srv, 'sv_password ""');
    await rcon.sendRconCommand(srv, 'mp_warmup_end');
    await rcon.sendRconCommand(srv, 'bot_kick all');
    await new Promise(r => setTimeout(r, 500));
    for (let i = 0; i < 4; i++) {
        await rcon.sendRconCommand(srv, 'bot_add_ct');
    }
    for (let i = 0; i < 5; i++) {
        await rcon.sendRconCommand(srv, 'bot_add_t');
    }

    console.log(`[SANDBOX] Match #${matchId} start na ${srv.ip}:${srv.port}`);
    return { matchId, ip: srv.ip, port: srv.port };
}

module.exports = { start, tryCreateMatch, startSandboxWatcher, createSandboxMatch, startSandboxMatch };
