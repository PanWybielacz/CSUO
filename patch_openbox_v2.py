p = r'D:\supremacy\routes\operations.js'
with open(p, 'r', encoding='utf-8', newline='') as f:
    d = f.read()

eol = '\r\n' if '\r\n' in d else '\n'
print("EOL:", repr(eol))

# Znajdź start
start_marker = 'async function handleOpenBoxGet(steamId, boxId, res) {'
start = d.find(start_marker)
if start == -1:
    print("ERROR: start not found")
    exit(1)
print("Start at byte:", start)

# Znajdź koniec - linia z console.log
end_marker = "console.log('[OPERATIONS] Watcher uruchomiony"
end = d.find(end_marker, start)
if end == -1:
    print("ERROR: end not found")
    exit(1)
print("End at byte:", end)

# Cofnij się do początku linii (usuń wcięcie przed console.log)
end_line_start = d.rfind(eol, 0, end) + len(eol)

print("Replacing bytes", start, "to", end_line_start)

new_func = '''    async function handleOpenBoxGet(steamId, boxId, res) {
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
                 WHERE obl.box_id = $1 AND s.rarity = $2 ORDER BY RANDOM() LIMIT 1`,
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

'''

new_func_eol = eol.join(new_func.splitlines()) + eol

d = d[:start] + new_func_eol + d[end_line_start:]

with open(p, 'w', encoding='utf-8', newline='') as f:
    f.write(d)
print("[OK] handleOpenBoxGet replaced")
print("New size:", len(d))