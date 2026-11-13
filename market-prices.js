const pool = require('./db');
const STEAM_PRICE_URL = 'https://steamcommunity.com/market/priceoverview/';
const SKINCASH_PRICE_URL = 'https://api.skincash.gg/v1/prices/';
const OPEN_SKIN_PRICE_URL = 'https://api.openskin.dev/v1/prices';
const SEEK_SKINS_PRICE_URL = 'https://seekskins.com/api/skins';
const OPEN_SKIN_ALL_PRICES_URL = 'https://api.openskin.dev/v1/prices/all';
const SKINCASH_ALL_PRICES_URL = 'https://api.skincash.gg/v1/prices';
const PRICE_REFRESH_MS = 12 * 60 * 60 * 1000;
const SKIN_CACHE_MS = 6 * 60 * 60 * 1000;
const SKIN_SYNC_MS = 6 * 60 * 60 * 1000;
const REQUEST_GAP_MS = 1100;
const wearNames = new Set(['Factory New', 'Minimal Wear', 'Field-Tested', 'Well-Worn', 'Battle-Scarred']);
let lastRequestAt = 0;
let caseSyncRunning = false;
let skinSyncRunning = false;
const skinPriceCache = new Map();

function parseUsdPrice(value) {
    if (typeof value !== 'string') return null;
    const cleaned = value.replace(/[^\d.,]/g, '').replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed > 0 && parsed < 1000000 ? parsed : null;
}

async function ensureMarketPriceSchema() {
    // Keep existing whole-dollar balances unchanged while allowing fractional CSUO USD.
    await pool.query(`ALTER TABLE players
        ALTER COLUMN cp TYPE NUMERIC(14,2) USING cp::numeric(14,2),
        ALTER COLUMN total_cp_earned TYPE NUMERIC(14,2) USING total_cp_earned::numeric(14,2)`);
    await pool.query('ALTER TABLE cp_transactions ALTER COLUMN amount TYPE NUMERIC(14,2) USING amount::numeric(14,2)');
    await pool.query('ALTER TABLE store_items ALTER COLUMN price_cp TYPE NUMERIC(12,2) USING price_cp::numeric(12,2)');
    await pool.query('ALTER TABLE player_sold_items ALTER COLUMN price_cp TYPE NUMERIC(12,2) USING price_cp::numeric(12,2)');
    await pool.query(`CREATE TABLE IF NOT EXISTS market_price_cache (
        item_type VARCHAR(16) NOT NULL,
        item_key VARCHAR(128) NOT NULL,
        market_hash_name VARCHAR(256) NOT NULL,
        market_price_usd NUMERIC(12,2) NOT NULL,
        lowest_price_usd NUMERIC(12,2),
        volume INTEGER,
        fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        price_source VARCHAR(64) NOT NULL DEFAULT 'Steam Community Market',
        PRIMARY KEY (item_type, item_key)
    )`);
    await pool.query("ALTER TABLE market_price_cache ADD COLUMN IF NOT EXISTS price_source VARCHAR(64) NOT NULL DEFAULT 'Steam Community Market'");
}

async function waitForSteamSlot() {
    const waitMs = Math.max(0, REQUEST_GAP_MS - (Date.now() - lastRequestAt));
    if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
    lastRequestAt = Date.now();
}

async function fetchSteamPrice(marketHashName) {
    await waitForSteamSlot();
    const url = new URL(STEAM_PRICE_URL);
    url.searchParams.set('country', 'US');
    url.searchParams.set('currency', '1');
    url.searchParams.set('appid', '730');
    url.searchParams.set('market_hash_name', marketHashName);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
        const response = await fetch(url, {
            signal: controller.signal,
            headers: { 'User-Agent': 'CSUO-MarketReference/1.0' }
        });
        if (!response.ok) return null;
        const payload = await response.json();
        if (!payload.success) return null;
        const median = parseUsdPrice(payload.median_price);
        const lowest = parseUsdPrice(payload.lowest_price);
        const price = median || lowest;
        if (!price) return null;
        const volume = Number(String(payload.volume || '').replace(/\D/g, ''));
        return { price, lowest, volume: Number.isFinite(volume) ? volume : null, source: 'Steam Community Market' };
    } catch (error) {
        console.warn(`[MARKET] Could not fetch ${marketHashName}: ${error.name === 'AbortError' ? 'timeout' : error.message}`);
        return null;
    } finally {
        clearTimeout(timeout);
    }
}

async function fetchSkinCashPrice(marketHashName) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
        const response = await fetch(`${SKINCASH_PRICE_URL}${encodeURIComponent(marketHashName)}`, {
            signal: controller.signal,
            headers: { 'Accept': 'application/json', 'User-Agent': 'CSUO-MarketReference/1.0' }
        });
        if (!response.ok) return null;
        const payload = await response.json();
        const price = typeof payload.price === 'number' ? payload.price : parseUsdPrice(payload.price);
        if (!Number.isFinite(price) || price <= 0 || String(payload.currency || 'USD').toUpperCase() !== 'USD') return null;
        return { price, lowest: price, volume: Number.isFinite(Number(payload.quantity)) ? Number(payload.quantity) : null, source: 'SkinCash' };
    } catch (error) {
        console.warn(`[MARKET] SkinCash fallback unavailable for ${marketHashName}: ${error.name === 'AbortError' ? 'timeout' : error.message}`);
        return null;
    } finally {
        clearTimeout(timeout);
    }
}

async function fetchOpenSkinPrice(marketHashName) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
        const url = new URL(OPEN_SKIN_PRICE_URL);
        url.searchParams.set('item', marketHashName);
        const response = await fetch(url, {
            signal: controller.signal,
            headers: { 'Accept': 'application/json', 'User-Agent': 'CSUO-MarketReference/1.0' }
        });
        if (!response.ok) return null;
        const payload = await response.json();
        if (payload.item !== marketHashName || !payload.prices) return null;

        // Prefer CSFloat, then other USD marketplaces if that exact variant
        // is not listed there. Steam is already checked separately.
        const providers = [
            ['csfloat', 'CSFloat'],
            ['skinport', 'Skinport'],
            ['buff', 'BUFF163'],
            ['youpin', 'YouPin'],
        ];
        for (const [key, label] of providers) {
            const market = payload.prices[key];
            const price = Number(market?.ask);
            if (Number.isFinite(price) && price > 0 && String(market.currency || 'USD').toUpperCase() === 'USD') {
                return { price, lowest: price, volume: Number.isFinite(Number(market.ask_volume ?? market.sell_order_count)) ? Number(market.ask_volume ?? market.sell_order_count) : null, source: label };
            }
        }
        return null;
    } catch (error) {
        console.warn(`[MARKET] OpenSkin fallback unavailable for ${marketHashName}: ${error.name === 'AbortError' ? 'timeout' : error.message}`);
        return null;
    } finally {
        clearTimeout(timeout);
    }
}

async function fetchSeekSkinsPrice(marketHashName) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
        const url = new URL(SEEK_SKINS_PRICE_URL);
        url.searchParams.set('search', marketHashName);
        url.searchParams.set('limit', '20');
        const response = await fetch(url, {
            signal: controller.signal,
            headers: { 'Accept': 'application/json', 'User-Agent': 'CSUO-MarketReference/1.0' }
        });
        if (!response.ok) return null;
        const payload = await response.json();
        const item = (Array.isArray(payload.data) ? payload.data : []).find(entry => entry.market_hash_name === marketHashName);
        if (!item?.prices) return null;

        // SeekSkins documents all public price amounts as USD. Accept common
        // ask/price shapes while refusing a differently labelled currency.
        const candidates = [];
        const visit = (node, label = 'SeekSkins') => {
            if (Array.isArray(node)) {
                for (const entry of node) visit(entry, label);
                return;
            }
            if (!node || typeof node !== 'object') return;
            if (node.currency && String(node.currency).toUpperCase() !== 'USD') return;
            const marketLabel = node.marketplace || node.market || node.source || label;
            for (const field of ['ask', 'lowest_ask', 'lowest_price', 'min_price', 'price']) {
                const price = Number(node[field]);
                if (Number.isFinite(price) && price > 0) candidates.push({ price, source: String(marketLabel) });
            }
            for (const [key, value] of Object.entries(node)) {
                if (value && typeof value === 'object') visit(value, key);
            }
        };
        visit(item.prices);
        if (!candidates.length) return null;
        candidates.sort((a, b) => a.price - b.price);
        const best = candidates[0];
        return { price: best.price, lowest: best.price, volume: null, source: `SeekSkins · ${best.source}` };
    } catch (error) {
        console.warn(`[MARKET] SeekSkins fallback unavailable for ${marketHashName}: ${error.name === 'AbortError' ? 'timeout' : error.message}`);
        return null;
    } finally {
        clearTimeout(timeout);
    }
}

async function fetchMarketPrice(marketHashName) {
    return await fetchSteamPrice(marketHashName)
        || await fetchSkinCashPrice(marketHashName)
        || await fetchOpenSkinPrice(marketHashName)
        || await fetchSeekSkinsPrice(marketHashName);
}

async function saveMarketPrice(type, key, name, result) {
    await pool.query(`INSERT INTO market_price_cache
        (item_type, item_key, market_hash_name, market_price_usd, lowest_price_usd, volume, fetched_at, price_source)
        VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7)
        ON CONFLICT (item_type, item_key) DO UPDATE SET
            market_hash_name = EXCLUDED.market_hash_name,
            market_price_usd = EXCLUDED.market_price_usd,
            lowest_price_usd = EXCLUDED.lowest_price_usd,
            volume = EXCLUDED.volume,
            fetched_at = NOW(),
            price_source = EXCLUDED.price_source`,
    [type, String(key), name, result.price, result.lowest, result.volume, result.source || 'Steam Community Market']);
}

async function syncCasePrices() {
    if (caseSyncRunning) return;
    caseSyncRunning = true;
    try {
        await ensureMarketPriceSchema();
        const { rows } = await pool.query(`SELECT id, def_index, name FROM store_items
            WHERE is_active = TRUE ORDER BY display_order, id`);
        let updated = 0;
        for (const item of rows) {
            try {
                const cached = await pool.query(`SELECT fetched_at FROM market_price_cache
                    WHERE item_type = 'case' AND item_key = $1`, [String(item.def_index)]);
                if (cached.rows[0] && Date.now() - new Date(cached.rows[0].fetched_at).getTime() < PRICE_REFRESH_MS) continue;

                const result = await fetchMarketPrice(item.name);
                if (!result) continue;
                await saveMarketPrice('case', item.def_index, item.name, result);
                // Existing CSUO prices and balances use whole virtual dollars.
                const virtualPrice = Math.max(0.01, Math.round(result.price * 100) / 100);
                await pool.query('UPDATE store_items SET price_cp = $1 WHERE id = $2', [virtualPrice, item.id]);
                updated++;
            } catch (error) {
                console.warn(`[MARKET] Skipped ${item.name}: ${error.message}`);
            }
        }
        if (updated) console.log(`[MARKET] Refreshed ${updated} case prices from market sources`);
    } catch (error) {
        console.warn('[MARKET] Case price sync unavailable:', error.message);
    } finally {
        caseSyncRunning = false;
    }
}

function positivePrice(value) {
    const price = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(price) && price > 0 && price < 1000000 ? price : null;
}

function errorDetails(error) {
    return error?.message || error?.code || error?.name || String(error);
}

function priceFromOpenSkin(item) {
    if (!item || typeof item !== 'object') return null;
    const steamMedian = positivePrice(item.steam?.median);
    const steamAsk = positivePrice(item.steam?.ask);
    if (steamMedian || steamAsk) {
        return {
            price: steamMedian || steamAsk,
            lowest: steamAsk,
            volume: item.steam?.volume_24h == null || !Number.isFinite(Number(item.steam.volume_24h)) ? null : Number(item.steam.volume_24h),
            source: 'Steam Community Market',
            fetchedAt: item.steam?.updated_at || item.updated_at || null,
        };
    }

    const providers = [
        ['skinport', 'Skinport'],
        ['csfloat', 'CSFloat'],
        ['buff', 'BUFF163'],
        ['youpin', 'YouPin'],
    ];
    const offers = providers
        .map(([key, source]) => ({ key, source, price: positivePrice(item[key]?.ask), fetchedAt: item[key]?.updated_at || item.updated_at || null }))
        .filter(offer => offer.price)
        .sort((a, b) => a.price - b.price);
    if (offers.length) return { price: offers[0].price, lowest: offers[0].price, volume: null, source: offers[0].source, fetchedAt: offers[0].fetchedAt };

    const lowestAsk = positivePrice(item.lowest_ask?.price);
    return lowestAsk ? { price: lowestAsk, lowest: lowestAsk, volume: null, source: item.lowest_ask?.marketplace || 'OpenSkin', fetchedAt: item.updated_at || null } : null;
}

async function fetchJsonSnapshot(url, label) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
        const response = await fetch(url, {
            signal: controller.signal,
            headers: { 'Accept': 'application/json', 'Accept-Encoding': 'gzip', 'User-Agent': 'CSUO-MarketReference/1.0' },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } catch (error) {
        console.warn(`[MARKET] ${label} full price feed unavailable: ${error.name === 'AbortError' ? 'timeout' : errorDetails(error)}`);
        return null;
    } finally {
        clearTimeout(timeout);
    }
}

async function saveSkinPriceBatch(entries) {
    const chunkSize = 400;
    for (let start = 0; start < entries.length; start += chunkSize) {
        const chunk = entries.slice(start, start + chunkSize);
        const keys = chunk.map(entry => entry.name);
        const prices = chunk.map(entry => entry.result.price);
        const lows = chunk.map(entry => entry.result.lowest);
        const volumes = chunk.map(entry => entry.result.volume);
        const sources = chunk.map(entry => entry.result.source);
        const fetchedAts = chunk.map(entry => entry.result.fetchedAt && Number.isFinite(Date.parse(entry.result.fetchedAt)) ? new Date(entry.result.fetchedAt).toISOString() : new Date().toISOString());
        await pool.query(`INSERT INTO market_price_cache
            (item_type, item_key, market_hash_name, market_price_usd, lowest_price_usd, volume, fetched_at, price_source)
            SELECT 'skin', names, names, prices, lows, volumes, fetched_ats, sources
            FROM UNNEST($1::text[], $2::numeric[], $3::numeric[], $4::int[], $5::text[], $6::timestamptz[])
                AS batch(names, prices, lows, volumes, sources, fetched_ats)
            ON CONFLICT (item_type, item_key) DO UPDATE SET
                market_hash_name = EXCLUDED.market_hash_name,
                market_price_usd = EXCLUDED.market_price_usd,
                lowest_price_usd = EXCLUDED.lowest_price_usd,
                volume = EXCLUDED.volume,
                fetched_at = EXCLUDED.fetched_at,
                price_source = EXCLUDED.price_source
            WHERE market_price_cache.fetched_at <= EXCLUDED.fetched_at`,
        [keys, prices, lows, volumes, sources, fetchedAts]);
    }
}

async function syncSkinMarketPrices() {
    if (skinSyncRunning) return;
    skinSyncRunning = true;
    try {
        await ensureMarketPriceSchema();
        const { rows } = await pool.query(`SELECT DISTINCT name FROM skins
            WHERE weapon_id IS NOT NULL AND weapon_id > 0 AND name IS NOT NULL AND name <> ''`);
        const marketNames = new Set();
        for (const { name } of rows) {
            for (const wear of wearNames) {
                marketNames.add(`${name} (${wear})`);
                marketNames.add(`StatTrak™ ${name} (${wear})`);
            }
        }
        if (!marketNames.size) {
            console.warn('[MARKET] Skin price sync skipped: the CS:GO Legacy skin catalog is empty');
            return;
        }

        // OpenSkin supplies Steam prices and several USD marketplace fallbacks
        // in one compressed catalog snapshot. SkinCash fills gaps when an item
        // is not tracked by OpenSkin or has no active price there.
        const [openSkin, skinCash] = await Promise.all([
            fetchJsonSnapshot(OPEN_SKIN_ALL_PRICES_URL, 'OpenSkin'),
            fetchJsonSnapshot(SKINCASH_ALL_PRICES_URL, 'SkinCash'),
        ]);
        const openData = openSkin?.data && typeof openSkin.data === 'object' ? openSkin.data : {};
        const skinCashData = Array.isArray(skinCash?.items) ? skinCash.items : [];
        const fallbackByName = new Map();
        if (String(skinCash?.currency || '').toUpperCase() === 'USD') {
            for (const item of skinCashData) {
                if (!marketNames.has(item.market_hash_name)) continue;
                const price = positivePrice(item.price);
                if (price) fallbackByName.set(item.market_hash_name, {
                    price, lowest: price,
                    volume: item.quantity == null || !Number.isFinite(Number(item.quantity)) ? null : Number(item.quantity),
                    source: 'SkinCash',
                    fetchedAt: skinCash.updated_at || null,
                });
            }
        }

        const entries = [];
        for (const name of marketNames) {
            const fromOpenSkin = priceFromOpenSkin(openData[name]);
            const result = fromOpenSkin || fallbackByName.get(name);
            if (result) entries.push({ name, result });
        }
        if (!entries.length) {
            console.warn('[MARKET] Skin price sync received no supported prices; existing cache was kept');
            return;
        }

        await saveSkinPriceBatch(entries);
        skinPriceCache.clear();
        console.log(`[MARKET] Refreshed ${entries.length}/${marketNames.size} CS:GO Legacy skin variants (Steam first, other USD markets as fallback)`);
    } catch (error) {
        console.warn(`[MARKET] Skin price sync failed; existing cache was kept: ${errorDetails(error)}`);
    } finally {
        skinSyncRunning = false;
    }
}

async function getSkinMarketPrice(skinName, wear, statTrak) {
    if (!wearNames.has(wear)) throw new Error('Invalid wear category');
    const { rows } = await pool.query('SELECT name FROM skins WHERE name = $1 AND weapon_id > 0 LIMIT 1', [skinName]);
    if (!rows.length) throw new Error('Skin not found in catalog');
    const marketHashName = `${statTrak ? 'StatTrak™ ' : ''}${rows[0].name} (${wear})`;
    const key = marketHashName;
    const cached = skinPriceCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < SKIN_CACHE_MS) return cached;

    const stored = await pool.query(`SELECT market_price_usd, lowest_price_usd, volume, fetched_at, price_source
        FROM market_price_cache WHERE item_type = 'skin' AND item_key = $1`, [key]);
    if (stored.rows[0] && Date.now() - new Date(stored.rows[0].fetched_at).getTime() < SKIN_CACHE_MS) {
        const value = { price: Number(stored.rows[0].market_price_usd), lowest: stored.rows[0].lowest_price_usd == null ? null : Number(stored.rows[0].lowest_price_usd), volume: stored.rows[0].volume, fetchedAt: stored.rows[0].fetched_at, source: stored.rows[0].price_source || 'Steam Community Market' };
        skinPriceCache.set(key, value);
        return value;
    }

    const result = await fetchMarketPrice(marketHashName);
    if (!result) return stored.rows[0] ? {
        price: Number(stored.rows[0].market_price_usd),
        lowest: stored.rows[0].lowest_price_usd == null ? null : Number(stored.rows[0].lowest_price_usd),
        volume: stored.rows[0].volume,
        fetchedAt: stored.rows[0].fetched_at,
        source: stored.rows[0].price_source || 'Steam Community Market',
        stale: true
    } : null;

    await saveMarketPrice('skin', key, marketHashName, result);
    const value = { ...result, fetchedAt: new Date().toISOString() };
    skinPriceCache.set(key, value);
    return value;
}

function quickSellPrice(marketPrice) {
    return Math.max(0.01, Math.floor(Number(marketPrice) * 0.9 * 100) / 100);
}

module.exports = { ensureMarketPriceSchema, syncCasePrices, syncSkinMarketPrices, getSkinMarketPrice, quickSellPrice };
