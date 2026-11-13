// D:\supremacy\scripts\find-free-defindex.js
// Znajduje def_index skrzynek które są w items_game.txt (widoczne w CS:GO)
// ale NIE MA ich w store_items (można ich użyć dla custom skrzynki)

const fs = require('fs');
require('dotenv').config();
const { Pool } = require('pg');

const ITEMS_GAME = 'D:\\Programy\\Steam\\steamapps\\common\\csgo legacy\\csgo\\scripts\\items\\items_game.txt';

const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
});

(async () => {
    // 1) Wyciągamy wszystkie def_index skrzynek z items_game.txt
    const content = fs.readFileSync(ITEMS_GAME, 'utf8');

    // Szukamy bloków "XXXX" { ... "prefab" "weapon_case" ... }
    // RegEx: 4-cyfrowy def_index w cudzysłowach, potem { i gdzieś w bloku "weapon_case"
    const regex = /"(\d{4})"\s*\{([^}]*(?:\{[^}]*\})*[^}]*)\}/g;
    const vpkCases = new Set();
    let match;
    while ((match = regex.exec(content)) !== null) {
        const defIndex = parseInt(match[1], 10);
        const body = match[2];
        if (body.includes('"weapon_case')) {
            vpkCases.add(defIndex);
        }
    }

    console.log(`📦 Skrzynki w items_game.txt (VPK): ${vpkCases.size}`);

    // 2) Pobieramy def_index ze sklepu
    const res = await pool.query('SELECT def_index, name FROM store_items ORDER BY def_index');
    const storeIndices = new Set(res.rows.map(r => r.def_index));
    console.log(`🛒 Skrzynki w Twoim sklepie: ${storeIndices.size}`);

    // 3) Różnica: w VPK ale NIE w sklepie
    const free = [...vpkCases].filter(x => !storeIndices.has(x)).sort((a, b) => a - b);

    console.log(`\n✨ Wolne def_indexy (w VPK, nie w sklepie): ${free.length}`);
    console.log(free.join(', '));

    // 4) Sprawdzamy czy 6000 jest w VPK
    console.log(`\n❓ Czy 6000 jest w VPK? ${vpkCases.has(6000) ? 'TAK' : 'NIE'}`);

    await pool.end();
})();