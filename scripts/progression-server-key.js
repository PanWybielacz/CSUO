'use strict';

// Run only when a real CSUO game server has been registered in `servers`.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const pool = require('../db');
const { createProgression } = require('../progression');

async function main() {
    const serverId = Number(process.argv[2]);
    if (!Number.isSafeInteger(serverId) || serverId < 1) throw new Error('Usage: node scripts/progression-server-key.js SERVER_ID');
    const server = await pool.query('SELECT id FROM servers WHERE id=$1', [serverId]);
    if (!server.rows.length) throw new Error('Register the real CSUO game server first.');
    const service = createProgression({ pool });
    await service.ensureSchema();
    const existing = await pool.query('SELECT server_id FROM csuo_result_servers WHERE server_id=$1', [serverId]);
    if (existing.rows.length) throw new Error('This server already has a key. Reuse its private configuration file.');
    const file = path.resolve(__dirname, '..', 'private', `progression-server-${serverId}.json`);
    const key = crypto.randomBytes(32).toString('hex');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ serverId, header: 'X-CSUO-Server-Key', key }, null, 2), { flag: 'wx', mode: 0o600 });
    await pool.query('INSERT INTO csuo_result_servers(server_id,key_hash) VALUES($1,$2)',
        [serverId, crypto.createHash('sha256').update(key).digest('hex')]);
    console.log(`Private server credential saved to ${file}. Never ship it with the launcher or public files.`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());
