const crypto = require('node:crypto');

module.exports = function registerClientIntegrity(app, { pool, getDiscordWhitelistStatus, internalKey, webhook }) {
    let webhookUrl;
    if (webhook) {
        const url = new URL(webhook);
        if (url.origin !== 'https://discord.com' || !/^\/api\/webhooks\/\d+\/[\w-]+$/.test(url.pathname) ||
            url.username || url.password || url.search || url.hash) throw new Error('Invalid CSUO_ANTICHEAT_WEBHOOK.');
        webhookUrl = url;
    }
    const recentReports = new Map();
    let nextWebhookAt = 0;
    const secret = Buffer.from(internalKey || '');

    function identify(req) {
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return '';
        const key = Buffer.from(req.get('x-csuo-internal-key') || '');
        if (secret.length < 32 || key.length !== secret.length || !crypto.timingSafeEqual(key, secret)) return '';
        const steamId = req.get('x-steam-id') || '';
        return /^\d{17}$/.test(steamId) && steamId === req.body?.steamId ? steamId : '';
    }

    app.post('/api/client/access', async (req, res) => {
        const steamId = identify(req);
        res.set('Cache-Control', 'no-store');
        if (!steamId) return res.sendStatus(401);
        try {
            const player = await pool.query('SELECT is_banned FROM players WHERE steam_id = $1', [steamId]);
            if (!player.rows.length || player.rows[0].is_banned) return res.sendStatus(403);
            const status = await getDiscordWhitelistStatus(steamId);
            return res.sendStatus(status.allowed ? 204 : status.unavailable ? 503 : 403);
        } catch {
            return res.sendStatus(503);
        }
    });

    app.post('/api/client/integrity', async (req, res) => {
        const steamId = identify(req);
        if (!steamId) return res.sendStatus(401);
        const { moduleName, sha256 } = req.body;
        if (typeof moduleName !== 'string' || !/^[\w .()-]{1,110}\.dll$/i.test(moduleName) ||
            typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return res.sendStatus(400);
        const now = Date.now();
        for (const [id, time] of recentReports) if (time <= now) recentReports.delete(id);
        if (recentReports.has(steamId) || recentReports.size >= 1000) return res.sendStatus(429);
        recentReports.set(steamId, now + 60000);
        console.warn('[INTEGRITY]', { steamId, moduleName, sha256 });
        if (!webhookUrl || now < nextWebhookAt) return res.sendStatus(204);
        nextWebhookAt = now + 5000;
        try {
            const result = await fetch(webhookUrl, {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    allowed_mentions: { parse: [] },
                    content: `CSUO integrity alert (review required)\nSteamID: ${steamId}\nModule: ${moduleName}\nSHA-256: ${sha256}`,
                }),
            });
            if (!result.ok) console.warn('[INTEGRITY] Discord delivery HTTP', result.status);
        } catch { console.warn('[INTEGRITY] Discord delivery failed.'); }
        return res.sendStatus(204);
    });
};
