// D:\supremacy\scripts\update-prices.js
// Aktualizuje ceny skrzynek w store_items na podstawie aktualnych cen rynkowych (wrzesień 2026)
//
// Uruchomienie: node scripts/update-prices.js
// Wymaga: .env w D:\supremacy z DB_*

require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
});

// def_index → nowa cena w dolarach
const NEW_PRICES = {
    4001: 112,   // CS:GO Weapon Case
    4002: 46,    // eSports 2013 Case
    4003: 58,    // Operation Bravo Case
    4004: 21,    // CS:GO Weapon Case 2
    4005: 14,    // eSports 2013 Winter Case
    4009: 9,     // Winter Offensive Weapon Case
    4010: 13,    // CS:GO Weapon Case 3
    4011: 4,     // Operation Phoenix Weapon Case
    4017: 8,     // Huntsman Weapon Case
    4018: 8,     // Operation Breakout Weapon Case
    4019: 12,    // eSports 2014 Summer Case
    4029: 5,     // Operation Vanguard Weapon Case
    4061: 4,     // Chroma Case
    4089: 3,     // Chroma 2 Case
    4091: 2,     // Falchion Case
    4138: 2,     // Shadow Case
    4186: 3,     // Revolver Case
    4187: 3,     // Operation Wildfire Case
    4233: 3,     // Chroma 3 Case
    4236: 2,     // Gamma Case
    4281: 4,     // Gamma 2 Case
    4288: 11,    // Glove Case
    4351: 3,     // Spectrum Case
    4352: 28,    // Operation Hydra Case
    4403: 2,     // Spectrum 2 Case
    4471: 1,     // Clutch Case
    4482: 1,     // Horizon Case
    4548: 1,     // Danger Zone Case
    4598: 1,     // Prisma Case
    4620: 5,     // Shattered Web Case
    4668: 2,     // X-Ray P250 Package
    4669: 1,     // CS20 Case
    4695: 1,     // Prisma 2 Case
    4698: 1,     // Fracture Case
    4717: 6,     // Operation Broken Fang Case
    4747: 1,     // Snakebite Case
    4790: 9,     // Operation Riptide Case
    4818: 1,     // Dreams & Nightmares Case
    4846: 1,     // Recoil Case
    4880: 1,     // Revolution Case
    4882: 2,     // Anubis Collection Package
};

(async () => {
    console.log('🔄 Aktualizuję ceny skrzynek...\n');

    const client = await pool.connect();

    try {
        // Pobierz wszystkie skrzynki
        const all = await client.query(
            'SELECT id, def_index, name, price_cp FROM store_items ORDER BY def_index'
        );

        let updated = 0;
        let skipped = 0;

        for (const row of all.rows) {
            const newPrice = NEW_PRICES[row.def_index];

            if (newPrice === undefined) {
                console.log(`⚠️  ${row.name} (def_index ${row.def_index}) — brak ceny, pomijam`);
                skipped++;
                continue;
            }

            await client.query(
                'UPDATE store_items SET price_cp = $1 WHERE id = $2',
                [newPrice, row.id]
            );

            console.log(`✅ ${row.name}: ${row.price_cp} → ${newPrice}`);
            updated++;
        }

        console.log(`\n📊 Zaktualizowano ${updated} skrzynek, pominięto ${skipped}.`);

        // Podsumowanie
        const summary = await client.query(
            'SELECT MIN(price_cp) AS min, MAX(price_cp) AS max, AVG(price_cp)::int AS avg FROM store_items'
        );
        console.log('📈 Statystyki:', summary.rows[0]);
    } catch (err) {
        console.error('❌ Błąd:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
})();