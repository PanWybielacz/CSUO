const fs = require('fs');
require('dotenv').config();
const { Pool } = require('pg');

const ITEMS_GAME = 'D:\\Programy\\Steam\\steamapps\\common\\csgo legacy\\csgo\\scripts\\items\\items_game.txt';

(async () => {
    const content = fs.readFileSync(ITEMS_GAME, 'utf8');

    // Skanujemy wszystkie bloki "NNNN" { ... }
    const positions = [];
    const regex = /"(\d{4})"\s*\{/g;
    let m;
    while ((m = regex.exec(content)) !== null) {
        positions.push({ defIndex: parseInt(m[1], 10), start: m.index + m[0].length - 1 });
    }

    const cases = [];
    for (const pos of positions) {
        // Znajdź zamykający }
        let depth = 1;
        let i = pos.start + 1;
        while (i < content.length && depth > 0) {
            if (content[i] === '{') depth++;
            else if (content[i] === '}') depth--;
            i++;
        }
        const body = content.substring(pos.start, i);

        if (body.includes('"weapon_case')) {
            const nameM = body.match(/"item_name"\s*"([^"]+)"/);
            const shortM = body.match(/"name"\s*"([^"]+)"/);
            const isSouvenir = body.toLowerCase().includes('souvenir')
                || (nameM && nameM[1].toLowerCase().includes('souvenir'));
            cases.push({
                defIndex: pos.defIndex,
                itemName: nameM ? nameM[1] : '?',
                shortName: shortM ? shortM[1] : '?',
                isSouvenir,
            });
        }
    }

    const pool = new Pool({
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
    });
    const res = await pool.query('SELECT def_index FROM store_items');
    const used = new Set(res.rows.map(r => r.def_index));

    // Wolne, NIE-souvenir, regularne (crate_*)
    const free = cases
        .filter(c => !used.has(c.defIndex) && !c.isSouvenir
                  && c.shortName.startsWith('crate_')
                  && !c.shortName.includes('souvenir'))
        .sort((a, b) => a.defIndex - b.defIndex);

    console.log(`\n📦 Wolne ZWYKŁE skrzynki (nie souvenir):\n`);
    for (const c of free) {
        console.log(`  ${c.defIndex}  ${c.shortName.padEnd(40)} (${c.itemName})`);
    }
    console.log(`\n📊 Razem: ${free.length}`);

    await pool.end();
})();