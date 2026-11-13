// Public home data. Server probes only issue the read-only RCON status command.
module.exports = function registerHomeRoutes(app, { pool, rcon }) {
    let snapshot = null;
    let pending = null;
    app.get('/api/home/servers', async (_req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            if (!snapshot || Date.now() - snapshot.time > 30000) {
                if (!pending) pending = (async () => {
                    const { rows } = await pool.query('SELECT id, name, ip, port, region, rcon_password FROM servers ORDER BY id');
                    const items = await Promise.all(rows.map(async server => {
                        const output = await rcon.sendRconCommand(server, 'status');
                        const text = String(output || '');
                        const players = text.match(/players\s*:\s*(\d+)\s+humans?,\s*(\d+)\s+bots?\s*\(\s*(\d+)\s+max\s*\)/i);
                        const map = text.match(/^map\s*:\s*([^\s:]+)/im);
                        return { id: server.id, name: server.name, region: server.region,
                            status: output ? 'online' : 'unreachable', map: map?.[1] || null,
                            players: players ? Number(players[1]) : null,
                            bots: players ? Number(players[2]) : null,
                            capacity: players ? Number(players[3]) : null };
                    }));
                    snapshot = { time: Date.now(), items };
                })().finally(() => { pending = null; });
                await pending;
            }
            res.json({ checkedAt: new Date(snapshot.time).toISOString(), items: snapshot.items });
        } catch (error) {
            console.warn('[HOME] Server status unavailable:', error.message);
            res.status(503).json({ error: 'Server status is temporarily unavailable' });
        }
    });

    app.get('/api/home/featured', async (_req, res) => {
        try {
            const { rows } = await pool.query(`SELECT smk.music_id, smk.name, cmk.artist,
                    smk.description, smk.image_url, smk.price_cp
                FROM store_music_kits smk JOIN custom_music_kits cmk ON cmk.music_id = smk.music_id
                WHERE smk.is_active = TRUE
                ORDER BY cmk.created_at DESC, smk.music_id DESC LIMIT 3`);
            res.json({ items: rows.map(item => ({ ...item, id: -Number(item.music_id), price_cp: Number(item.price_cp) })) });
        } catch (error) {
            console.warn('[HOME] Featured items unavailable:', error.message);
            res.status(503).json({ error: 'Featured items are temporarily unavailable' });
        }
    });
};
