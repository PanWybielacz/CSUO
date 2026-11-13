// Catalog matched by weapon + internal paint name against Valve's archived
// CS:GO schema (GameTracking-CSGO 64b7772ba263a87083c3979c769c5919aae78337).
// Never deletes skins or changes IDs/references. Run before restarting the API.
const fs = require('fs');
const path = require('path');
const pool = require('../db');
const skins = require('../data/csgo-legacy-skins.json');

(async () => {
    const client = await pool.connect();
    try {
        if (skins.length < 1500 || new Set(skins.map(s => s.name)).size !== skins.length) throw new Error('Invalid catalog');
        const backupDir = path.join(__dirname, '..', 'backups', `skins-db-${Date.now()}`);
        fs.mkdirSync(backupDir, { recursive: true });
        await client.query('BEGIN');
        await client.query('LOCK TABLE skins IN SHARE ROW EXCLUSIVE MODE');
        const before = await client.query('SELECT * FROM skins ORDER BY id');
        fs.writeFileSync(path.join(backupDir, 'skins.json'), JSON.stringify(before.rows, null, 2));
        await client.query('ALTER TABLE skins ADD COLUMN IF NOT EXISTS is_legacy_csgo BOOLEAN NOT NULL DEFAULT FALSE');
        await client.query('UPDATE skins SET is_legacy_csgo = FALSE WHERE is_legacy_csgo = TRUE');
        let added = 0;
        const names = new Set(before.rows.map(s => s.name));
        for (const s of skins) {
            await client.query(`INSERT INTO skins
                (name, description, rarity, paint_kit, weapon, weapon_id, category, image_url, min_float, max_float, is_legacy_csgo)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE)
                ON CONFLICT (name) DO UPDATE SET description=EXCLUDED.description, rarity=EXCLUDED.rarity,
                paint_kit=EXCLUDED.paint_kit, weapon=EXCLUDED.weapon, weapon_id=EXCLUDED.weapon_id,
                category=EXCLUDED.category, image_url=EXCLUDED.image_url, min_float=EXCLUDED.min_float,
                max_float=EXCLUDED.max_float, is_legacy_csgo=TRUE`,
            [s.name,s.description,s.rarity,s.paint_kit,s.weapon,s.weapon_id,s.category,s.image_url,s.min_float,s.max_float]);
            if (!names.has(s.name)) added++;
        }
        await client.query('COMMIT');
        console.log(JSON.stringify({ legacySkins: skins.length, added, updated: skins.length - added, backupDir }));
    } catch (error) {
        await client.query('ROLLBACK');
        console.error(error.message);
        process.exitCode = 1;
    } finally { client.release(); await pool.end(); }
})();
