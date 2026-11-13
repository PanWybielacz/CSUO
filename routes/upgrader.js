// D:\supremacy\routes\upgrader.js
// Endpointy upgradera — rejestrowane przez server.js

module.exports = function registerUpgrader(app, deps) {
    const {
        pool, marketPrices, CSGO_GC_INVENTORY_DIR,
        queueMarketplaceRemoval, appendMarketplaceReward,
        parseGameInventory, itemIconCatalog = { items: {} }, calculateSellPrice,
        musicKitItemDefIndex = 1314, ensureMarketplaceSchema,
    } = deps;
    const fs = require('fs');
    const path = require('path');
    const { isKnifeItem, legacyKnifeWeaponIds } = require('../legacy-catalog');
    const legacyTargetSql = () => 'is_legacy_csgo = TRUE';
    let outboxSchemaReady = null;

    const targetFloatFor = skin => {
        const minValue = skin.min_float == null ? 0 : Number(skin.min_float);
        const maxValue = skin.max_float == null ? 1 : Number(skin.max_float);
        const min = Number.isFinite(minValue) ? minValue : 0;
        const max = Number.isFinite(maxValue) ? maxValue : 1;
        return Math.min(max, Math.max(min, 0.20));
    };

    function wearFromFloat(value) {
        const f = Number.parseFloat(value) || 0;
        if (f < 0.07) return 'Factory New';
        if (f < 0.15) return 'Minimal Wear';
        if (f < 0.38) return 'Field-Tested';
        if (f < 0.45) return 'Well-Worn';
        return 'Battle-Scarred';
    }

    function gcRarity(rarity) {
        const values = {
            common: 1, consumer: 1,
            uncommon: 2, industrial: 2,
            rare: 3, 'mil-spec': 3, mil_spec: 3,
            mythical: 4, restricted: 4,
            legendary: 5, classified: 5,
            ancient: 6, covert: 6,
            immortal: 7,
            unusual: 99, extraordinary: 99,
        };
        return values[String(rarity || '').trim().toLowerCase()] || 1;
    }

    function isMusicKit(item) {
        return Number(item.music_index) > 0 || Number(item.def_index) === Number(musicKitItemDefIndex);
    }

    function rarityName(value) {
        const numeric = {
            0: 'Consumer', 1: 'Consumer', 2: 'Industrial', 3: 'Mil-Spec',
            4: 'Restricted', 5: 'Classified', 6: 'Covert', 7: 'Extraordinary', 99: 'Extraordinary',
        };
        if (Number.isFinite(Number(value)) && String(value).trim() !== '') return numeric[Number(value)] || 'Consumer';
        const named = {
            common: 'Consumer', consumer: 'Consumer', uncommon: 'Industrial', industrial: 'Industrial',
            rare: 'Mil-Spec', 'mil-spec': 'Mil-Spec', mythical: 'Restricted', restricted: 'Restricted',
            legendary: 'Classified', classified: 'Classified', ancient: 'Covert', covert: 'Covert',
            unusual: 'Extraordinary', extraordinary: 'Extraordinary',
        };
        return named[String(value || '').trim().toLowerCase()] || 'Consumer';
    }

    async function resolveSourceItem(item, { includePrice = true } = {}) {
        const defIndex = Number(item.def_index) || 0;
        const paintKit = Number(item.paint_kit) || 0;
        const catalogItem = itemIconCatalog.items?.[String(defIndex)] || {};
        let skin = null;
        let storeItem = null;
        if (paintKit > 0) {
            const result = await pool.query(`SELECT name, image_url, rarity, category, weapon
                FROM skins WHERE weapon_id = $1 AND paint_kit = $2 LIMIT 1`, [defIndex, paintKit]);
            skin = result.rows[0] || null;
        } else {
            const result = await pool.query(`SELECT si.name, si.image_url, si.price_cp::float8 AS store_price,
                    mp.market_price_usd::float8 AS market_price, mp.price_source
                FROM store_items si LEFT JOIN market_price_cache mp
                  ON mp.item_type = 'case' AND mp.item_key = si.def_index::text
                WHERE si.def_index = $1 LIMIT 1`, [defIndex]);
            storeItem = result.rows[0] || null;
        }

        const name = skin?.name || storeItem?.name || item.name || catalogItem.name || `Item #${defIndex}`;
        const imageUrl = skin?.image_url || storeItem?.image_url || item.image_url || catalogItem.image_url || null;
        const knife = paintKit > 0 && isKnifeItem({ def_index: defIndex, ...skin, name });
        const rarity = knife ? 'Covert' : rarityName(skin?.rarity ?? item.rarity);
        const statTrak = Number(item.kill_eater) > 0;
        const floatValue = Number.parseFloat(item.float_value) || 0;
        if (!includePrice) {
            return { name, imageUrl, rarity,
                category: knife ? 'knife' : (skin?.category || catalogItem.category || 'other'),
                value: null, source: '', statTrak, floatValue };
        }
        let value = null;
        let source = '';

        if (skin?.name) {
            try {
                const market = await marketPrices.getSkinMarketPrice(name, wearFromFloat(floatValue), statTrak);
                if (market && Number(market.price) > 0) {
                    value = Number(market.price);
                    source = market.source || 'Market';
                }
            } catch (error) {
                console.warn(`[UPGRADER] Skin price unavailable for ${name}: ${error.message}`);
            }
        } else if (storeItem) {
            const marketValue = Number(storeItem.market_price);
            const storeValue = Number(storeItem.store_price);
            if (Number.isFinite(marketValue) && marketValue > 0) {
                value = marketValue;
                source = storeItem.price_source || 'Market';
            } else if (Number.isFinite(storeValue) && storeValue > 0) {
                value = storeValue;
                source = 'CSUO Store estimate';
            }
        }

        if (!(Number.isFinite(value) && value > 0)) {
            value = typeof calculateSellPrice === 'function'
                ? Number(calculateSellPrice(rarity, floatValue, statTrak))
                : 1;
            source = 'CSUO virtual estimate';
        }
        value = Math.round(value * 100) / 100;
        return { name, imageUrl, rarity, category: knife ? 'knife' : (skin?.category || catalogItem.category || 'other'), value, source, statTrak, floatValue };
    }

    async function ensureUpgraderOutbox() {
        if (!outboxSchemaReady) {
            outboxSchemaReady = (async () => {
                await pool.query(`ALTER TABLE upgrader_history
                    ALTER COLUMN source_value TYPE NUMERIC(12,2) USING source_value::numeric(12,2),
                    ALTER COLUMN target_value TYPE NUMERIC(12,2) USING target_value::numeric(12,2),
                    ADD COLUMN IF NOT EXISTS mode VARCHAR(16) NOT NULL DEFAULT 'classic'`);
                await pool.query(`CREATE TABLE IF NOT EXISTS upgrader_outbox (
                    history_id INTEGER PRIMARY KEY REFERENCES upgrader_history(id) ON DELETE CASCADE,
                    steam_id VARCHAR(17) NOT NULL,
                    source_item_id BIGINT NOT NULL,
                    reward_payload JSONB,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    delivered_at TIMESTAMPTZ
                )`);
            })().catch(error => {
                outboxSchemaReady = null;
                throw error;
            });
        }
        await outboxSchemaReady;
    }

    async function flushUpgraderOutbox() {
        await ensureUpgraderOutbox();
        const pending = await pool.query(`SELECT history_id, steam_id, source_item_id, reward_payload
            FROM upgrader_outbox WHERE delivered_at IS NULL ORDER BY created_at LIMIT 50`);
        for (const row of pending.rows) {
            queueMarketplaceRemoval(row.steam_id, row.source_item_id);
            if (row.reward_payload) appendMarketplaceReward(row.steam_id, row.reward_payload);
            await pool.query('UPDATE upgrader_outbox SET delivered_at = NOW() WHERE history_id = $1 AND delivered_at IS NULL', [row.history_id]);
        }
    }

    const outboxTimer = setInterval(() => flushUpgraderOutbox().catch(error => console.warn('[UPGRADER] Outbox retry failed:', error.message)), 5000);
    outboxTimer.unref();

    // GET /api/upgrader/source/:steamId
    app.get('/api/upgrader/source/:steamId', async (req, res) => {
        try {
            const { steamId } = req.params;
            if (String(req.headers['x-steam-id'] || '') !== String(steamId)) {
                return res.status(401).json({ error: 'Sign in with Steam to use the upgrader' });
            }
            await marketPrices.ensureMarketPriceSchema();
            const jsonPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);

            if (!fs.existsSync(jsonPath)) return res.json([]);

            const data = parseGameInventory(fs.readFileSync(jsonPath, 'utf8'));

            const playerRow = await pool.query(
                'SELECT id FROM players WHERE steam_id = $1', [steamId]
            );
            let soldSet = new Set();
            if (playerRow.rows.length > 0) {
                const sold = await pool.query(
                    'SELECT item_id FROM player_sold_items WHERE player_id = $1',
                    [playerRow.rows[0].id]
                );
                soldSet = new Set(sold.rows.map(r => String(r.item_id)));
                const used = await pool.query(
                    'SELECT source_item_id AS item_id FROM upgrader_history WHERE player_id = $1',
                    [playerRow.rows[0].id]
                );
                for (const row of used.rows) soldSet.add(String(row.item_id));
                if (typeof ensureMarketplaceSchema === 'function') await ensureMarketplaceSchema();
                const listed = await pool.query(`SELECT item_id::text AS item_id FROM marketplace_listings
                    WHERE seller_id = $1 AND status = 'active'`, [playerRow.rows[0].id]);
                for (const row of listed.rows) soldSet.add(String(row.item_id));
            }

            const items = [];
            for (const item of data) {
                if (soldSet.has(String(item.item_id))) continue;
                if (isMusicKit(item)) continue;
                const details = await resolveSourceItem(item, { includePrice: false });
                items.push({
                    item_id: String(item.item_id),
                    def_index: item.def_index,
                    paint_kit: item.paint_kit,
                    name: details.name, image_url: details.imageUrl,
                    rarity: details.rarity, category: details.category,
                    float_value: details.floatValue,
                    pattern_seed: item.pattern_seed,
                    stat_trak: details.statTrak,
                    value: null,
                });
            }

            res.json(items);
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // A source value is fetched only when the player selects that item to avoid
    // requesting hundreds of Steam Market entries when opening the inventory.
    app.get('/api/upgrader/source/:steamId/:itemId/price', async (req, res) => {
        try {
            const { steamId, itemId } = req.params;
            if (String(req.headers['x-steam-id'] || '') !== String(steamId)) {
                return res.status(401).json({ error: 'Sign in with Steam to use the upgrader' });
            }
            await marketPrices.ensureMarketPriceSchema();
            const jsonPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
            if (!fs.existsSync(jsonPath)) return res.status(404).json({ error: 'Inventory not found' });
            const inventory = parseGameInventory(fs.readFileSync(jsonPath, 'utf8'));
            const item = inventory.find(entry => String(entry.item_id) === String(itemId));
            if (!item || isMusicKit(item)) return res.status(404).json({ error: 'Item not found in inventory or music kits are not supported' });
            const details = await resolveSourceItem(item);
            res.json({
                value: details.value, source: details.source,
                wear: wearFromFloat(details.floatValue),
            });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    // GET /api/upgrader/targets
    app.get('/api/upgrader/targets', async (req, res) => {
        try {
            await marketPrices.ensureMarketPriceSchema();
            const limit = Math.min(parseInt(req.query.limit) || 50, 200);
            const offset = Math.max(parseInt(req.query.offset) || 0, 0);
            const { category, rarity, search } = req.query;

            const where = [legacyTargetSql(), 'weapon_id IS NOT NULL AND weapon_id > 0'];
            const params = [];
            const knifeIdsSql = `ARRAY[${legacyKnifeWeaponIds.join(',')}]::int[]`;
            const isKnifeSql = `(weapon_id = ANY(${knifeIdsSql})
                OR LOWER(COALESCE(category, '')) LIKE '%knife%'
                OR LOWER(COALESCE(weapon, '')) LIKE '%bayonet%'
                OR LOWER(COALESCE(name, '')) LIKE '%knife |%'
                OR LOWER(COALESCE(name, '')) LIKE '%karambit |%')`;
            const effectiveRaritySql = `(CASE WHEN ${isKnifeSql}
                THEN 'covert' ELSE LOWER(COALESCE(rarity, '')) END)`;

            if (category) { params.push(category.toLowerCase()); where.push(`LOWER(category) = $${params.length}`); }
            if (rarity) {
                const rarityAliases = {
                    consumer: ['consumer', 'common'], industrial: ['industrial', 'uncommon'],
                    'mil-spec': ['mil-spec', 'mil_spec', 'rare'], restricted: ['restricted', 'mythical'],
                    classified: ['classified', 'legendary'], covert: ['covert', 'ancient'],
                    extraordinary: ['extraordinary', 'unusual'],
                };
                params.push(rarityAliases[rarity.toLowerCase()] || [rarity.toLowerCase()]);
                where.push(`${effectiveRaritySql} = ANY($${params.length}::text[])`);
            }
            if (search)   { params.push(`%${search}%`); where.push(`name ILIKE $${params.length}`); }

            const whereSql = 'WHERE ' + where.join(' AND ');

            const total = await pool.query(
                `SELECT COUNT(*)::int AS c FROM skins ${whereSql}`, params
            );

            const targetFloatSql = `LEAST(COALESCE(s.max_float, 1)::numeric, GREATEST(COALESCE(s.min_float, 0)::numeric, 0.20))`;
            const targetWearSql = `CASE WHEN ${targetFloatSql} < 0.07 THEN 'Factory New'
                WHEN ${targetFloatSql} < 0.15 THEN 'Minimal Wear'
                WHEN ${targetFloatSql} < 0.38 THEN 'Field-Tested'
                WHEN ${targetFloatSql} < 0.45 THEN 'Well-Worn'
                ELSE 'Battle-Scarred' END`;
            params.push(limit, offset);
            const result = await pool.query(
                `SELECT s.id, s.name, s.image_url,
                        CASE WHEN s.weapon_id = ANY(${knifeIdsSql})
                              OR LOWER(COALESCE(s.category, '')) LIKE '%knife%'
                              OR LOWER(COALESCE(s.weapon, '')) LIKE '%bayonet%'
                              OR LOWER(COALESCE(s.name, '')) LIKE '%knife |%'
                              OR LOWER(COALESCE(s.name, '')) LIKE '%karambit |%'
                             THEN 'Covert' ELSE s.rarity END AS rarity,
                        s.category, s.weapon,
                        s.min_float, s.max_float, ${targetFloatSql} AS target_float,
                        ${targetWearSql} AS target_wear,
                        mp.market_price_usd AS cached_market_value, mp.fetched_at AS market_updated_at,
                        mp.price_source AS market_source
                 FROM skins s
                 LEFT JOIN market_price_cache mp ON mp.item_type = 'skin'
                    AND mp.market_hash_name = s.name || ' (' || (${targetWearSql}) || ')'
                 ${whereSql}
                 ORDER BY s.name ASC
                 LIMIT $${params.length - 1} OFFSET $${params.length}`,
                params
            );

            const items = result.rows.map(r => ({ ...r, value: r.cached_market_value == null ? null : Number(r.cached_market_value) }));

            res.json({ total: total.rows[0].c, limit, offset, items });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.get('/api/upgrader/target-price/:skinId', async (req, res) => {
        try {
            await marketPrices.ensureMarketPriceSchema();
            const result = await pool.query(`SELECT id, name, min_float, max_float FROM skins WHERE id = $1 AND ${legacyTargetSql()} AND weapon_id > 0`, [req.params.skinId]);
            if (!result.rows.length) return res.status(404).json({ error: 'Target skin not found' });
            const skin = result.rows[0];
            const floatValue = targetFloatFor(skin);
            const wear = wearFromFloat(floatValue);
            const market = await marketPrices.getSkinMarketPrice(skin.name, wear, false);
            if (!market) return res.status(503).json({ error: 'No price found on Steam or SkinCash for this skin variant' });
            res.json({ id: skin.id, value: Number(market.price), market_updated_at: market.fetchedAt, wear, float_value: floatValue, source: market.source });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    // POST /api/upgrader/spin
    app.post('/api/upgrader/spin', async (req, res) => {
        const { steamId, sourceItemId, targetSkinId } = req.body;
        const mode = String(req.body.mode || 'classic').toLowerCase();
        if (!steamId || !sourceItemId || !targetSkinId) {
            return res.status(400).json({ error: 'steamId, sourceItemId, targetSkinId required' });
        }
        if (String(req.headers['x-steam-id'] || '') !== String(steamId)) {
            return res.status(401).json({ error: 'Sign in with Steam to use the upgrader' });
        }
        if (!['classic', 'circle', 'quick'].includes(mode)) {
            return res.status(400).json({ error: 'Unknown upgrader mode' });
        }

        let client = null;
        let transactionOpen = false;
        try {
            await marketPrices.ensureMarketPriceSchema();
            await ensureUpgraderOutbox();
            if (typeof ensureMarketplaceSchema === 'function') await ensureMarketplaceSchema();
            const player = await pool.query('SELECT id FROM players WHERE steam_id = $1', [steamId]);
            if (player.rows.length === 0) {
                return res.status(404).json({ error: 'Player not found' });
            }
            const playerId = player.rows[0].id;

            const alreadyUsed = await pool.query(
                'SELECT 1 FROM upgrader_history WHERE player_id = $1 AND source_item_id = $2 LIMIT 1',
                [playerId, sourceItemId]
            );
            if (alreadyUsed.rows.length) {
                return res.status(409).json({ error: 'This item has already been used in the upgrader' });
            }

            const jsonPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
            if (!fs.existsSync(jsonPath)) {
                return res.status(404).json({ error: 'Inventory not found' });
            }
            const invData = parseGameInventory(fs.readFileSync(jsonPath, 'utf8'));
            const sourceItem = invData.find(i => String(i.item_id) === String(sourceItemId));
            if (!sourceItem || isMusicKit(sourceItem)) return res.status(404).json({ error: 'Source item not in inventory or music kits are not supported' });
            const sourceAvailability = await pool.query(`SELECT
                EXISTS (SELECT 1 FROM player_sold_items WHERE player_id = $1 AND item_id::text = $2::text)
                OR EXISTS (SELECT 1 FROM marketplace_listings WHERE seller_id = $1 AND item_id::text = $2::text AND status = 'active') AS unavailable`,
            [playerId, String(sourceItemId)]);
            if (sourceAvailability.rows[0]?.unavailable) {
                return res.status(409).json({ error: 'This item has already been sold or listed on the marketplace.' });
            }
            const sourceDetails = await resolveSourceItem(sourceItem);
            const sourceName = sourceDetails.name;
            const sourceImage = sourceDetails.imageUrl;
            const sourceValue = Number(sourceDetails.value);
            if (!Number.isFinite(sourceValue) || sourceValue <= 0) {
                return res.status(503).json({ error: 'Could not estimate this item value; it was not consumed' });
            }

            const targetRow = await pool.query(
                `SELECT id, name, image_url,
                        CASE WHEN weapon_id = ANY(ARRAY[${legacyKnifeWeaponIds.join(',')}]::int[])
                              OR LOWER(COALESCE(category, '')) LIKE '%knife%'
                              OR LOWER(COALESCE(weapon, '')) LIKE '%bayonet%'
                              OR LOWER(COALESCE(name, '')) LIKE '%knife |%'
                              OR LOWER(COALESCE(name, '')) LIKE '%karambit |%'
                             THEN 'Covert' ELSE rarity END AS rarity,
                        weapon_id, paint_kit, min_float, max_float
                 FROM skins WHERE id = $1 AND ${legacyTargetSql()} AND weapon_id > 0`,
                [targetSkinId]
            );
            if (targetRow.rows.length === 0) return res.status(404).json({ error: 'Target skin not found' });
            const target = targetRow.rows[0];
            const targetFloat = targetFloatFor(target);
            const targetWear = wearFromFloat(targetFloat);
            const targetMarket = await marketPrices.getSkinMarketPrice(target.name, targetWear, false);
            if (!targetMarket) return res.status(503).json({ error: 'No market price for the target skin was found; your item was not consumed' });
            const targetValue = Number(targetMarket.price);
            if (!Number.isFinite(targetValue) || targetValue <= 0) {
                return res.status(503).json({ error: 'No valid market price for the target skin was found; your item was not consumed' });
            }
            if (!(targetValue > sourceValue)) {
                return res.status(400).json({ error: `The target must be more expensive than your skin ($${targetValue.toFixed(2)} > $${sourceValue.toFixed(2)})` });
            }

            let chance = (sourceValue / targetValue) * 100;
            chance = Math.max(0.01, Math.min(99.99, chance));
            chance = Math.round(chance * 100) / 100;

            const roll = Math.random() * 100;
            const won = roll < chance;

            client = await pool.connect();
            await client.query('BEGIN');
            transactionOpen = true;
            const lockedPlayer = await client.query('SELECT id FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
            if (!lockedPlayer.rows.length) throw new Error('Player not found');
            const duplicate = await client.query(
                'SELECT 1 FROM upgrader_history WHERE player_id = $1 AND source_item_id = $2 LIMIT 1',
                [playerId, sourceItemId]
            );
            if (duplicate.rows.length) {
                await client.query('ROLLBACK');
                transactionOpen = false;
                return res.status(409).json({ error: 'This item has already been used in the upgrader' });
            }
            const latestInventory = parseGameInventory(fs.readFileSync(jsonPath, 'utf8'));
            if (!latestInventory.some(i => String(i.item_id) === String(sourceItemId) && !isMusicKit(i))) {
                await client.query('ROLLBACK');
                transactionOpen = false;
                return res.status(409).json({ error: 'The source item is no longer in your inventory' });
            }
            const soldOrListed = await client.query(`SELECT
                EXISTS (SELECT 1 FROM player_sold_items WHERE player_id = $1 AND item_id::text = $2::text)
                OR EXISTS (SELECT 1 FROM marketplace_listings WHERE seller_id = $1 AND item_id::text = $2::text AND status = 'active') AS unavailable`,
            [playerId, String(sourceItemId)]);
            if (soldOrListed.rows[0]?.unavailable) {
                await client.query('ROLLBACK');
                transactionOpen = false;
                return res.status(409).json({ error: 'This item has already been sold or listed on the marketplace.' });
            }

            const history = await client.query(
                `INSERT INTO upgrader_history
                   (player_id, source_item_id, source_name, source_image, source_value,
                    target_skin_id, target_name, target_image, target_value, chance, won, mode)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
                [
                    playerId, sourceItemId, sourceName, sourceImage, sourceValue,
                    target.id, target.name, target.image_url, targetValue, chance, won, mode
                ]
            );

            const rewardPayload = won ? {
                id: `upgrader-${history.rows[0].id}`,
                def_index: Number(target.weapon_id),
                paint_kit: Number(target.paint_kit),
                rarity: gcRarity(target.rarity),
                // Painted weapon skins must carry Unique quality; Normal (0)
                // makes knife rewards appear as their unpainted base item.
                quality: 4,
                float_value: targetFloat,
                pattern_seed: Math.floor(Math.random() * 1001),
                stat_trak: 0,
                music_index: 0,
                kill_eater: 0,
                kill_eater_type: 0,
            } : null;
            await client.query(`INSERT INTO upgrader_outbox (history_id, steam_id, source_item_id, reward_payload)
                VALUES ($1, $2, $3, $4)`, [history.rows[0].id, steamId, sourceItemId, rewardPayload]);
            await client.query('COMMIT');
            transactionOpen = false;
            let deliverySynced = true;
            try {
                await flushUpgraderOutbox();
            } catch (error) {
                deliverySynced = false;
                console.error('[UPGRADER] Result saved; game sync will retry:', error.message);
            }

            res.json({
                won,
                mode,
                chance,
                // Preserve the exact server roll so the Classic pointer lands
                // on the same side of the win-zone boundary as the outcome.
                roll,
                source: { name: sourceName, image: sourceImage, value: sourceValue },
                target: { name: target.name, image: target.image_url, value: targetValue, float_value: targetFloat },
                delivery_queued: true,
                delivery_synced: deliverySynced,
            });
        } catch (e) {
            if (transactionOpen && client) await client.query('ROLLBACK').catch(() => {});
            console.error('[UPGRADER] error:', e);
            res.status(500).json({ error: e.message });
        } finally {
            if (client) client.release();
        }
    });

    // GET /api/upgrader/history/:steamId
    app.get('/api/upgrader/history/:steamId', async (req, res) => {
        try {
            const { steamId } = req.params;
            const limit = Math.min(parseInt(req.query.limit) || 20, 100);

            const player = await pool.query(
                'SELECT id FROM players WHERE steam_id = $1', [steamId]
            );
            if (player.rows.length === 0) return res.json([]);

            const result = await pool.query(
                `SELECT id, source_name, source_image, source_value,
                        target_name, target_image, target_value,
                        chance, won, created_at
                 FROM upgrader_history
                 WHERE player_id = $1
                 ORDER BY created_at DESC
                 LIMIT $2`,
                [player.rows[0].id, limit]
            );
            res.json(result.rows);
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    console.log('[UPGRADER] Endpointy zarejestrowane');
};
