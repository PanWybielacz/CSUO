'use strict';

// Integration check against an explicitly selected disposable PostgreSQL instance.
// Never uses .env, the real players table, or the live game directory.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const express = require('express');
const { createProgression, profileView, weekKey } = require('../progression');

async function main() {
    if (!process.env.CSUO_TEST_DATABASE_URL) throw new Error('Set CSUO_TEST_DATABASE_URL to a disposable database.');
    const schema = `progression_test_${process.pid}`;
    const admin = new Pool({ connectionString: process.env.CSUO_TEST_DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new Pool({ connectionString: process.env.CSUO_TEST_DATABASE_URL, options: `-c search_path=${schema}` });
    const gcDir = await fs.mkdtemp(path.join(os.tmpdir(), 'csuo-progression-'));
    let http;
    let now = new Date('2026-11-05T16:00:00Z');
    try {
        await pool.query(await fs.readFile(path.join(__dirname, '..', 'schema.sql'), 'utf8'));
        await pool.query(`ALTER TABLE players ADD COLUMN cp NUMERIC NOT NULL DEFAULT 0,
            ADD COLUMN total_cp_earned NUMERIC NOT NULL DEFAULT 0;
            CREATE TABLE cp_transactions(id SERIAL PRIMARY KEY, player_id INTEGER, amount NUMERIC, reason TEXT);
            INSERT INTO servers(name,ip,region,rcon_password) VALUES('TEST ONLY','127.0.0.1','eu','test');`);
        const service = createProgression({ pool, gcDir, now: () => now,
            afterMatch: client => client.query('SELECT nonexistent_optional_mission_column') });
        await service.ensureSchema();
        const token = crypto.randomBytes(32).toString('hex');
        await pool.query('INSERT INTO csuo_result_servers(server_id,key_hash) VALUES(1,$1)',
            [crypto.createHash('sha256').update(token).digest('hex')]);
        assert.equal(await service.authenticate(token), 1);
        await assert.rejects(service.authenticate('wrong'), error => error.status === 401);
        const ids = [];
        for (let i = 0; i < 10; i++) {
            const { rows } = await pool.query("INSERT INTO players(steam_id,nickname) VALUES($1,'TEST ONLY') RETURNING id",
                [`7656119800000000${i}`]);
            ids.push(rows[0].id);
            await pool.query('INSERT INTO csuo_progression(player_id,total_xp,ranked_wins) VALUES($1,4900,9)', [ids[i]]);
        }
        async function makeMatch(status = 'live', elapsed = 600000) {
            const { rows } = await pool.query(`INSERT INTO matches(mode,status,server_id,started_at)
                VALUES('5v5',$1,1,$2) RETURNING id`, [status, new Date(now - elapsed)]);
            const matchId = rows[0].id;
            for (let i = 0; i < ids.length; i++) await pool.query(
                'INSERT INTO match_players(match_id,player_id,team) VALUES($1,$2,$3)', [matchId, ids[i], i < 5 ? 'ct' : 't']);
            return matchId;
        }
        const result = { winner: 'ct', scoreCT: 16, scoreT: 10 };
        const first = await makeMatch();
        await assert.rejects(service.settleMatch(first, 2, result), error => error.status === 403);
        const concurrent = await Promise.all([service.settleMatch(first, 1, result), service.settleMatch(first, 1, result)]);
        assert.equal(concurrent.filter(r => r.duplicate).length, 1);
        const settled = concurrent.find(r => !r.duplicate);
        assert.equal(settled.players[0].after.xp, 400);
        assert.equal(settled.players[0].after.level, 2);
        assert.equal(settled.players[0].after.wins, 10);
        assert.equal(settled.players[0].after.rank, 3);
        assert.equal(settled.players[5].after.rank, 0);
        assert.equal(settled.players[5].after.xp, 200);
        assert.equal(Number((await pool.query('SELECT count(*) FROM csuo_progression_drops')).rows[0].count), 10);
        assert.equal(Number((await pool.query('SELECT count(*) FROM cp_transactions')).rows[0].count), 10);
        await assert.rejects(service.settleMatch(first, 1, { winner: 't', scoreCT: 10, scoreT: 16 }), e => e.status === 409);
        await service.flush();
        const profilePath = path.join(gcDir, 'progression', '76561198000000000.txt');
        assert.match(await fs.readFile(profilePath, 'utf8'), /^CSUO_PROFILE_V1 76561198000000000 1 2 400 3 10 1016 /);
        const queueDir = path.join(gcDir, 'progression', 'rewards', '76561198000000000');
        const firstDrop = (await fs.readdir(queueDir))[0];
        assert.match(await fs.readFile(path.join(queueDir, firstDrop), 'utf8'), /^CSUO_DROP_V1 76561198000000000 weekly-/);
        // Simulate a failed DB acknowledgement after writing a queue file: retry is byte-identical.
        const queued = await fs.readFile(path.join(queueDir, firstDrop), 'utf8');
        await pool.query('UPDATE csuo_progression_drops SET queued_at=NULL');
        await service.flush();
        assert.equal(await fs.readFile(path.join(queueDir, firstDrop), 'utf8'), queued);
        await pool.query('UPDATE csuo_progression SET total_xp=9900');
        await service.settleMatch(await makeMatch(), 1, result);
        assert.equal(Number((await pool.query('SELECT count(*) FROM csuo_progression_drops')).rows[0].count), 10);
        now = new Date('2026-11-12T16:00:00Z');
        await pool.query('UPDATE csuo_progression SET total_xp=14900');
        await service.settleMatch(await makeMatch(), 1, result);
        assert.equal(Number((await pool.query('SELECT count(*) FROM csuo_progression_drops')).rows[0].count), 20);
        for (const badId of [await makeMatch('waiting'), await makeMatch('live', 1000)]) {
            await assert.rejects(service.settleMatch(badId, 1, result), error => error.status === 409);
        }
        const incomplete = await makeMatch();
        await pool.query('DELETE FROM match_players WHERE match_id=$1 AND player_id=$2', [incomplete, ids[9]]);
        await assert.rejects(service.settleMatch(incomplete, 1, result), error => error.status === 409);
        const app = express();
        app.use(express.json());
        service.registerRoutes(app);
        http = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
        const base = `http://127.0.0.1:${http.address().port}`;
        const unauthorized = await fetch(`${base}/api/matches/${first}/finish`, { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result) });
        assert.equal(unauthorized.status, 401);
        const publicProfile = await fetch(`${base}/api/progression/76561198000000000`);
        assert.equal(publicProfile.status, 200);
        assert.equal((await publicProfile.json()).level, 4);
        assert.equal(profileView({ total_xp: 205000, ranked_wins: 10, ranked_elo: 2800 }).level, 40);
        assert.equal(profileView({ ranked_wins: 10, ranked_elo: 2800 }).rank, 18);
        assert.equal(weekKey(new Date('2026-11-08T23:59:59Z')), '2026-11-02');
        assert.equal(weekKey(new Date('2026-11-09T00:00:00Z')), '2026-11-09');
        console.log('PASS: authenticated results, concurrency/replay, XP, ranks, weekly limits, file delivery, invalid matches, HTTP authorization.');
    } finally {
        if (http) await new Promise(resolve => http.close(resolve));
        await pool.end();
        await admin.query(`DROP SCHEMA ${schema} CASCADE`);
        await admin.end();
        const tempRoot = path.resolve(os.tmpdir()) + path.sep;
        if (!path.resolve(gcDir).startsWith(tempRoot) || !path.basename(gcDir).startsWith('csuo-progression-')) {
            throw new Error('Refusing cleanup outside the temporary test directory.');
        }
        await fs.rm(gcDir, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
