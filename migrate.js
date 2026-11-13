const fs = require('fs');
const path = require('path');
const pool = require('./db');

async function migrate() {
    console.log('[MIGRATE] Wczytywanie schematu...');
    
    const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    
    try {
        await pool.query(schema);
        console.log('[MIGRATE] ✅ Schemat wgrany pomyślnie');
        
        // sprawdź czy tabele istnieją
        const result = await pool.query(`
            SELECT tablename FROM pg_tables 
            WHERE schemaname = 'public' 
            ORDER BY tablename
        `);
        
        console.log('[MIGRATE] Tabele w bazie:');
        result.rows.forEach(row => console.log('  -', row.tablename));
    } catch (err) {
        console.error('[MIGRATE] ❌ Błąd:', err.message);
        process.exit(1);
    }
    
    process.exit(0);
}

migrate();