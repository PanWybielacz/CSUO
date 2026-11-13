const { randomInt } = require('node:crypto');
const caseLoot = require('./data/blackout-case-loot.json');

const oldCaseDefinitions = {
    '4027:operation riptide': 4790,
    '4024:fracture': 4698,
    '4029:recoil': 4846,
    '4025:broken fang': 4717,
    '4028:dreams & nightmares': 4818,
    '4011:breakout': 4018,
    '4013:chroma': 4061,
};

const tiers = {
    Consumer: { rarity: 1, weight: 10000000 },
    Industrial: { rarity: 2, weight: 2000000 },
    'Mil-Spec': { rarity: 3, weight: 400000 },
    Restricted: { rarity: 4, weight: 80000 },
    Classified: { rarity: 5, weight: 16000 },
    Covert: { rarity: 6, weight: 3200 },
    Extraordinary: { rarity: 6, weight: 1280 },
    Contraband: { rarity: 7, weight: 1280 },
};

function getCaseLoot(box, legacyCaseIds) {
    const name = box.name.toLowerCase().replace(/^operation (?=broken fang|breakout)/, '').replace(/(?: weapon)? case$/, '');
    const defIndex = oldCaseDefinitions[box.def_index + ':' + name] ?? Number(box.def_index);
    if (!legacyCaseIds.includes(defIndex)) return null;
    const rewards = caseLoot[defIndex];
    return rewards?.length ? { defIndex, rewards } : null;
}

function rollCaseReward(rewards) {
    const groups = new Map();
    for (const reward of rewards) {
        const key = reward.special ? 'special' : reward.rarity;
        if (!groups.has(key)) {
            groups.set(key, { weight: reward.special ? 1280 : tiers[reward.rarity].weight, items: [] });
        }
        groups.get(key).items.push(reward);
    }
    const total = [...groups.values()].reduce((sum, group) => sum + group.weight, 0);
    let roll = randomInt(total);
    for (const group of groups.values()) {
        roll -= group.weight;
        if (roll < 0) {
            const item = group.items[randomInt(group.items.length)];
            const wear = item.min_float + (item.max_float - item.min_float) * Math.random();
            const statTrak = item.weapon_id < 5000 && !item.special && randomInt(10) === 0;
            return {
                item, wear: Number(wear.toFixed(6)), statTrak, seed: randomInt(1000),
                rarity: tiers[item.rarity].rarity, quality: item.special ? 3 : (statTrak ? 9 : 4),
            };
        }
    }
}

module.exports = { getCaseLoot, rollCaseReward };
