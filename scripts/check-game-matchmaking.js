'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { createSimulator, authenticateLocalGame, registerGameMatchmaking } = require('../game-matchmaking');

(async () => {
    let time = Date.now();
    const user = { steamId: '76561198000000000', token: 'a'.repeat(64) };
    const service = createSimulator({ now: () => time, choose: () => 0 });
    const started = service.start(user, { mode: 'competitive', maps: 'mg_de_mirage,mg_de_inferno,;quit' });
    assert.equal(started.state, 'searching');
    assert.deepEqual(started.maps, ['de_mirage', 'de_inferno']);
    assert.equal(started.ranked, false);
    assert.equal(service.start(user, { mode: 'competitive', maps: 'de_nuke' }).id, started.id);
    assert.throws(() => service.action(user, 'accept', started.id), /no longer available/);
    time += 12000;
    assert.equal(service.status(user).state, 'found');
    assert.equal(service.action(user, 'accept', started.id).state, 'ready');
    const ready = service.action(user, 'accept', started.id);
    assert.equal(ready.launchSeconds, 3); // Retry does not restart the countdown.
    assert.throws(() => service.action(user, 'launch', started.id), /Wait until/);
    time += 3000;
    assert.equal(service.action(user, 'launch', started.id).state, 'launched');
    assert.equal(service.action(user, 'launch', started.id).state, 'launched');
    const second = service.start(user, { mode: 'competitive', maps: 'de_nuke' });
    assert.notEqual(second.id, started.id);
    assert.throws(() => service.action(user, 'cancel', started.id), /no longer active/);
    assert.equal(service.action(user, 'cancel', second.id).state, 'cancelled');
    time += 15000;
    assert.equal(service.status(user).state, 'cancelled');
    const timeout = service.start(user, { mode: 'competitive', maps: 'de_dust2' });
    time += 12000; assert.equal(service.status(user).state, 'found');
    time += 20000; assert.equal(service.status(user).state, 'expired');
    assert.throws(() => service.action(user, 'accept', timeout.id), /no longer available/);
    service.start(user, { mode: 'competitive', maps: 'de_dust2' });
    time += 36000; assert.equal(service.status(user).state, 'expired');
    assert.equal(service.status({ ...user, token: 'b'.repeat(64) }).state, 'idle');
    assert.throws(() => service.start(user, { mode: 'competitive', maps: 'de_fake;quit' }), /Select/);
    assert.throws(() => service.start(user, { mode: 'casual', maps: 'de_dust2' }), /Competitive only/);

    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'csuo-mm-test-'));
    let http;
    try {
        const sessionDir = path.join(root, 'sessions');
        await fs.mkdir(sessionDir);
        const credentials = { ...user, token: crypto.randomBytes(32).toString('hex'), expiresAt: Math.floor(Date.now() / 1000) + 3600 };
        await fs.writeFile(path.join(sessionDir, user.steamId + '.json'), JSON.stringify(credentials));
        const fake = { socket: { remoteAddress: '127.0.0.1' }, get: key => key === 'X-CSUO-SteamID' ? user.steamId : credentials.token };
        assert.equal((await authenticateLocalGame(fake, sessionDir)).steamId, user.steamId);
        await assert.rejects(authenticateLocalGame({ ...fake, socket: { remoteAddress: '10.0.0.2' } }, sessionDir), /local CSUO/);
        await assert.rejects(authenticateLocalGame({ ...fake, get: key => key === 'X-CSUO-SteamID' ? user.steamId : '0'.repeat(64) }, sessionDir), /expired/);
        await assert.rejects(authenticateLocalGame(fake, sessionDir, Date.now() + 7200000), /expired/);
        let allowed = true, banned = false;
        const app = express();
        app.use(express.urlencoded({ extended: false }));
        registerGameMatchmaking(app, { gcDir: root, getWhitelistStatus: async () => ({ allowed }),
            pool: { query: async sql => {
                // A test queue may read access, but must never write rank/items/results.
                assert.equal(sql, 'SELECT is_banned FROM players WHERE steam_id = $1');
                return { rows: [{ is_banned: banned }] };
            } } });
        http = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
        const base = 'http://127.0.0.1:' + http.address().port + '/api/game/matchmaking';
        const headers = { 'X-CSUO-SteamID': user.steamId, 'X-CSUO-Session': credentials.token, 'Content-Type': 'application/x-www-form-urlencoded' };
        assert.equal((await fetch(base)).status, 401);
        let res = await fetch(base + '/start', { method: 'POST', headers, body: 'mode=competitive&maps=mg_de_mirage' });
        assert.equal(res.status, 200);
        const entry = await res.json(); assert.equal(entry.state, 'searching');
        res = await fetch(base + '/cancel', { method: 'POST', headers, body: new URLSearchParams({ id: entry.id }) });
        assert.equal((await res.json()).state, 'cancelled');
        allowed = false; res = await fetch(base, { headers }); assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'NOT_WHITELISTED');
        allowed = true; banned = true; res = await fetch(base, { headers }); assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'ACCOUNT_RESTRICTED');
        console.log('PASS: search / duplicate start / cancel / accept / timeout / Match Ready / launch / session auth / whitelist / ban / no rank or inventory writes.');
    } finally {
        if (http) await new Promise(resolve => http.close(resolve));
        if (!root.startsWith(path.join(os.tmpdir(), 'csuo-mm-test-'))) throw new Error('Unsafe test cleanup path');
        await fs.rm(root, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
