// Restore the website's active operation label and retire the custom Blackout case catalog.
// Player balances, mission progress, inventories, and historic rows are intentionally preserved.
require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
});

async function main() {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const riptide = await client.query(
            `SELECT id FROM operations WHERE LOWER(name) LIKE '%riptide%' ORDER BY id LIMIT 1 FOR UPDATE`
        );
        const blackout = await client.query(
            `SELECT id FROM operations WHERE LOWER(name) LIKE '%blackout%' ORDER BY id LIMIT 1 FOR UPDATE`
        );
        let operationId = riptide.rows[0]?.id;

        if (!operationId && blackout.rows[0]) {
            operationId = blackout.rows[0].id;
            await client.query(
                `UPDATE operations SET name = 'Operation Riptide',
                 description = 'The original CS:GO Legacy Operation Riptide. Earn stars and claim operation rewards.'
                 WHERE id = $1`, [operationId]
            );
        } else if (!operationId) {
            const inserted = await client.query(
                `INSERT INTO operations (name, description, pass_price_cp, is_active, display_order)
                 VALUES ('Operation Riptide', 'The original CS:GO Legacy Operation Riptide. Earn stars and claim operation rewards.', 0, TRUE, 1)
                 RETURNING id`
            );
            operationId = inserted.rows[0].id;
        } else {
            await client.query(
                `UPDATE operations SET name = 'Operation Riptide',
                 description = 'The original CS:GO Legacy Operation Riptide. Earn stars and claim operation rewards.',
                 is_active = TRUE WHERE id = $1`, [operationId]
            );
        }

        await client.query(
            `UPDATE operations SET is_active = FALSE
             WHERE LOWER(name) LIKE '%blackout%' AND id <> $1`, [operationId]
        );

        const retired = await client.query(
            `UPDATE operation_boxes SET is_active = FALSE
             WHERE def_index BETWEEN 5101 AND 5108 OR LOWER(name) LIKE 'blackout %'`
        );
        await client.query('COMMIT');
        console.log(`Operation Riptide is active (id ${operationId}); retired ${retired.rowCount} Blackout cases.`);
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('[RIPTIDE RESTORE]', error.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

main();
