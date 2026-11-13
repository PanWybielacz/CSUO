const crypto = require('crypto');

// Continuous price weighting: a cheaper skin always has a larger individual
// weight. The small offset prevents cent-priced skins from taking the entire pool.
function priceWeights(rows) {
    const priced = rows.filter(row => Number.isFinite(Number(row.selection_price)) && Number(row.selection_price) > 0);
    return priced.map(row => ({ row, weight: 1 / Math.pow(Number(row.selection_price) + 0.10, 1.25) }));
}

function choosePriceWeighted(rows) {
    const entries = priceWeights(rows);
    if (!entries.length) throw new Error('No verified prices available for this case. Please try again later.');
    const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
    let roll = crypto.randomInt(1000000000) / 1000000000 * total;
    return (entries.find(entry => (roll -= entry.weight) < 0) || entries.at(-1)).row;
}

module.exports = { priceWeights, choosePriceWeighted };
