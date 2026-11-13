// D:\supremacy\scripts\debug-api.js
const https = require('https');

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => resolve(JSON.parse(d)));
    }).on('error', reject);
  });
}

(async () => {
  const skins = await fetchJson('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/skins.json');
  console.log('Total skins:', skins.length);

  // Unikalne kategorie
  const cats = {};
  for (const s of skins) {
    const c = s.category?.name || '(brak)';
    cats[c] = (cats[c] || 0) + 1;
  }
  console.log('\nKategorie:');
  console.log(cats);

  // Przykłady z każdej kategorii
  console.log('\nPrzykłady:');
  const seen = new Set();
  for (const s of skins) {
    const c = s.category?.name || '(brak)';
    if (seen.has(c)) continue;
    seen.add(c);
    console.log(`\n[${c}] ${s.name}`);
    console.log('  id:', s.id);
    console.log('  rarity:', JSON.stringify(s.rarity));
    console.log('  weapon:', JSON.stringify(s.weapon));
    console.log('  category:', JSON.stringify(s.category));
    console.log('  paint_index:', s.paint_index);
    console.log('  image:', s.image);
  }
})();