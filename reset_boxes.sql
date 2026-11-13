-- 1. Wszystkie skrzynki po 5 coins
UPDATE operation_boxes SET price_coins = 5, description = 'Zawiera losowy skin (Mil-Spec do Covert).' WHERE id BETWEEN 1 AND 5;

-- 2. Wyczyść stare loot tables
DELETE FROM operation_box_loot;

-- 3. Rozdziel Mil-Spec na 5 skrzynek (losowo)
WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn
    FROM skins WHERE rarity = 'Mil-Spec'
)
INSERT INTO operation_box_loot (box_id, skin_id)
SELECT (rn % 5) + 1, id FROM ranked;

-- 4. Rozdziel Restricted
WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn
    FROM skins WHERE rarity = 'Restricted'
)
INSERT INTO operation_box_loot (box_id, skin_id)
SELECT (rn % 5) + 1, id FROM ranked;

-- 5. Rozdziel Classified
WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn
    FROM skins WHERE rarity = 'Classified'
)
INSERT INTO operation_box_loot (box_id, skin_id)
SELECT (rn % 5) + 1, id FROM ranked;

-- 6. Rozdziel Covert
WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn
    FROM skins WHERE rarity = 'Covert'
)
INSERT INTO operation_box_loot (box_id, skin_id)
SELECT (rn % 5) + 1, id FROM ranked;

-- 7. Sprawdź rezultat
SELECT ob.id, ob.name, ob.price_coins, s.rarity, COUNT(*) AS cnt
FROM operation_box_loot obl
JOIN operation_boxes ob ON ob.id = obl.box_id
JOIN skins s ON s.id = obl.skin_id
GROUP BY ob.id, ob.name, ob.price_coins, s.rarity
ORDER BY ob.id, s.rarity;