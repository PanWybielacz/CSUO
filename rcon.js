const { Rcon } = require('rcon-client');

async function connectRcon(ip, port, password) {
    try {
        const rcon = await Rcon.connect({
            host: ip,
            port: port,
            password: password,
            timeout: 5000,
        });
        return rcon;
    } catch (err) {
        console.error(`[RCON] Nie mogę połączyć z ${ip}:${port}:`, err.message);
        return null;
    }
}

async function sendRconCommand(server, command) {
    const rcon = await connectRcon(server.ip, server.port, server.rcon_password);
    if (!rcon) return null;

    try {
        const response = await rcon.send(command);
        await rcon.end();
        return response;
    } catch (err) {
        console.error(`[RCON] Błąd wysyłania "${command}":`, err.message);
        try { await rcon.end(); } catch (_) {}
        return null;
    }
}

async function setupMatchOnServer(server, match, mapName = 'de_dust2') {
    console.log(`[RCON] Konfiguruję serwer ${server.ip}:${server.port} dla meczu #${match.id}`);

    const commands = [
        `hostname "Supremacy | Match #${match.id}"`,
        `sv_password ""`,
        `mp_warmup_end`,
        `changelevel ${mapName}`,
    ];

    for (const cmd of commands) {
        const result = await sendRconCommand(server, cmd);
        console.log(`[RCON]   > ${cmd} → ${result || 'brak odpowiedzi'}`);
    }

    return true;
}

module.exports = {
    connectRcon,
    sendRconCommand,
    setupMatchOnServer,
};