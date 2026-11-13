const express = require('express');
const multer = require('multer');
const AdmZip = require('adm-zip');
const { execFile } = require('child_process');
const { promisify } = require('util');
const cors = require('cors');
const session = require('express-session');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const pool = require('./db');
const matchmaker = require('./matchmaker');
const rcon = require('./rcon');
const marketPrices = require('./market-prices');
const { isLegacyPaintKit, legacyPaintSql, legacyWeaponSql, isSellableLegacySkin, sellableLegacySkinSql, isKnifeItem, legacyKnifeWeaponIds } = require('./legacy-catalog');

const execFileAsync = promisify(execFile);

const app = express();
const PORT = process.env.PORT || 3000;
const API_URL = process.env.API_URL || 'http://localhost:3000';
const DISCORD_GUILD_ID = process.env.DISCORD_GUILD_ID || '1563997371619090563';
const DISCORD_WHITELIST_ROLE_ID = process.env.DISCORD_WHITELIST_ROLE_ID || '1564001541776474132';
const DISCORD_ADMIN_ROLE_IDS = String(process.env.DISCORD_ADMIN_ROLE_IDS || '').split(',').map(id => id.trim()).filter(id => /^\d{17,20}$/.test(id));
const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || '';
const DISCORD_NEWS_CHANNEL_IDS = String(process.env.DISCORD_NEWS_CHANNEL_IDS || process.env.DISCORD_NEWS_CHANNEL_ID || '')
    .split(',').map(id => id.trim()).filter(id => /^\d{17,20}$/.test(id));
const CSUO_INTERNAL_API_KEY = process.env.CSUO_INTERNAL_API_KEY || '';
let discordNewsCache = { expiresAt: 0, items: [] };
let discoveredDiscordNewsChannelId = '';
let discordNewsChannelCheckedAt = 0;

// Local CS:GO Legacy files used by the GC and custom music kit installer.
const CSGO_INSTALL_DIR = process.env.CSGO_INSTALL_DIR || 'D:\\Programy\\Steam\\steamapps\\common\\csgo legacy';
const CSGO_CONTENT_DIR = path.join(CSGO_INSTALL_DIR, 'csgo');
const CSGO_GC_DIR = process.env.CSUO_GC_DIR || path.join(CSGO_INSTALL_DIR, 'csuo', 'csgo_gc');
const CSGO_GC_INVENTORY_DIR = path.join(CSGO_GC_DIR, 'inventory');
const CSGO_GC_REWARDS_DIR = path.join(CSGO_GC_DIR, 'rewards');
const CSGO_GC_REMOVE_DIR = path.join(CSGO_GC_DIR, 'remove');
const CSGO_GC_MARKET_REWARDS_DIR = path.join(CSGO_GC_DIR, 'marketplace', 'rewards');
const DISCORD_WHITELIST_FILE = path.join(CSGO_GC_DIR, 'discord-whitelist.txt');
let marketplaceSchemaReady = null;
let discordWhitelistSchemaReady = null;
let socialSchemaReady = null;
let knifeRarityReady = null;
let storePurchaseSchemaReady = null;
const discordRoleCache = new Map();
let discordRolesCache = { expiresAt: 0, roles: [] };

async function ensureStorePurchaseSchema() {
    if (!storePurchaseSchemaReady) {
        storePurchaseSchemaReady = pool.query(`CREATE TABLE IF NOT EXISTS store_purchase_requests (
            steam_id VARCHAR(17) NOT NULL,
            request_id VARCHAR(80) NOT NULL,
            request_hash CHAR(64) NOT NULL,
            response_json JSONB NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (steam_id, request_id)
        )`).catch(error => {
            storePurchaseSchemaReady = null;
            throw error;
        });
    }
    await storePurchaseSchemaReady;
}

async function ensureDiscordWhitelistSchema() {
    if (!discordWhitelistSchemaReady) {
        discordWhitelistSchemaReady = pool.query(`CREATE TABLE IF NOT EXISTS discord_whitelist (
            steam_id VARCHAR(17) PRIMARY KEY,
            discord_id VARCHAR(24) NOT NULL UNIQUE,
            role_verified BOOLEAN NOT NULL DEFAULT FALSE,
            verified_at TIMESTAMPTZ,
            linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`).catch(error => {
            discordWhitelistSchemaReady = null;
            throw error;
        });
    }
    await discordWhitelistSchemaReady;
}

async function checkDiscordWhitelistRole(discordId) {
    if (!DISCORD_BOT_TOKEN) return { available: false, hasRole: false, reason: 'Discord bot token is not configured' };
    if (!/^\d{17,20}$/.test(String(discordId))) return { available: true, hasRole: false, reason: 'Invalid Discord account' };
    const cached = discordRoleCache.get(String(discordId));
    if (cached && Date.now() - cached.checkedAt < 30000) return cached;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    try {
        const response = await fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/members/${discordId}`, {
            signal: controller.signal,
            headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, Accept: 'application/json' }
        });
        if (response.status === 404) {
            const result = { available: true, hasRole: false, reason: 'Discord account is not in the CSUO server', checkedAt: Date.now() };
            discordRoleCache.set(String(discordId), result);
            return result;
        }
        if (!response.ok) return { available: false, hasRole: false, reason: `Discord verification failed (${response.status})` };
        const member = await response.json();
        const avatarHash = member.user?.avatar;
        const avatarUrl = avatarHash
            ? `https://cdn.discordapp.com/avatars/${member.user.id}/${avatarHash}.png?size=128`
            : null;
        const result = {
            available: true,
            hasRole: Array.isArray(member.roles) && member.roles.includes(DISCORD_WHITELIST_ROLE_ID),
            discordId: String(member.user?.id || discordId),
            discordName: member.nick || member.user?.global_name || member.user?.username || String(discordId),
            roles: Array.isArray(member.roles) ? member.roles : [],
            avatarUrl,
            reason: 'Discord role checked',
            checkedAt: Date.now()
        };
        discordRoleCache.set(String(discordId), result);
        return result;
    } catch (error) {
        return { available: false, hasRole: false, reason: error.name === 'AbortError' ? 'Discord verification timed out' : 'Discord is unreachable' };
    } finally {
        clearTimeout(timeout);
    }
}

async function getDiscordRoles() {
    if (!DISCORD_BOT_TOKEN) throw new Error('Discord bot token is not configured');
    if (discordRolesCache.expiresAt > Date.now()) return discordRolesCache.roles;
    const response = await fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/roles`, {
        headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) throw new Error(`Discord role lookup failed (${response.status})`);
    const roles = await response.json();
    discordRolesCache = { expiresAt: Date.now() + 60000, roles: Array.isArray(roles) ? roles : [] };
    return discordRolesCache.roles;
}

async function checkDiscordAdminAccess(discordId) {
    if (!DISCORD_BOT_TOKEN) return { allowed: false, available: false, reason: 'Discord bot token is not configured' };
    const memberStatus = await checkDiscordWhitelistRole(discordId);
    if (!memberStatus.available) return { allowed: false, available: false, reason: memberStatus.reason };
    if (!memberStatus.roles) return { allowed: false, available: true, reason: 'Discord account is not in the CSUO server' };
    try {
        const [roles, guildResponse] = await Promise.all([
            getDiscordRoles(),
            fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}`, {
                headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, Accept: 'application/json' },
                signal: AbortSignal.timeout(7000)
            })
        ]);
        if (!guildResponse.ok) return { allowed: false, available: false, reason: `Discord server lookup failed (${guildResponse.status})` };
        const guild = await guildResponse.json();
        const memberRoleIds = new Set(memberStatus.roles.map(String));
        const hasConfiguredAdminRole = DISCORD_ADMIN_ROLE_IDS.some(id => memberRoleIds.has(id));
        const hasDiscordAdminPermission = roles.some(role => {
            if (!memberRoleIds.has(String(role.id))) return false;
            try {
                const permissions = BigInt(role.permissions || '0');
                return (permissions & 0x8n) !== 0n || (permissions & 0x20n) !== 0n;
            } catch { return false; }
        });
        const isOwner = String(guild.owner_id || '') === String(discordId);
        return {
            allowed: isOwner || hasConfiguredAdminRole || hasDiscordAdminPermission,
            available: true,
            discordId: String(discordId),
            discordName: memberStatus.discordName,
            avatarUrl: memberStatus.avatarUrl,
            reason: isOwner || hasConfiguredAdminRole || hasDiscordAdminPermission ? 'Discord administrator verified' : 'A Discord administrator role is required'
        };
    } catch (error) {
        return { allowed: false, available: false, reason: error.name === 'AbortError' ? 'Discord permission check timed out' : error.message || 'Discord is unreachable' };
    }
}

async function getDiscordWhitelistStatus(steamId) {
    await ensureDiscordWhitelistSchema();
    const result = await pool.query('SELECT discord_id FROM discord_whitelist WHERE steam_id = $1', [String(steamId)]);
    if (!result.rows.length) return { allowed: false, linked: false, discordAvatarUrl: null, reason: 'Connect a Discord account with the Whitelisted role' };
    const discordId = result.rows[0].discord_id;
    const role = await checkDiscordWhitelistRole(discordId);
    if (!role.available) return { allowed: false, linked: true, reason: role.reason, unavailable: true };
    await pool.query('UPDATE discord_whitelist SET role_verified = $1, verified_at = NOW() WHERE steam_id = $2', [role.hasRole, String(steamId)]);
    return { allowed: role.hasRole, linked: true, discordAvatarUrl: role.avatarUrl || null, reason: role.hasRole ? 'Whitelisted' : 'The Whitelisted role is missing' };
}

async function syncDiscordWhitelistFile() {
    try {
        await ensureDiscordWhitelistSchema();
        const { rows } = await pool.query('SELECT steam_id, discord_id FROM discord_whitelist ORDER BY steam_id');
        const allowed = [];
        for (const row of rows) {
            const role = await checkDiscordWhitelistRole(row.discord_id);
            if (!role.available) throw new Error(role.reason);
            await pool.query('UPDATE discord_whitelist SET role_verified = $1, verified_at = NOW() WHERE steam_id = $2', [role.hasRole, row.steam_id]);
            if (role.hasRole) allowed.push(row.steam_id);
        }
        fs.mkdirSync(path.dirname(DISCORD_WHITELIST_FILE), { recursive: true });
        const expiresAt = Math.floor(Date.now() / 1000) + 120;
        const content = [`# expires_at=${expiresAt}`, ...allowed].join('\n') + '\n';
        const temp = `${DISCORD_WHITELIST_FILE}.${process.pid}.tmp`;
        fs.writeFileSync(temp, content, 'utf8');
        fs.renameSync(temp, DISCORD_WHITELIST_FILE);
    } catch (error) {
        console.warn('[DISCORD] Whitelist sync failed; the game-server allowlist will expire:', error.message);
    }
}

async function requireDiscordWhitelist(steamId, res) {
    if (!/^\d{17}$/.test(String(steamId || ''))) {
        res.status(400).json({ error: 'A valid SteamID64 is required' });
        return false;
    }
    try {
        const status = await getDiscordWhitelistStatus(steamId);
        if (!status.allowed) {
            res.status(status.unavailable ? 503 : 403).json({ error: status.reason, whitelist: status });
            return false;
        }
        return true;
    } catch (error) {
        res.status(503).json({ error: 'Discord whitelist could not be verified' });
        return false;
    }
}

async function ensureMarketplaceSchema() {
    if (!marketplaceSchemaReady) {
        marketplaceSchemaReady = (async () => {
            await pool.query(`CREATE TABLE IF NOT EXISTS marketplace_listings (
                id SERIAL PRIMARY KEY,
                seller_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                item_id BIGINT NOT NULL,
                def_index INTEGER NOT NULL,
                paint_kit INTEGER DEFAULT 0,
                name VARCHAR(128) NOT NULL,
                image_url TEXT,
                rarity VARCHAR(32),
                float_value NUMERIC(10,6),
                pattern_seed INTEGER,
                stat_trak BOOLEAN DEFAULT FALSE,
                price_cp NUMERIC(12,2) NOT NULL,
                status VARCHAR(16) DEFAULT 'active',
                created_at TIMESTAMP DEFAULT NOW(),
                sold_at TIMESTAMP,
                UNIQUE(seller_id, item_id)
            )`);
            await pool.query(`ALTER TABLE marketplace_listings
                ALTER COLUMN price_cp TYPE NUMERIC(12,2) USING price_cp::numeric(12,2),
                ADD COLUMN IF NOT EXISTS item_quality INTEGER DEFAULT 0,
                ADD COLUMN IF NOT EXISTS item_rarity INTEGER DEFAULT 1,
                ADD COLUMN IF NOT EXISTS music_index INTEGER DEFAULT 0,
                ADD COLUMN IF NOT EXISTS kill_eater INTEGER DEFAULT 0,
                ADD COLUMN IF NOT EXISTS kill_eater_type INTEGER DEFAULT 0,
                ADD COLUMN IF NOT EXISTS custom_name TEXT DEFAULT '',
                ADD COLUMN IF NOT EXISTS buyer_id INTEGER REFERENCES players(id)`);
            await pool.query(`CREATE TABLE IF NOT EXISTS marketplace_deliveries (
                listing_id INTEGER PRIMARY KEY REFERENCES marketplace_listings(id) ON DELETE CASCADE,
                recipient_steam_id VARCHAR(17) NOT NULL,
                item_payload JSONB NOT NULL,
                created_at TIMESTAMP DEFAULT NOW(),
                delivered_at TIMESTAMP
            )`);
            await pool.query('CREATE INDEX IF NOT EXISTS idx_marketplace_status ON marketplace_listings(status)');
        })().catch(error => {
            marketplaceSchemaReady = null;
            throw error;
        });
    }
    await marketplaceSchemaReady;
}

function appendMarketplaceReward(steamId, item) {
    fs.mkdirSync(CSGO_GC_MARKET_REWARDS_DIR, { recursive: true });
    const rewardPath = path.join(CSGO_GC_MARKET_REWARDS_DIR, `${steamId}.json`);
    let rewards = [];
    if (fs.existsSync(rewardPath)) {
        try { rewards = JSON.parse(fs.readFileSync(rewardPath, 'utf8')); } catch { rewards = []; }
    }
    const rewardId = item.id || crypto.randomUUID();
    if (rewards.some(reward => reward.id === rewardId)) return;
    // Keep this exact key order and numeric field types: the game client parses
    // market_item rewards with an ordered schema matcher.
    rewards.push({
        id: rewardId,
        type: 'market_item',
        def_index: Number(item.def_index) || 0,
        paint_kit: Number(item.paint_kit) || 0,
        rarity: Number(item.rarity) || 1,
        quality: Number(item.quality) || 0,
        float_value: Number(item.float_value) || 0,
        pattern_seed: Number(item.pattern_seed) || 0,
        stat_trak: Number(item.stat_trak) ? 1 : 0,
        music_index: Number(item.music_index) || 0,
        kill_eater: Number(item.kill_eater) || 0,
        kill_eater_type: Number(item.kill_eater_type) || 0,
        // Keep extra display metadata after the GC's fixed field sequence.
        // The client parser matches the required fields above in order and ignores trailing keys.
        name: String(item.name || ''),
        image_url: String(item.image_url || ''),
        display_rarity: String(item.display_rarity || ''),
        custom_name: String(item.custom_name || ''),
    });
    const tempPath = `${rewardPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(rewards, null, 2));
    fs.renameSync(tempPath, rewardPath);
}

// Steam item IDs are uint64 values and frequently exceed JavaScript's safe
// integer range. Preserve those JSON number tokens as strings before parsing
// so admin removal, selling, and marketplace actions keep the exact ID.
function parseGameInventory(raw) {
    const safeJson = String(raw).replace(/("item_id"\s*:\s*)(\d+)(?=\s*[,}])/g, '$1"$2"');
    const inventory = JSON.parse(safeJson);
    if (!Array.isArray(inventory)) throw new Error('Inventory file must contain an array.');
    return inventory;
}

function appendCaseReward(steamId, defIndex, itemName) {
    fs.mkdirSync(CSGO_GC_REWARDS_DIR, { recursive: true });
    const rewardPath = path.join(CSGO_GC_REWARDS_DIR, `${steamId}.json`);
    let rewards = [];
    if (fs.existsSync(rewardPath)) {
        try {
            rewards = JSON.parse(fs.readFileSync(rewardPath, 'utf8'));
            if (!Array.isArray(rewards)) rewards = [];
        } catch { rewards = []; }
    }
    rewards.push({ id: crypto.randomUUID(), type: 'case', value: Number(defIndex), itemName: String(itemName || '') });
    const tempPath = `${rewardPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(rewards, null, 2));
    fs.renameSync(tempPath, rewardPath);
}

function queueMarketplaceRemoval(steamId, itemId) {
    fs.mkdirSync(CSGO_GC_REMOVE_DIR, { recursive: true });
    fs.appendFileSync(path.join(CSGO_GC_REMOVE_DIR, `${steamId}.txt`), `${itemId}\n`);
}

async function flushMarketplaceDeliveries() {
    await ensureMarketplaceSchema();
    const pending = await pool.query(`SELECT listing_id, recipient_steam_id, item_payload
        FROM marketplace_deliveries WHERE delivered_at IS NULL ORDER BY created_at LIMIT 100`);
    for (const delivery of pending.rows) {
        appendMarketplaceReward(delivery.recipient_steam_id, delivery.item_payload);
        await pool.query('UPDATE marketplace_deliveries SET delivered_at = NOW() WHERE listing_id = $1 AND delivered_at IS NULL', [delivery.listing_id]);
    }
}
const ITEM_ICON_CATALOG = (() => {
    try {
        return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'csgo-item-icons.json'), 'utf8'));
    } catch (error) {
        console.warn('[INVENTORY] CS:GO item icon catalog unavailable:', error.message);
        return { items: {}, music_kits: {} };
    }
})();

const RARITY_NAMES = ['common', 'uncommon', 'rare', 'mythical', 'legendary', 'ancient', 'unusual'];

// CS:GO Legacy catalog stops at the Revolution Case. Music kits #2–69
// belong to the CS:GO-era catalog; #1 is the CS2 default and #70 duplicates
// the original CS:GO default kit already represented by #2.
const CSGO_LEGACY_CASES = [
    [4001, 'CS:GO Weapon Case'], [4002, 'eSports 2013 Case'], [4003, 'Operation Bravo Case'],
    [4004, 'CS:GO Weapon Case 2'], [4005, 'eSports 2013 Winter Case'],
    [4009, 'Winter Offensive Weapon Case'], [4010, 'CS:GO Weapon Case 3'],
    [4011, 'Operation Phoenix Weapon Case'], [4017, 'Huntsman Weapon Case'],
    [4018, 'Operation Breakout Weapon Case'], [4019, 'eSports 2014 Summer Case'],
    [4029, 'Operation Vanguard Weapon Case'], [4061, 'Chroma Case'], [4089, 'Chroma 2 Case'],
    [4091, 'Falchion Case'], [4138, 'Shadow Case'], [4186, 'Revolver Case'],
    [4187, 'Operation Wildfire Case'], [4233, 'Chroma 3 Case'], [4236, 'Gamma Case'],
    [4281, 'Gamma 2 Case'], [4288, 'Glove Case'], [4351, 'Spectrum Case'],
    [4352, 'Operation Hydra Case'], [4403, 'Spectrum 2 Case'], [4471, 'Clutch Case'],
    [4482, 'Horizon Case'], [4548, 'Danger Zone Case'], [4598, 'Prisma Case'],
    [4620, 'Shattered Web Case'], [4669, 'CS20 Case'], [4695, 'Prisma 2 Case'],
    [4698, 'Fracture Case'], [4717, 'Operation Broken Fang Case'], [4747, 'Snakebite Case'],
    [4790, 'Operation Riptide Case'], [4818, 'Dreams & Nightmares Case'],
    [4846, 'Recoil Case'], [4880, 'Revolution Case'],
];
const CSGO_LEGACY_CASE_IDS = CSGO_LEGACY_CASES.map(([defIndex]) => defIndex);
const CSGO_LEGACY_MUSIC_KIT_IDS = Array.from({ length: 68 }, (_, index) => index + 2);
const MUSIC_KIT_ITEM_DEF_INDEX = 1314;
const CSGO_CUSTOM_MUSIC_KITS = [
    {
        music_id: 75,
        name: 'Sometimes I Get',
        artist: 'Curbi',
        description: 'Sometimes I Get by Curbi. A custom CSUO music kit.',
        image_url: '/img/music-kits/75.png',
        price_cp: 5.00,
        display_order: 1004,
    },
    {
        music_id: 71,
        name: 'Side by Side',
        artist: 'Bladee',
        description: 'A custom CSUO music kit featuring Side by Side by Bladee.',
        image_url: '/img/music-kits/71.png',
        price_cp: 5.00,
        display_order: 1000,
    },
    {
        music_id: 72,
        name: 'Fever',
        artist: 'BUCKSHOT & FAKEMINK',
        description: 'Fever by BUCKSHOT & FAKEMINK.',
        image_url: '/img/music-kits/72.png',
        price_cp: 5.00,
        display_order: 1001,
    },
    {
        music_id: 73,
        name: 'Sicko Mode',
        artist: 'Travis Scott',
        description: 'Sicko Mode by Travis Scott.',
        image_url: '/img/music-kits/73.png',
        price_cp: 5.00,
        display_order: 1002,
    },
];

const CSGO_CASE_DESCRIPTIONS = {
    4001: 'The original CS:GO case, featuring a landmark collection of classic weapon finishes.',
    4002: 'A tournament-era case with a bold, competitive look.',
    4003: 'Operation Bravo brings an iconic early-CS:GO collection with a confident, tactical style.',
    4004: 'A second wave of classic CS:GO finishes from the early case era.',
    4005: 'A winter-season lineup of distinctive community weapon designs.',
    4009: 'Winter Offensive pairs a cold-weather theme with striking community finishes.',
    4010: 'A third collection of classic CS:GO weapon finishes.',
    4011: 'Operation Phoenix brings a fiery, action-focused visual theme.',
    4017: 'A rugged collection from the Huntsman case era.',
    4018: 'Operation Breakout delivers a sharp, fast-paced collection style.',
    4019: 'A summer tournament case with a competitive-season feel.',
    4029: 'Operation Vanguard brings a tactical, field-ready look.',
    4061: 'The first Chroma collection is bright, vivid, and built to stand out.',
    4089: 'Chroma 2 turns the color and contrast up another notch.',
    4091: 'The Falchion collection pairs sleek shapes with bold color.',
    4138: 'Shadow brings a darker, more dramatic look to the collection.',
    4186: 'A hard-edged lineup from the Revolver case era.',
    4187: 'Operation Wildfire makes a fiery statement with high-impact designs.',
    4233: 'Chroma 3 continues the vivid, color-forward series.',
    4236: 'Gamma brings luminous color and clean, modern styling.',
    4281: 'Gamma 2 gives the luminous collection a deeper, sharper edge.',
    4288: 'The Glove case collection has a bold, versatile visual identity.',
    4351: 'Spectrum is a bright, prismatic collection of community designs.',
    4352: 'Operation Hydra brings an elite look with a high-contrast finish.',
    4403: 'Spectrum 2 continues the colorful, prismatic lineup.',
    4471: 'Clutch brings expressive community designs made to stand out.',
    4482: 'Horizon pairs clean lines with vibrant color.',
    4548: 'Danger Zone adds a bold, high-energy survival theme.',
    4598: 'Prisma is a vivid showcase of modern community artwork.',
    4620: 'Operation Shattered Web brings a covert, gritty atmosphere.',
    4669: 'The CS20 case celebrates twenty years of Counter-Strike.',
    4695: 'Prisma 2 returns with a richer, sharper color palette.',
    4698: 'Fracture brings graphic, high-contrast community designs.',
    4717: 'Operation Broken Fang delivers a sleek, competitive edge.',
    4747: 'Snakebite mixes bold, modern designs with a sharp visual bite.',
    4790: 'Operation Riptide brings a coastal twist to its tactical look.',
    4818: 'Dreams & Nightmares balances vivid dreamlike art with darker tones.',
    4846: 'Recoil features a bold selection of contemporary community designs.',
    4880: 'Revolution closes the CS:GO case era with expressive community finishes.',
};

const CSGO_MUSIC_KIT_DESCRIPTIONS = {
    2: 'The classic CS:GO soundtrack, preserved as the original legacy music kit.',
    3: 'Daniel Sadowski brings tense, cinematic energy to every round.',
    4: "Noisia's precise electronic sound is built for high-pressure rounds.",
    5: "Robert Allaire's driving score gives the match a gritty, tactical edge.",
    6: "Sean Murray's layered electronic soundtrack keeps long matches focused.",
    7: 'Feed Me brings bright, high-tempo electronic beats to the battlefield.',
    8: "Dren's explosive, industrial sound sets the tone for clutch moments.",
    9: "Austin Wintory's cinematic score gives every round a widescreen feel.",
    10: "Sasha's deep, atmospheric electronic set keeps the match in motion.",
    11: "Skog's heavy, relentless sound for players who like their rounds loud.",
    12: 'Midnight Riders bring a seasonal rock soundtrack to the server.',
    13: "Matt Lange's rhythmic electronic production is tuned for focus.",
    14: "Mateo Messina's dramatic score turns every clutch into a set piece.",
    15: 'A neon-drenched soundtrack inspired by the world of Hotline Miami.',
    16: 'Daniel Sadowski delivers a bold, cinematic sound with a competitive pulse.',
    17: "Damjan Mravunac's atmospheric score brings a thoughtful, cinematic mood.",
    18: "Proxy's high-impact electronic beats are ready for the next round.",
    19: 'Ki:Theory fuses dark alternative-rock energy with sharp electronic production.',
    20: "Troels Folmann's eclectic soundtrack mixes playful hooks with action.",
    21: "Kelly Bailey's ominous, industrial sound brings a classic Half-Life mood.",
    22: "Skog's hard-edged follow-up is built around punchy metal intensity.",
    23: 'Daniel Sadowski channels arcade tones into a sharp, modern kit.',
    24: "AWOLNATION's anthemic alternative sound brings stadium-scale energy.",
    25: "Mord Fustang's sleek electro-house sound is bright and high-energy.",
    26: 'Michael Bross sets a sci-fi tone with bold, cinematic electronic music.',
    27: "Ian Hultquist's tense, atmospheric score keeps every round on edge.",
    28: 'New Beat Fund adds a playful, upbeat alternative-rock edge.',
    29: "Beartooth's raw, explosive sound turns up the intensity.",
    30: "Lennie Moore's brass-led funk gives the match a cool, old-school swing.",
    31: "Darude's energetic electronic sound brings the pulse of a classic.",
    32: 'Beartooth returns with a heavier, more relentless kit.',
    33: 'Blitz Kids bring bright alternative-rock hooks and arena energy.',
    34: "Hundredth's melodic, atmospheric sound offers a calmer counterpoint.",
    35: "Neck Deep's high-energy pop-punk soundtrack is made for full-throttle rounds.",
    36: "Roam's punchy pop-punk sound is driven by fast, memorable hooks.",
    37: 'Twin Atlantic pairs soaring alternative rock with a polished electronic edge.',
    38: "Skog's arena-ready metal sound is made for high-pressure finishes.",
    39: "The Verkkars' instantly recognizable anthem brings match-day energy.",
    40: 'A legendary sci-fi soundtrack from Halo: The Master Chief Collection.',
    41: "Scarlxrd's aggressive, high-impact sound comes with an unfiltered edge.",
    42: "A return to Half-Life's tense, industrial atmosphere, reimagined for the arena.",
    43: "Austin Wintory's sweeping score brings orchestral scale and drama.",
    44: "Dren's offbeat, action-packed soundtrack has a distinctive western flair.",
    45: 'Daniel Sadowski blends dramatic themes with a sharp, cinematic edge.',
    46: 'Tree Adams and Ben Bromfield deliver a rugged, mission-ready score.',
    47: "Tim Huling's moody, noir-inspired sound pairs tension with style.",
    48: "Sam Marshall's confident groove brings polished, upbeat energy.",
    49: "Matt Levine's atmospheric electronic score keeps the mood focused.",
    50: "Amon Tobin's experimental sound design brings a tense, cinematic edge.",
    51: "Darren Korb's mythic, rock-driven soundtrack is inspired by Hades.",
    52: "Neck Deep's signature pop-punk energy is loud, melodic, and unrestrained.",
    53: "Scarlxrd's abrasive, high-energy sound has a dark, distorted edge.",
    54: "Austin Wintory shifts to a lighter, warm, atmospheric orchestral mood.",
    55: "Chipzel's crisp chiptune melodies bring arcade nostalgia at full speed.",
    56: "Freaky DNA's energetic electronic production keeps the soundtrack moving.",
    57: 'Jesse Harlin builds a sweeping sci-fi soundtrack for a battle among the stars.',
    58: "Laura Shigihara's upbeat, melodic soundtrack celebrates momentum.",
    59: "Sarah Schachner's modern cinematic score balances precision and intensity.",
    60: 'bbno$ brings playful rap energy and a cheeky attitude to the match.',
    61: 'The Verkkars and n0thing turn a familiar meme into a high-energy anthem.',
    62: "3kliksphilip's creator-led soundtrack is made for longtime CS players.",
    63: 'Humanity’s Last Breath delivers a dark, heavy, atmospheric wall of sound.',
    64: "Juelz's bass-heavy electronic production is built for high-impact rounds.",
    65: "Knock2's explosive, fast-paced electronic anthem is made to hit hard.",
    66: 'Meechy Darko brings shadowy hip-hop atmosphere with a cinematic edge.',
    67: "Sullivan King's blend of heavy guitar and electronic intensity hits hard.",
    68: 'Perfect World brings a vivid, cinematic soundtrack with a Chinese-inspired feel.',
    69: "Denzel Curry's high-voltage rap energy is sharp and uncompromising.",
};

let storeCatalogReady = null;

async function ensureCustomMusicKitSchema() {
    await pool.query(`CREATE TABLE IF NOT EXISTS custom_music_kits (
        music_id INTEGER PRIMARY KEY,
        name VARCHAR(128) NOT NULL,
        artist VARCHAR(128) NOT NULL DEFAULT 'Unknown',
        description TEXT NOT NULL DEFAULT 'Custom CSUO music kit',
        image_url TEXT,
        price_cp NUMERIC(12,2) NOT NULL DEFAULT 5.00,
        display_order INTEGER NOT NULL DEFAULT 1000,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`ALTER TABLE custom_music_kits
        ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT 'Custom CSUO music kit',
        ADD COLUMN IF NOT EXISTS image_url TEXT,
        ADD COLUMN IF NOT EXISTS price_cp NUMERIC(12,2) NOT NULL DEFAULT 5.00,
        ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 1000,
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
}

async function ensureCsgoStoreCatalog() {
    if (!storeCatalogReady) {
        storeCatalogReady = (async () => {
            await ensureLegacyKnifeRarities();
            await marketPrices.ensureMarketPriceSchema();
            await ensureCustomMusicKitSchema();
            await pool.query('ALTER TABLE store_items ADD COLUMN IF NOT EXISTS image_url TEXT');
            await pool.query(`CREATE TABLE IF NOT EXISTS store_music_kits (
                music_id INTEGER PRIMARY KEY,
                name VARCHAR(128) NOT NULL,
                description TEXT,
                price_cp NUMERIC(12,2) NOT NULL DEFAULT 5.00,
                image_url TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                display_order INTEGER NOT NULL DEFAULT 0
            )`);
            for (const kit of CSGO_CUSTOM_MUSIC_KITS) {
                await pool.query(`INSERT INTO custom_music_kits
                    (music_id, name, artist, description, image_url, price_cp, display_order)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)
                    ON CONFLICT (music_id) DO UPDATE SET
                        name = EXCLUDED.name, artist = EXCLUDED.artist,
                        description = EXCLUDED.description, image_url = EXCLUDED.image_url,
                        price_cp = EXCLUDED.price_cp,
                        display_order = EXCLUDED.display_order`,
                [kit.music_id, kit.name, kit.artist, kit.description, kit.image_url, kit.price_cp, kit.display_order]);
            }
            await pool.query(`UPDATE store_items SET is_active = FALSE
                WHERE is_active = TRUE AND NOT (def_index = ANY($1::int[]))`, [CSGO_LEGACY_CASE_IDS]);

            for (const [index, [defIndex, name]] of CSGO_LEGACY_CASES.entries()) {
                await pool.query(`DELETE FROM market_price_cache
                    WHERE item_type = 'case' AND item_key = $1 AND market_hash_name <> $2`, [String(defIndex), name]);
                await pool.query(`INSERT INTO store_items
                    (def_index, name, description, price_cp, image_url, is_active, display_order)
                    VALUES ($1, $2, $3, 5.00, $4, TRUE, $5)
                    ON CONFLICT (def_index) DO UPDATE SET
                        name = EXCLUDED.name, description = EXCLUDED.description,
                        image_url = EXCLUDED.image_url, is_active = TRUE, display_order = EXCLUDED.display_order`,
                [defIndex, name, CSGO_CASE_DESCRIPTIONS[defIndex], `/img/cases/${defIndex}.png`, index + 1]);
            }

            for (const [index, musicId] of CSGO_LEGACY_MUSIC_KIT_IDS.entries()) {
                const kit = ITEM_ICON_CATALOG.music_kits?.[String(musicId)];
                if (!kit?.name) continue;
                await pool.query(`INSERT INTO store_music_kits
                    (music_id, name, description, price_cp, image_url, is_active, display_order)
                    VALUES ($1, $2, $3, 5.00, $4, TRUE, $5)
                    ON CONFLICT (music_id) DO UPDATE SET
                        name = EXCLUDED.name, description = EXCLUDED.description,
                        image_url = EXCLUDED.image_url, is_active = TRUE, display_order = EXCLUDED.display_order`,
                [musicId, kit.name, CSGO_MUSIC_KIT_DESCRIPTIONS[musicId], kit.image_url, index + 100]);
            }
            await pool.query(`INSERT INTO store_music_kits
                (music_id, name, description, price_cp, image_url, is_active, display_order)
                SELECT music_id,
                       CASE WHEN COALESCE(artist, '') = '' THEN name ELSE name || ' — ' || artist END,
                       description, price_cp, image_url, TRUE, display_order
                FROM custom_music_kits
                ON CONFLICT (music_id) DO UPDATE SET
                    name = EXCLUDED.name, description = EXCLUDED.description,
                    price_cp = EXCLUDED.price_cp, image_url = EXCLUDED.image_url, is_active = TRUE,
                    display_order = EXCLUDED.display_order`);
            await pool.query(`UPDATE store_music_kits smk SET is_active = FALSE
                WHERE smk.is_active = TRUE
                  AND NOT (smk.music_id = ANY($1::int[]))
                  AND NOT EXISTS (SELECT 1 FROM custom_music_kits cmk WHERE cmk.music_id = smk.music_id)`,
                [CSGO_LEGACY_MUSIC_KIT_IDS]);
        })().catch(error => {
            storeCatalogReady = null;
            throw error;
        });
    }
    await storeCatalogReady;
}

async function ensureLegacyKnifeRarities() {
    if (!knifeRarityReady) {
        knifeRarityReady = pool.query(`UPDATE skins SET rarity = 'Covert'
            WHERE weapon_id = ANY($1::int[])
               OR LOWER(COALESCE(category, '')) LIKE '%knife%'
               OR LOWER(COALESCE(weapon, '')) LIKE '%knife%'
               OR LOWER(COALESCE(weapon, '')) LIKE '%bayonet%'
               OR LOWER(COALESCE(weapon, '')) LIKE '%karambit%'
               OR LOWER(COALESCE(name, '')) LIKE '%knife |%'
               OR LOWER(COALESCE(name, '')) LIKE '%bayonet |%'
               OR LOWER(COALESCE(name, '')) LIKE '%karambit |%'`, [legacyKnifeWeaponIds])
            .catch(error => { knifeRarityReady = null; throw error; });
    }
    await knifeRarityReady;
}

// ─── Helper: aktualizacja misji po meczu ───
async function applyMissionsAfterMatch(client, playerId, ctx) {
    const po = await client.query(
        `SELECT * FROM player_operations WHERE player_id = $1 AND has_pass = TRUE`,
        [playerId]
    );
    if (po.rows.length === 0) return;

    for (const playerOp of po.rows) {
        const missions = await client.query(
            'SELECT * FROM missions WHERE operation_id = $1',
            [playerOp.operation_id]
        );

        for (const m of missions.rows) {
            let increment = 0;

            switch (m.mission_type) {
                case 'matches_won':
                    if (ctx.won) increment = 1;
                    break;
                case 'matches_played':
                    increment = 1;
                    break;
                case 'elo_reach':
                    if (ctx.newElo >= m.target_count) {
                        const existing = await client.query(
                            'SELECT * FROM player_missions WHERE player_id = $1 AND mission_id = $2',
                            [playerId, m.id]
                        );
                        if (existing.rows.length === 0 || !existing.rows[0].completed) {
                            if (existing.rows.length === 0) {
                                await client.query(
                                    `INSERT INTO player_missions (player_id, mission_id, progress, completed, completed_at)
                                     VALUES ($1, $2, $3, TRUE, NOW())`,
                                    [playerId, m.id, m.target_count]
                                );
                            } else {
                                await client.query(
                                    `UPDATE player_missions SET progress = $1, completed = TRUE, completed_at = NOW() WHERE id = $2`,
                                    [m.target_count, existing.rows[0].id]
                                );
                            }
                            await client.query(
                                'UPDATE player_operations SET coins = coins + $1 WHERE id = $2',
                                [m.reward_coins, playerOp.id]
                            );
                        }
                    }
                    continue;
                case 'win_streak':
                case 'maps_played':
                case 'kills':
                case 'headshots':
                case 'awp_kills':
                case 'pistol_kills':
                case 'assists':
                    continue;
                default:
                    continue;
            }

            if (increment === 0) continue;

            const existing = await client.query(
                'SELECT * FROM player_missions WHERE player_id = $1 AND mission_id = $2',
                [playerId, m.id]
            );

            if (existing.rows.length > 0 && existing.rows[0].completed) continue;

            let newProgress, justCompleted;
            if (existing.rows.length === 0) {
                newProgress = Math.min(increment, m.target_count);
                justCompleted = newProgress >= m.target_count;
                await client.query(
                    `INSERT INTO player_missions (player_id, mission_id, progress, completed, completed_at)
                     VALUES ($1, $2, $3, $4, $5)`,
                    [playerId, m.id, newProgress, justCompleted, justCompleted ? new Date() : null]
                );
            } else {
                newProgress = Math.min(existing.rows[0].progress + increment, m.target_count);
                justCompleted = newProgress >= m.target_count;
                await client.query(
                    `UPDATE player_missions SET progress = $1, completed = $2, completed_at = $3 WHERE id = $4`,
                    [newProgress, justCompleted, justCompleted ? new Date() : null, existing.rows[0].id]
                );
            }

            if (justCompleted) {
                await client.query(
                    'UPDATE player_operations SET coins = coins + $1 WHERE id = $2',
                    [m.reward_coins, playerOp.id]
                );
                console.log(`[MISSIONS] Gracz ${playerId} ukończył "${m.name}" (+${m.reward_coins} coins)`);
            }
        }
    }
}

// ─── Helper: cena sprzedaży po rarity + wear ───
function calculateSellPrice(rarity, floatValue, statTrak) {
    const base = {
        'Consumer': 1, 'Industrial': 2, 'Mil-Spec': 5,
        'Restricted': 20, 'Classified': 60, 'Covert': 250,
        'Extraordinary': 800,
    };
    let price = base[rarity] || 1;

    const f = parseFloat(floatValue) || 0;
    let wearMult = 1.0;
    if (f < 0.07) wearMult = 1.5;
    else if (f < 0.15) wearMult = 1.2;
    else if (f < 0.38) wearMult = 1.0;
    else if (f < 0.45) wearMult = 0.8;
    else wearMult = 0.6;

    if (statTrak) wearMult *= 1.3;

    return Math.max(1, Math.round(price * wearMult));
}

function marketWearFromFloat(floatValue) {
    const value = Number.parseFloat(floatValue) || 0;
    if (value < 0.07) return 'Factory New';
    if (value < 0.15) return 'Minimal Wear';
    if (value < 0.38) return 'Field-Tested';
    if (value < 0.45) return 'Well-Worn';
    return 'Battle-Scarred';
}

// ==================== MIDDLEWARE ====================
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
require('./routes/client-integrity')(app, {
    pool, getDiscordWhitelistStatus, internalKey: CSUO_INTERNAL_API_KEY,
    webhook: process.env.CSUO_ANTICHEAT_WEBHOOK,
});
require('./game-matchmaking').registerGameMatchmaking(app, {
    gcDir: CSGO_GC_DIR, getWhitelistStatus: getDiscordWhitelistStatus, pool,
});
app.use(express.static('public'));

// ── UPGRADER ──
require('./routes/upgrader')(app, {
    pool,
    marketPrices,
    CSGO_GC_INVENTORY_DIR,
    queueMarketplaceRemoval,
    appendMarketplaceReward,
    parseGameInventory,
    itemIconCatalog: ITEM_ICON_CATALOG,
    calculateSellPrice,
    musicKitItemDefIndex: MUSIC_KIT_ITEM_DEF_INDEX,
    ensureMarketplaceSchema,
});

// ── OPERATIONS ──
require('./routes/operations')(app, {
    pool,
    legacyCaseIds: CSGO_LEGACY_CASE_IDS,
    appendMarketplaceReward,
    CSGO_GC_REWARDS_DIR,
    CSGO_GC_INVENTORY_DIR,
    CSGO_GC_REMOVE_DIR,
    calculateSellPrice,
});

// ── CASE BATTLES ──
require('./routes/case-battles')(app, {
    pool,
    socialViewer,
    ensureCsgoStoreCatalog,
    marketPrices,
    sellableLegacySkinSql,
    legacyPaintSql,
    legacyWeaponSql,
    legacyCaseIds: CSGO_LEGACY_CASE_IDS,
    appendMarketplaceReward,
});

// ==================== HEALTH ====================
app.get('/', async (req, res) => {
    try {
        const result = await pool.query('SELECT NOW() as now');
        res.json({ status: 'ok', message: 'CSUO API', db_time: result.rows[0].now });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.get('/health', async (req, res) => {
    if (req.query.ready === '1') {
        try { await pool.query({ text: 'SELECT 1', query_timeout: 2500 }); }
        catch { return res.status(503).json({ status: 'unavailable' }); }
    }
    res.json({ status: 'healthy', timestamp: new Date().toISOString() });
});

// ==================== PLAYERS ====================
app.post('/api/players/register', async (req, res) => {
    const { steamId, nickname, avatarUrl } = req.body;
    if (!steamId || !nickname) return res.status(400).json({ error: 'steamId and nickname required' });

    try {
        const existing = await pool.query('SELECT * FROM players WHERE steam_id = $1', [steamId]);
        if (existing.rows.length > 0) {
            await pool.query(
                'UPDATE players SET last_seen_at = NOW(), nickname = $2, avatar_url = COALESCE($3, avatar_url) WHERE steam_id = $1',
                [steamId, nickname, avatarUrl || null]
            );
            const updated = await pool.query('SELECT * FROM players WHERE steam_id = $1', [steamId]);
            return res.json({ status: 'existing', player: updated.rows[0] });
        }

        const result = await pool.query(
            `INSERT INTO players (steam_id, nickname, avatar_url, elo, cp)
             VALUES ($1, $2, $3, 1000, 0) RETURNING *`,
            [steamId, nickname, avatarUrl || null]
        );
        res.json({ status: 'created', player: result.rows[0] });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/players/:steamId', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM players WHERE steam_id = $1', [req.params.steamId]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Player not found' });
        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/leaderboard', async (req, res) => {
    const limit = Math.min(parseInt(req.query.limit) || 100, 500);
    try {
        const result = await pool.query(
            `SELECT id, steam_id, nickname, elo, cp, wins, losses, matches_played
             FROM players WHERE is_banned = FALSE
             ORDER BY elo DESC LIMIT $1`,
            [limit]
        );
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== PLAYER PROFILES & FRIENDS ====================
async function ensureSocialSchema() {
    if (!socialSchemaReady) {
        socialSchemaReady = (async () => {
            await pool.query(`CREATE TABLE IF NOT EXISTS csuo_player_profiles (
                player_id INTEGER PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
                bio VARCHAR(280) NOT NULL DEFAULT '',
                profile_visibility VARCHAR(12) NOT NULL DEFAULT 'public'
                    CHECK (profile_visibility IN ('public', 'friends', 'private')),
                inventory_visibility VARCHAR(12) NOT NULL DEFAULT 'friends'
                    CHECK (inventory_visibility IN ('public', 'friends', 'private')),
                banner_style VARCHAR(16) NOT NULL DEFAULT 'violet'
                    CHECK (banner_style IN ('violet', 'blue', 'ember', 'mint')),
                showcase_item_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`);
            await pool.query(`CREATE TABLE IF NOT EXISTS csuo_friendships (
                id BIGSERIAL PRIMARY KEY,
                user_low INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                user_high INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                requester_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                recipient_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted')),
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                CONSTRAINT csuo_friendship_pair_order CHECK (user_low < user_high),
                CONSTRAINT csuo_friendship_direction CHECK (requester_id <> recipient_id),
                UNIQUE (user_low, user_high)
            )`);
            await pool.query('CREATE INDEX IF NOT EXISTS idx_csuo_friendships_recipient_status ON csuo_friendships(recipient_id, status)');
            await pool.query('CREATE INDEX IF NOT EXISTS idx_csuo_friendships_requester_status ON csuo_friendships(requester_id, status)');
        })().catch(error => {
            socialSchemaReady = null;
            throw error;
        });
    }
    await socialSchemaReady;
}

async function socialViewer(req, required = false) {
    const steamId = String(req.get('x-steam-id') || '');
    if (!/^\d{17}$/.test(steamId)) {
        if (required) throw Object.assign(new Error('Sign in with Steam to continue.'), { status: 401 });
        return null;
    }
    const result = await pool.query('SELECT id, steam_id::text AS steam_id FROM players WHERE steam_id = $1', [steamId]);
    if (!result.rows.length) {
        if (required) throw Object.assign(new Error('Your CSUO player profile is not ready yet. Sign in again and retry.'), { status: 404 });
        return null;
    }
    return result.rows[0];
}

async function loadSocialInventory(steamId) {
    const inventoryPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
    let rawItems = [];
    let pendingCases = [];
    try {
        if (fs.existsSync(inventoryPath)) rawItems = parseGameInventory(fs.readFileSync(inventoryPath, 'utf8'));
    } catch (error) {
        console.warn(`[SOCIAL] Could not read inventory for ${steamId}:`, error.message);
    }
    const rewardPath = path.join(CSGO_GC_REWARDS_DIR, `${steamId}.json`);
    try {
        if (fs.existsSync(rewardPath)) {
            const rewards = JSON.parse(fs.readFileSync(rewardPath, 'utf8'));
            if (Array.isArray(rewards)) pendingCases = rewards.filter(reward => reward.type === 'case' && Number.isInteger(Number(reward.value)));
        }
    } catch (error) {
        console.warn(`[SOCIAL] Could not read pending items for ${steamId}:`, error.message);
    }
    rawItems = rawItems.filter(item => !(Number(item.paint_kit) > 0 && !isLegacyPaintKit(item.paint_kit)));

    const weaponIds = [...new Set(rawItems.filter(item => Number(item.paint_kit) > 0).map(item => Number(item.def_index)).filter(Number.isInteger))];
    const paintIds = [...new Set(rawItems.filter(item => Number(item.paint_kit) > 0).map(item => Number(item.paint_kit)).filter(Number.isInteger))];
    const defIndexes = [...new Set([
        ...rawItems.map(item => Number(item.def_index)),
        ...pendingCases.map(item => Number(item.value)),
    ].filter(Number.isInteger))];
    const musicIndexes = [...new Set(rawItems.map(item => Number(item.music_index)).filter(value => Number.isInteger(value) && value > 0))];

    const [skinsResult, storeResult, customKitsResult] = await Promise.all([
        weaponIds.length && paintIds.length
            ? pool.query(`SELECT weapon_id, paint_kit, name, image_url, rarity, category, weapon
                          FROM skins WHERE weapon_id = ANY($1::int[]) AND paint_kit = ANY($2::int[])`, [weaponIds, paintIds])
            : Promise.resolve({ rows: [] }),
        defIndexes.length
            ? pool.query('SELECT def_index, name, image_url FROM store_items WHERE def_index = ANY($1::int[])', [defIndexes])
            : Promise.resolve({ rows: [] }),
        musicIndexes.length
            ? pool.query('SELECT music_id, name, artist, image_url FROM custom_music_kits WHERE music_id = ANY($1::int[])', [musicIndexes]).catch(() => ({ rows: [] }))
            : Promise.resolve({ rows: [] }),
    ]);
    const skinMap = new Map(skinsResult.rows.map(row => [`${row.weapon_id}:${row.paint_kit}`, row]));
    const storeMap = new Map(storeResult.rows.map(row => [Number(row.def_index), row]));
    const customKitMap = new Map(customKitsResult.rows.map(row => [Number(row.music_id), row]));
    const rarityMap = { common: 'Consumer', uncommon: 'Industrial', rare: 'Mil-Spec', mythical: 'Restricted', legendary: 'Classified', ancient: 'Covert', unusual: 'Extraordinary' };
    const rarityTierMap = { 0: 'Consumer', 1: 'Consumer', 2: 'Industrial', 3: 'Mil-Spec', 4: 'Restricted', 5: 'Classified', 6: 'Covert', 7: 'Covert', 99: 'Extraordinary' };

    const enriched = rawItems.map(item => {
        const defIndex = Number(item.def_index) || 0;
        const paintKit = Number(item.paint_kit) || 0;
        const musicIndex = Number(item.music_index) || 0;
        const skin = paintKit > 0 ? skinMap.get(`${defIndex}:${paintKit}`) : null;
        const storeItem = storeMap.get(defIndex);
        const musicKit = ITEM_ICON_CATALOG.music_kits?.[String(musicIndex)];
        const customKit = customKitMap.get(musicIndex);
        const catalogItem = ITEM_ICON_CATALOG.items?.[String(defIndex)];
        let category = skin?.category || (musicIndex > 0 ? 'music_kit' : null);
        if (!category && storeItem) category = 'case';
        const knife = paintKit > 0 && isKnifeItem({ def_index: defIndex, ...skin, name: skin?.name });
        if (knife) category = 'knife';
        const rarity = knife ? 'Covert' : (skin?.rarity || rarityMap[String(item.rarity || '').toLowerCase()] || rarityTierMap[Number(item.rarity)] || 'Consumer');
        let name = skin?.name || storeItem?.name || catalogItem?.name || `Item #${defIndex}`;
        let imageUrl = skin?.image_url || catalogItem?.image_url || storeItem?.image_url || null;
        if (musicIndex > 0) {
            name = customKit ? `${customKit.name}${customKit.artist ? ` — ${customKit.artist}` : ''}` : musicKit?.name || `Music Kit #${musicIndex}`;
            imageUrl = customKit?.image_url || musicKit?.image_url || `/img/music-kits/${musicIndex}.png`;
        }
        return {
            item_id: String(item.item_id), def_index: defIndex, paint_kit: paintKit, music_index: musicIndex,
            name, image_url: imageUrl, category, rarity, float_value: Number(item.float_value) || 0,
            pattern_seed: Number(item.pattern_seed) || 0, stat_trak: Number(item.kill_eater) > 0,
            equipped: Boolean(item.equipped), source: 'csgo_gc',
        };
    });
    const pendingItems = pendingCases.map((reward, index) => {
        const defIndex = Number(reward.value);
        const storeItem = storeMap.get(defIndex);
        const catalogItem = ITEM_ICON_CATALOG.items?.[String(defIndex)];
        return {
            item_id: `pending-${steamId}-${index}`, def_index: defIndex, paint_kit: 0, music_index: 0,
            name: storeItem?.name || catalogItem?.name || reward.itemName || `Case #${defIndex}`,
            image_url: catalogItem?.image_url || storeItem?.image_url || null, category: 'case', rarity: 'Consumer',
            float_value: 0, pattern_seed: 0, stat_trak: false, equipped: false, source: 'store_pending',
        };
    });
    return [...enriched, ...pendingItems];
}

async function friendshipBetween(firstId, secondId) {
    if (!firstId || !secondId || Number(firstId) === Number(secondId)) return null;
    const low = Math.min(Number(firstId), Number(secondId));
    const high = Math.max(Number(firstId), Number(secondId));
    const result = await pool.query(`SELECT status, requester_id, recipient_id FROM csuo_friendships
        WHERE user_low = $1 AND user_high = $2`, [low, high]);
    return result.rows[0] || null;
}

app.get('/api/social/profile/:steamId', async (req, res) => {
    try {
        await ensureSocialSchema();
        const steamId = String(req.params.steamId || '');
        if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'A valid SteamID64 is required.' });
        const viewer = await socialViewer(req, false);
        const result = await pool.query(`SELECT p.id, p.steam_id::text AS steam_id, p.nickname, p.avatar_url,
                p.elo, p.wins, p.losses, p.matches_played, p.created_at, p.last_seen_at, p.is_banned,
                cp.bio, cp.profile_visibility, cp.inventory_visibility, cp.banner_style, cp.showcase_item_ids
            FROM players p LEFT JOIN csuo_player_profiles cp ON cp.player_id = p.id
            WHERE p.steam_id = $1`, [steamId]);
        if (!result.rows.length || result.rows[0].is_banned) return res.status(404).json({ error: 'This player profile is unavailable.' });
        const player = result.rows[0];
        const isOwnProfile = viewer?.steam_id === steamId;
        const relation = await friendshipBetween(viewer?.id, player.id);
        const isFriend = relation?.status === 'accepted';
        const profileVisibility = player.profile_visibility || 'public';
        if (!isOwnProfile && profileVisibility === 'private') return res.status(403).json({ error: 'This player keeps their profile private.' });
        if (!isOwnProfile && profileVisibility === 'friends' && !isFriend) return res.status(403).json({ error: 'This profile is visible to friends only.' });

        const showcaseIds = Array.isArray(player.showcase_item_ids) ? player.showcase_item_ids.map(String) : [];
        const inventoryVisibility = player.inventory_visibility || 'friends';
        const canViewInventory = isOwnProfile || inventoryVisibility === 'public' || (inventoryVisibility === 'friends' && isFriend);
        const visibleItems = canViewInventory || showcaseIds.length ? await loadSocialInventory(steamId) : [];
        const showcaseItems = showcaseIds.length ? visibleItems.filter(item => showcaseIds.includes(item.item_id)) : [];
        const friendCountResult = await pool.query(`SELECT COUNT(*)::int AS count FROM csuo_friendships
            WHERE status = 'accepted' AND (user_low = $1 OR user_high = $1)`, [player.id]);
        res.set('Cache-Control', 'no-store');
        res.json({
            player: {
                steamId: player.steam_id, name: player.nickname, avatarUrl: player.avatar_url,
                elo: player.elo, wins: player.wins, losses: player.losses, matchesPlayed: player.matches_played,
                createdAt: player.created_at, lastSeenAt: player.last_seen_at,
            },
            profile: {
                bio: player.bio || '', profileVisibility, inventoryVisibility,
                bannerStyle: player.banner_style || 'violet', showcaseItemIds: showcaseIds,
            },
            isOwnProfile, isFriend, relation: relation ? {
                status: relation.status,
                direction: Number(relation.requester_id) === Number(viewer?.id) ? 'outgoing' : 'incoming',
            } : null,
            friendCount: friendCountResult.rows[0].count,
            canViewInventory,
            inventoryCount: canViewInventory ? visibleItems.length : null,
            showcaseItems,
        });
    } catch (error) {
        console.error('[SOCIAL] Profile load failed:', error.message);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not load this profile.' });
    }
});

app.get('/api/social/profile/:steamId/items', async (req, res) => {
    try {
        await ensureSocialSchema();
        const steamId = String(req.params.steamId || '');
        if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'A valid SteamID64 is required.' });
        const ownerResult = await pool.query(`SELECT p.id, p.steam_id::text AS steam_id, p.is_banned,
                COALESCE(cp.profile_visibility, 'public') AS profile_visibility,
                COALESCE(cp.inventory_visibility, 'friends') AS inventory_visibility
            FROM players p LEFT JOIN csuo_player_profiles cp ON cp.player_id = p.id WHERE p.steam_id = $1`, [steamId]);
        if (!ownerResult.rows.length || ownerResult.rows[0].is_banned) return res.status(404).json({ error: 'This inventory is unavailable.' });
        const owner = ownerResult.rows[0];
        const viewer = await socialViewer(req, false);
        const isOwnProfile = viewer?.steam_id === steamId;
        const relation = await friendshipBetween(viewer?.id, owner.id);
        const isFriend = relation?.status === 'accepted';
        const profileAllows = owner.profile_visibility === 'public' || isOwnProfile || (owner.profile_visibility === 'friends' && isFriend);
        const inventoryAllows = owner.inventory_visibility === 'public' || isOwnProfile || (owner.inventory_visibility === 'friends' && isFriend);
        if (!profileAllows || !inventoryAllows) return res.status(403).json({ error: 'This inventory is not shared with you.' });
        res.set('Cache-Control', 'no-store');
        res.json(await loadSocialInventory(steamId));
    } catch (error) {
        console.error('[SOCIAL] Inventory load failed:', error.message);
        res.status(500).json({ error: 'Could not load this inventory.' });
    }
});

app.put('/api/social/profile/me', async (req, res) => {
    try {
        await ensureSocialSchema();
        const viewer = await socialViewer(req, true);
        const bio = String(req.body?.bio || '').trim().slice(0, 280);
        const profileVisibility = String(req.body?.profileVisibility || 'public');
        const inventoryVisibility = String(req.body?.inventoryVisibility || 'friends');
        const bannerStyle = String(req.body?.bannerStyle || 'violet');
        const showcaseIds = Array.isArray(req.body?.showcaseItemIds) ? [...new Set(req.body.showcaseItemIds.map(String))].slice(0, 5) : [];
        if (!['public', 'friends', 'private'].includes(profileVisibility) || !['public', 'friends', 'private'].includes(inventoryVisibility)) {
            return res.status(400).json({ error: 'Choose a valid profile and inventory privacy setting.' });
        }
        if (!['violet', 'blue', 'ember', 'mint'].includes(bannerStyle)) return res.status(400).json({ error: 'Choose a valid profile banner.' });
        const ownedItems = await loadSocialInventory(viewer.steam_id);
        const ownedIds = new Set(ownedItems.filter(item => item.source !== 'store_pending').map(item => item.item_id));
        if (showcaseIds.some(id => !ownedIds.has(id))) return res.status(400).json({ error: 'Showcase items must come from your current inventory.' });
        await pool.query(`INSERT INTO csuo_player_profiles
                (player_id, bio, profile_visibility, inventory_visibility, banner_style, showcase_item_ids, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
            ON CONFLICT (player_id) DO UPDATE SET bio = EXCLUDED.bio,
                profile_visibility = EXCLUDED.profile_visibility,
                inventory_visibility = EXCLUDED.inventory_visibility,
                banner_style = EXCLUDED.banner_style,
                showcase_item_ids = EXCLUDED.showcase_item_ids,
                updated_at = NOW()`,
        [viewer.id, bio, profileVisibility, inventoryVisibility, bannerStyle, JSON.stringify(showcaseIds)]);
        res.json({ success: true });
    } catch (error) {
        console.error('[SOCIAL] Profile save failed:', error.message);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not save your profile.' });
    }
});

app.get('/api/social/friends', async (req, res) => {
    try {
        await ensureSocialSchema();
        const viewer = await socialViewer(req, true);
        const result = await pool.query(`SELECT f.id, f.status, f.requester_id, f.recipient_id, f.created_at,
                p.steam_id::text AS steam_id, p.nickname, p.avatar_url, p.elo
            FROM csuo_friendships f
            JOIN players p ON p.id = CASE WHEN f.requester_id = $1 THEN f.recipient_id ELSE f.requester_id END
            WHERE f.status = 'accepted' AND (f.requester_id = $1 OR f.recipient_id = $1)
              AND p.is_banned = FALSE ORDER BY p.nickname`, [viewer.id]);
        const incoming = await pool.query(`SELECT p.steam_id::text AS steam_id, p.nickname, p.avatar_url, p.elo, f.created_at
            FROM csuo_friendships f JOIN players p ON p.id = f.requester_id
            WHERE f.recipient_id = $1 AND f.status = 'pending' AND p.is_banned = FALSE ORDER BY f.created_at DESC`, [viewer.id]);
        const outgoing = await pool.query(`SELECT p.steam_id::text AS steam_id, p.nickname, p.avatar_url, p.elo, f.created_at
            FROM csuo_friendships f JOIN players p ON p.id = f.recipient_id
            WHERE f.requester_id = $1 AND f.status = 'pending' AND p.is_banned = FALSE ORDER BY f.created_at DESC`, [viewer.id]);
        res.set('Cache-Control', 'no-store');
        res.json({ friends: result.rows, incoming: incoming.rows, outgoing: outgoing.rows });
    } catch (error) {
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not load your friends.' });
    }
});

app.get('/api/social/friends/search', async (req, res) => {
    try {
        await ensureSocialSchema();
        const viewer = await socialViewer(req, true);
        const query = String(req.query.q || '').trim().slice(0, 64);
        if (query.length < 2) return res.json([]);
        const pattern = `%${query}%`;
        const result = await pool.query(`SELECT p.steam_id::text AS steam_id, p.nickname, p.avatar_url, p.elo
            FROM players p WHERE p.is_banned = FALSE AND p.id <> $1
              AND (p.nickname ILIKE $2 OR p.steam_id::text LIKE $3)
            ORDER BY CASE WHEN p.nickname ILIKE $4 THEN 0 ELSE 1 END, p.nickname LIMIT 12`,
        [viewer.id, pattern, `%${query}%`, query]);
        res.json(result.rows);
    } catch (error) {
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not search players.' });
    }
});

app.post('/api/social/friends/request', async (req, res) => {
    try {
        await ensureSocialSchema();
        const viewer = await socialViewer(req, true);
        const steamId = String(req.body?.steamId || '');
        if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'Enter a valid SteamID64.' });
        const targetResult = await pool.query('SELECT id FROM players WHERE steam_id = $1 AND is_banned = FALSE', [steamId]);
        if (!targetResult.rows.length) return res.status(404).json({ error: 'Player not found.' });
        const targetId = Number(targetResult.rows[0].id);
        if (targetId === Number(viewer.id)) return res.status(400).json({ error: 'You cannot add yourself.' });
        const low = Math.min(Number(viewer.id), targetId);
        const high = Math.max(Number(viewer.id), targetId);
        const existing = await pool.query('SELECT status, requester_id, recipient_id FROM csuo_friendships WHERE user_low = $1 AND user_high = $2', [low, high]);
        if (existing.rows.length) {
            const row = existing.rows[0];
            if (row.status === 'accepted') return res.status(409).json({ error: 'You are already friends.' });
            if (Number(row.requester_id) === Number(viewer.id)) return res.status(409).json({ error: 'Friend request is already pending.' });
            return res.status(409).json({ error: 'This player has already sent you a request. Accept it from your incoming requests.' });
        }
        const inserted = await pool.query(`INSERT INTO csuo_friendships (user_low, user_high, requester_id, recipient_id, status)
            VALUES ($1, $2, $3, $4, 'pending') ON CONFLICT (user_low, user_high) DO NOTHING RETURNING id`,
        [low, high, viewer.id, targetId]);
        if (!inserted.rowCount) return res.status(409).json({ error: 'A friend request or friendship already exists.' });
        res.status(201).json({ success: true });
    } catch (error) {
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not send the friend request.' });
    }
});

app.post('/api/social/friends/:steamId/accept', async (req, res) => {
    try {
        await ensureSocialSchema();
        const viewer = await socialViewer(req, true);
        if (!/^\d{17}$/.test(String(req.params.steamId))) return res.status(400).json({ error: 'A valid SteamID64 is required.' });
        const target = await pool.query('SELECT id FROM players WHERE steam_id = $1', [req.params.steamId]);
        if (!target.rows.length) return res.status(404).json({ error: 'Friend request not found.' });
        const low = Math.min(Number(viewer.id), Number(target.rows[0].id));
        const high = Math.max(Number(viewer.id), Number(target.rows[0].id));
        const updated = await pool.query(`UPDATE csuo_friendships SET status = 'accepted', updated_at = NOW()
            WHERE user_low = $1 AND user_high = $2 AND recipient_id = $3 AND status = 'pending' RETURNING id`, [low, high, viewer.id]);
        if (!updated.rowCount) return res.status(404).json({ error: 'Incoming friend request not found.' });
        res.json({ success: true });
    } catch (error) {
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not accept the friend request.' });
    }
});

app.delete('/api/social/friends/:steamId', async (req, res) => {
    try {
        await ensureSocialSchema();
        const viewer = await socialViewer(req, true);
        if (!/^\d{17}$/.test(String(req.params.steamId))) return res.status(400).json({ error: 'A valid SteamID64 is required.' });
        const target = await pool.query('SELECT id FROM players WHERE steam_id = $1', [req.params.steamId]);
        if (!target.rows.length) return res.status(404).json({ error: 'Friend or request not found.' });
        const low = Math.min(Number(viewer.id), Number(target.rows[0].id));
        const high = Math.max(Number(viewer.id), Number(target.rows[0].id));
        const removed = await pool.query(`DELETE FROM csuo_friendships WHERE user_low = $1 AND user_high = $2
            AND (status = 'accepted' OR requester_id = $3 OR recipient_id = $3) RETURNING id`, [low, high, viewer.id]);
        if (!removed.rowCount) return res.status(404).json({ error: 'Friend or request not found.' });
        res.json({ success: true });
    } catch (error) {
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not remove this friend or request.' });
    }
});

// ==================== QUEUE ====================
app.get('/api/whitelist/status/:steamId', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        if (!/^\d{17}$/.test(req.params.steamId)) return res.status(400).json({ error: 'A valid SteamID64 is required' });
        if (String(req.get('x-steam-id') || '') !== req.params.steamId) {
            return res.status(403).json({ allowed: false, linked: false, reason: 'Steam account does not match the requested status' });
        }
        res.json(await getDiscordWhitelistStatus(req.params.steamId));
    } catch (error) {
        res.status(503).json({ allowed: false, linked: false, reason: 'Discord whitelist could not be checked' });
    }
});

app.get('/api/launcher/news', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!DISCORD_BOT_TOKEN) {
        return res.json({ configured: false, items: [] });
    }
    if (discordNewsCache.expiresAt > Date.now() && discordNewsCache.items.length) {
        return res.json({ configured: true, items: discordNewsCache.items });
    }

    try {
        let channelIds = [...DISCORD_NEWS_CHANNEL_IDS];
        if (!channelIds.length && Date.now() - discordNewsChannelCheckedAt > 300000) {
            discordNewsChannelCheckedAt = Date.now();
            const channelsResponse = await fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/channels`, {
                headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, Accept: 'application/json' },
                signal: AbortSignal.timeout(8000)
            });
            if (channelsResponse.ok) {
                const channels = await channelsResponse.json();
                const newsChannel = (Array.isArray(channels) ? channels : [])
                    .filter(channel => [0, 5].includes(channel.type) && typeof channel.name === 'string')
                    .find(channel => /news|announc|patch|update|aktualno/i.test(channel.name));
                discoveredDiscordNewsChannelId = newsChannel?.id || '';
            }
        }
        if (!channelIds.length && /^\d{17,20}$/.test(discoveredDiscordNewsChannelId)) channelIds = [discoveredDiscordNewsChannelId];
        if (!channelIds.length) {
            return res.json({ configured: false, items: [], reason: 'Set DISCORD_NEWS_CHANNEL_ID or name a channel news, announcements, updates, or patch-notes.' });
        }

        const channelResults = await Promise.all(channelIds.map(async channelId => {
            try {
                const response = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages?limit=8`, {
                    headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, Accept: 'application/json' },
                    signal: AbortSignal.timeout(8000)
                });
                if (!response.ok) {
                    console.warn(`[DISCORD NEWS] Channel ${channelId} fetch failed (HTTP ${response.status})`);
                    return { channelId, messages: [], ok: false };
                }
                const messages = await response.json();
                return { channelId, messages: Array.isArray(messages) ? messages : [], ok: true };
            } catch (error) {
                console.warn(`[DISCORD NEWS] Channel ${channelId} fetch failed: ${error.message}`);
                return { channelId, messages: [], ok: false };
            }
        }));
        if (channelResults.every(result => !result.ok)) {
            return res.status(502).json({ error: 'Discord news is temporarily unavailable' });
        }
        const items = channelResults.flatMap(({ channelId, messages }) => messages.map(message => {
            const embeds = Array.isArray(message.embeds) ? message.embeds : [];
            const embed = embeds.find(item => item.title || item.description || item.image?.url || item.thumbnail?.url || item.fields?.length) || {};
            const attachmentImage = (message.attachments || []).find(item =>
                item.content_type?.startsWith('image/') || /\.(png|jpe?g|gif|webp)(\?|$)/i.test(item.url || '')
            )?.url;
            const candidateImage = embed.image?.url || embed.thumbnail?.url || attachmentImage || null;
            const imageUrl = candidateImage && /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//i.test(candidateImage) ? candidateImage : null;
            const messageContent = String(message.content || '').trim();
            const embedParts = [];
            for (const currentEmbed of embeds.slice(0, 3)) {
                if (currentEmbed.description) embedParts.push(String(currentEmbed.description).trim());
                for (const field of (Array.isArray(currentEmbed.fields) ? currentEmbed.fields : [])) {
                    const fieldName = String(field.name || '').trim();
                    const fieldValue = String(field.value || '').trim();
                    if (fieldName || fieldValue) embedParts.push((fieldName ? `[${fieldName}]\n` : '') + fieldValue);
                }
            }
            const bodyParts = [];
            if (messageContent) bodyParts.push(messageContent);
            for (const part of embedParts) {
                if (part && !bodyParts.includes(part)) bodyParts.push(part);
            }
            const content = bodyParts.join('\n\n');
            const firstLine = content.split(/\r?\n/).find(line => line.trim()) || '';
            const title = String(embed.title || firstLine || 'CSUO UPDATE').replace(/[*_`#]/g, '').slice(0, 100);
            const body = content.replace(/<@!?\d+>/g, '@player').slice(0, 4000);
            return {
                id: String(message.id || ''),
                title,
                content: body,
                author: String(message.member?.nick || message.author?.global_name || message.author?.username || 'CSUO Team').slice(0, 64),
                imageUrl,
                publishedAt: message.timestamp || null,
                url: `https://discord.com/channels/${DISCORD_GUILD_ID}/${channelId}/${message.id}`
            };
        })).sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0)).slice(0, 8);
        if (items.length) discordNewsCache = { expiresAt: Date.now() + 60000, items };
        console.log(`[DISCORD NEWS] Returned ${items.length} post(s) from ${channelResults.filter(result => result.ok).length} channel(s).`);
        return res.json({ configured: true, items });
    } catch (error) {
        console.warn('[DISCORD NEWS] Could not reach Discord:', error.message);
        return res.status(502).json({ error: 'Discord news is temporarily unavailable' });
    }
});

app.get('/api/whitelist/availability', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ available: Boolean(DISCORD_BOT_TOKEN && CSUO_INTERNAL_API_KEY) });
});

app.post('/api/whitelist/link', async (req, res) => {
    if (!CSUO_INTERNAL_API_KEY || req.get('x-csuo-internal-key') !== CSUO_INTERNAL_API_KEY) {
        return res.status(401).json({ error: 'Unauthorized whitelist link request' });
    }
    const steamId = String(req.body.steamId || '');
    const discordId = String(req.body.discordId || '');
    if (!/^\d{17}$/.test(steamId) || !/^\d{17,20}$/.test(discordId)) {
        return res.status(400).json({ error: 'Valid SteamID64 and Discord ID are required' });
    }
    try {
        const role = await checkDiscordWhitelistRole(discordId);
        if (!role.available) return res.status(503).json({ error: role.reason });
        if (!role.hasRole) return res.status(403).json({ error: 'The Discord account must have the Whitelisted role' });
        await ensureDiscordWhitelistSchema();
        await pool.query(`INSERT INTO discord_whitelist (steam_id, discord_id, role_verified, verified_at)
            VALUES ($1, $2, TRUE, NOW())
            ON CONFLICT (steam_id) DO UPDATE SET discord_id = EXCLUDED.discord_id,
                role_verified = TRUE, verified_at = NOW(), linked_at = NOW()`, [steamId, discordId]);
        await syncDiscordWhitelistFile();
        res.json({ allowed: true, linked: true });
    } catch (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'This Discord account is already linked to another Steam account' });
        console.error('[DISCORD] Could not link whitelist account:', error.message);
        res.status(500).json({ error: 'Could not save the Discord link' });
    }
});

app.post('/api/queue/join', async (req, res) => {
    const { steamId, mode = '5v5', region = 'eu' } = req.body;
    if (!steamId) return res.status(400).json({ error: 'steamId required' });
    if (!(await requireDiscordWhitelist(steamId, res))) return;

    try {
        const player = await pool.query('SELECT id, is_banned FROM players WHERE steam_id = $1', [steamId]);
        if (player.rows.length === 0) return res.status(404).json({ error: 'Player not found' });
        if (player.rows[0].is_banned) return res.status(403).json({ error: 'Player banned' });

        await pool.query(
            `INSERT INTO queue (player_id, mode, region) VALUES ($1, $2, $3)
             ON CONFLICT (player_id, mode) DO NOTHING`,
            [player.rows[0].id, mode, region]
        );

        const count = await pool.query(
            'SELECT COUNT(*) as count FROM queue WHERE mode = $1 AND region = $2',
            [mode, region]
        );

        res.json({ status: 'joined', mode, region, players_in_queue: parseInt(count.rows[0].count) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/queue/leave', async (req, res) => {
    const { steamId, mode = '5v5' } = req.body;
    if (!steamId) return res.status(400).json({ error: 'steamId required' });

    try {
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1', [steamId]);
        if (player.rows.length === 0) return res.status(404).json({ error: 'Player not found' });

        await pool.query('DELETE FROM queue WHERE player_id = $1 AND mode = $2', [player.rows[0].id, mode]);
        res.json({ status: 'left' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/queue/status', async (req, res) => {
    const { mode = '5v5', region = 'eu' } = req.query;
    try {
        const count = await pool.query(
            'SELECT COUNT(*) as count FROM queue WHERE mode = $1 AND region = $2',
            [mode, region]
        );
        res.json({ mode, region, players_in_queue: parseInt(count.rows[0].count) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== MATCHES ====================
app.get('/api/matches/recent', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT m.*,
                    (SELECT COUNT(*) FROM match_players WHERE match_id = m.id) as player_count
             FROM matches m ORDER BY m.created_at DESC LIMIT 20`
        );
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/matches/:id', async (req, res) => {
    try {
        const matchResult = await pool.query('SELECT * FROM matches WHERE id = $1', [req.params.id]);
        if (matchResult.rows.length === 0) return res.status(404).json({ error: 'Match not found' });

        const playersResult = await pool.query(
            `SELECT mp.id, mp.match_id, mp.player_id, mp.team,
                    mp.score, mp.kills, mp.deaths, mp.assists,
                    mp.elo_before, mp.elo_after,
                    p.nickname, p.steam_id, p.elo
             FROM match_players mp
             JOIN players p ON p.id = mp.player_id
             WHERE mp.match_id = $1
             ORDER BY mp.team, p.elo DESC`,
            [req.params.id]
        );

        const match = matchResult.rows[0];
        match.teams = {
            ct: playersResult.rows.filter(p => p.team === 'ct'),
            t: playersResult.rows.filter(p => p.team === 't'),
        };

        res.json(match);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/players/:steamId/current-match', async (req, res) => {
    try {
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1', [req.params.steamId]);
        if (player.rows.length === 0) return res.status(404).json({ error: 'Player not found' });

        const result = await pool.query(
            `SELECT m.*, mp.team, s.ip as server_ip, s.port as server_port
             FROM match_players mp
             JOIN matches m ON m.id = mp.match_id
             LEFT JOIN servers s ON s.id = m.server_id
             WHERE mp.player_id = $1 AND m.status IN ('waiting', 'live')
             ORDER BY m.created_at DESC LIMIT 1`,
            [player.rows[0].id]
        );

        if (result.rows.length === 0) return res.json({ in_match: false });

        const m = result.rows[0];
        res.json({
            in_match: true,
            match_id: m.id,
            mode: m.mode,
            status: m.status,
            map_name: m.map_name,
            team: m.team,
            server_ip: m.server_ip,
            server_port: m.server_port,
            connect_string: m.server_ip ? `${m.server_ip}:${m.server_port}` : null,
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Trusted server results are settled atomically with profile XP and weekly drops.
const progression = require('./progression').createProgression({
    pool, gcDir: CSGO_GC_DIR, afterMatch: applyMissionsAfterMatch,
});
progression.registerRoutes(app);

// ==================== SERVERS ====================
app.post('/api/servers/register', async (req, res) => {
    const { name, ip, port, region, rconPassword } = req.body;
    if (!name || !ip || !port || !rconPassword) {
        return res.status(400).json({ error: 'name, ip, port, rconPassword required' });
    }

    try {
        const existing = await pool.query('SELECT id FROM servers WHERE ip = $1 AND port = $2', [ip, port]);

        if (existing.rows.length > 0) {
            await pool.query(
                `UPDATE servers SET name = $1, region = $2, rcon_password = $3,
                     status = 'idle', last_heartbeat = NOW() WHERE id = $4`,
                [name, region || 'eu', rconPassword, existing.rows[0].id]
            );
            return res.json({ status: 'updated', serverId: existing.rows[0].id });
        }

        const result = await pool.query(
            `INSERT INTO servers (name, ip, port, region, rcon_password, status, last_heartbeat)
             VALUES ($1, $2, $3, $4, $5, 'idle', NOW()) RETURNING id`,
            [name, ip, port, region || 'eu', rconPassword]
        );

        res.json({ status: 'created', serverId: result.rows[0].id });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/servers', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, name, ip, port, region, status, current_match_id, last_heartbeat
             FROM servers ORDER BY id`
        );
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/servers/:id/test', async (req, res) => {
    try {
        const server = await pool.query('SELECT * FROM servers WHERE id = $1', [req.params.id]);
        if (server.rows.length === 0) return res.status(404).json({ error: 'Server not found' });

        const response = await rcon.sendRconCommand(server.rows[0], 'status');
        res.json({ status: response ? 'ok' : 'failed', response });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/matches/:id/start', async (req, res) => {
    const { mapName = 'de_dust2' } = req.body;

    try {
        const match = await pool.query('SELECT * FROM matches WHERE id = $1', [req.params.id]);
        if (match.rows.length === 0) return res.status(404).json({ error: 'Match not found' });
        if (!match.rows[0].server_id) return res.status(400).json({ error: 'Match has no server' });

        const server = await pool.query('SELECT * FROM servers WHERE id = $1', [match.rows[0].server_id]);
        const ok = await rcon.setupMatchOnServer(server.rows[0], match.rows[0], mapName);

        if (ok) {
            await pool.query(
                `UPDATE matches SET status = 'live', started_at = NOW(), map_name = $1 WHERE id = $2`,
                [mapName, req.params.id]
            );
        }

        res.json({ status: ok ? 'started' : 'failed' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== STORE ====================
app.get('/api/store', async (req, res) => {
    try {
        await marketPrices.ensureMarketPriceSchema();
        await ensureCsgoStoreCatalog();
        const result = await pool.query(
            `SELECT si.*, mp.market_price_usd, mp.lowest_price_usd, mp.volume AS market_volume,
                    mp.fetched_at AS market_updated_at
             FROM store_items si
             LEFT JOIN market_price_cache mp ON mp.item_type = 'case' AND mp.item_key = si.def_index::text
             WHERE si.is_active = TRUE AND si.def_index = ANY($1::int[])
             ORDER BY si.display_order, si.id`,
            [CSGO_LEGACY_CASE_IDS]
        );
        const cases = result.rows.map(item => ({
            ...item,
            type: 'case',
            image_url: `/img/cases/${item.def_index}.png`,
        }));
        const kits = await pool.query(`SELECT music_id, name, description, price_cp, image_url, display_order,
                EXISTS (SELECT 1 FROM custom_music_kits cmk WHERE cmk.music_id = store_music_kits.music_id) AS is_custom
            FROM store_music_kits WHERE is_active = TRUE ORDER BY display_order, music_id`);
        res.json([...cases, ...kits.rows.map(kit => ({
            id: -Number(kit.music_id),
            type: 'music_kit',
            music_index: Number(kit.music_id),
            def_index: MUSIC_KIT_ITEM_DEF_INDEX,
            name: kit.name,
            description: kit.description,
            price_cp: Number(kit.price_cp),
            image_url: kit.image_url,
            is_custom: Boolean(kit.is_custom),
            market_price_usd: null,
            display_order: Number(kit.display_order),
        }))]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/market/skin-price', async (req, res) => {
    try {
        await marketPrices.ensureMarketPriceSchema();
        const name = String(req.query.name || '');
        const wear = String(req.query.wear || '');
        const statTrak = req.query.statTrak === 'true';
        if (name.length > 128) return res.status(400).json({ error: 'Invalid skin name' });
        const price = await marketPrices.getSkinMarketPrice(name, wear, statTrak);
        if (!price) return res.status(404).json({ error: 'No price found on Steam or SkinCash for this skin variant' });
        res.json({ ...price, quick_sell_price: marketPrices.quickSellPrice(price.price), currency: 'USD', source: price.source, virtualCurrency: true });
    } catch (err) {
        const status = err.message === 'Skin not found in catalog' || err.message === 'Invalid wear category' ? 400 : 500;
        res.status(status).json({ error: err.message });
    }
});

// ==================== SKINS ====================
app.get('/api/skins', async (req, res) => {
    try {
        await ensureLegacyKnifeRarities();
        const limit = Math.min(parseInt(req.query.limit) || 50, 200);
        const offset = Math.max(parseInt(req.query.offset) || 0, 0);
        const { category, rarity, weapon, search, sort = 'name' } = req.query;

        const where = [legacyPaintSql()];
        const params = [];

        if (category) {
            params.push(category);
            where.push(`category = $${params.length}`);
        }
        if (rarity) {
            params.push(rarity);
            where.push(`rarity = $${params.length}`);
        }
        if (weapon) {
            params.push(weapon);
            where.push(`weapon = $${params.length}`);
        }
        if (search) {
            params.push(`%${search}%`);
            where.push(`name ILIKE $${params.length}`);
        }

        const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

        const allowedSorts = {
            name: 'name ASC',
            'name_desc': 'name DESC',
            rarity: `CASE rarity WHEN 'Consumer' THEN 1 WHEN 'Industrial' THEN 2 WHEN 'Mil-Spec' THEN 3 WHEN 'Restricted' THEN 4 WHEN 'Classified' THEN 5 WHEN 'Covert' THEN 6 WHEN 'Extraordinary' THEN 7 ELSE 99 END ASC, name ASC`,
            'rarity_desc': `CASE rarity WHEN 'Extraordinary' THEN 1 WHEN 'Covert' THEN 2 WHEN 'Classified' THEN 3 WHEN 'Restricted' THEN 4 WHEN 'Mil-Spec' THEN 5 WHEN 'Industrial' THEN 6 WHEN 'Consumer' THEN 7 ELSE 99 END ASC, name ASC`,
            id: 'id ASC',
            'id_desc': 'id DESC'
        };
        const orderSql = allowedSorts[sort] || allowedSorts.name;

        const totalResult = await pool.query(
            `SELECT COUNT(*)::int AS total FROM skins ${whereSql}`,
            params
        );

        params.push(limit, offset);
        const result = await pool.query(
            `SELECT id, name, description, rarity, paint_kit, weapon, weapon_id, category,
                    image_url, min_float, max_float
             FROM skins
             ${whereSql}
             ORDER BY ${orderSql}
             LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );

        res.json({
            total: totalResult.rows[0].total,
            limit,
            offset,
            items: result.rows
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/skins/meta', async (req, res) => {
    try {
        await ensureLegacyKnifeRarities();
        const categories = await pool.query(
            `SELECT category, COUNT(*)::int AS count FROM skins WHERE ${legacyPaintSql()} AND category IS NOT NULL GROUP BY category ORDER BY category`
        );
        const rarities = await pool.query(
            `SELECT rarity, COUNT(*)::int AS count FROM skins WHERE ${legacyPaintSql()} AND rarity IS NOT NULL GROUP BY rarity ORDER BY CASE rarity WHEN 'Consumer' THEN 1 WHEN 'Industrial' THEN 2 WHEN 'Mil-Spec' THEN 3 WHEN 'Restricted' THEN 4 WHEN 'Classified' THEN 5 WHEN 'Covert' THEN 6 WHEN 'Extraordinary' THEN 7 ELSE 99 END`
        );
        const weapons = await pool.query(
            `SELECT weapon, COUNT(*)::int AS count FROM skins WHERE ${legacyPaintSql()} AND weapon IS NOT NULL GROUP BY weapon ORDER BY weapon`
        );

        res.json({ categories: categories.rows, rarities: rarities.rows, weapons: weapons.rows });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/skins/:id', async (req, res) => {
    try {
        await ensureLegacyKnifeRarities();
        const id = parseInt(req.params.id);
        if (!id) return res.status(400).json({ error: 'Invalid id' });

        const result = await pool.query(`SELECT * FROM skins WHERE id = $1 AND ${legacyPaintSql()}`, [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Skin not found' });
        }
        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/cases/:def_index/loot', async (req, res) => {
    try {
        const defIndex = parseInt(req.params.def_index);
        if (!defIndex) return res.status(400).json({ error: 'Invalid def_index' });

        const crate = await pool.query(
            'SELECT id, def_index, name, image_url, price_cp FROM store_items WHERE def_index = $1',
            [defIndex]
        );
        if (crate.rows.length === 0) {
            return res.status(404).json({ error: 'Case not found' });
        }

        const loot = await pool.query(
            `SELECT s.id, s.name, s.rarity, s.weapon, s.category, s.image_url,
                    s.min_float, s.max_float, cl.rarity AS loot_rarity
             FROM case_loot cl
             JOIN skins s ON s.id = cl.skin_id
             WHERE cl.case_def_index = $1 AND ${legacyPaintSql('s')}
             ORDER BY CASE s.rarity WHEN 'Consumer' THEN 1 WHEN 'Industrial' THEN 2 WHEN 'Mil-Spec' THEN 3 WHEN 'Restricted' THEN 4 WHEN 'Classified' THEN 5 WHEN 'Covert' THEN 6 WHEN 'Extraordinary' THEN 7 ELSE 99 END, s.name`,
            [defIndex]
        );

        const byRarity = {};
        for (const item of loot.rows) {
            const r = item.loot_rarity || 'Unknown';
            if (!byRarity[r]) byRarity[r] = [];
            byRarity[r].push(item);
        }

        res.json({
            case: crate.rows[0],
            total: loot.rows.length,
            by_rarity: byRarity,
            items: loot.rows
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

function readStoreRewardQueue(filePath, description) {
    if (!fs.existsSync(filePath)) return [];
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        throw new Error(`${description} queue is unreadable; no purchase was charged.`);
    }
    if (!Array.isArray(parsed)) throw new Error(`${description} queue has an invalid format; no purchase was charged.`);
    return parsed;
}

function writeStoreQueueAtomically(filePath, value) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
        fs.writeFileSync(tempPath, JSON.stringify(value, null, 2));
        fs.renameSync(tempPath, filePath);
    } finally {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    }
}

function queueStorePurchaseRewards(steamId, caseRewards, marketplaceRewards) {
    const changes = [];
    if (caseRewards.length) {
        const filePath = path.join(CSGO_GC_REWARDS_DIR, `${steamId}.json`);
        changes.push({ filePath, original: fs.existsSync(filePath) ? fs.readFileSync(filePath) : null,
            next: readStoreRewardQueue(filePath, 'Case').concat(caseRewards) });
    }
    if (marketplaceRewards.length) {
        const filePath = path.join(CSGO_GC_MARKET_REWARDS_DIR, `${steamId}.json`);
        changes.push({ filePath, original: fs.existsSync(filePath) ? fs.readFileSync(filePath) : null,
            next: readStoreRewardQueue(filePath, 'Marketplace').concat(marketplaceRewards) });
    }

    const written = [];
    try {
        for (const change of changes) {
            writeStoreQueueAtomically(change.filePath, change.next);
            written.push(change);
        }
    } catch (error) {
        for (const change of written.reverse()) {
            try {
                if (change.original === null) fs.rmSync(change.filePath, { force: true });
                else {
                    const restorePath = `${change.filePath}.${process.pid}.${crypto.randomUUID()}.restore`;
                    fs.writeFileSync(restorePath, change.original);
                    fs.renameSync(restorePath, change.filePath);
                }
            } catch (restoreError) {
                console.error('[STORE] Could not restore reward queue after a failed write:', restoreError.message);
            }
        }
        throw error;
    }
    return caseRewards.concat(marketplaceRewards).map(reward => reward.id);
}

function removeStorePurchaseRewards(steamId, rewardIds) {
    if (!rewardIds.length) return;
    const ids = new Set(rewardIds);
    const files = [
        path.join(CSGO_GC_REWARDS_DIR, `${steamId}.json`),
        path.join(CSGO_GC_REWARDS_DIR, `${steamId}.processing.json`),
        path.join(CSGO_GC_MARKET_REWARDS_DIR, `${steamId}.json`),
        path.join(CSGO_GC_MARKET_REWARDS_DIR, `${steamId}.processing.json`),
    ];
    for (const filePath of files) {
        try {
            if (!fs.existsSync(filePath)) continue;
            const queue = readStoreRewardQueue(filePath, 'Store rollback');
            const remaining = queue.filter(reward => !ids.has(String(reward.id || '')));
            if (remaining.length !== queue.length) writeStoreQueueAtomically(filePath, remaining);
        } catch (error) {
            console.error('[STORE] Could not roll back a queued reward:', error.message);
        }
    }
}

app.post('/api/store/buy', async (req, res) => {
    // Panorama's AsyncWebRequest in CS:GO Legacy rejects form data for this
    // custom popup, so the game sends these fields in the POST query string.
    // Keep accepting regular JSON/form bodies for the website and older clients.
    const body = Object.assign({}, req.query || {}, req.body || {});
    const steamId = String(body.steamId || '');
    if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'A valid Steam account is required' });
    const authenticatedSteamId = String(req.headers['x-steam-id'] || body.authSteamId || '');
    if (authenticatedSteamId !== steamId) {
        return res.status(401).json({ error: 'Sign in with Steam to buy items' });
    }

    let rawItems = body.items;
    if (typeof body.itemsJson === 'string' && body.itemsJson.trim()) {
        try { rawItems = JSON.parse(body.itemsJson); } catch {
            return res.status(400).json({ error: 'The cart data is invalid' });
        }
    }
    if (!Array.isArray(rawItems)) {
        rawItems = [{ itemId: body.itemId, quantity: body.quantity ?? 1 }];
    }
    if (!rawItems.length || rawItems.length > 20) return res.status(400).json({ error: 'Choose between 1 and 20 items' });

    const cart = [];
    const positions = new Map();
    let totalQuantity = 0;
    for (const entry of rawItems) {
        const requestedId = Number(entry && (entry.itemId ?? entry.id));
        const quantity = Number((entry && entry.quantity) ?? 1);
        if (!Number.isSafeInteger(requestedId) || requestedId === 0) return res.status(400).json({ error: 'The cart contains an invalid item' });
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) return res.status(400).json({ error: 'Each quantity must be between 1 and 20' });

        const existingIndex = positions.get(requestedId);
        if (existingIndex !== undefined) {
            if (requestedId < 0) return res.status(400).json({ error: 'A music kit can only appear once in the cart' });
            cart[existingIndex].quantity += quantity;
        } else {
            positions.set(requestedId, cart.length);
            cart.push({ itemId: requestedId, quantity });
        }
        totalQuantity += quantity;
        if (totalQuantity > 20) return res.status(400).json({ error: 'A single purchase is limited to 20 items total' });
    }
    if (cart.some(entry => entry.itemId < 0 && entry.quantity !== 1)) {
        return res.status(400).json({ error: 'Music kits can only be purchased one at a time' });
    }

    const requestId = String(body.requestId || crypto.randomUUID());
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) return res.status(400).json({ error: 'Invalid purchase request ID' });
    const requestHash = crypto.createHash('sha256').update(JSON.stringify(cart)).digest('hex');

    const client = await pool.connect();
    let queuedRewardIds = [];
    try {
        await Promise.all([ensureCsgoStoreCatalog(), ensureStorePurchaseSchema()]);
        await client.query('BEGIN');

        const player = await client.query(
            'SELECT id, cp FROM players WHERE steam_id = $1 FOR UPDATE',
            [steamId]
        );
        if (player.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Player not found' });
        }

        const prior = await client.query(
            'SELECT request_hash, response_json FROM store_purchase_requests WHERE steam_id = $1 AND request_id = $2',
            [steamId, requestId]
        );
        if (prior.rows.length) {
            if (prior.rows[0].request_hash !== requestHash) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'This checkout ID was already used for a different cart. Clear and retry checkout.' });
            }
            await client.query('COMMIT');
            return res.json(prior.rows[0].response_json);
        }

        let totalCents = 0;
        const purchasedItems = [];
        const caseRewards = [];
        const marketplaceRewards = [];
        for (const entry of cart) {
            let item;
            if (entry.itemId < 0) {
                const musicId = -entry.itemId;
                const result = await client.query(`SELECT music_id, name, description, price_cp, image_url
                    FROM store_music_kits WHERE music_id = $1 AND is_active = TRUE`, [musicId]);
                if (!result.rows.length) throw Object.assign(new Error('Music kit not found'), { statusCode: 404 });
                const row = result.rows[0];
                item = { id: -Number(row.music_id), name: row.name, type: 'music_kit', music_index: Number(row.music_id),
                    def_index: MUSIC_KIT_ITEM_DEF_INDEX, price_cp: row.price_cp, image_url: row.image_url };
            } else {
                const result = await client.query(
                    'SELECT * FROM store_items WHERE id = $1 AND is_active = TRUE AND def_index = ANY($2::int[])',
                    [entry.itemId, CSGO_LEGACY_CASE_IDS]
                );
                if (!result.rows.length) throw Object.assign(new Error('CS:GO case not found'), { statusCode: 404 });
                item = { ...result.rows[0], type: 'case' };
            }

            const unitCents = Math.round(Number(item.price_cp) * 100);
            if (!Number.isSafeInteger(unitCents) || unitCents < 0) throw new Error(`Invalid store price for ${item.name}`);
            const lineCents = unitCents * entry.quantity;
            if (!Number.isSafeInteger(lineCents) || !Number.isSafeInteger(totalCents + lineCents)) throw new Error('Cart total is too large');
            totalCents += lineCents;
            purchasedItems.push({
                id: item.id, name: item.name, type: item.type, quantity: entry.quantity,
                unit_price: unitCents / 100, def_index: item.def_index, music_index: item.music_index || 0,
            });

            if (item.type === 'case') {
                for (let index = 0; index < entry.quantity; index++) {
                    caseRewards.push({ id: crypto.randomUUID(), type: 'case', value: Number(item.def_index), itemName: String(item.name || '') });
                }
            } else {
                marketplaceRewards.push({
                    id: crypto.randomUUID(), type: 'market_item', def_index: MUSIC_KIT_ITEM_DEF_INDEX,
                    paint_kit: 0, rarity: 5, quality: 4, float_value: 0, pattern_seed: 0,
                    stat_trak: 0, music_index: item.music_index, kill_eater: 0, kill_eater_type: 0,
                    name: item.name, image_url: item.image_url, display_rarity: 'Classified', custom_name: '',
                });
            }
        }

        const p = player.rows[0];
        const balanceCents = Math.round(Number(p.cp) * 100);
        if (!Number.isSafeInteger(balanceCents) || balanceCents < totalCents) {
            const have = Number.isSafeInteger(balanceCents) ? balanceCents / 100 : 0;
            throw Object.assign(new Error(`Not enough virtual CSUO USD. Need $${(totalCents / 100).toFixed(2)}, have $${have.toFixed(2)}`), { statusCode: 400 });
        }

        const newBalance = (balanceCents - totalCents) / 100;
        const spent = totalCents / 100;
        const summaryName = purchasedItems.map(line => `${line.quantity}x ${line.name}`).join(', ');
        const response = {
            status: 'purchased',
            item: purchasedItems[0] ? { ...purchasedItems[0] } : null,
            items: purchasedItems,
            quantity: totalQuantity,
            unit_price: purchasedItems.length === 1 ? purchasedItems[0].unit_price : null,
            spent,
            new_balance: newBalance,
        };

        await client.query('UPDATE players SET cp = $1 WHERE id = $2', [newBalance, p.id]);
        await client.query(
            'INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)',
            [p.id, -spent, `Store purchase: ${summaryName}`.slice(0, 240)]
        );
        await client.query(
            'INSERT INTO store_purchase_requests (steam_id, request_id, request_hash, response_json) VALUES ($1, $2, $3, $4::jsonb)',
            [steamId, requestId, requestHash, JSON.stringify(response)]
        );
        // Queue all rewards last, immediately before commit. If the queue cannot
        // be written, the SQL transaction rolls back and the balance is untouched.
        queuedRewardIds = queueStorePurchaseRewards(steamId, caseRewards, marketplaceRewards);
        await client.query('COMMIT');

        console.log(`[STORE] ${steamId} bought ${totalQuantity} item(s) for $${spent.toFixed(2)}; queued ${caseRewards.length} case(s) and ${marketplaceRewards.length} kit(s).`);
        res.json(response);
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* transaction may already be closed */ }
        if (queuedRewardIds.length) removeStorePurchaseRewards(steamId, queuedRewardIds);
        const statusCode = Number(err.statusCode) || 500;
        if (statusCode >= 500) console.error('[STORE] Purchase failed:', err);
        res.status(statusCode).json({ error: err.message || 'Store purchase failed' });
    } finally {
        client.release();
    }
});

app.get('/api/players/:steamId/inventory', async (req, res) => {
    const { steamId } = req.params;
    if (!/^\d{17}$/.test(String(steamId))) return res.status(400).json({ error: 'Invalid SteamID64.' });
    const jsonPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
    res.set('Cache-Control', 'no-store');

    try {
        await ensureLegacyKnifeRarities();
        const raw = fs.existsSync(jsonPath) ? fs.readFileSync(jsonPath, 'utf8') : '[]';
        const data = parseGameInventory(raw);

        const rarityFallback = (r) => {
            if (typeof r === 'string') {
                const map = {
                    'common': 'Consumer', 'uncommon': 'Industrial',
                    'rare': 'Mil-Spec', 'mythical': 'Restricted',
                    'legendary': 'Classified', 'ancient': 'Covert',
                    'unusual': 'Extraordinary',
                };
                return map[r.toLowerCase()] || 'Consumer';
            }
            if (Number.isInteger(Number(r))) {
                const map = {
                    0: 'Consumer', 1: 'Consumer', 2: 'Industrial', 3: 'Mil-Spec',
                    4: 'Restricted', 5: 'Classified', 6: 'Covert', 7: 'Covert',
                    99: 'Extraordinary',
                };
                return map[Number(r)] || 'Consumer';
            }
            return 'Consumer';
        };

        const enriched = [];

        for (const item of data) {
            let name = `Item #${item.def_index}`;
            let imageUrl = null;
            let rarity = rarityFallback(item.rarity);
            let category = null;
            let weapon = null;
            let skinId = null;
            let description = null;
            let minFloat = 0;
            let maxFloat = 1;

            if (item.paint_kit > 0) {
                const skinRow = await pool.query(
                    `SELECT id, name, description, image_url, rarity, category, weapon, min_float, max_float
                     FROM skins
                     WHERE weapon_id = $1 AND paint_kit = $2
                     LIMIT 1`,
                    [item.def_index, item.paint_kit]
                );

                if (skinRow.rows.length > 0) {
                    const s = skinRow.rows[0];
                    name = s.name;
                    description = s.description;
                    imageUrl = s.image_url;
                    rarity = isKnifeItem({ def_index: item.def_index, ...s }) ? 'Covert' : (s.rarity || rarity);
                    category = s.category;
                    weapon = s.weapon;
                    skinId = s.id;
                    minFloat = parseFloat(s.min_float) || 0;
                    maxFloat = parseFloat(s.max_float) || 1;
                }
            }

            if (imageUrl === null || Number(item.paint_kit) === 0) {
                const storeItem = await pool.query(
                    'SELECT name, image_url FROM store_items WHERE def_index = $1 LIMIT 1',
                    [item.def_index]
                );

                if (storeItem.rows.length > 0) {
                    name = storeItem.rows[0].name;
                    imageUrl = ITEM_ICON_CATALOG.items?.[String(item.def_index)]?.image_url || storeItem.rows[0].image_url;
                    category = 'case';
                }
            }

            const musicIndex = Number(item.music_index) || 0;
            if (musicIndex > 0) {
                const musicKit = ITEM_ICON_CATALOG.music_kits?.[String(musicIndex)];
                if (musicKit) {
                    imageUrl = musicKit.image_url;
                    name = musicKit.name || `Music Kit #${musicIndex}`;
                } else {
                    const customKit = await pool.query(
                        'SELECT name, artist, image_url FROM custom_music_kits WHERE music_id = $1 LIMIT 1',
                        [musicIndex]
                    );
                    if (customKit.rows.length > 0) {
                        name = customKit.rows[0].artist
                            ? `${customKit.rows[0].name} — ${customKit.rows[0].artist}`
                            : customKit.rows[0].name;
                        imageUrl = customKit.rows[0].image_url || `/img/music-kits/${musicIndex}.png`;
                    }
                }
                category = 'music_kit';
            }

            if (imageUrl === null || Number(item.paint_kit) === 0) {
                const catalogItem = ITEM_ICON_CATALOG.items?.[String(item.def_index)];
                if (catalogItem) {
                    imageUrl = catalogItem.image_url;
                    if (name.startsWith('Item #')) name = catalogItem.name;
                }
            }

            const statTrak = item.kill_eater > 0;
            const floatValue = item.float_value != null ? parseFloat(item.float_value) : 0;
            const isKnife = isKnifeItem({ def_index: item.def_index, category, weapon, name });
            if (isKnife && Number(item.paint_kit) > 0) {
                rarity = 'Covert';
                category = 'knife';
            }

            enriched.push({
                def_index: item.def_index,
                paint_kit: item.paint_kit,
                music_index: musicIndex,
                item_id: String(item.item_id),
                name: name,
                description: description,
                image_url: imageUrl,
                rarity: rarity,
                category: category,
                weapon: weapon,
                skin_id: skinId,
                quality: item.quality,
                float_value: floatValue,
                min_float: minFloat,
                max_float: maxFloat,
                pattern_seed: item.pattern_seed,
                stat_trak: statTrak,
                stat_trak_value: item.kill_eater,
                custom_name: item.custom_name || '',
                equipped: item.equipped,
                source: 'csgo_gc',
                sell_price: calculateSellPrice(rarity, floatValue, statTrak),
                quick_sellable: Number(item.music_index || 0) <= 0 && Number(item.def_index) !== MUSIC_KIT_ITEM_DEF_INDEX,
            });
        }

        // Show queued store cases in the web inventory immediately, even while the game is closed.
        // The GC consumes this same queue and then its exported inventory becomes authoritative.
        const rewardFile = path.join(CSGO_GC_REWARDS_DIR, `${steamId}.json`);
        if (fs.existsSync(rewardFile)) {
            const rewards = JSON.parse(fs.readFileSync(rewardFile, 'utf8'));
            let pendingIndex = 0;
            for (const reward of rewards) {
                if (reward.type !== 'case' || !Number.isInteger(Number(reward.value))) continue;
                const crate = await pool.query(
                    'SELECT name, image_url FROM store_items WHERE def_index = $1 LIMIT 1',
                    [Number(reward.value)]
                );
                enriched.push({
                    def_index: Number(reward.value), paint_kit: 0,
                    item_id: `pending-${steamId}-${pendingIndex++}`,
                    name: crate.rows[0]?.name || reward.itemName || `Case #${reward.value}`,
                    description: 'Waiting for CS:GO to sync this purchase',
                    image_url: ITEM_ICON_CATALOG.items?.[String(reward.value)]?.image_url || crate.rows[0]?.image_url || null,
                    rarity: 'Consumer', category: 'case', weapon: null, skin_id: null,
                    quality: 0, float_value: 0, min_float: 0, max_float: 1,
                    pattern_seed: 0, stat_trak: false, stat_trak_value: 0,
                    custom_name: '', equipped: false, source: 'store_pending', sell_price: 0,
                });
            }
        }

        await ensureMarketplaceSchema();
        const marketRewardBase = path.join(CSGO_GC_MARKET_REWARDS_DIR, `${steamId}`);
        let marketPendingIndex = 0;
        let recentDeliveryItems = [];
        if ([`${marketRewardBase}.json`, `${marketRewardBase}.processing.json`].some(fs.existsSync)) {
            const deliveries = await pool.query(
                `SELECT item_payload FROM marketplace_deliveries
                 WHERE recipient_steam_id = $1 ORDER BY created_at DESC LIMIT 200`,
                [steamId]
            );
            recentDeliveryItems = deliveries.rows.map(row => row.item_payload).filter(Boolean);
        }
        for (const marketPath of [`${marketRewardBase}.json`, `${marketRewardBase}.processing.json`]) {
            if (!fs.existsSync(marketPath)) continue;
            let marketRewards = [];
            try { marketRewards = JSON.parse(fs.readFileSync(marketPath, 'utf8')); } catch { continue; }
            for (const reward of marketRewards) {
                if (reward.type !== 'market_item') continue;
                // Older queued reward files contain only the GC fields. Recover
                // display metadata from the durable marketplace delivery record.
                const delivery = recentDeliveryItems.find(candidate =>
                    Number(candidate.def_index) === Number(reward.def_index) &&
                    Number(candidate.paint_kit || 0) === Number(reward.paint_kit || 0) &&
                    Number(candidate.music_index || 0) === Number(reward.music_index || 0) &&
                    Number(candidate.pattern_seed || 0) === Number(reward.pattern_seed || 0) &&
                    Number(candidate.quality || 0) === Number(reward.quality || 0) &&
                    Number(candidate.kill_eater || 0) === Number(reward.kill_eater || 0) &&
                    Math.abs(Number(candidate.float_value || 0) - Number(reward.float_value || 0)) < 0.000001
                ) || {};
                const displayReward = { ...delivery, ...reward };
                const icon = ITEM_ICON_CATALOG.items?.[String(reward.def_index)];
                let skin = null;
                if (Number(reward.paint_kit) > 0) {
                    const skinResult = await pool.query(
                        `SELECT id, name, image_url, rarity, category, weapon, min_float, max_float
                         FROM skins WHERE weapon_id = $1 AND paint_kit = $2 LIMIT 1`,
                        [Number(reward.def_index), Number(reward.paint_kit)]
                    );
                    skin = skinResult.rows[0] || null;
                }
                const rarityNames = ['Default', 'Consumer', 'Industrial', 'Mil-Spec', 'Restricted', 'Classified', 'Covert', 'Extraordinary'];
                const knifeReward = Number(reward.paint_kit) > 0 && isKnifeItem({ def_index: reward.def_index, ...skin, name: displayReward.name || skin?.name });
                const rarity = knifeReward ? 'Covert' : (displayReward.display_rarity || skin?.rarity || rarityNames[Number(reward.rarity)] || 'Consumer');
                enriched.push({
                    def_index: Number(reward.def_index), paint_kit: Number(reward.paint_kit) || 0,
                    music_index: Number(reward.music_index) || 0,
                    item_id: `market-pending-${steamId}-${marketPendingIndex++}`,
                    name: displayReward.name || skin?.name || icon?.name || `Item #${reward.def_index}`,
                    description: 'Waiting for CS:GO to sync this marketplace purchase',
                    image_url: displayReward.image_url || skin?.image_url || icon?.image_url || null,
                    rarity, category: reward.music_index ? 'music_kit' : (knifeReward ? 'knife' : (skin?.category || (Number(reward.paint_kit) > 0 ? 'skin' : (icon?.category || 'other')))),
                    weapon: skin?.weapon || icon?.name || null, skin_id: skin?.id || null, quality: Number(reward.quality) || 0,
                    float_value: Number(reward.float_value) || 0,
                    min_float: Number(skin?.min_float) || 0, max_float: skin?.max_float == null ? 1 : Number(skin.max_float),
                    pattern_seed: Number(reward.pattern_seed) || 0,
                    stat_trak: Number(reward.stat_trak) > 0,
                    stat_trak_value: Number(reward.kill_eater) || 0,
                    custom_name: displayReward.custom_name || '', equipped: false,
                    source: 'marketplace_pending', sell_price: 0, quick_sellable: false,
                });
            }
        }

        const playerRow = await pool.query('SELECT id FROM players WHERE steam_id = $1', [steamId]);
        if (playerRow.rows.length > 0) {
            await ensureAdminSchema();
            const sold = await pool.query('SELECT item_id FROM player_sold_items WHERE player_id = $1', [playerRow.rows[0].id]);
            const soldSet = new Set(sold.rows.map(r => String(r.item_id)));
            const listed = await pool.query("SELECT item_id FROM marketplace_listings WHERE seller_id = $1 AND status = 'active'", [playerRow.rows[0].id]);
            const listedSet = new Set(listed.rows.map(r => String(r.item_id)));
            // A successful upgrader spin consumes the source item immediately.
            // The game inventory JSON may remain stale until CS:GO reconnects,
            // so hide items already recorded in upgrader_history from the web now.
            const upgraded = await pool.query('SELECT source_item_id AS item_id FROM upgrader_history WHERE player_id = $1', [playerRow.rows[0].id]);
            const upgradedSet = new Set(upgraded.rows.map(r => String(r.item_id)));
            const removed = await pool.query('SELECT item_id FROM csuo_admin_removed_items WHERE steam_id = $1', [steamId]);
            const removedSet = new Set(removed.rows.map(r => String(r.item_id)));
            return res.json(enriched.filter(e =>
                !soldSet.has(String(e.item_id)) &&
                !listedSet.has(String(e.item_id)) &&
                !upgradedSet.has(String(e.item_id)) &&
                !removedSet.has(String(e.item_id))
            ));
        }

        res.json(enriched);
    } catch (e) {
        console.error('[INVENTORY] Parse error:', e.message);
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/players/:steamId/inventory/add', async (req, res) => {
    const { def_index, name, image_url, rarity, quality, float_value, pattern_seed, stat_trak, source } = req.body;
    if (!def_index || !name) return res.status(400).json({ error: 'def_index and name required' });

    try {
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1', [req.params.steamId]);
        if (player.rows.length === 0) return res.status(404).json({ error: 'Player not found' });

        const result = await pool.query(
            `INSERT INTO player_inventory
             (player_id, def_index, name, image_url, rarity, quality, float_value, pattern_seed, stat_trak, source)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING *`,
            [
                player.rows[0].id,
                def_index,
                name,
                image_url || null,
                rarity || 'common',
                quality || 'normal',
                float_value || 0.0,
                pattern_seed || 0,
                stat_trak || false,
                source || 'unknown'
            ]
        );
        res.json({ status: 'added', item: result.rows[0] });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/players/:steamId/inventory/:itemId/sell', async (req, res) => {
    const { steamId, itemId } = req.params;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const player = await client.query('SELECT id, cp FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
        if (player.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Player not found' });
        }

        const playerId = player.rows[0].id;
        const exists = await client.query('SELECT 1 FROM player_sold_items WHERE player_id = $1 AND item_id = $2', [playerId, itemId]);
        if (exists.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Item already sold' });
        }

        const fs = require('fs');
        const path = require('path');
        const jsonPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
        if (!fs.existsSync(jsonPath)) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Inventory not found' });
        }

        const data = parseGameInventory(fs.readFileSync(jsonPath, 'utf8'));
        const item = data.find(i => String(i.item_id) === String(itemId));
        if (!item) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Item not in inventory' });
        }
        if (Number(item.music_index) > 0 || Number(item.def_index) === MUSIC_KIT_ITEM_DEF_INDEX) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Music kits cannot be quick-sold on CSUO' });
        }
        let rarity = ({
            0: 'Consumer', 1: 'Consumer', 2: 'Industrial', 3: 'Mil-Spec',
            4: 'Restricted', 5: 'Classified', 6: 'Covert', 7: 'Covert', 99: 'Extraordinary',
        })[Number(item.rarity)] || 'Consumer';
        let skinName = null;
        let knifeItem = isKnifeItem({ def_index: item.def_index });
        if (item.paint_kit > 0) {
            const skin = await client.query('SELECT name, rarity, category, weapon FROM skins WHERE weapon_id = $1 AND paint_kit = $2 LIMIT 1', [item.def_index, item.paint_kit]);
            if (skin.rows.length > 0) {
                knifeItem = isKnifeItem({ def_index: item.def_index, ...skin.rows[0] });
                rarity = knifeItem ? 'Covert' : skin.rows[0].rarity;
                skinName = skin.rows[0].name;
            }
        }
        if (knifeItem) rarity = 'Covert';

        const statTrak = item.kill_eater > 0;
        let price = calculateSellPrice(rarity, item.float_value, statTrak);
        if (skinName) {
            try {
                const marketPrice = await marketPrices.getSkinMarketPrice(skinName, marketWearFromFloat(item.float_value), statTrak);
                if (marketPrice) price = marketPrices.quickSellPrice(marketPrice.price);
            } catch (error) {
                console.warn(`[MARKET] Quick-sell price fallback for ${skinName}: ${error.message}`);
            }
        }

        await client.query('INSERT INTO player_sold_items (player_id, item_id, price_cp) VALUES ($1, $2, $3)', [playerId, itemId, price]);
        const newCp = Math.round((Number(player.rows[0].cp) + price) * 100) / 100;
        await client.query('UPDATE players SET cp = $1, total_cp_earned = total_cp_earned + $2 WHERE id = $3', [newCp, price, playerId]);
        await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)', [playerId, price, `Quick sell: ${itemId}`]);
        await client.query('COMMIT');

        try {
            fs.mkdirSync(CSGO_GC_REMOVE_DIR, { recursive: true });
            const removeFile = path.join(CSGO_GC_REMOVE_DIR, `${steamId}.txt`);
            fs.appendFileSync(removeFile, itemId + '\n');
        } catch (fsErr) {}

        res.json({ status: 'sold', price, new_balance: newCp });
    } catch (e) {
        await client.query('ROLLBACK');
        res.status(500).json({ error: e.message });
    } finally {
        client.release();
    }
});

app.post('/api/players/:steamId/inventory/quick-sell', async (req, res) => {
    const { steamId } = req.params;
    const itemIds = Array.isArray(req.body?.item_ids)
        ? [...new Set(req.body.item_ids.map(value => String(value).trim()).filter(value => /^\d{1,24}$/.test(value)))]
        : [];
    if (String(req.headers['x-steam-id'] || '') !== String(steamId)) return res.status(401).json({ error: 'Sign in with Steam to quick-sell items' });
    if (!itemIds.length || itemIds.length > 5000) return res.status(400).json({ error: 'Select at least one item to quick-sell.' });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const playerResult = await client.query('SELECT id, cp FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
        if (!playerResult.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Player not found' });
        }
        const player = playerResult.rows[0];
        const jsonPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
        if (!fs.existsSync(jsonPath)) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Inventory not found' });
        }
        const inventory = parseGameInventory(fs.readFileSync(jsonPath, 'utf8'));
        const selected = itemIds.map(itemId => inventory.find(item => String(item.item_id) === itemId));
        if (selected.some(item => !item)) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'One or more selected items are no longer in your game inventory. Refresh and try again.' });
        }
        if (selected.some(item => Number(item.music_index) > 0 || Number(item.def_index) === MUSIC_KIT_ITEM_DEF_INDEX)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Music kits cannot be quick-sold on CSUO.' });
        }
        const alreadySold = await client.query(
            'SELECT item_id::text AS item_id FROM player_sold_items WHERE player_id = $1 AND item_id::text = ANY($2::text[])',
            [player.id, itemIds]
        );
        if (alreadySold.rows.length) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'One or more selected items were already sold. Refresh your inventory.' });
        }

        const saleRows = [];
        for (const item of selected) {
            let rarity = ({
                0: 'Consumer', 1: 'Consumer', 2: 'Industrial', 3: 'Mil-Spec',
                4: 'Restricted', 5: 'Classified', 6: 'Covert', 7: 'Covert', 99: 'Extraordinary',
            })[Number(item.rarity)] || 'Consumer';
            let skinName = null;
            let knifeItem = isKnifeItem({ def_index: item.def_index });
            if (Number(item.paint_kit) > 0) {
                const skinResult = await client.query(
                    'SELECT name, rarity, category, weapon FROM skins WHERE weapon_id = $1 AND paint_kit = $2 LIMIT 1',
                    [item.def_index, item.paint_kit]
                );
                const skin = skinResult.rows[0];
                if (skin) {
                    knifeItem = isKnifeItem({ def_index: item.def_index, ...skin });
                    rarity = knifeItem ? 'Covert' : (skin.rarity || rarity);
                    skinName = skin.name;
                }
            }
            if (knifeItem) rarity = 'Covert';
            const statTrak = Number(item.kill_eater) > 0;
            let price = calculateSellPrice(rarity, item.float_value, statTrak);
            if (skinName) {
                try {
                    const marketPrice = await marketPrices.getSkinMarketPrice(skinName, marketWearFromFloat(item.float_value), statTrak);
                    if (marketPrice) price = marketPrices.quickSellPrice(marketPrice.price);
                } catch (error) {
                    console.warn(`[MARKET] Bulk quick-sell price fallback for ${skinName}: ${error.message}`);
                }
            }
            price = Math.max(0, Math.round(Number(price) * 100) / 100);
            saleRows.push({ item_id: String(item.item_id), price });
        }

        const total = Math.round(saleRows.reduce((sum, row) => sum + row.price, 0) * 100) / 100;
        for (const row of saleRows) {
            await client.query('INSERT INTO player_sold_items (player_id, item_id, price_cp) VALUES ($1, $2, $3)', [player.id, row.item_id, row.price]);
        }
        const newBalance = Math.round((Number(player.cp) + total) * 100) / 100;
        await client.query('UPDATE players SET cp = $1, total_cp_earned = total_cp_earned + $2 WHERE id = $3', [newBalance, total, player.id]);
        await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)', [player.id, total, `Quick sell: ${saleRows.length} items`]);
        await client.query('COMMIT');

        let queuedForGameRemoval = true;
        try {
            fs.mkdirSync(CSGO_GC_REMOVE_DIR, { recursive: true });
            fs.appendFileSync(path.join(CSGO_GC_REMOVE_DIR, `${steamId}.txt`), saleRows.map(row => row.item_id).join('\n') + '\n');
        } catch (error) {
            queuedForGameRemoval = false;
            console.error(`[INVENTORY] Bulk sale completed, but removal sync could not be queued for ${steamId}:`, error.message);
        }
        res.json({ status: 'sold', count: saleRows.length, total, new_balance: newBalance, queued_for_game_removal: queuedForGameRemoval });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[INVENTORY] Bulk quick-sell failed:', error.message);
        res.status(500).json({ error: error.message || 'Could not quick-sell selected items.' });
    } finally {
        client.release();
    }
});

app.post('/api/players/:steamId/inventory/:itemId/list', async (req, res) => {
    const { steamId, itemId } = req.params;
    const { price } = req.body;
    const priceNum = Number(price);

    if (String(req.headers['x-steam-id'] || '') !== String(steamId)) return res.status(401).json({ error: 'Sign in with Steam to list items' });
    if (!Number.isFinite(priceNum) || Math.abs(Math.round(priceNum * 100) - priceNum * 100) > 1e-7 || priceNum < 0.01 || priceNum > 100000000) return res.status(400).json({ error: 'Price must be between $0.01 and $100,000,000.00, with up to two decimal places' });

    const client = await pool.connect();
    try {
        await ensureMarketplaceSchema();
        await client.query('BEGIN');
        const player = await client.query('SELECT id FROM players WHERE steam_id = $1', [steamId]);
        if (player.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Player not found' });
        }
        const playerId = player.rows[0].id;

        const sold = await client.query('SELECT 1 FROM player_sold_items WHERE player_id = $1 AND item_id = $2', [playerId, itemId]);
        if (sold.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Item already sold' });
        }

        const listed = await client.query("SELECT 1 FROM marketplace_listings WHERE seller_id = $1 AND item_id = $2 AND status = 'active'", [playerId, itemId]);
        if (listed.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Item already listed' });
        }

        const fs = require('fs');
        const path = require('path');
        const jsonPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
        if (!fs.existsSync(jsonPath)) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Inventory not found' });
        }
        const data = parseGameInventory(fs.readFileSync(jsonPath, 'utf8'));
        const item = data.find(i => String(i.item_id) === String(itemId));
        if (!item) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Item not in inventory' });
        }
        if (Number(item.music_index) > 0 || Number(item.def_index) === MUSIC_KIT_ITEM_DEF_INDEX) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Music kits cannot be listed on the CSUO marketplace' });
        }
        if (Number(item.paint_kit) > 0 && !isSellableLegacySkin(item.def_index, item.paint_kit)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'This skin is not present in the installed CS:GO Legacy item catalog and cannot be listed on the CSUO marketplace' });
        }

        let name = ITEM_ICON_CATALOG.items?.[String(item.def_index)]?.name || `Item #${item.def_index}`;
        let imageUrl = ITEM_ICON_CATALOG.items?.[String(item.def_index)]?.image_url || null;
        let rarity = ({
            0: 'Consumer', 1: 'Consumer', 2: 'Industrial', 3: 'Mil-Spec',
            4: 'Restricted', 5: 'Classified', 6: 'Covert', 7: 'Covert', 99: 'Extraordinary',
        })[Number(item.rarity)] || 'Consumer';
        if (Number(item.music_index) > 0) {
            const kit = ITEM_ICON_CATALOG.music_kits?.[String(item.music_index)];
            if (kit) {
                name = kit.name || name;
                imageUrl = kit.image_url || imageUrl;
            }
        }
        let knifeItem = isKnifeItem({ def_index: item.def_index, name });
        if (item.paint_kit > 0) {
            const skin = await client.query('SELECT name, image_url, rarity, category, weapon FROM skins WHERE weapon_id = $1 AND paint_kit = $2 LIMIT 1', [item.def_index, item.paint_kit]);
            if (skin.rows.length > 0) {
                name = skin.rows[0].name;
                imageUrl = skin.rows[0].image_url;
                knifeItem = isKnifeItem({ def_index: item.def_index, ...skin.rows[0] });
                rarity = knifeItem ? 'Covert' : skin.rows[0].rarity;
            }
        }
        if (knifeItem) rarity = 'Covert';

        const result = await client.query(
            `INSERT INTO marketplace_listings
               (seller_id, item_id, def_index, paint_kit, name, image_url,
                rarity, float_value, pattern_seed, stat_trak, price_cp, status,
                item_quality, item_rarity, music_index, kill_eater, kill_eater_type, custom_name)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'active',$12,$13,$14,$15,$16,$17)
             ON CONFLICT (seller_id, item_id) DO UPDATE SET
                def_index = EXCLUDED.def_index, paint_kit = EXCLUDED.paint_kit, name = EXCLUDED.name,
                image_url = EXCLUDED.image_url, rarity = EXCLUDED.rarity, float_value = EXCLUDED.float_value,
                pattern_seed = EXCLUDED.pattern_seed, stat_trak = EXCLUDED.stat_trak, price_cp = EXCLUDED.price_cp,
                status = 'active', created_at = NOW(), item_quality = EXCLUDED.item_quality,
                item_rarity = EXCLUDED.item_rarity, music_index = EXCLUDED.music_index,
                kill_eater = EXCLUDED.kill_eater, kill_eater_type = EXCLUDED.kill_eater_type,
                custom_name = EXCLUDED.custom_name
             WHERE marketplace_listings.status <> 'active' RETURNING id`,
            [playerId, itemId, item.def_index, item.paint_kit || 0, name, imageUrl, rarity, item.float_value || 0, item.pattern_seed || 0, item.kill_eater > 0, priceNum,
                item.quality || 0, knifeItem ? 6 : (item.rarity || 1), item.music_index || 0, item.kill_eater || 0, item.kill_eater_type || 0, item.custom_name || '']
        );
        if (!result.rows.length) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'This item already has an active listing' });
        }
        await client.query('COMMIT');

        try {
            queueMarketplaceRemoval(steamId, itemId);
        } catch (fsErr) {
            await pool.query("UPDATE marketplace_listings SET status = 'cancelled' WHERE id = $1", [result.rows[0].id]);
            return res.status(500).json({ error: 'Could not queue this item for removal from CS:GO. The listing was cancelled.' });
        }

        res.json({ status: 'listed', listing_id: result.rows[0].id, price: priceNum });
    } catch (e) {
        await client.query('ROLLBACK');
        res.status(500).json({ error: e.message });
    } finally {
        client.release();
    }
});

app.post('/api/marketplace/listings/:listingId/buy', async (req, res) => {
    const buyerSteamId = String(req.headers['x-steam-id'] || '');
    if (!/^\d{17}$/.test(buyerSteamId)) return res.status(401).json({ error: 'Sign in with Steam to buy items' });
    const listingId = Number.parseInt(req.params.listingId, 10);
    if (!Number.isSafeInteger(listingId) || listingId < 1) return res.status(400).json({ error: 'Invalid listing' });

    const client = await pool.connect();
    try {
        await ensureMarketplaceSchema();
        await client.query('BEGIN');
        const listingResult = await client.query(
            `SELECT ml.*, seller.steam_id AS seller_steam_id
             FROM marketplace_listings ml JOIN players seller ON seller.id = ml.seller_id
             WHERE ml.id = $1 AND ml.status = 'active'
               AND COALESCE(ml.music_index, 0) = 0 AND ml.def_index <> ${MUSIC_KIT_ITEM_DEF_INDEX}
               AND (ml.paint_kit <= 0 OR ${sellableLegacySkinSql('ml', 'def_index')})
             FOR UPDATE OF ml`, [listingId]
        );
        if (!listingResult.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'This listing is no longer available' });
        }
        const listing = listingResult.rows[0];
        const listingIsKnife = isKnifeItem({ def_index: listing.def_index, name: listing.name });
        if (String(listing.seller_steam_id) === buyerSteamId) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'You cannot buy your own listing' });
        }
        const buyerResult = await client.query('SELECT id, cp FROM players WHERE steam_id = $1 FOR UPDATE', [buyerSteamId]);
        if (!buyerResult.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Player not found. Sign in again and retry.' });
        }
        const sellerResult = await client.query('SELECT id, cp FROM players WHERE id = $1 FOR UPDATE', [listing.seller_id]);
        if (!sellerResult.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Seller not found' });
        }
        const price = Number(listing.price_cp);
        if (Number(buyerResult.rows[0].cp) < price) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: `Not enough CSUO Coins. Need ${price}, have ${buyerResult.rows[0].cp}` });
        }
        const buyerId = buyerResult.rows[0].id;
        const sellerId = sellerResult.rows[0].id;
        const rewardItem = {
            id: `marketplace-${listingId}`,
            def_index: Number(listing.def_index),
            paint_kit: Number(listing.paint_kit) || 0,
            rarity: listingIsKnife ? 6 : (Number(listing.item_rarity) || 1),
            quality: Number(listing.item_quality) || 0,
            float_value: Number(listing.float_value) || 0,
            pattern_seed: Number(listing.pattern_seed) || 0,
            stat_trak: listing.stat_trak ? 1 : 0,
            music_index: Number(listing.music_index) || 0,
            kill_eater: Number(listing.kill_eater) || 0,
            kill_eater_type: Number(listing.kill_eater_type) || 0,
            name: listing.name,
            image_url: listing.image_url,
            display_rarity: listingIsKnife ? 'Covert' : listing.rarity,
            custom_name: listing.custom_name || ''
        };
        // Persist delivery in the same transaction as payment and sale state.
        // The GC queue file is a retryable projection of this durable outbox row.
        await client.query('INSERT INTO marketplace_deliveries (listing_id, recipient_steam_id, item_payload) VALUES ($1, $2, $3)', [listingId, buyerSteamId, JSON.stringify(rewardItem)]);
        await client.query('UPDATE players SET cp = cp - $1 WHERE id = $2', [price, buyerId]);
        await client.query('UPDATE players SET cp = cp + $1 WHERE id = $2', [price, sellerId]);
        await client.query("UPDATE marketplace_listings SET status = 'sold', sold_at = NOW(), buyer_id = $1 WHERE id = $2", [buyerId, listingId]);
        await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1,$2,$3)', [buyerId, -price, `Marketplace purchase: ${listing.name}`]);
        await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1,$2,$3)', [sellerId, price, `Marketplace sale: ${listing.name}`]);
        await client.query('COMMIT');

        // The outbox flush is idempotent and can safely retry after a crash.
        await flushMarketplaceDeliveries().catch(error => console.error('[MARKETPLACE] Delivery outbox flush failed:', error.message));

        const balance = await pool.query('SELECT cp FROM players WHERE id = $1', [buyerId]);
        res.json({ status: 'purchased', listing_id: listing.id, item_name: listing.name, price, new_balance: balance.rows[0]?.cp });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[MARKETPLACE] Purchase failed:', error.message);
        res.status(500).json({ error: 'Marketplace purchase failed' });
    } finally {
        client.release();
    }
});

app.post('/api/marketplace/listings/:listingId/cancel', async (req, res) => {
    const steamId = String(req.headers['x-steam-id'] || '');
    if (!/^\d{17}$/.test(steamId)) return res.status(401).json({ error: 'Sign in with Steam to manage listings' });
    const listingId = Number.parseInt(req.params.listingId, 10);
    if (!Number.isSafeInteger(listingId) || listingId < 1) return res.status(400).json({ error: 'Invalid listing' });

    const client = await pool.connect();
    try {
        await ensureMarketplaceSchema();
        await client.query('BEGIN');
        const listingResult = await client.query(
            `SELECT ml.* FROM marketplace_listings ml JOIN players p ON p.id = ml.seller_id
             WHERE ml.id = $1 AND p.steam_id = $2 AND ml.status = 'active' FOR UPDATE OF ml`,
            [listingId, steamId]
        );
        if (!listingResult.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Your active listing was not found' });
        }
        const listing = listingResult.rows[0];
        const listingIsKnife = isKnifeItem({ def_index: listing.def_index, name: listing.name });
        await client.query("UPDATE marketplace_listings SET status = 'cancelled' WHERE id = $1", [listingId]);
        const returnItem = {
            id: `marketplace-return-${listingId}`,
            def_index: Number(listing.def_index),
            paint_kit: Number(listing.paint_kit) || 0,
            rarity: listingIsKnife ? 6 : (Number(listing.item_rarity) || 1),
            quality: Number(listing.item_quality) || 0,
            float_value: Number(listing.float_value) || 0,
            pattern_seed: Number(listing.pattern_seed) || 0,
            stat_trak: listing.stat_trak ? 1 : 0,
            music_index: Number(listing.music_index) || 0,
            kill_eater: Number(listing.kill_eater) || 0,
            kill_eater_type: Number(listing.kill_eater_type) || 0,
            name: listing.name,
            image_url: listing.image_url,
            display_rarity: listingIsKnife ? 'Covert' : listing.rarity,
            custom_name: listing.custom_name || ''
        };
        await client.query(
            'INSERT INTO marketplace_deliveries (listing_id, recipient_steam_id, item_payload) VALUES ($1, $2, $3)',
            [listingId, steamId, JSON.stringify(returnItem)]
        );
        await client.query('COMMIT');
        await flushMarketplaceDeliveries().catch(error => console.error('[MARKETPLACE] Return delivery queued for retry:', error.message));
        res.json({ status: 'cancelled', listing_id: listing.id, item_name: listing.name });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[MARKETPLACE] Cancellation failed:', error.message);
        res.status(500).json({ error: 'Could not cancel listing' });
    } finally {
        client.release();
    }
});

app.get('/api/marketplace/listings', async (req, res) => {
    try {
        await ensureMarketplaceSchema();
        await flushMarketplaceDeliveries();
        const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);
        const offset = Math.max(parseInt(req.query.offset) || 0, 0);

        const total = await pool.query(`SELECT COUNT(*)::int AS c FROM marketplace_listings
            WHERE status = 'active' AND COALESCE(music_index, 0) = 0 AND def_index <> ${MUSIC_KIT_ITEM_DEF_INDEX}
              AND (paint_kit <= 0 OR ${sellableLegacySkinSql('', 'def_index')})`);
        const result = await pool.query(
            `SELECT ml.id, ml.def_index, ml.name, ml.image_url, ml.rarity, ml.float_value,
                    ml.pattern_seed, ml.stat_trak, ml.kill_eater, ml.price_cp, ml.created_at,
                    p.nickname AS seller_name, p.steam_id AS seller_steam_id
             FROM marketplace_listings ml
             JOIN players p ON p.id = ml.seller_id
             WHERE ml.status = 'active' AND COALESCE(ml.music_index, 0) = 0
               AND ml.def_index <> ${MUSIC_KIT_ITEM_DEF_INDEX}
               AND (ml.paint_kit <= 0 OR ${sellableLegacySkinSql('ml', 'def_index')})
             ORDER BY ml.created_at DESC LIMIT $1 OFFSET $2`,
            [limit, offset]
        );

        res.json({ total: total.rows[0].c, limit, offset, items: result.rows.map(item => ({
            ...item,
            rarity: isKnifeItem({ def_index: item.def_index, name: item.name }) ? 'Covert' : item.rarity,
        })) });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/test/seed', async (req, res) => {
    if (process.env.CSUO_ENABLE_TEST_PLAYER_SEED !== 'true') {
        return res.status(403).json({ error: 'Synthetic-player test tools are disabled.' });
    }
    const { count = 20, mode = '5v5', region = 'eu' } = req.body;
    try {
        const created = [];
        for (let i = 0; i < count; i++) {
            const steamId = (76561190000000000n + BigInt(i)).toString();
            const elo = 800 + Math.floor(Math.random() * 600);
            const nicknames = ['Szybki', 'Wilk', 'Cień', 'Błysk', 'Grom', 'Furia', 'Duch', 'Orzeł', 'Tygrys', 'Wicher', 'Piorun', 'Sokół', 'Rekin', 'Niedźwiedź', 'Smok', 'Rysiek', 'Zenek', 'Mietek', 'Kamil', 'Bartek'];
            const nickname = `${nicknames[i % nicknames.length]}_${i}`;

            const result = await pool.query(
                `INSERT INTO players (steam_id, nickname, elo) VALUES ($1, $2, $3)
                 ON CONFLICT (steam_id) DO UPDATE SET nickname = EXCLUDED.nickname
                 RETURNING id, steam_id, nickname, elo`,
                [steamId, nickname, elo]
            );
            const player = result.rows[0];
            await pool.query(`INSERT INTO queue (player_id, mode, region) VALUES ($1, $2, $3) ON CONFLICT (player_id, mode) DO NOTHING`, [player.id, mode, region]);
            created.push(player);
        }
        res.json({ status: 'seeded', count: created.length, mode, region, players: created });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/test/clear', async (req, res) => {
    if (process.env.CSUO_ENABLE_TEST_PLAYER_SEED !== 'true') {
        return res.status(403).json({ error: 'Database test tools are disabled.' });
    }
    try {
        await pool.query('TRUNCATE match_players, matches, queue, players, servers, cp_transactions, player_inventory RESTART IDENTITY CASCADE');
        res.json({ status: 'cleared' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/matchmaking/start', async (req, res) => {
    const { steamId } = req.body;
    if (!steamId) return res.status(400).json({ error: 'steamId required' });
    try {
        const result = await matchmaker.startSandboxMatch(steamId);
        res.json({ status: 'started', ...result });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});


// ═══════════════════════════════════════════════════════════
// ADMIN API ENDPOINTS (CSUO)
// ═══════════════════════════════════════════════════════════
let adminSchemaReady = null;
async function ensureAdminSchema() {
    if (!adminSchemaReady) {
        adminSchemaReady = (async () => {
            await pool.query(`CREATE TABLE IF NOT EXISTS csuo_admin_audit (
                id BIGSERIAL PRIMARY KEY,
                admin_steam_id VARCHAR(17) NOT NULL,
                admin_discord_id VARCHAR(24) NOT NULL,
                action VARCHAR(64) NOT NULL,
                target VARCHAR(128),
                details JSONB NOT NULL DEFAULT '{}'::jsonb,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`);
            await pool.query('CREATE INDEX IF NOT EXISTS idx_csuo_admin_audit_created ON csuo_admin_audit(created_at DESC)');
            await pool.query(`CREATE TABLE IF NOT EXISTS csuo_admin_removed_items (
                steam_id VARCHAR(17) NOT NULL,
                item_id VARCHAR(64) NOT NULL,
                removed_by VARCHAR(17) NOT NULL,
                removed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (steam_id, item_id)
            )`);
        })().catch(error => {
            adminSchemaReady = null;
            throw error;
        });
    }
    await adminSchemaReady;
}

async function recordAdminAction(req, action, target = null, details = {}) {
    try {
        await ensureAdminSchema();
        await pool.query(`INSERT INTO csuo_admin_audit (admin_steam_id, admin_discord_id, action, target, details)
            VALUES ($1, $2, $3, $4, $5::jsonb)`, [
            String(req.adminSteamId || ''), String(req.adminDiscord?.discordId || ''), String(action).slice(0, 64),
            target == null ? null : String(target).slice(0, 128), JSON.stringify(details || {})
        ]);
    } catch (error) {
        console.warn('[ADMIN] Could not record admin activity:', error.message);
    }
}

const isAdmin = async (req, res, next) => {
    const expectedKey = Buffer.from(CSUO_INTERNAL_API_KEY || '');
    const providedKey = Buffer.from(String(req.headers['x-csuo-internal-key'] || ''));
    if (!expectedKey.length || expectedKey.length !== providedKey.length || !crypto.timingSafeEqual(expectedKey, providedKey)) {
        return res.status(401).json({ error: 'Admin requests must come through the authenticated CSUO website.' });
    }

    const steamId = String(req.headers['x-steam-id'] || '');
    if (!/^\d{17}$/.test(steamId)) return res.status(401).json({ error: 'Sign in with Steam to continue.' });
    const discordId = String(req.headers['x-discord-id'] || '');
    if (!/^\d{17,20}$/.test(discordId)) return res.status(403).json({ error: 'Connect your Discord account to open the admin panel.' });
    try {
        const access = await checkDiscordAdminAccess(discordId);
        if (!access.available) return res.status(503).json({ error: access.reason || 'Discord could not verify admin access.' });
        if (!access.allowed) return res.status(403).json({ error: access.reason || 'A Discord Administrator or Manage Server role is required.' });
        req.adminSteamId = steamId;
        req.adminDiscord = access;
        return next();
    } catch (error) {
        console.error('[ADMIN] Discord authorization failed:', error.message);
        return res.status(503).json({ error: 'Discord admin access could not be verified.' });
    }
};

app.get('/api/admin/access', isAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
        isAdmin: true,
        steamId: req.adminSteamId,
        discordId: req.adminDiscord.discordId,
        discordName: req.adminDiscord.discordName,
        avatarUrl: req.adminDiscord.avatarUrl || null
    });
});

app.get('/api/admin/activity', isAdmin, async (req, res) => {
    try {
        await ensureAdminSchema();
        const result = await pool.query(`SELECT id, admin_steam_id, admin_discord_id, action, target, details, created_at
            FROM csuo_admin_audit ORDER BY created_at DESC LIMIT 25`);
        res.set('Cache-Control', 'no-store').json(result.rows);
    } catch (error) { res.status(500).json({ error: 'Could not load admin activity.' }); }
});

app.get('/api/admin/discord/linked', isAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        await ensureDiscordWhitelistSchema();
        const { rows } = await pool.query(`SELECT dw.steam_id, dw.discord_id, p.nickname
            FROM discord_whitelist dw
            LEFT JOIN players p ON p.steam_id::text = dw.steam_id
            ORDER BY dw.linked_at DESC LIMIT 100`);
        const members = await Promise.all(rows.map(async row => {
            const status = await checkDiscordWhitelistRole(row.discord_id);
            return {
                steamId: row.steam_id,
                steamName: row.nickname || row.steam_id,
                discordId: row.discord_id,
                discordName: status.discordName || row.discord_id,
                avatarUrl: status.avatarUrl || null,
                whitelisted: status.available && status.hasRole === true,
                available: status.available
            };
        }));
        res.json({ members });
    } catch (error) {
        console.error('[ADMIN] Discord member list failed:', error.message);
        res.status(500).json({ error: 'Could not load linked Discord accounts.' });
    }
});

app.get('/api/admin/discord/channels', isAdmin, async (req, res) => {
    if (!DISCORD_BOT_TOKEN) return res.status(503).json({ error: 'Discord bot token is not configured.' });
    if (!DISCORD_NEWS_CHANNEL_IDS.length) return res.status(503).json({ error: 'Set DISCORD_NEWS_CHANNEL_IDS in the backend .env to enable update publishing.' });
    try {
        const channels = await Promise.all(DISCORD_NEWS_CHANNEL_IDS.map(async id => {
            const response = await fetch(`https://discord.com/api/v10/channels/${id}`, {
                headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, Accept: 'application/json' },
                signal: AbortSignal.timeout(7000)
            });
            if (!response.ok) return { id, name: `Discord channel ${id}`, available: false, status: response.status };
            const channel = await response.json();
            return { id: String(channel.id), name: channel.name || id, available: true };
        }));
        res.set('Cache-Control', 'no-store').json({ channels });
    } catch (error) { res.status(502).json({ error: 'Discord channels could not be loaded.' }); }
});

app.post('/api/admin/discord/publish', isAdmin, async (req, res) => {
    const channelId = String(req.body.channelId || '');
    const title = String(req.body.title || '').trim();
    const description = String(req.body.description || '').trim();
    const imageUrl = String(req.body.imageUrl || '').trim();
    const linkUrl = String(req.body.linkUrl || '').trim();
    if (!DISCORD_BOT_TOKEN) return res.status(503).json({ error: 'Discord bot token is not configured.' });
    if (!DISCORD_NEWS_CHANNEL_IDS.includes(channelId)) return res.status(400).json({ error: 'Choose one of the configured CSUO update channels.' });
    if (!title || title.length > 256) return res.status(400).json({ error: 'Title must contain 1–256 characters.' });
    if (!description || description.length > 4000) return res.status(400).json({ error: 'Update text must contain 1–4000 characters.' });
    const isHttpsUrl = value => {
        if (!value) return true;
        try { return new URL(value).protocol === 'https:'; } catch { return false; }
    };
    if (!isHttpsUrl(imageUrl) || !isHttpsUrl(linkUrl)) return res.status(400).json({ error: 'Image and link URLs must use HTTPS.' });
    try {
        const embed = {
            title,
            description,
            color: 0x9b7cff,
            footer: { text: 'CSUO · Counter-Strike: United Offensive' },
            timestamp: new Date().toISOString()
        };
        if (imageUrl) embed.image = { url: imageUrl };
        if (linkUrl) embed.url = linkUrl;
        const response = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
            signal: AbortSignal.timeout(10000)
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            const reason = response.status === 403
                ? 'The bot needs View Channel, Send Messages and Embed Links in that channel.'
                : `Discord rejected the update (HTTP ${response.status}).`;
            return res.status(response.status === 429 ? 429 : 502).json({ error: reason });
        }
        discordNewsCache = { expiresAt: 0, items: [] };
        await recordAdminAction(req, 'discord.publish', channelId, { title, messageId: result.id });
        res.json({ success: true, messageUrl: `https://discord.com/channels/${DISCORD_GUILD_ID}/${channelId}/${result.id}` });
    } catch (error) {
        res.status(502).json({ error: 'Could not publish the update to Discord.' });
    }
});

async function changeDiscordWhitelistRole(discordId, addRole) {
    if (!DISCORD_BOT_TOKEN) throw Object.assign(new Error('Discord bot token is not configured.'), { status: 503 });
    if (!/^\d{17,20}$/.test(String(discordId))) throw Object.assign(new Error('Enter a valid Discord user ID.'), { status: 400 });
    await ensureDiscordWhitelistSchema();
    const method = addRole ? 'PUT' : 'DELETE';
    const response = await fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/members/${discordId}/roles/${DISCORD_WHITELIST_ROLE_ID}`, {
        method,
        headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(7000)
    });
    if (!response.ok && response.status !== 204) {
        if (response.status === 403) throw Object.assign(new Error('The bot needs Manage Roles, and its highest role must be above Whitelisted.'), { status: 502 });
        if (response.status === 404) throw Object.assign(new Error('That Discord user is not in the CSUO server, or the Whitelisted role was not found.'), { status: 404 });
        if (response.status === 429) throw Object.assign(new Error('Discord is rate limiting role changes. Try again in a moment.'), { status: 429 });
        throw Object.assign(new Error(`Discord rejected the role change (HTTP ${response.status}).`), { status: 502 });
    }
    discordRoleCache.delete(String(discordId));
    const linked = await pool.query('UPDATE discord_whitelist SET role_verified = $1, verified_at = NOW() WHERE discord_id = $2', [addRole, String(discordId)]);
    await syncDiscordWhitelistFile();
    return { discordId: String(discordId), whitelisted: addRole, linked: linked.rowCount > 0 };
}

app.put('/api/admin/discord/whitelist/:discordId', isAdmin, async (req, res) => {
    try {
        const result = await changeDiscordWhitelistRole(req.params.discordId, true);
        await recordAdminAction(req, 'discord.whitelist.grant', req.params.discordId, result);
        res.json(result);
    }
    catch (error) { res.status(error.status || 502).json({ error: error.message || 'Discord role could not be added.' }); }
});

app.delete('/api/admin/discord/whitelist/:discordId', isAdmin, async (req, res) => {
    try {
        const result = await changeDiscordWhitelistRole(req.params.discordId, false);
        await recordAdminAction(req, 'discord.whitelist.revoke', req.params.discordId, result);
        res.json(result);
    }
    catch (error) { res.status(error.status || 502).json({ error: error.message || 'Discord role could not be removed.' }); }
});

app.get('/api/admin/stats', isAdmin, async (req, res) => {
    try {
        const players = await pool.query('SELECT COUNT(*) FROM players');
        const skins = await pool.query(`SELECT COUNT(*) FROM skins WHERE ${legacyPaintSql()}`);
        const matches = await pool.query('SELECT COUNT(*) FROM matches').catch(() => ({ rows: [{ count: 0 }] }));
        const queued = await pool.query('SELECT COUNT(*) FROM queue').catch(() => ({ rows: [{ count: 0 }] }));
        res.set('Cache-Control', 'no-store').json({ players: players.rows[0].count, matches: matches.rows[0].count, skins: skins.rows[0].count, servers: queued.rows[0].count });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/items/search', isAdmin, async (req, res) => {
    const query = String(req.query.q || '').trim();
    const type = String(req.query.type || 'skin');
    if (query.length < 2) return res.json([]);
    const pattern = `%${query}%`;
    try {
        await ensureCsgoStoreCatalog();
        if (type === 'skin') {
            const result = await pool.query(`SELECT id, name, rarity, image_url, weapon_id AS def_index, paint_kit, category, 'skin' AS type
                FROM skins WHERE name ILIKE $1 AND ${legacyPaintSql()} ORDER BY name LIMIT 20`, [pattern]);
            return res.json(result.rows);
        }
        if (type === 'case') {
            const result = await pool.query(`SELECT id, def_index, name, image_url, 'case' AS type
                FROM store_items WHERE is_active = TRUE AND def_index = ANY($2::int[]) AND name ILIKE $1 ORDER BY display_order LIMIT 20`, [pattern, CSGO_LEGACY_CASE_IDS]);
            return res.json(result.rows);
        }
        if (type === 'music_kit') {
            const result = await pool.query(`SELECT smk.music_id AS id, smk.music_id AS music_index, smk.name, smk.image_url,
                    COALESCE(cmk.artist, '') AS artist, 'music_kit' AS type
                FROM store_music_kits smk LEFT JOIN custom_music_kits cmk ON cmk.music_id = smk.music_id
                WHERE smk.is_active = TRUE AND (smk.name ILIKE $1 OR COALESCE(cmk.artist, '') ILIKE $1)
                ORDER BY smk.display_order, smk.music_id LIMIT 20`, [pattern]);
            return res.json(result.rows);
        }
        res.status(400).json({ error: 'Choose skins, cases or music kits.' });
    } catch (error) { res.status(500).json({ error: 'Item search failed.' }); }
});

app.get('/api/admin/players/search', isAdmin, async (req, res) => {
    try {
        const q = `%${req.query.q}%`;
        const result = await pool.query('SELECT steam_id::text AS steam_id, nickname FROM players WHERE nickname ILIKE $1 OR CAST(steam_id AS TEXT) ILIKE $1 LIMIT 10', [q]);
        res.json(result.rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/skins/search', isAdmin, async (req, res) => {
    try {
        const q = `%${req.query.q}%`;
        const result = await pool.query(`SELECT id, name, rarity, image_url, weapon_id FROM skins
            WHERE name ILIKE $1 AND ${legacyPaintSql()} LIMIT 10`, [q]);
        res.json(result.rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/admin/give-item', isAdmin, async (req, res) => {
    const allPlayers = req.body.allPlayers === true;
    const steamId = String(req.body.steamId || '');
    const itemType = String(req.body.itemType || 'skin');
    const itemId = Number(req.body.itemId ?? req.body.skinId);
    const quantity = Number(req.body.quantity || 1);
    const wear = Number(req.body.wear ?? 0.07);
    const statTrak = req.body.statTrak === true || String(req.body.statTrak) === '1';
    const killCount = Number(req.body.killCount || 0);
    if (!allPlayers && !/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'Choose a valid player.' });
    if (!Number.isSafeInteger(itemId) || itemId < 1 || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
        return res.status(400).json({ error: 'Choose an item and a quantity between 1 and 20 per player.' });
    }
    if (!Number.isFinite(wear) || wear < 0 || wear > 1 || !Number.isInteger(killCount) || killCount < 0 || killCount > 10000000) {
        return res.status(400).json({ error: 'Wear or StatTrak count is invalid.' });
    }
    try {
        const recipients = allPlayers
            ? await pool.query(`SELECT steam_id::text AS steam_id FROM players WHERE is_banned = FALSE ORDER BY id`)
            : await pool.query('SELECT steam_id::text AS steam_id FROM players WHERE steam_id = $1', [steamId]);
        if (!recipients.rows.length) return res.status(404).json({ error: allPlayers ? 'There are no non-banned players to receive this reward.' : 'Player not found.' });
        await ensureCsgoStoreCatalog();
        let name = '';
        let grantToPlayer;
        if (itemType === 'skin') {
            const result = await pool.query(`SELECT id, name, rarity, image_url, weapon_id, paint_kit, min_float, max_float
                FROM skins WHERE id = $1 AND ${legacyPaintSql()} LIMIT 1`, [itemId]);
            if (!result.rows.length) return res.status(404).json({ error: 'CS:GO skin not found.' });
            const skin = result.rows[0];
            name = skin.name;
            const rarityValues = { Consumer: 1, Industrial: 2, 'Mil-Spec': 3, Restricted: 4, Classified: 5, Covert: 6, Extraordinary: 7 };
            const floatValue = Math.min(Number(skin.max_float ?? 1), Math.max(Number(skin.min_float || 0), wear));
            grantToPlayer = recipient => {
                for (let index = 0; index < quantity; index++) appendMarketplaceReward(recipient, {
                    id: crypto.randomUUID(), type: 'market_item', def_index: Number(skin.weapon_id), paint_kit: Number(skin.paint_kit),
                    rarity: rarityValues[skin.rarity] || 1, quality: statTrak ? 9 : 4, float_value: floatValue,
                    pattern_seed: crypto.randomInt(0, 1000), stat_trak: statTrak ? 1 : 0, music_index: 0,
                    kill_eater: statTrak ? killCount : 0, kill_eater_type: 0,
                    name: skin.name, image_url: skin.image_url, display_rarity: skin.rarity
                });
                return quantity;
            };
        } else if (itemType === 'case') {
            const result = await pool.query('SELECT def_index, name FROM store_items WHERE id = $1 AND is_active = TRUE AND def_index = ANY($2::int[])', [itemId, CSGO_LEGACY_CASE_IDS]);
            if (!result.rows.length) return res.status(404).json({ error: 'CS:GO case not found.' });
            name = result.rows[0].name;
            grantToPlayer = recipient => {
                for (let index = 0; index < quantity; index++) appendCaseReward(recipient, result.rows[0].def_index, name);
                return quantity;
            };
        } else if (itemType === 'music_kit') {
            if (quantity !== 1) return res.status(400).json({ error: 'Music kits can only be granted one at a time.' });
            const result = await pool.query(`SELECT smk.music_id, smk.name, smk.image_url FROM store_music_kits smk
                WHERE smk.music_id = $1 AND smk.is_active = TRUE`, [itemId]);
            if (!result.rows.length) return res.status(404).json({ error: 'Music kit not found.' });
            const kit = result.rows[0];
            name = kit.name;
            grantToPlayer = recipient => {
                appendMarketplaceReward(recipient, {
                    id: crypto.randomUUID(), type: 'market_item', def_index: MUSIC_KIT_ITEM_DEF_INDEX, paint_kit: 0,
                    rarity: 5, quality: 4, float_value: 0, pattern_seed: 0, stat_trak: 0, music_index: kit.music_id,
                    kill_eater: 0, kill_eater_type: 0, name: kit.name, image_url: kit.image_url, display_rarity: 'Classified'
                });
                return 1;
            };
        } else {
            return res.status(400).json({ error: 'Unsupported item type.' });
        }

        let grantedRecipients = 0;
        let totalItems = 0;
        const failedRecipients = [];
        for (const recipient of recipients.rows) {
            try {
                totalItems += grantToPlayer(recipient.steam_id);
                grantedRecipients++;
            } catch (error) {
                console.error(`[ADMIN] Reward queue failed for ${recipient.steam_id}:`, error.message);
                failedRecipients.push(recipient.steam_id);
            }
        }
        const target = allPlayers ? 'all-non-banned-players' : steamId;
        await recordAdminAction(req, allPlayers ? 'item.grant.all' : 'item.grant', target, {
            itemType, itemId, itemName: name, quantityPerPlayer: quantity,
            recipients: grantedRecipients, totalItems, failedRecipients: failedRecipients.length
        });
        const recipientLabel = allPlayers
            ? `${grantedRecipients} eligible player${grantedRecipients === 1 ? '' : 's'}`
            : `player ${steamId}`;
        const message = `Queued ${quantity} × ${name} for ${recipientLabel} (${totalItems} total items). Rewards appear after each player's game sync.${failedRecipients.length ? ` ${failedRecipients.length} player(s) could not be queued.` : ''}`;
        res.json({ success: failedRecipients.length === 0, message, quantity, recipients: grantedRecipients, totalItems, failedRecipients });
    } catch (err) {
        console.error("Give Item Error:", err);
        res.status(500).json({ error: 'Reward could not be queued for the player.' });
    }
});

app.get('/api/admin/players/:steamId/inventory', isAdmin, async (req, res) => {
    const steamId = String(req.params.steamId || '');
    if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'Invalid SteamID64.' });
    try {
        await ensureAdminSchema();
        await ensureMarketplaceSchema();
        const inventoryPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
        const raw = fs.existsSync(inventoryPath) ? parseGameInventory(fs.readFileSync(inventoryPath, 'utf8')) : [];
        const removed = await pool.query('SELECT item_id FROM csuo_admin_removed_items WHERE steam_id = $1', [steamId]);
        const removedSet = new Set(removed.rows.map(row => String(row.item_id)));
        const entries = [];
        for (const item of Array.isArray(raw) ? raw : []) {
            const itemId = String(item.item_id || '');
            if (!itemId || removedSet.has(itemId)) continue;
            let name = `Item #${item.def_index}`;
            let imageUrl = ITEM_ICON_CATALOG.items?.[String(item.def_index)]?.image_url || null;
            let rarity = 'Consumer';
            if (Number(item.paint_kit) > 0) {
                const skin = await pool.query(`SELECT name, image_url, rarity, category, weapon FROM skins WHERE weapon_id = $1 AND paint_kit = $2 AND ${legacyPaintSql()} LIMIT 1`, [item.def_index, item.paint_kit]);
                if (skin.rows.length) {
                    name = skin.rows[0].name;
                    imageUrl = skin.rows[0].image_url;
                    rarity = isKnifeItem({ def_index: item.def_index, ...skin.rows[0] }) ? 'Covert' : (skin.rows[0].rarity || rarity);
                }
            } else if (Number(item.music_index) > 0) {
                const kit = await pool.query('SELECT name, image_url FROM store_music_kits WHERE music_id = $1 LIMIT 1', [item.music_index]);
                if (kit.rows.length) { name = kit.rows[0].name; imageUrl = kit.rows[0].image_url; }
                else name = ITEM_ICON_CATALOG.music_kits?.[String(item.music_index)]?.name || name;
            } else {
                const storeItem = await pool.query('SELECT name, image_url FROM store_items WHERE def_index = $1 LIMIT 1', [item.def_index]);
                if (storeItem.rows.length) { name = storeItem.rows[0].name; imageUrl = ITEM_ICON_CATALOG.items?.[String(item.def_index)]?.image_url || storeItem.rows[0].image_url; }
            }
            entries.push({ item_id: itemId, name, image_url: imageUrl, rarity, def_index: item.def_index, paint_kit: item.paint_kit || 0, music_index: item.music_index || 0, float_value: item.float_value || 0 });
        }
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1', [steamId]);
        if (player.rows.length) {
        const [listed, sold, upgraded] = await Promise.all([
                pool.query("SELECT item_id FROM marketplace_listings WHERE seller_id = $1 AND status = 'active'", [player.rows[0].id]),
                pool.query('SELECT item_id FROM player_sold_items WHERE player_id = $1', [player.rows[0].id]).catch(() => ({ rows: [] })),
                pool.query('SELECT source_item_id AS item_id FROM upgrader_history WHERE player_id = $1', [player.rows[0].id]).catch(() => ({ rows: [] }))
            ]);
            const unavailable = new Set([...sold.rows, ...upgraded.rows].map(row => String(row.item_id)));
            const listedIds = new Set(listed.rows.map(row => String(row.item_id)));
            for (const entry of entries) {
                entry.can_remove = !unavailable.has(entry.item_id);
                entry.is_listed = listedIds.has(entry.item_id);
            }
        }
        res.set('Cache-Control', 'no-store').json({ steamId, items: entries });
    } catch (error) { res.status(500).json({ error: 'Could not load the player inventory.' }); }
});

app.delete('/api/admin/players/:steamId/inventory/:itemId', isAdmin, async (req, res) => {
    const steamId = String(req.params.steamId || '');
    const itemId = String(req.params.itemId || '');
    if (!/^\d{17}$/.test(steamId) || !/^\d{1,24}$/.test(itemId)) return res.status(400).json({ error: 'Invalid player or item ID.' });
    try {
        await ensureAdminSchema();
        await ensureMarketplaceSchema();
        const inventoryPath = path.join(CSGO_GC_INVENTORY_DIR, `${steamId}.json`);
        if (!fs.existsSync(inventoryPath)) return res.status(404).json({ error: 'Player inventory file not found.' });
        const items = parseGameInventory(fs.readFileSync(inventoryPath, 'utf8'));
        if (!Array.isArray(items) || !items.some(item => String(item.item_id) === itemId)) return res.status(404).json({ error: 'Item is not in the exported game inventory.' });
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1', [steamId]);
        if (player.rows.length) {
            const playerId = player.rows[0].id;
            const [sold, upgraded] = await Promise.all([
                pool.query('SELECT 1 FROM player_sold_items WHERE player_id = $1 AND item_id = $2', [playerId, itemId]),
                pool.query('SELECT 1 FROM upgrader_history WHERE player_id = $1 AND source_item_id = $2', [playerId, itemId]).catch(() => ({ rows: [] }))
            ]);
            if (sold.rows.length || upgraded.rows.length) return res.status(409).json({ error: 'This item has already been sold or consumed by the upgrader.' });
            // A moderator removal also closes the listing, so the marketplace
            // cannot keep advertising an item that is being removed in-game.
            await pool.query("UPDATE marketplace_listings SET status = 'cancelled' WHERE seller_id = $1 AND item_id = $2 AND status = 'active'", [playerId, itemId]);
        }
        queueMarketplaceRemoval(steamId, itemId);
        await pool.query(`INSERT INTO csuo_admin_removed_items (steam_id, item_id, removed_by) VALUES ($1, $2, $3)
            ON CONFLICT (steam_id, item_id) DO NOTHING`, [steamId, itemId, req.adminSteamId]);
        await recordAdminAction(req, 'item.remove', steamId, { itemId });
        res.json({ success: true, message: 'Item removal queued for the next game sync.' });
    } catch (error) { res.status(500).json({ error: 'Item removal could not be queued.' }); }
});

app.get('/api/admin/news', isAdmin, async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM news ORDER BY created_at DESC');
        res.json(result.rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

function validateAdminNews({ date, badge, title, content }) {
    const validDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`));
    if (!validDate) return 'Choose a valid publication date.';
    if (!['NEW', 'UPDATE', 'EVENT'].includes(String(badge || '').toUpperCase())) return 'Choose NEW, UPDATE or EVENT as the news badge.';
    if (!String(title || '').trim() || String(title).length > 160) return 'Title must contain 1–160 characters.';
    if (!String(content || '').trim() || String(content).length > 4000) return 'Content must contain 1–4,000 characters.';
    return null;
}

app.post('/api/admin/news', isAdmin, async (req, res) => {
    const { date, badge, title, content } = req.body;
    const validationError = validateAdminNews({ date, badge, title, content });
    if (validationError) return res.status(400).json({ error: validationError });
    try {
        const result = await pool.query('INSERT INTO news (date, badge, title, content) VALUES ($1, $2, $3, $4) RETURNING *', [date, String(badge).toUpperCase(), String(title).trim(), String(content).trim()]);
        await recordAdminAction(req, 'news.create', result.rows[0].id, { title });
        res.json(result.rows[0]);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/admin/news/:id', isAdmin, async (req, res) => {
    const { date, badge, title, content } = req.body;
    const validationError = validateAdminNews({ date, badge, title, content });
    if (validationError) return res.status(400).json({ error: validationError });
    if (!/^\d+$/.test(String(req.params.id))) return res.status(400).json({ error: 'Invalid news item ID.' });
    try {
        const result = await pool.query(`UPDATE news SET date = $1, badge = $2, title = $3, content = $4
            WHERE id = $5 RETURNING *`, [date, String(badge).toUpperCase(), String(title).trim(), String(content).trim(), req.params.id]);
        if (!result.rows.length) return res.status(404).json({ error: 'News item not found.' });
        await recordAdminAction(req, 'news.update', req.params.id, { title: result.rows[0].title });
        res.json(result.rows[0]);
    } catch (err) { res.status(500).json({ error: 'News update failed.' }); }
});

app.delete('/api/admin/news/:id', isAdmin, async (req, res) => {
    try {
        const item = await pool.query('SELECT title FROM news WHERE id = $1', [req.params.id]);
        await pool.query('DELETE FROM news WHERE id = $1', [req.params.id]);
        await recordAdminAction(req, 'news.delete', req.params.id, { title: item.rows[0]?.title || '' });
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/players', isAdmin, async (req, res) => {
    try {
        const search = String(req.query.q || '').trim();
        const params = [];
        let where = '';
        if (search) {
            params.push(`%${search}%`);
            where = `WHERE nickname ILIKE $1 OR steam_id::text ILIKE $1`;
        }
        params.push(100);
        const result = await pool.query(`SELECT steam_id::text AS steam_id, nickname, cp AS balance, elo, is_banned, last_seen_at
            FROM players ${where} ORDER BY last_seen_at DESC NULLS LAST LIMIT $${params.length}`, params);
        res.json(result.rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/players/recipient-count', isAdmin, async (_req, res) => {
    try {
        const result = await pool.query('SELECT COUNT(*)::int AS count FROM players WHERE is_banned = FALSE');
        res.set('Cache-Control', 'no-store').json({ count: result.rows[0].count });
    } catch (error) { res.status(500).json({ error: 'Could not count eligible registered players.' }); }
});

app.patch('/api/admin/players/:steamId/status', isAdmin, async (req, res) => {
    const steamId = String(req.params.steamId || '');
    const banned = req.body.banned;
    const reason = String(req.body.reason || '').trim().slice(0, 500);
    if (!/^\d{17}$/.test(steamId) || typeof banned !== 'boolean') return res.status(400).json({ error: 'Invalid player or status.' });
    if (banned && reason.length < 3) return res.status(400).json({ error: 'Add a short reason before banning a player.' });
    try {
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1', [steamId]);
        if (!player.rows.length) return res.status(404).json({ error: 'Player not found.' });
        await pool.query('UPDATE players SET is_banned = $1 WHERE id = $2', [banned, player.rows[0].id]);
        if (banned) {
            await pool.query(`CREATE TABLE IF NOT EXISTS bans (
                id SERIAL PRIMARY KEY, player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                reason TEXT NOT NULL, banned_by INTEGER REFERENCES players(id), banned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ
            )`);
            const adminPlayer = await pool.query('SELECT id FROM players WHERE steam_id = $1', [req.adminSteamId]);
            await pool.query('INSERT INTO bans (player_id, reason, banned_by) VALUES ($1, $2, $3)', [player.rows[0].id, reason, adminPlayer.rows[0]?.id || null]);
            await pool.query('DELETE FROM queue WHERE player_id = $1', [player.rows[0].id]).catch(() => {});
        }
        await recordAdminAction(req, banned ? 'player.ban' : 'player.unban', steamId, { reason });
        res.json({ success: true, steamId, is_banned: banned });
    } catch (error) { res.status(500).json({ error: 'Player status could not be updated.' }); }
});

app.patch('/api/admin/players/:steamId/balance', isAdmin, async (req, res) => {
    const steamId = String(req.params.steamId || '');
    const amount = Number(req.body.amount);
    const reason = String(req.body.reason || '').trim().slice(0, 240);
    if (!/^\d{17}$/.test(steamId) || !Number.isFinite(amount) || Math.abs(amount) < 0.01 || Math.abs(amount) > 1000000 || Math.round(amount * 100) !== amount * 100 || reason.length < 3) {
        return res.status(400).json({ error: 'Provide a valid adjustment (up to $1,000,000) and reason.' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const player = await client.query('SELECT id, cp FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
        if (!player.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Player not found.' }); }
        const balance = Math.round((Number(player.rows[0].cp) + amount) * 100) / 100;
        if (balance < 0) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'The adjustment cannot make the balance negative.' }); }
        await client.query('UPDATE players SET cp = $1, total_cp_earned = total_cp_earned + $2 WHERE id = $3', [balance, Math.max(0, amount), player.rows[0].id]);
        await client.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)', [player.rows[0].id, amount, `Admin adjustment: ${reason}`]);
        await client.query('COMMIT');
        await recordAdminAction(req, 'player.balance', steamId, { amount, reason, balance });
        res.json({ success: true, steamId, balance });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(500).json({ error: 'Balance adjustment failed.' });
    } finally { client.release(); }
});

// Stare endpointy admina z Twojego pliku
app.post('/api/admin/give-operation-pass', isAdmin, async (req, res) => {
    const { steamId } = req.body;
    if (!steamId) return res.status(400).json({ error: 'steamId required' });
    try {
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1::bigint', [steamId]);
        if (player.rows.length === 0) return res.status(404).json({ error: 'Player not found' });
        const op = await pool.query('SELECT id FROM operations WHERE is_active = TRUE ORDER BY display_order, id LIMIT 1');
        if (!op.rows.length) return res.status(404).json({ error: 'No active operation is configured.' });
        const opId = op.rows[0].id;
        await pool.query(`INSERT INTO player_operations (player_id, operation_id, has_pass, coins) VALUES ($1, $2, TRUE, 0) ON CONFLICT (player_id, operation_id) DO UPDATE SET has_pass = TRUE`, [player.rows[0].id, opId]);
        await recordAdminAction(req, 'operation.pass', steamId, { operationId: opId });
        res.json({ status: 'pass_granted', operation_id: opId });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/give-coins', isAdmin, async (req, res) => {
    const steamId = String(req.body.steamId || '');
    const amount = Number(req.body.amount ?? 1000);
    if (!steamId) return res.status(400).json({ error: 'steamId required' });
    if (!/^\d{17}$/.test(steamId) || !Number.isInteger(amount) || amount < 1 || amount > 100000) return res.status(400).json({ error: 'Coins must be an integer between 1 and 100,000.' });
    try {
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1::bigint', [steamId]);
        if (player.rows.length === 0) return res.status(404).json({ error: 'Player not found' });
        const op = await pool.query('SELECT id FROM operations WHERE is_active = TRUE ORDER BY display_order, id LIMIT 1');
        if (!op.rows.length) return res.status(404).json({ error: 'No active operation is configured.' });
        const opId = op.rows[0].id;
        const result = await pool.query(`INSERT INTO player_operations (player_id, operation_id, has_pass, coins) VALUES ($1, $2, TRUE, $3) ON CONFLICT (player_id, operation_id) DO UPDATE SET coins = player_operations.coins + $3, has_pass = TRUE RETURNING coins`, [player.rows[0].id, opId, amount]);
        await recordAdminAction(req, 'operation.coins', steamId, { operationId: opId, amount });
        res.json({ status: 'coins_granted', amount, new_balance: result.rows[0].coins });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/give-cp', isAdmin, async (req, res) => {
    const steamId = String(req.body.steamId || '');
    const amount = Number(req.body.amount);
    if (!/^\d{17}$/.test(steamId) || !Number.isFinite(amount) || amount <= 0 || amount > 1000000 || Math.round(amount * 100) !== amount * 100) return res.status(400).json({ error: 'Provide a positive amount up to $1,000,000.' });
    try {
        const player = await pool.query('SELECT id FROM players WHERE steam_id = $1', [steamId]);
        if (player.rows.length === 0) return res.status(404).json({ error: 'Player not found' });
        await pool.query('UPDATE players SET cp = cp + $1, total_cp_earned = total_cp_earned + $1 WHERE id = $2', [amount, player.rows[0].id]);
        await pool.query('INSERT INTO cp_transactions (player_id, amount, reason) VALUES ($1, $2, $3)', [player.rows[0].id, amount, 'Admin grant']);
        await recordAdminAction(req, 'player.balance.grant', steamId, { amount });
        const updated = await pool.query('SELECT cp FROM players WHERE id = $1', [player.rows[0].id]);
        res.json({ status: 'ok', cp: updated.rows[0].cp });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Konfiguracja multer (do odbierania plików)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024, files: 1 } });

app.post('/api/admin/upload-music-kit', isAdmin, upload.single('zipfile'), async (req, res) => {
    const name = String(req.body.name || '').trim();
    const artist = String(req.body.artist || '').trim();
    if (!req.file) return res.status(400).json({ error: 'Brak pliku ZIP' });
    if (!name || name.length > 128 || !artist || artist.length > 128) return res.status(400).json({ error: 'Enter a kit name and artist (up to 128 characters each).' });
    if (!req.file.originalname.toLowerCase().endsWith('.zip')) return res.status(400).json({ error: 'Upload a ZIP archive.' });

    try {
        await ensureCsgoStoreCatalog();
        
        const maxIdRes = await pool.query('SELECT MAX(music_id) FROM custom_music_kits');
        const musicId = (maxIdRes.rows[0].max || 2000) + 1;

        const gameDir = CSGO_CONTENT_DIR;
        const soundDir = path.join(gameDir, 'sound', 'custom_music', musicId.toString());
        const materialDir = path.join(gameDir, 'materials', 'panorama', 'images', 'econ', 'music_kits');
        
        fs.mkdirSync(soundDir, { recursive: true });
        fs.mkdirSync(materialDir, { recursive: true });

        const zip = new AdmZip(req.file.buffer);
        const zipEntries = zip.getEntries();
        
        let coverData = null;
        const soundMap = {
            'menu': 'menu',
            'start_round': 'startround_01',
            'start_action': 'startaction_01',
            'won_round': 'wonround',
            'lost_round': 'lostround',
            'mvp': 'roundmvpanthem_01',
            'deathcam': 'deathcam'
        };
        const convertedSounds = new Set();

        for (const entry of zipEntries) {
            if (entry.isDirectory) continue;
            const safeName = path.posix.basename(String(entry.entryName).replace(/\\/g, '/'));
            if (/^cover\.png$/i.test(safeName)) {
                coverData = entry.getData();
            } else if (/\.(mp3|wav)$/i.test(safeName)) {
                const baseName = path.parse(safeName).name.toLowerCase();
                const targetName = soundMap[baseName];
                if (!targetName) continue;
                const outPath = path.join(soundDir, `${targetName}.wav`);
                const tempPath = path.join(soundDir, `${targetName}.source${path.extname(safeName).toLowerCase()}`);
                fs.writeFileSync(tempPath, entry.getData());
                try {
                    await execFileAsync('ffmpeg', ['-y', '-i', tempPath, '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', outPath], { windowsHide: true });
                    convertedSounds.add(targetName);
                } finally {
                    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
                }
            }
        }
        if (!convertedSounds.size) return res.status(400).json({ error: 'The ZIP must contain supported named audio tracks such as menu.mp3, mvp.mp3 or start_round.wav.' });

        // Zapis okładki
        const vmtContent = `"UnlitGeneric"\n{\n\t"$basetexture" "panorama/images/econ/music_kits/kit_${musicId}"\n\t"$translucent" 1\n}`;
        fs.writeFileSync(path.join(materialDir, `kit_${musicId}.vmt`), vmtContent);
        
        if (coverData) {
            fs.writeFileSync(path.join(materialDir, `kit_${musicId}.png`), coverData);
            const websiteMusicDir = 'D:\\csuo-web\\public\\img\\music-kits';
            fs.mkdirSync(websiteMusicDir, { recursive: true });
            fs.writeFileSync(path.join(websiteMusicDir, `${musicId}.png`), coverData);
        }

        // Dopisanie do plików dźwiękowych gry
        const soundsFile = path.join(gameDir, 'scripts', 'game_sounds_music2.txt');
        let currentSounds = fs.existsSync(soundsFile) ? fs.readFileSync(soundsFile, 'utf8') : '';
        
        let newBlock = `\n\t"MusicKit_${musicId}"\n\t{\n`;
        for (const [key, file] of Object.entries(soundMap)) {
            if (convertedSounds.has(file)) newBlock += `\t\t"${key}" "sound/custom_music/${musicId}/${file}.wav"\n`;
        }
        newBlock += `\t}\n`;
        if (!currentSounds.includes(`"MusicKit_${musicId}"`)) fs.writeFileSync(soundsFile, currentSounds + newBlock);

        // Zapis do bazy
        await pool.query(
            `INSERT INTO custom_music_kits (music_id, name, artist, image_url, description)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (music_id) DO UPDATE SET name = EXCLUDED.name, artist = EXCLUDED.artist,
                 image_url = EXCLUDED.image_url, description = EXCLUDED.description`,
            [musicId, name, artist, `/img/music-kits/${musicId}.png`, `${name} by ${artist}.`]
        );

        await pool.query(`INSERT INTO store_music_kits (music_id, name, description, price_cp, image_url, is_active, display_order)
            VALUES ($1, $2, $3, 5.00, $4, TRUE, 2000 + $1)
            ON CONFLICT (music_id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description,
                image_url = EXCLUDED.image_url, is_active = TRUE`,
        [musicId, name, `${name} by ${artist}.`, `/img/music-kits/${musicId}.png`]);

        // Wysłanie do gry (reward file)
        appendMarketplaceReward(req.adminSteamId, {
            id: crypto.randomUUID(), type: 'market_item', def_index: MUSIC_KIT_ITEM_DEF_INDEX, paint_kit: 0,
            rarity: 5, quality: 4, float_value: 0, pattern_seed: 0, stat_trak: 0, music_index: musicId,
            kill_eater: 0, kill_eater_type: 0, name, image_url: `/img/music-kits/${musicId}.png`, display_rarity: 'Classified'
        });
        await recordAdminAction(req, 'music_kit.create', musicId, { name, artist });
        res.json({ success: true, message: `Music kit “${name}” is installed, listed in the store, and queued for your game inventory.`, musicId });
    } catch (err) {
        console.error('[MUSIC KIT ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// ==================== LISTEN ====================
require('./routes/home')(app, { pool, rcon });

app.listen(PORT, process.env.CSUO_BIND_HOST || '127.0.0.1', () => {
    console.log(`[CSUO] Backend API on http://localhost:${PORT}`);
    ensureCsgoStoreCatalog()
        .then(async () => {
            await Promise.all([
                marketPrices.syncCasePrices(),
                marketPrices.syncSkinMarketPrices(),
            ]);
        })
        .catch(error => console.warn('[STORE] Could not prepare the CS:GO Legacy catalog:', error.message));
    const marketTimer = setInterval(() => marketPrices.syncCasePrices().catch(error => console.warn('[MARKET] Case price sync failed:', error.message)), 60 * 60 * 1000);
    marketTimer.unref();
    const skinMarketTimer = setInterval(() => marketPrices.syncSkinMarketPrices(), 6 * 60 * 60 * 1000);
    skinMarketTimer.unref();
    progression.start();
    matchmaker.start();
    matchmaker.startSandboxWatcher();
    syncDiscordWhitelistFile();
    const whitelistTimer = setInterval(syncDiscordWhitelistFile, 60 * 1000);
    whitelistTimer.unref();
});
