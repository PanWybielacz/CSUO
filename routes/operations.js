// D:\supremacy\routes\operations.js
// Endpointy Operations — rejestrowane przez server.js

module.exports = function registerOperations(app, deps) {
    const { pool, CSGO_GC_REWARDS_DIR, legacyCaseIds = [], appendMarketplaceReward } = deps;
    const fs = require('fs');
    const path = require('path');
    const { legacyPaintSql, legacyWeaponSql } = require('../legacy-catalog');
    const { getCaseLoot, rollCaseReward } = require('../blackout-case-loot');

    // ─── Helper: znajdź lub utwórz player_operations ───
    async function getOrCreatePlayerOp(playerId, operationId) {
        let row = await pool.query(
            'SELECT * FROM player_operations WHERE player_id = $1 AND operation_id = $2',
            [playerId, operationId]
        );
        if (row.rows.length > 0) return row.rows[0];

        const created = await pool.query(
            `INSERT INTO player_operations (player_id, operation_id, has_pass, coins)
             VALUES ($1, $2, FALSE, 0)
             RETURNING *`,
            [playerId, operationId]
        );
        return created.rows[0];
    }

    // ─── Helper: znajdź operation_id po misji ───
    async function getOperationForMission(missionId) {
        const r = await pool.query(
            'SELECT operation_id FROM missions WHERE id = $1',
            [missionId]
        );
        return r.rows[0]?.operation_id;
    }

    // ═══════════════════════════════════════════════════════════
    // GET /api/operations — lista operacji
    // ═══════════════════════════════════════════════════════════
    app.get('/api/operations', async (req, res) => {
        try {
            const result = await pool.query(
                `SELECT id, name, description, image_url, pass_price_cp,
                        is_active, started_at, ends_at, display_order
                 FROM operations
                 WHERE is_active = TRUE
                 ORDER BY display_order, id`
            );
            res.json(result.rows);
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // ═══════════════════════════════════════════════════════════
    // GET /api/operations/:id — szczegóły operacji + misje + skrzynki
    // ═══════════════════════════════════════════════════════════
    app.get('/api/operations/:id', async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            if (!id) return res.status(400).json({ error: 'Invalid id' });

            const op = await pool.query('SELECT * FROM operations WHERE id = $1', [id]);
            if (op.rows.length === 0) return res.status(404).json({ error: 'Operation not found' });

            const missions = await pool.query(
                `SELECT id, name, description, mission_type, target_count, reward_coins, display_order
                 FROM missions WHERE operation_id = $1 ORDER BY display_order, id`,
                [id]
            );

            const boxes = await pool.query(
                `SELECT id, def_index, name, description, price_coins, image_url, display_order
                 FROM operation_boxes WHERE operation_id = $1 AND is_active = TRUE
                 ORDER BY display_order, id`,
                [id]
            );

            res.json({
                ...op.rows[0],
                missions: missions.rows,
                boxes: boxes.rows
            });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // ═══════════════════════════════════════════════════════════
    // GET /api/operations/:id/progress/:steamId — progres gracza
    // ═══════════════════════════════════════════════════════════
    app.get('/api/operations/:id/progress/:steamId', async (req, res) => {
        try {
            const opId = parseInt(req.params.id);
            const { steamId } = req.params;
            if (!opId || !steamId) return res.status(400).json({ error: 'Invalid params' });

            const player = await pool.query(
                'SELECT id FROM players WHERE steam_id = $1::bigint',
                [steamId]
            );
            if (player.rows.length === 0) {
                return res.json({
                    has_pass: false,
                    coins: 0,
                    missions: []
                });
            }
            const playerId = player.rows[0].id;

            const playerOp = await getOrCreatePlayerOp(playerId, opId);

            const missions = await pool.query(
                `SELECT m.id, m.name, m.description, m.mission_type, m.target_count,
                        m.reward_coins, m.display_order,
                        COALESCE(pm.progress, 0) AS progress,
                        COALESCE(pm.completed, FALSE) AS completed,
                        pm.completed_at
                 FROM missions m
                 LEFT JOIN player_missions pm ON pm.mission_id = m.id AND pm.player_id = $1
                 WHERE m.operation_id = $2
                 ORDER BY m.display_order, m.id`,
                [playerId, opId]
            );

            res.json({
                has_pass: playerOp.has_pass,
                coins: playerOp.coins,
                missions: missions.rows
            });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // ═══════════════════════════════════════════════════════════
    // POST /api/operations/:id/join — kupno passa (za CP)
    // body: { steamId }
    // ═══════════════════════════════════════════════════════════
    app.post('/api/operations/:id/join', async (req, res) => {
        const opId = parseInt(req.params.id);
        const { steamId } = req.body;
        if (!opId || !steamId) return res.status(400).json({ error: 'Invalid params' });

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const op = await client.query(
                'SELECT * FROM operations WHERE id = $1 AND is_active = TRUE',
                [opId]
            );
            if (op.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Operation not found' });
            }
            const operation = op.rows[0];

            const player = await client.query(
                'SELECT id, cp FROM players WHERE steam_id = $1::bigint FOR UPDATE',
                [steamId]
            );
            if (player.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Player not found' });
            }
            const playerId = player.rows[0].id;

            const existing = await client.query(
                'SELECT * FROM player_operations WHERE player_id = $1 AND operation_id = $2',
                [playerId, opId]
            );
            if (existing.rows.length > 0 && existing.rows[0].has_pass) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Already has pass' });
            }

            const price = operation.pass_price_cp;
            if (price > 0 && player.rows[0].cp < price) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Not enough CP' });
            }

            if (price > 0) {
                await client.query(
                    'UPDATE players SET cp = cp - $1 WHERE id = $2',
                    [price, playerId]
                );
                await client.query(
                    'INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)',
                    [playerId, -price, `Operation pass: ${operation.name}`]
                );
            }

            if (existing.rows.length > 0) {
                await client.query(
                    'UPDATE player_operations SET has_pass = TRUE WHERE id = $1',
                    [existing.rows[0].id]
                );
            } else {
                await client.query(
                    `INSERT INTO player_operations (player_id, operation_id, has_pass, coins)
                     VALUES ($1, $2, TRUE, 0)`,
                    [playerId, opId]
                );
            }

            await client.query('COMMIT');
            res.json({ status: 'joined', operation_id: opId });
        } catch (e) {
            await client.query('ROLLBACK');
            res.status(500).json({ error: e.message });
        } finally {
            client.release();
        }
    });

    // ═══════════════════════════════════════════════════════════
    // POST /api/operations/mission-complete — SourceMod woła
    // body: { steamId, missionId, incrementBy? }
    // ═══════════════════════════════════════════════════════════
    app.post('/api/operations/mission-complete', async (req, res) => {
        const { steamId, missionId, incrementBy = 1 } = req.body;
        if (!steamId || !missionId) {
            return res.status(400).json({ error: 'steamId, missionId required' });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const player = await client.query(
                'SELECT id FROM players WHERE steam_id = $1::bigint',
                [steamId]
            );
            if (player.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Player not found' });
            }
            const playerId = player.rows[0].id;

            const mission = await client.query(
                'SELECT * FROM missions WHERE id = $1',
                [missionId]
            );
            if (mission.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Mission not found' });
            }
            const m = mission.rows[0];

            const playerOp = await getOrCreatePlayerOp(playerId, m.operation_id);
            if (!playerOp.has_pass) {
                await client.query('ROLLBACK');
                return res.status(403).json({ error: 'No operation pass' });
            }

            const existing = await client.query(
                'SELECT * FROM player_missions WHERE player_id = $1 AND mission_id = $2',
                [playerId, missionId]
            );

            let newProgress = 0;
            let justCompleted = false;

            if (existing.rows.length === 0) {
                newProgress = Math.min(incrementBy, m.target_count);
                justCompleted = newProgress >= m.target_count;

                await client.query(
                    `INSERT INTO player_missions (player_id, mission_id, progress, completed, completed_at)
                     VALUES ($1, $2, $3, $4, $5)`,
                    [playerId, missionId, newProgress, justCompleted, justCompleted ? new Date() : null]
                );
            } else {
                if (existing.rows[0].completed) {
                    await client.query('ROLLBACK');
                    return res.json({ status: 'already_completed', progress: existing.rows[0].progress });
                }
                newProgress = Math.min(existing.rows[0].progress + incrementBy, m.target_count);
                justCompleted = newProgress >= m.target_count;

                await client.query(
                    `UPDATE player_missions
                     SET progress = $1, completed = $2, completed_at = $3
                     WHERE id = $4`,
                    [newProgress, justCompleted, justCompleted ? new Date() : null, existing.rows[0].id]
                );
            }

            let coinsAwarded = 0;
            if (justCompleted) {
                coinsAwarded = m.reward_coins;
                await client.query(
                    'UPDATE player_operations SET coins = coins + $1 WHERE id = $2',
                    [coinsAwarded, playerOp.id]
                );
            }

            await client.query('COMMIT');

            res.json({
                status: justCompleted ? 'completed' : 'progress',
                mission_id: missionId,
                progress: newProgress,
                target: m.target_count,
                completed: justCompleted,
                coins_awarded: coinsAwarded,
                new_balance: playerOp.coins + coinsAwarded
            });
        } catch (e) {
            await client.query('ROLLBACK');
            console.error('[OP] mission-complete error:', e.message);
            res.status(500).json({ error: e.message });
        } finally {
            client.release();
        }
    });

    // ═══════════════════════════════════════════════════════════
    // POST /api/operations/open-box — SourceMod woła
    // body: { steamId, boxId }
    // ═══════════════════════════════════════════════════════════
    app.post('/api/operations/open-box', async (req, res) => {
        const { steamId, boxId } = req.body;
        if (!steamId || !boxId) {
            return res.status(400).json({ error: 'steamId, boxId required' });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const box = await client.query(
                'SELECT * FROM operation_boxes WHERE id = $1 AND is_active = TRUE',
                [boxId]
            );
            if (box.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Box not found' });
            }
            const b = box.rows[0];

            const player = await client.query(
                'SELECT id FROM players WHERE steam_id = $1::bigint',
                [steamId]
            );
            if (player.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Player not found' });
            }
            const playerId = player.rows[0].id;

            const playerOp = await getOrCreatePlayerOp(playerId, b.operation_id);
            if (!playerOp.has_pass) {
                await client.query('ROLLBACK');
                return res.status(403).json({ error: 'No operation pass' });
            }
            if (playerOp.coins < b.price_coins) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Not enough coins' });
            }

            // Losuj skin z loot table skrzynki
            const loot = await client.query(
                `SELECT s.id, s.name, s.image_url, s.rarity, s.weapon_id, s.paint_kit
                 FROM operation_box_loot obl
                 JOIN skins s ON s.id = obl.skin_id
                 WHERE obl.box_id = $1 AND ${legacyPaintSql('s')} AND ${legacyWeaponSql('s')}
                 ORDER BY RANDOM() LIMIT 1`,
                [boxId]
            );
            if (loot.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(500).json({ error: 'Empty loot table' });
            }
            const prize = loot.rows[0];

            // Zabierz coins
            await client.query(
                'UPDATE player_operations SET coins = coins - $1 WHERE id = $2',
                [b.price_coins, playerOp.id]
            );

            await client.query('COMMIT');

            // Reward file dla csgo_gc
            let rewardWritten = false;
            if (prize.weapon_id && prize.paint_kit) {
                try {
                    const rewardFile = path.join(CSGO_GC_REWARDS_DIR, `${steamId}.json`);
                    let rewards = [];
                    if (fs.existsSync(rewardFile)) {
                        try { rewards = JSON.parse(fs.readFileSync(rewardFile, 'utf8')); } catch (_) {}
                    }
                    rewards.push({
                        type: 'skin',
                        value: prize.weapon_id,
                        paint_kit: prize.paint_kit,
                        wear: 0.15,
                        stat_trak: false
                    });
                    fs.writeFileSync(rewardFile, JSON.stringify(rewards, null, 2));
                    rewardWritten = true;
                } catch (e) {
                    console.warn('[OP] reward file fail:', e.message);
                }
            }

            res.json({
                status: 'opened',
                box_name: b.name,
                prize: {
                    id: prize.id,
                    name: prize.name,
                    image_url: prize.image_url,
                    rarity: prize.rarity
                },
                coins_spent: b.price_coins,
                new_balance: playerOp.coins - b.price_coins,
                reward_written: rewardWritten
            });
        } catch (e) {
            await client.query('ROLLBACK');
            console.error('[OP] open-box error:', e.message);
            res.status(500).json({ error: e.message });
        } finally {
            client.release();
        }
    });

    // ═══════════════════════════════════════════════════════════
    // GET /api/operations/:id/leaderboard — ranking operacji
    // ═══════════════════════════════════════════════════════════
    app.get('/api/operations/:id/leaderboard', async (req, res) => {
        try {
            const opId = parseInt(req.params.id);
            const limit = Math.min(parseInt(req.query.limit) || 50, 200);

            const result = await pool.query(
                `SELECT p.steam_id, p.nickname, po.coins, po.has_pass,
                        (SELECT COUNT(*)::int FROM player_missions pm
                         WHERE pm.player_id = po.player_id AND pm.completed = TRUE) AS missions_done
                 FROM player_operations po
                 JOIN players p ON p.id = po.player_id
                 WHERE po.operation_id = $1 AND po.has_pass = TRUE
                 ORDER BY po.coins DESC, missions_done DESC
                 LIMIT $2`,
                [opId, limit]
            );
            res.json(result.rows);
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // ═══════════════════════════════════════════════════════════
    // Operation Riptide: stars are bought with the player's virtual CSUO USD balance.
    async function getRiptideOperation(db = pool) {
        const result = await db.query(
            `SELECT id, name FROM operations
             WHERE is_active = TRUE AND LOWER(name) LIKE '%riptide%'
             ORDER BY display_order, id LIMIT 1`
        );
        return result.rows[0] || null;
    }

    function operationSteamId(req) {
        return String(req.get('x-steam-id') || req.query.steamId || req.body?.steamId || '');
    }

    function isLocalGameRequest(req) {
        const address = String(req.socket?.remoteAddress || '').toLowerCase();
        return address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.');
    }

    function authorizeRiptideRequest(req, res) {
        const expectedKey = process.env.CSUO_INTERNAL_API_KEY || '';
        if (!expectedKey || req.get('x-csuo-internal-key') !== expectedKey) {
            res.status(403).json({ error: 'Operation Riptide requests must come through the signed-in CSUO web session.' });
            return false;
        }
        return true;
    }

    app.get('/api/operations/riptide/state', async (req, res) => {
        if (!authorizeRiptideRequest(req, res)) return;
        const steamId = operationSteamId(req);
        if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'Sign in with Steam first.' });
        try {
            const operation = await getRiptideOperation();
            if (!operation) return res.status(404).json({ error: 'Operation Riptide is not active.' });
            const result = await pool.query(
                `SELECT p.cp::float8 AS balance, COALESCE(po.coins, 0)::int AS stars,
                        COALESCE(po.has_pass, FALSE) AS has_pass
                 FROM players p LEFT JOIN player_operations po
                   ON po.player_id = p.id AND po.operation_id = $2
                 WHERE p.steam_id = $1::bigint`, [steamId, operation.id]);
            if (!result.rows.length) return res.status(404).json({ error: 'Player profile not found.' });
            res.set('Cache-Control', 'no-store');
            res.json({ operation: 'Operation Riptide', ...result.rows[0] });
        } catch (e) {
            console.error('[RIPTIDE] state error:', e.message);
            res.status(500).json({ error: 'Could not load Operation Riptide balance.' });
        }
    });

    app.post('/api/operations/riptide/buy-stars', async (req, res) => {
        if (!authorizeRiptideRequest(req, res)) return;
        const steamId = operationSteamId(req);
        const amount = Number.parseInt(req.body?.amount, 10);
        if (!/^\d{17}$/.test(steamId)) return res.status(401).json({ error: 'Sign in with Steam first.' });
        if (![10, 25, 50, 100].includes(amount)) return res.status(400).json({ error: 'Choose a valid star bundle.' });

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const operation = await getRiptideOperation(client);
            if (!operation) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Operation Riptide is not active.' });
            }
            const player = await client.query(
                'SELECT id, cp FROM players WHERE steam_id = $1::bigint FOR UPDATE', [steamId]);
            if (!player.rows.length) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Player profile not found.' });
            }
            const priceCents = amount * 10; // 10 virtual cents per star; 10 stars = $1.00.
            const balanceCents = Math.round(Number(player.rows[0].cp) * 100);
            if (balanceCents < priceCents) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Not enough CSUO balance.' });
            }
            const price = priceCents / 100;
            const newBalance = (balanceCents - priceCents) / 100;
            await client.query('UPDATE players SET cp = $1 WHERE id = $2', [newBalance, player.rows[0].id]);
            await client.query(
                'INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)',
                [player.rows[0].id, -price, `Operation Riptide: ${amount} stars`]);
            const state = await client.query(
                `INSERT INTO player_operations (player_id, operation_id, has_pass, coins)
                 VALUES ($1, $2, TRUE, $3)
                 ON CONFLICT (player_id, operation_id) DO UPDATE
                   SET has_pass = TRUE, coins = player_operations.coins + EXCLUDED.coins
                 RETURNING coins`, [player.rows[0].id, operation.id, amount]);
            await client.query('COMMIT');
            res.json({ status: 'purchased', operation: 'Operation Riptide', stars_purchased: amount,
                stars: Number(state.rows[0].coins), new_balance: newBalance });
        } catch (e) {
            try { await client.query('ROLLBACK'); } catch (_) {}
            console.error('[RIPTIDE] star purchase error:', e.message);
            res.status(500).json({ error: 'Could not purchase Operation Riptide stars.' });
        } finally {
            client.release();
        }
    });

    // In-game Riptide shop bridge. These routes are loopback-only because the
    // Panorama client runs locally and cannot safely hold the web API secret.
    app.get('/api/operations/riptide/game-store', async (req, res) => {
        if (!isLocalGameRequest(req)) return res.status(403).json({ error: 'This shop endpoint is local-game only.' });
        const steamId = operationSteamId(req);
        if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'Steam sign-in is required.' });
        try {
            const operation = await getRiptideOperation();
            if (!operation) return res.status(404).json({ error: 'Operation Riptide is not active.' });
            const player = await pool.query(
                `SELECT p.id, p.cp::float8 AS balance,
                        COALESCE(po.coins, 0)::int AS stars,
                        COALESCE(po.has_pass, FALSE) AS has_pass
                 FROM players p LEFT JOIN player_operations po
                   ON po.player_id = p.id AND po.operation_id = $2
                 WHERE p.steam_id = $1::bigint`, [steamId, operation.id]);
            if (!player.rows.length) return res.status(404).json({ error: 'Player profile not found.' });
            const boxes = await pool.query(
                `SELECT b.id, b.def_index, b.name, b.description, b.price_coins, b.image_url
                 FROM operation_boxes b
                 WHERE b.operation_id = $1 AND b.is_active = TRUE
                 ORDER BY b.display_order, b.id`, [operation.id]);
            const catalog = boxes.rows.flatMap(box => {
                const loot = getCaseLoot(box, legacyCaseIds);
                return loot ? [{ ...box, def_index: loot.defIndex, supported_drops: loot.rewards.length }] : [];
            });
            res.set('Cache-Control', 'no-store').json({
                operation: 'Operation Blackout', balance: Number(player.rows[0].balance),
                stars: Number(player.rows[0].stars), has_pass: Boolean(player.rows[0].has_pass),
                stars_per_usd: 10, boxes: catalog
            });
        } catch (e) {
            console.error('[RIPTIDE] local store error:', e.message);
            res.status(500).json({ error: 'Could not load the Riptide shop.' });
        }
    });

    app.post('/api/operations/riptide/game-buy-stars', async (req, res) => {
        if (!isLocalGameRequest(req)) return res.status(403).json({ error: 'This shop endpoint is local-game only.' });
        const steamId = operationSteamId(req);
        const amount = Number.parseInt(req.body?.amount, 10);
        if (!/^\d{17}$/.test(steamId)) return res.status(401).json({ error: 'Steam sign-in is required.' });
        if (![10, 25, 50, 100].includes(amount)) return res.status(400).json({ error: 'Choose a valid star bundle.' });
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const operation = await getRiptideOperation(client);
            if (!operation) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Operation Riptide is not active.' }); }
            const player = await client.query('SELECT id, cp FROM players WHERE steam_id = $1::bigint FOR UPDATE', [steamId]);
            if (!player.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Player profile not found.' }); }
            const priceCents = amount * 10;
            const balanceCents = Math.round(Number(player.rows[0].cp) * 100);
            if (balanceCents < priceCents) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Not enough CSUO balance.' }); }
            const price = priceCents / 100;
            const newBalance = (balanceCents - priceCents) / 100;
            await client.query('UPDATE players SET cp = $1 WHERE id = $2', [newBalance, player.rows[0].id]);
            await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)',
                [player.rows[0].id, -price, `Operation Riptide: ${amount} stars`]);
            const state = await client.query(
                `INSERT INTO player_operations (player_id, operation_id, has_pass, coins)
                 VALUES ($1, $2, TRUE, $3)
                 ON CONFLICT (player_id, operation_id) DO UPDATE
                   SET has_pass = TRUE, coins = player_operations.coins + EXCLUDED.coins
                 RETURNING coins`, [player.rows[0].id, operation.id, amount]);
            await client.query('COMMIT');
            res.json({ status: 'purchased', stars: Number(state.rows[0].coins), balance: newBalance });
        } catch (e) {
            try { await client.query('ROLLBACK'); } catch (_) {}
            console.error('[RIPTIDE] local star purchase error:', e.message);
            res.status(500).json({ error: 'Could not purchase Operation Riptide stars.' });
        } finally { client.release(); }
    });

    async function findBlackoutCase(db, boxId) {
        const operation = await getRiptideOperation(db);
        if (!operation) return null;
        const result = await db.query(
            'SELECT * FROM operation_boxes WHERE id = $1 AND operation_id = $2 AND is_active = TRUE',
            [boxId, operation.id]);
        const box = result.rows[0];
        const loot = box && getCaseLoot(box, legacyCaseIds);
        return loot ? { box, rewards: loot.rewards } : null;
    }

    app.get('/api/operations/riptide/game-case-contents', async (req, res) => {
        if (!isLocalGameRequest(req)) return res.status(403).json({ error: 'This shop endpoint is local-game only.' });
        const boxId = Number(req.query.boxId);
        if (!Number.isInteger(boxId) || boxId < 1) return res.status(400).json({ error: 'Choose a valid case.' });
        try {
            const selection = await findBlackoutCase(pool, boxId);
            if (!selection) return res.status(404).json({ error: 'This case is not available.' });
            const items = selection.rewards.map(({ name, rarity, weapon_id, paint_kit, special }) =>
                ({ name, rarity, weapon_id, paint_kit, special }));
            res.set('Cache-Control', 'no-store').json({ items });
        } catch (error) {
            console.error('[BLACKOUT] case contents:', error.message);
            res.status(500).json({ error: 'Could not load case contents.' });
        }
    });

    app.get('/api/operations/riptide/game-open-case', async (req, res) => {
        if (!isLocalGameRequest(req)) return res.status(403).json({ error: 'This shop endpoint is local-game only.' });
        const steamId = operationSteamId(req);
        const boxId = Number(req.query.boxId);
        if (!/^\d{17}$/.test(steamId) || !Number.isInteger(boxId) || boxId < 1)
            return res.status(400).json({ error: 'A valid Steam account and case are required.' });
        try {
            const selection = await findBlackoutCase(pool, boxId);
            if (!selection) return res.status(404).json({ error: 'This case is not available.' });
            const { box, rewards } = selection;
            const drop = rollCaseReward(rewards);
            const debit = await pool.query(
                `UPDATE player_operations po
                 SET coins = po.coins - $3
                 FROM players p
                 WHERE po.player_id = p.id AND p.steam_id = $1::bigint AND po.operation_id = $2
                   AND po.has_pass AND po.coins >= $3
                 RETURNING po.id, po.coins`, [steamId, box.operation_id, box.price_coins]);
            if (!debit.rows.length) return res.status(400).json({ error: 'Not enough Operation Stars.' });

            const prize = drop.item;
            try {
                appendMarketplaceReward(steamId, {
                    ...prize, def_index: prize.weapon_id, rarity: drop.rarity, quality: drop.quality,
                    float_value: drop.wear, pattern_seed: drop.seed, stat_trak: drop.statTrak,
                    display_rarity: prize.rarity,
                });
            } catch (error) {
                await pool.query('UPDATE player_operations SET coins = coins + $1 WHERE id = $2',
                    [box.price_coins, debit.rows[0].id]);
                throw error;
            }
            const wear = drop.wear;
            const wearCategory = wear < 0.07 ? 'Factory New' : wear < 0.15 ? 'Minimal Wear'
                : wear < 0.38 ? 'Field-Tested' : wear < 0.45 ? 'Well-Worn' : 'Battle-Scarred';
            res.set('Cache-Control', 'no-store').json({
                status: 'opened', box_name: box.name, reward_written: true,
                new_balance: debit.rows[0].coins, coins_spent: box.price_coins,
                prize: { ...prize, wear, wear_category: prize.paint_kit ? wearCategory : '',
                    stat_trak: drop.statTrak, pattern_seed: drop.seed },
            });
        } catch (e) {
            console.error('[BLACKOUT] local case open error:', e.message);
            res.status(500).json({ error: 'Could not open the case.' });
        }
    });

    console.log('[OPERATIONS] Endpointy zarejestrowane');

    // ═══════════════════════════════════════════════════════════
    // WATCHER — czyta operations_event.txt od SourceMod
    // ═══════════════════════════════════════════════════════════
    const CSGO_GC_DIR = 'D:\\Programy\\Steam\\steamapps\\common\\csgo legacy\\csgo_gc';
    const EVENT_FILE = path.join(CSGO_GC_DIR, 'operations_event.txt');
    const RESPONSE_FILE = path.join(CSGO_GC_DIR, 'operations_response.txt');

    let opsBusy = false;

    async function writeResponse(text) {
        try {
            fs.mkdirSync(CSGO_GC_DIR, { recursive: true });
            fs.writeFileSync(RESPONSE_FILE, text, 'utf8');
        } catch (e) {
            console.error('[OP] Response write fail:', e.message);
        }
    }

    async function handleGetProgress(steamId) {
        try {
            const player = await pool.query(
                'SELECT id FROM players WHERE steam_id = $1::bigint',
                [steamId]
            );
            if (player.rows.length === 0) {
                return writeResponse('ERROR|Player not registered');
            }
            const playerId = player.rows[0].id;

            const op = await pool.query('SELECT id FROM operations WHERE is_active = TRUE LIMIT 1');
            if (op.rows.length === 0) return writeResponse('ERROR|No active operation');
            const opId = op.rows[0].id;

            const playerOp = await pool.query(
                'SELECT * FROM player_operations WHERE player_id = $1 AND operation_id = $2',
                [playerId, opId]
            );
            const hasPass = playerOp.rows.length > 0 && playerOp.rows[0].has_pass ? 1 : 0;
            const coins = playerOp.rows.length > 0 ? playerOp.rows[0].coins : 0;

            const missions = await pool.query(
                `SELECT m.id, m.target_count, m.reward_coins,
                        COALESCE(pm.progress, 0) AS progress,
                        COALESCE(pm.completed, FALSE) AS completed
                 FROM missions m
                 LEFT JOIN player_missions pm ON pm.mission_id = m.id AND pm.player_id = $1
                 WHERE m.operation_id = $2
                 ORDER BY m.display_order`,
                [playerId, opId]
            );

            let resp = `PROGRESS|PASS=${hasPass}|COINS=${coins}`;
            for (const m of missions.rows) {
                resp += `|MIS${m.id}=${m.completed ? 1 : 0},${m.progress}/${m.target_count},${m.reward_coins}`;
            }
            writeResponse(resp);
        } catch (e) {
            writeResponse('ERROR|' + e.message);
        }
    }

    async function handleGetBoxes(steamId) {
        try {
            const op = await pool.query('SELECT id FROM operations WHERE is_active = TRUE LIMIT 1');
            if (op.rows.length === 0) return writeResponse('ERROR|No operation');

            const boxes = await pool.query(
                `SELECT id, price_coins, name FROM operation_boxes
                 WHERE operation_id = $1 AND is_active = TRUE
                 ORDER BY display_order`,
                [op.rows[0].id]
            );

            let resp = 'BOXES';
            for (const b of boxes.rows) {
                resp += `|${b.id},${b.price_coins},${b.name}`;
            }
            writeResponse(resp);
        } catch (e) {
            writeResponse('ERROR|' + e.message);
        }
    }

    async function handleOpenBox(steamId, boxId) {
        try {
            const player = await pool.query(
                'SELECT id FROM players WHERE steam_id = $1::bigint',
                [steamId]
            );
            if (player.rows.length === 0) return writeResponse('ERROR|Player not found');
            const playerId = player.rows[0].id;

            const box = await pool.query(
                'SELECT * FROM operation_boxes WHERE id = $1 AND is_active = TRUE',
                [boxId]
            );
            if (box.rows.length === 0) return writeResponse('ERROR|Box not found');
            const b = box.rows[0];

            const playerOp = await pool.query(
                'SELECT * FROM player_operations WHERE player_id = $1 AND operation_id = $2',
                [playerId, b.operation_id]
            );
            if (playerOp.rows.length === 0 || !playerOp.rows[0].has_pass) {
                return writeResponse('ERROR|No operation pass');
            }
            if (playerOp.rows[0].coins < b.price_coins) {
                return writeResponse('ERROR|Not enough coins');
            }

            const loot = await pool.query(
                `SELECT s.id, s.name, s.rarity, s.weapon_id, s.paint_kit
                 FROM operation_box_loot obl
                 JOIN skins s ON s.id = obl.skin_id
                 WHERE obl.box_id = $1 AND ${legacyPaintSql('s')} AND ${legacyWeaponSql('s')}
                 ORDER BY RANDOM() LIMIT 1`,
                [boxId]
            );
            if (loot.rows.length === 0) return writeResponse('ERROR|Empty loot');

            const prize = loot.rows[0];
            const newBalance = playerOp.rows[0].coins - b.price_coins;

            await pool.query(
                'UPDATE player_operations SET coins = coins - $1 WHERE id = $2',
                [b.price_coins, playerOp.rows[0].id]
            );

            // Reward file dla csgo_gc
            if (prize.weapon_id && prize.paint_kit) {
                try {
                    const rewardFile = path.join(CSGO_GC_REWARDS_DIR, `${steamId}.json`);
                    let rewards = [];
                    if (fs.existsSync(rewardFile)) {
                        try { rewards = JSON.parse(fs.readFileSync(rewardFile, 'utf8')); } catch (_) {}
                    }
                    rewards.push({
                        type: 'skin',
                        value: prize.weapon_id,
                        paint_kit: prize.paint_kit,
                        wear: 0.15,
                        stat_trak: false
                    });
                    fs.writeFileSync(rewardFile, JSON.stringify(rewards, null, 2));
                } catch (e) {
                    console.warn('[OP] reward file fail:', e.message);
                }
            }

            // BOX_RESULT|OK|nazwa|rarity|cost|new_balance
            writeResponse(`BOX_RESULT|OK|${prize.name}|${prize.rarity}|${b.price_coins}|${newBalance}`);
        } catch (e) {
            writeResponse('ERROR|' + e.message);
        }
    }

    async function opsWatcherLoop() {
        if (opsBusy) return;
        try {
            if (!fs.existsSync(EVENT_FILE)) return;
            if (fs.existsSync(RESPONSE_FILE)) return;

            opsBusy = true;

            const content = fs.readFileSync(EVENT_FILE, 'utf8').trim();
            fs.unlinkSync(EVENT_FILE);

            console.log(`[OP] event: ${content}`);

            const parts = content.split('|');
            const action = parts[0];
            const steamId = parts[1];

            if (action === 'GET_PROGRESS') await handleGetProgress(steamId);
            else if (action === 'GET_BOXES') await handleGetBoxes(steamId);
            else if (action === 'OPEN_BOX') {
                const boxId = parseInt(parts[2]);
                if (!boxId) return writeResponse('ERROR|Invalid box id');
                await handleOpenBox(steamId, boxId);
            }
            else {
                writeResponse(`ERROR|Unknown action: ${action}`);
            }
        } catch (e) {
            console.error('[OP] watcher error:', e.message);
        } finally {
            opsBusy = false;
        }
    }  // <-- FIX: close opsWatcherLoop

    // GET /api/operations/open-box?steamId=X&boxId=Y — dla Panoramy (obejście POST)
    app.get('/api/open-box', async (req, res) => {
        const { steamId, boxId } = req.query;
        if (!steamId || !boxId) {
            return res.status(400).json({ error: 'steamId, boxId required' });
        }
        // Symuluj POST — wywołaj tę samą logikę
        req.body = { steamId, boxId: parseInt(boxId) };
        
        // Ręcznie wywołaj handler POST (przekierowanie wewnętrzne)
        const fakeRes = {
            json: (data) => res.json(data),
            status: (code) => ({ json: (data) => res.status(code).json(data) })
        };
        
        // Zamiast duplikować kod — użyj przekierowania na POST wewnętrznie
        // Najprościej: wyciągnij logikę do funkcji handleOpenBox albo skopiuj
        return handleOpenBoxGet(steamId, parseInt(boxId), res);
    });
    
        async function handleOpenBoxGet(steamId, boxId, res) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const box = await client.query('SELECT * FROM operation_boxes WHERE id = $1 AND is_active = TRUE', [boxId]);
            if (box.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Box not found' }); }
            const b = box.rows[0];

            const player = await client.query('SELECT id FROM players WHERE steam_id = $1::bigint', [steamId]);
            if (player.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Player not found' }); }
            const playerId = player.rows[0].id;

            const playerOp = await getOrCreatePlayerOp(playerId, b.operation_id);
            if (!playerOp.has_pass) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'No pass' }); }
            if (playerOp.coins < b.price_coins) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Not enough coins' }); }

            // === LOSOWANIE RARITY (jak w CS:GO) ===
            const roll = Math.random() * 100;
            let rarity;
            if (roll < 0.90) rarity = 'Covert';
            else if (roll < 4.10) rarity = 'Classified';
            else if (roll < 20.08) rarity = 'Restricted';
            else rarity = 'Mil-Spec';

            // === LOSOWANIE SKINA Z TEJ RARITY ===
            const loot = await client.query(
                `SELECT s.id, s.name, s.image_url, s.rarity, s.weapon_id, s.paint_kit, s.min_float, s.max_float
                 FROM operation_box_loot obl JOIN skins s ON s.id = obl.skin_id
                 WHERE obl.box_id = $1 AND s.rarity = $2 AND ${legacyPaintSql('s')} AND ${legacyWeaponSql('s')} ORDER BY RANDOM() LIMIT 1`,
                [boxId, rarity]
            );
            if (loot.rows.length === 0) { await client.query('ROLLBACK'); return res.status(500).json({ error: 'Empty loot for ' + rarity }); }
            const prize = loot.rows[0];

            // === LOSOWANIE FLOAT ===
            const floatRoll = Math.random() * 100;
            let wearBase;
            if (floatRoll < 3)       wearBase = { min: 0.00, max: 0.07, name: 'Factory New' };
            else if (floatRoll < 15) wearBase = { min: 0.07, max: 0.15, name: 'Minimal Wear' };
            else if (floatRoll < 60) wearBase = { min: 0.15, max: 0.38, name: 'Field-Tested' };
            else if (floatRoll < 80) wearBase = { min: 0.38, max: 0.45, name: 'Well-Worn' };
            else                     wearBase = { min: 0.45, max: 1.00, name: 'Battle-Scarred' };

            const skinMin = parseFloat(prize.min_float) || 0.00;
            const skinMax = parseFloat(prize.max_float) || 1.00;
            const wearMin = Math.max(wearBase.min, skinMin);
            const wearMax = Math.min(wearBase.max, skinMax);
            const finalWear = wearMax > wearMin ? wearMin + Math.random() * (wearMax - wearMin) : wearMin;

            const stChance = rarity === 'Covert' ? 0.20 : 0.10;
            const statTrak = Math.random() < stChance;
            const patternSeed = Math.floor(Math.random() * 1000);

            await client.query('UPDATE player_operations SET coins = coins - $1 WHERE id = $2', [b.price_coins, playerOp.id]);
            await client.query('COMMIT');

            let rewardWritten = false;
            if (prize.weapon_id && prize.paint_kit) {
                try {
                    const fs = require('fs');
                    const path = require('path');
                    const rewardFile = path.join(CSGO_GC_REWARDS_DIR, `${steamId}.json`);
                    let rewards = [];
                    if (fs.existsSync(rewardFile)) { try { rewards = JSON.parse(fs.readFileSync(rewardFile, 'utf8')); } catch (_) {} }
                    rewards.push({
                        type: 'skin',
                        value: prize.weapon_id,
                        paint_kit: prize.paint_kit,
                        wear: parseFloat(finalWear.toFixed(6)),
                        stat_trak: statTrak,
                        pattern_seed: patternSeed
                    });
                    fs.writeFileSync(rewardFile, JSON.stringify(rewards, null, 2));
                    rewardWritten = true;
                } catch (e) { console.warn('[OP] reward fail:', e.message); }
            }

            console.log(`[OP] open-box: ${b.name} -> ${prize.name} (${rarity}, ${wearBase.name}, ST=${statTrak})`);

            res.json({
                status: 'opened',
                box_name: b.name,
                prize: {
                    id: prize.id,
                    name: prize.name,
                    image_url: prize.image_url,
                    weapon_id: prize.weapon_id,
                    paint_kit: prize.paint_kit,
                    rarity: prize.rarity,
                    wear: parseFloat(finalWear.toFixed(6)),
                    wear_category: wearBase.name,
                    pattern_seed: patternSeed,
                    stat_trak: statTrak
                },
                coins_spent: b.price_coins,
                new_balance: playerOp.coins - b.price_coins,
                reward_written: rewardWritten
            });
        } catch (e) {
            await client.query('ROLLBACK');
            console.error('[OP] get open-box error:', e.message);
            res.status(500).json({ error: e.message });
        } finally {
            client.release();
        }
    }

    console.log('[OPERATIONS] Watcher uruchomiony (co 500ms)');
    setInterval(opsWatcherLoop, 500);
};
