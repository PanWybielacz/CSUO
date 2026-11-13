// D:\supremacy\scripts\populate-operation-boxes.js
// Napełnia operation_box_loot skinami z bazy (bez noży/gloves)

require('dotenv').config();
const { Pool } = require('pg');
const { legacyPaintSql, legacyWeaponSql } = require('../legacy-catalog');

const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
});

// Mapowanie box_id → jaki rarity i ile skinów losowo
const BOX_FILL = {
    1: { rarity: ['Mil-Spec'],               count: 100 }, // Bronze
    2: { rarity: ['Restricted'],             count: 80  }, // Silver
    3: { rarity: ['Classified'],             count: 50  }, // Gold
    4: { rarity: ['Covert'],                 count: 40  }, // Platinum
    5: { rarity: ['Covert', 'Extraordinary'], count: 30 }  // Diamond — Covert + rzadkie (bez noży bo noże mają kategorię knife)
};

(async () => {
    console.log('🎁 Napełniam loot tables skrzynek operacji...\n');

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        for (const [boxId, cfg] of Object.entries(BOX_FILL)) {
            // Wyczyść istniejące wpisy
            await client.query('DELETE FROM operation_box_loot WHERE box_id = $1', [boxId]);

            // Pobierz skiny z bazy — BEZ noży i rękawic
            const skins = await client.query(
                `SELECT id, name, rarity FROM skins
                 WHERE category NOT IN ('knife', 'gloves')
                   AND ${legacyPaintSql()}
                   AND ${legacyWeaponSql()}
                   AND rarity = ANY($1::text[])
                 ORDER BY RANDOM()
                 LIMIT $2`,
                [cfg.rarity, cfg.count]
            );

            if (skins.rows.length === 0) {
                console.log(`⚠️  Box ${boxId}: brak skinów dla rarity ${cfg.rarity.join(', ')}`);
                continue;
            }

            // Wstaw do loot table
            for (const s of skins.rows) {
                await client.query(
                    `INSERT INTO operation_box_loot (box_id, skin_id)
                     VALUES ($1, $2)
                     ON CONFLICT DO NOTHING`,
                    [boxId, s.id]
                );
            }

            console.log(`✅ Box ${boxId}: dodano ${skins.rows.length} skinów (rarity: ${cfg.rarity.join(', ')})`);
        }

        await client.query('COMMIT');
        console.log('\n🎉 Gotowe!');

        // Podsumowanie
        const summary = await client.query(`
            SELECT b.id, b.name, COUNT(obl.id)::int AS loot_count
            FROM operation_boxes b
            LEFT JOIN operation_box_loot obl ON obl.box_id = b.id
            GROUP BY b.id, b.name
            ORDER BY b.id
        `);
        console.table(summary.rows);

    } catch (e) {
        await client.query('ROLLBACK');
        console.error('❌ Błąd:', e.message);
    } finally {
        client.release();
        await pool.end();
    }
})();
