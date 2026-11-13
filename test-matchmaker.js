const BASE = 'http://localhost:3000';

async function api(path, method = 'GET', body = null) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(BASE + path, opts);
    return await res.json();
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

async function main() {
    console.log('=== TEST MATCHMAKERA ===\n');

    // 1. Wyczyść bazę
    console.log('1. Czyszczenie bazy...');
    await api('/api/test/clear', 'POST');
    await sleep(500);

    // 2. Dodaj 20 fałszywych graczy do kolejki
    console.log('2. Dodawanie 20 graczy do kolejki...');
    const seed = await api('/api/test/seed', 'POST', { count: 20, mode: '5v5', region: 'eu' });
    console.log(`   Dodano ${seed.count} graczy\n`);

    // 3. Sprawdź status kolejki
    const qs = await api('/api/queue/status?mode=5v5&region=eu');
    console.log(`3. Graczy w kolejce: ${qs.players_in_queue}\n`);

    // 4. Poczekaj aż matchmaker utworzy mecze (5-10 sekund)
    console.log('4. Czekam na matchmaker (15 sekund)...');
    await sleep(15000);

    // 5. Sprawdź mecze
    const matches = await api('/api/matches/recent');
    console.log(`\n5. Utworzono ${matches.length} mecz(y):\n`);

    for (const m of matches) {
        const details = await api(`/api/matches/${m.id}`);
        console.log(`   ── Mecz #${m.id} (${m.mode}, ${m.status}) ──`);
        console.log(`   CT:`);
        details.teams.ct.forEach(p => console.log(`      ${p.nickname} (${p.elo})`));
        console.log(`   T:`);
        details.teams.t.forEach(p => console.log(`      ${p.nickname} (${p.elo})`));
        console.log();
    }

    // 6. Sprawdź kolejkę po matchmakingu
    const qsAfter = await api('/api/queue/status?mode=5v5&region=eu');
    console.log(`6. Graczy w kolejce po matchmakingu: ${qsAfter.players_in_queue}`);
    console.log(`   (powinno być 0, bo wszystkich dobrano w mecze)\n`);

    console.log('=== TESTY ZAKOŃCZONE ===');
}

main().catch(err => {
    console.error('Błąd:', err);
    process.exit(1);
});