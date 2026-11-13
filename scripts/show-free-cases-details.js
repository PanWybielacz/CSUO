const fs = require('fs');
require('dotenv').config();
const { Pool } = require('pg');
const ITEMS_GAME = 'D:\\Programy\\Steam\\steamapps\\common\\csgo legacy\\csgo\\scripts\\items\\items_game.txt';

(async () => {
    const content = fs.readFileSync(ITEMS_GAME, 'utf8');
    const positions = [];
    const regex = /"(\d{4})"\s*\{/g;
    let m;
    while ((m = regex.exec(content)) !== null) {
        positions.push({ defIndex: parseInt(m[1], 10), start: m.index + m[0].length - 1 });
    }

    const cases = [];
    for (const pos of positions) {
        let depth = 1, i = pos.start + 1;
        while (i < content.length && depth > 0) {
            if (content[i] === '{') depth++;
            else if (content[i] === '}') depth--;
            i++;
        }
        const body = content.substring(pos.start, i);
        if (!body.includes('"weapon_case')) continue;

        const get = (key) => {
            const r = body.match(new RegExp(`"${key}"\\s*"([^"]+)"`));
            return r ? r[1] : '?';
        };

        cases.push({
            defIndex: pos.defIndex,
            name: get('name'),
            itemName: get('item_name'),
            image: get('image_inventory'),
            model: get('model_player'),
            souvenir: body.toLowerCase().includes('souvenir'),
        });
    }

    const pool = new Pool({
        host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
        user: process.env.DB_USER, password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
    });
    const res = await pool.query('SELECT def_index FROM store_items');
    const used = new Set(res.rows.map(r => r.def_index));

    console.log('\n📦 Wolne skrzynki w VPK — szczegóły:\n');
    for (const c of cases) {
        if (used.has(c.defIndex)) continue;
        if (c.souvenir) continue;
        // Tylko 4-cyfrowe weapon cases
        if (c.defIndex < 4000 || c.defIndex > 4999) continue;
        console.log(`[${c.defIndex}] ${c.name}`);
        console.log(`   image: ${c.image}`);
        console.log(`   model: ${c.model}`);
        console.log('');
    }

    await pool.end();
})();