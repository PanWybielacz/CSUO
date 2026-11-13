// D:\supremacy\scripts\import-skins.js
// Import skinów + loot tables z ByMykel CSGO-API do PostgreSQL
//
// Uruchomienie:  node scripts/import-skins.js [--wipe]
// Wymaga:        .env w D:\supremacy z DB_*

require('dotenv').config();
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const LEGACY_PAINT_KITS = new Set(
  fs.readFileSync(path.join(__dirname, '..', 'legacy_paints.txt'), 'utf8')
    .split(/\r?\n/)
    .map(value => Number.parseInt(value.trim(), 10))
    .filter(value => Number.isInteger(value) && value > 0)
);
if (LEGACY_PAINT_KITS.size === 0) {
  throw new Error('The CS:GO Legacy paint kit allowlist is empty; refusing to import skins.');
}

const API_BASE = 'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en';
const SKINS_URL = `${API_BASE}/skins.json`;
const CRATES_URL = `${API_BASE}/crates.json`;

// ─────────────────────────────────────────────
// Kategorie ByMykel → nasze kategorie w bazie
// ─────────────────────────────────────────────
// API zwraca: Gloves, Rifles, Knives, SMGs, Pistols, Heavy, Equipment
// Mapujemy na nasze: gloves, rifle, knife, smg, pistol, heavy, equipment
const CATEGORY_MAP = {
  'gloves': 'gloves',
  'rifles': 'rifle',
  'knives': 'knife',
  'smgs': 'smg',
  'pistols': 'pistol',
  'heavy': 'heavy',
  'equipment': 'equipment',
};

// Wykluczone wzorce w nazwach (patterny specjalne — trzymamy tylko bazową nazwę)
const EXCLUDE_NAME_REGEX = /\((Ruby|Sapphire|Black Pearl|Phase [1-4]|Emerald|Diamond Gemstone)\)/i;

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
});

// ─────────────────────────────────────────────
// HTTP fetch
// ─────────────────────────────────────────────
async function fetchJson(url) {
  if (typeof fetch === 'function') {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} dla ${url}`);
    return res.json();
  }
  const https = require('https');
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

// ─────────────────────────────────────────────
// Rarity: bierzemy z API "name" (np. "Covert", "Classified", "Restricted"...)
// ─────────────────────────────────────────────
function mapRarity(rarityObj) {
  if (!rarityObj) return null;
  // rarity.name to np. "Covert", "Classified", "Restricted", "Mil-Spec Grade", "Industrial Grade", "Consumer Grade", "Extraordinary"
  const name = rarityObj.name || '';
  if (!name) return null;

  // Normalizujemy do krótkich nazw używanych w CS:GO
  const normalized = name
    .replace(/\s*Grade$/i, '')
    .trim();

  // Extraordinary = gloves rarity (najwyższa kategoria)
  if (normalized.toLowerCase() === 'extraordinary') return 'Extraordinary';

  return normalized;
}

// ─────────────────────────────────────────────
// Główna logika
// ─────────────────────────────────────────────
async function main() {
  const wipe = process.argv.includes('--wipe');
  const client = await pool.connect();

  try {
    if (wipe) {
      console.log('⚠️  --wipe: czyszczę tabele skins i case_loot...');
      await client.query('TRUNCATE case_loot RESTART IDENTITY CASCADE');
      await client.query('TRUNCATE skins RESTART IDENTITY CASCADE');
    }

    // ── 1) pobierz dane ──────────────────────
    console.log('⬇️  Pobieram skins.json z ByMykel...');
    const skinsRaw = await fetchJson(SKINS_URL);
    console.log(`   → ${skinsRaw.length} skinów w API`);

    console.log('⬇️  Pobieram crates.json z ByMykel...');
    const cratesRaw = await fetchJson(CRATES_URL);
    console.log(`   → ${cratesRaw.length} skrzynek w API`);

    // ── 2) filtruj skiny ─────────────────────
    const skins = skinsRaw.filter((s) => {
      const catRaw = (s.category?.name || '').toLowerCase();
      if (!CATEGORY_MAP[catRaw]) return false;
      if (EXCLUDE_NAME_REGEX.test(s.name || '')) return false;
      const paintKit = Number.parseInt(s.paint_index, 10);
      return Number.isInteger(paintKit) && LEGACY_PAINT_KITS.has(paintKit);
    });
    console.log(`   → ${skins.length} skinów po filtrze`);

    // ── 3) insert skins ──────────────────────
    console.log('💾 Wstawiam skiny do bazy...');
    let inserted = 0;
    const skinIdByApiId = new Map();

    for (const s of skins) {
      const name = s.name;
      const description = s.description || null;
      const rarity = mapRarity(s.rarity);
      const paintKit = s.paint_index ? parseInt(s.paint_index, 10) : null;
      const weapon = s.weapon?.name || null;
      const catRaw = (s.category?.name || '').toLowerCase();
      const category = CATEGORY_MAP[catRaw] || null;
      const imageUrl = s.image || null;
      const minFloat = s.min_float != null ? parseFloat(s.min_float) : 0;
      const maxFloat = s.max_float != null ? parseFloat(s.max_float) : 1;

      try {
                const weaponId = s.weapon?.weapon_id || null;

        const res = await client.query(
          `INSERT INTO skins
             (name, description, rarity, paint_kit, weapon, weapon_id, category, image_url, min_float, max_float)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (name) DO UPDATE SET
             description = EXCLUDED.description,
             rarity      = EXCLUDED.rarity,
             paint_kit   = EXCLUDED.paint_kit,
             weapon      = EXCLUDED.weapon,
             weapon_id   = EXCLUDED.weapon_id,
             category    = EXCLUDED.category,
             image_url   = EXCLUDED.image_url,
             min_float   = EXCLUDED.min_float,
             max_float   = EXCLUDED.max_float
           RETURNING id`,
          [name, description, rarity, paintKit, weapon, weaponId, category, imageUrl, minFloat, maxFloat]
        );
        skinIdByApiId.set(s.id, res.rows[0].id);
        inserted++;
      } catch (err) {
        console.warn(`   ⚠️  błąd insertu "${name}": ${err.message}`);
      }

      if (inserted % 500 === 0 && inserted > 0) {
        console.log(`   ... ${inserted}/${skins.length}`);
      }
    }
    console.log(`   ✅ Wstawiono/zaktualizowano ${inserted} skinów`);

    // ── 4) loot tables ───────────────────────
    console.log('🔗 Buduję loot tables (case_loot)...');

    let lootInserted = 0;
    let lootSkipped = 0;
    let cratesProcessed = 0;

    for (const crate of cratesRaw) {
      let defIndex = null;
      if (crate.def_index != null) {
        defIndex = parseInt(crate.def_index, 10);
      } else if (crate.id) {
        const m = String(crate.id).match(/(\d+)/);
        if (m) defIndex = parseInt(m[1], 10);
      }
      if (!defIndex || Number.isNaN(defIndex)) {
        lootSkipped++;
        continue;
      }

      const storeCheck = await client.query(
        'SELECT 1 FROM store_items WHERE def_index = $1 LIMIT 1',
        [defIndex]
      );
      if (storeCheck.rowCount === 0) {
        lootSkipped++;
        continue;
      }

      cratesProcessed++;

      const contains = Array.isArray(crate.contains) ? crate.contains : [];
      const containsRare = Array.isArray(crate.contains_rare) ? crate.contains_rare : [];
      const allItems = [...contains, ...containsRare];

      for (const apiSkin of allItems) {
        const ourSkinId = skinIdByApiId.get(apiSkin.id);
        if (!ourSkinId) continue;

        const rarity = mapRarity(apiSkin.rarity);

        try {
          await client.query(
            `INSERT INTO case_loot (case_def_index, skin_id, rarity)
             VALUES ($1, $2, $3)
             ON CONFLICT (case_def_index, skin_id) DO NOTHING`,
            [defIndex, ourSkinId, rarity]
          );
          lootInserted++;
        } catch (err) {
          console.warn(`   ⚠️  loot insert def=${defIndex} skin=${ourSkinId}: ${err.message}`);
        }
      }
    }

    console.log(`   ✅ Przetworzono ${cratesProcessed} skrzynek, dodano ${lootInserted} wpisów loot`);
    console.log(`   ℹ️  Pominięto ${lootSkipped} skrzynek (brak w store_items)`);

    // ── 5) podsumowanie ─────────────────────
    const summary = await client.query(`
      SELECT
        (SELECT COUNT(*) FROM skins) AS skins_total,
        (SELECT COUNT(*) FROM case_loot) AS case_loot_total,
        (SELECT COUNT(DISTINCT case_def_index) FROM case_loot) AS cases_with_loot
    `);
    console.log('\n📊 PODSUMOWANIE:');
    console.table(summary.rows[0]);

    // Rozbicie per kategoria
    const cats = await client.query(`
      SELECT category, COUNT(*) FROM skins GROUP BY category ORDER BY COUNT(*) DESC
    `);
    console.log('\n📊 Skiny per kategoria:');
    console.table(cats.rows);

  } catch (err) {
    console.error('❌ BŁĄD:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
