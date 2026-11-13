const BASE = 'http://localhost:3000';

async function api(path, method = 'GET', body = null) {
    const opts = {
        method,
        headers: { 'Content-Type': 'application/json' },
    };
    if (body) opts.body = JSON.stringify(body);

    const res = await fetch(BASE + path, opts);
    const data = await res.json();
    console.log(`\n[${method}] ${path} → ${res.status}`);
    console.log(JSON.stringify(data, null, 2));
    return data;
}

async function main() {
    console.log('=== TEST SUPREMACY API ===');

    // 1. Health
    await api('/health');

    // 2. Rejestracja gracza
    await api('/api/players/register', 'POST', {
        steamId: '76561199816135882',
        nickname: 'WyrewolwerowanyRewolwerowiec',
    });

    // 3. Profil gracza
    await api('/api/players/76561199816135882');

    // 4. Leaderboard
    await api('/api/leaderboard');

    // 5. Dołącz do kolejki
    await api('/api/queue/join', 'POST', {
        steamId: '76561199816135882',
        mode: '5v5',
        region: 'eu',
    });

    // 6. Status kolejki
    await api('/api/queue/status?mode=5v5&region=eu');

    // 7. Wyjdź z kolejki
    await api('/api/queue/leave', 'POST', {
        steamId: '76561199816135882',
        mode: '5v5',
    });

    console.log('\n=== TESTY ZAKOŃCZONE ===');
}

main().catch(err => {
    console.error('Błąd:', err);
    process.exit(1);
});