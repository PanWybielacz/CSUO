const fs = require('fs');
const path = require('path');

const paintKitFile = path.join(__dirname, 'legacy_paints.txt');
const legacyPaintKits = new Set(
    fs.readFileSync(paintKitFile, 'utf8')
        .split(/\r?\n/)
        .map(value => Number.parseInt(value.trim(), 10))
        .filter(value => Number.isInteger(value) && value > 0)
);

if (legacyPaintKits.size === 0) {
    throw new Error(`The CS:GO Legacy paint kit allowlist is empty: ${paintKitFile}`);
}

// All values come from the local, curated integer allowlist. Embedding them in
// the SQL predicate keeps it usable in queries with different parameter lists.
const paintKitArraySql = `ARRAY[${[...legacyPaintKits].join(',')}]::int[]`;

// CS:GO Legacy weapon definition indexes from its local item catalog. This
// intentionally excludes CS2-only definitions such as the Kukri knife (526).
const legacyWeaponIds = [
    1, 2, 3, 4, 7, 8, 9, 10, 11, 13, 14, 16, 17, 19, 23, 24, 25, 26,
    27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 38, 39, 40, 60, 61, 63, 64,
    500, 503, 505, 506, 507, 508, 509, 512, 514, 515, 516, 517, 518, 519,
    520, 521, 522, 523, 525,
];
const legacyWeaponArraySql = `ARRAY[${legacyWeaponIds.join(',')}]::int[]`;

// Weapon definitions that can appear as CS:GO knives. Keep detection based on
// both definition IDs and catalog labels so mislabeled database rows still get
// the correct Covert tier in inventory, the marketplace, and the upgrader.
const legacyKnifeIds = [42, 59, 500, 503, 505, 506, 507, 508, 509, 512, 514, 515, 516, 517, 518, 519, 520, 521, 522, 523, 525, 526];
const legacyKnifeIdSet = new Set(legacyKnifeIds);

function isKnifeItem(item = {}) {
    const id = Number(item.def_index ?? item.weapon_id ?? item.defIndex);
    if (Number.isInteger(id) && legacyKnifeIdSet.has(id)) return true;
    const labels = [item.category, item.weapon, item.name].filter(Boolean).join(' ').toLowerCase();
    return /\b(knife|bayonet|karambit|daggers|kukri)\b/i.test(labels);
}

// Selling is based on the actual CS:GO Legacy install. The curated list above
// intentionally leaves out a few locally installed CSUO paint kits; those
// items can still be sold if their paint kit exists in this game's items_game
// and the weapon is a Legacy weapon or glove. Newer CS2 paint kits absent from
// the local schema remain blocked.
const legacyGloveIds = [5027, 5028, 5029, 5030, 5031, 5032, 5033, 5034, 5035];
const sellableLegacyWeaponIds = [...new Set([...legacyWeaponIds, ...legacyGloveIds])];
const sellableLegacyWeaponArraySql = `ARRAY[${sellableLegacyWeaponIds.join(',')}]::int[]`;

function loadInstalledPaintKits() {
    const installDir = process.env.CSGO_INSTALL_DIR || 'D:\\Programy\\Steam\\steamapps\\common\\csgo legacy';
    const itemsGamePath = path.join(installDir, 'csgo', 'scripts', 'items', 'items_game.txt');
    try {
        const text = fs.readFileSync(itemsGamePath, 'utf8');
        const start = text.indexOf('"paint_kits"');
        const end = text.indexOf('"paint_kits_rarity"', start);
        if (start < 0 || end <= start) return null;

        const section = text.slice(start, end);
        const ids = new Set();
        const expression = /^\s*"(\d+)"\s*\r?\n\s*\{/gm;
        let match;
        while ((match = expression.exec(section)) !== null) ids.add(Number(match[1]));
        return ids.size ? ids : null;
    } catch (_) {
        return null;
    }
}

const installedPaintKits = loadInstalledPaintKits();
const sellablePaintKits = installedPaintKits || legacyPaintKits;
const sellablePaintKitArraySql = `ARRAY[${[...sellablePaintKits].join(',')}]::int[]`;

function legacyPaintSql(alias = '') {
    if (alias && !/^[a-z_][a-z0-9_]*$/i.test(alias)) {
        throw new Error('Invalid SQL alias for legacy paint filter');
    }
    const column = alias ? `${alias}.paint_kit` : 'paint_kit';
    return `${column} = ANY(${paintKitArraySql})`;
}

function legacyWeaponSql(alias = '') {
    if (alias && !/^[a-z_][a-z0-9_]*$/i.test(alias)) {
        throw new Error('Invalid SQL alias for legacy weapon filter');
    }
    const column = alias ? `${alias}.weapon_id` : 'weapon_id';
    return `${column} = ANY(${legacyWeaponArraySql})`;
}

function isLegacyWeaponId(weaponId) {
    const id = Number(weaponId);
    return Number.isInteger(id) && legacyWeaponIds.includes(id);
}

function isLegacyPaintKit(paintKit) {
    const id = Number(paintKit);
    return Number.isInteger(id) && legacyPaintKits.has(id);
}

function isSellableLegacySkin(weaponId, paintKit) {
    const weapon = Number(weaponId);
    const paint = Number(paintKit);
    return Number.isInteger(weapon) && sellableLegacyWeaponIds.includes(weapon) &&
        Number.isInteger(paint) && sellablePaintKits.has(paint);
}

function sellableLegacySkinSql(alias = '', weaponColumnName = 'weapon_id') {
    if (alias && !/^[a-z_][a-z0-9_]*$/i.test(alias)) {
        throw new Error('Invalid SQL alias for sellable Legacy skin filter');
    }
    if (!/^[a-z_][a-z0-9_]*$/i.test(weaponColumnName)) {
        throw new Error('Invalid weapon column for sellable Legacy skin filter');
    }
    const weaponColumn = alias ? `${alias}.${weaponColumnName}` : weaponColumnName;
    const paintColumn = alias ? `${alias}.paint_kit` : 'paint_kit';
    return `${weaponColumn} = ANY(${sellableLegacyWeaponArraySql}) AND ${paintColumn} = ANY(${sellablePaintKitArraySql})`;
}

module.exports = {
    isLegacyPaintKit,
    legacyPaintSql,
    legacyWeaponSql,
    legacyKnifeWeaponIds: legacyKnifeIds,
    isLegacyWeaponId,
    isKnifeItem,
    isSellableLegacySkin,
    sellableLegacySkinSql,
};
