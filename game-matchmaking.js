'use strict';

// Local development bridge. A remote dedicated-server transport can replace
// the simulator later; simulated sessions never enter ranked match tables.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MAPS = ['de_mirage', 'de_inferno', 'de_dust2', 'de_nuke', 'de_overpass', 'de_vertigo', 'de_ancient'];
function fail(status, code, message) { return Object.assign(new Error(message), { status, code }); }

function createSimulator({ now = Date.now, choose = n => crypto.randomInt(n), id = crypto.randomUUID } = {}) {
    const sessions = new Map();
    function advance(entry) {
        const time = now();
        if (time - entry.seenAt > 35000 && ['searching', 'found', 'ready'].includes(entry.state)) {
            entry.state = 'expired'; entry.reason = 'Your search expired. Please search again.';
        } else if (entry.state === 'searching' && time >= entry.foundAt) {
            entry.state = 'found'; entry.acceptUntil = time + 20000;
            entry.map = entry.maps[choose(entry.maps.length)];
        } else if (entry.state === 'found' && time >= entry.acceptUntil) {
            entry.state = 'expired'; entry.reason = 'The match was not accepted in time.';
        }
        entry.seenAt = time;
        return entry;
    }
    function view(entry) {
        if (!entry) return { state: 'idle', simulation: true, ranked: false, maps: MAPS };
        const time = now();
        return { id: entry.id, state: entry.state, simulation: true, ranked: false,
            serverName: 'CSUO Test Server', maps: entry.maps, map: entry.map || null,
            elapsedSeconds: Math.max(0, Math.floor((time - entry.startedAt) / 1000)),
            acceptSeconds: entry.state === 'found' ? Math.max(0, Math.ceil((entry.acceptUntil - time) / 1000)) : 0,
            launchSeconds: entry.state === 'ready' ? Math.max(0, Math.ceil((entry.launchAt - time) / 1000)) : 0,
            reason: entry.reason || '', expiresAt: time + 35000 };
    }
    function current(owner) {
        const entry = sessions.get(owner.steamId);
        if (entry && entry.token !== owner.token) { sessions.delete(owner.steamId); return null; }
        return entry ? advance(entry) : null;
    }
    function status(owner) { return view(current(owner)); }
    function start(owner, body) {
        const existing = current(owner);
        if (existing && ['searching', 'found', 'ready'].includes(existing.state)) return view(existing);
        if (body.mode !== 'competitive') throw fail(400, 'MODE_UNAVAILABLE', 'The test queue supports Competitive only.');
        const maps = [...new Set(String(body.maps || '').split(',').map(value => value.trim().replace(/^mg_/, '')).filter(value => MAPS.includes(value)))];
        if (!maps.length) throw fail(400, 'NO_MAP_SELECTED', 'Select Mirage, Inferno, Dust II, Nuke, Overpass, Vertigo or Ancient.');
        const time = now();
        const entry = { id: id(), token: owner.token, state: 'searching', maps, startedAt: time, seenAt: time, foundAt: time + 12000 };
        sessions.set(owner.steamId, entry);
        return view(entry);
    }
    function action(owner, actionName, searchId) {
        const entry = current(owner);
        if (!entry || entry.id !== searchId) throw fail(409, 'SEARCH_CHANGED', 'This search is no longer active.');
        if (actionName === 'cancel') {
            if (entry.state !== 'launched') entry.state = 'cancelled';
        } else if (actionName === 'accept') {
            if (entry.state === 'found') { entry.state = 'ready'; entry.launchAt = now() + 3000; }
            else if (entry.state !== 'ready') throw fail(409, 'MATCH_EXPIRED', 'This match is no longer available.');
        } else if (actionName === 'launch') {
            if (entry.state === 'ready' && now() >= entry.launchAt) entry.state = 'launched';
            else if (entry.state !== 'launched') throw fail(409, 'MATCH_NOT_READY', 'Wait until your match is ready.');
        } else throw fail(400, 'INVALID_ACTION', 'Unknown matchmaking action.');
        return view(entry);
    }
    function prune() { for (const [key, value] of sessions) if (now() - value.seenAt > 5 * 60000) sessions.delete(key); }
    return { status, start, action, prune };
}

async function authenticateLocalGame(req, sessionDir, now = Date.now()) {
    const address = req.socket?.remoteAddress;
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address))
        throw fail(403, 'LOCAL_TEST_ONLY', 'This test queue is available from the local CSUO client only.');
    const steamId = String(req.get('X-CSUO-SteamID') || '');
    const token = String(req.get('X-CSUO-Session') || '');
    if (!/^\d{17}$/.test(steamId) || !/^[a-f0-9]{64}$/.test(token))
        throw fail(401, 'SESSION_REQUIRED', 'Restart CSUO to reconnect your game session.');
    let saved;
    try { saved = JSON.parse(await fs.readFile(path.join(sessionDir, steamId + '.json'), 'utf8')); }
    catch { throw fail(401, 'SESSION_EXPIRED', 'Your game session has expired. Restart CSUO.'); }
    if (saved.steamId !== steamId || !/^[a-f0-9]{64}$/.test(saved.token || '') ||
        !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(saved.token)) ||
        !Number.isSafeInteger(saved.expiresAt) || saved.expiresAt * 1000 <= now || saved.expiresAt * 1000 > now + 12 * 3600000)
        throw fail(401, 'SESSION_EXPIRED', 'Your game session has expired. Restart CSUO.');
    return { steamId, token };
}

function registerGameMatchmaking(app, { gcDir, getWhitelistStatus, pool }) {
    const simulator = createSimulator();
    const router = require('express').Router();
    router.use(async (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        try {
            req.gameOwner = await authenticateLocalGame(req, path.join(gcDir, 'sessions'));
            const status = await getWhitelistStatus(req.gameOwner.steamId);
            if (status.unavailable) throw fail(503, 'ACCESS_UNAVAILABLE', 'CSUO could not verify your access. Please try again shortly.');
            if (!status.allowed) throw fail(403, 'NOT_WHITELISTED', 'You are not whitelisted. Connect Discord and get the Whitelisted role.');
            const player = await pool.query('SELECT is_banned FROM players WHERE steam_id = $1', [req.gameOwner.steamId]);
            if (!player.rows.length) throw fail(403, 'PROFILE_REQUIRED', 'Sign in through the CSUO launcher before joining matchmaking.');
            if (player.rows[0].is_banned) throw fail(403, 'ACCOUNT_RESTRICTED', 'Your CSUO account is restricted. Contact a server administrator.');
            next();
        } catch (error) { next(error); }
    });
    router.get('/', (req, res) => res.json(simulator.status(req.gameOwner)));
    router.post('/start', (req, res) => res.json(simulator.start(req.gameOwner, req.body || {})));
    for (const action of ['accept', 'cancel', 'launch'])
        router.post('/' + action, (req, res) => res.json(simulator.action(req.gameOwner, action, String(req.body?.id || ''))));
    router.use((error, _req, res, _next) => {
        if (!error.status) console.warn('[GAME MATCHMAKING]', error.message);
        res.status(error.status || 503).json({ code: error.code || 'SERVICE_UNAVAILABLE', error: error.status ? error.message : 'The CSUO matchmaking service is unavailable. Please try again.' });
    });
    app.use('/api/game/matchmaking', router);
    const cleanup = setInterval(() => simulator.prune(), 60000);
    cleanup.unref();
    return simulator;
}

module.exports = { createSimulator, authenticateLocalGame, registerGameMatchmaking, MAPS };
