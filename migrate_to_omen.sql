-- Krok 1: Zaktualizuj 5 istniejacych skrzynek
UPDATE operation_boxes SET name = 'Operation Riptide Case', def_index = 4027, price_coins = 2, display_order = 1 WHERE id = 1;
UPDATE operation_boxes SET name = 'Fracture Case',           def_index = 4024, price_coins = 2, display_order = 2 WHERE id = 2;
UPDATE operation_boxes SET name = 'Recoil Case',             def_index = 4029, price_coins = 2, display_order = 3 WHERE id = 3;
UPDATE operation_boxes SET name = 'Broken Fang Case',        def_index = 4025, price_coins = 4, display_order = 4 WHERE id = 4;
UPDATE operation_boxes SET name = 'Dreams & Nightmares',     def_index = 4028, price_coins = 4, display_order = 5 WHERE id = 5;

-- Krok 2: Dodaj 3 nowe
INSERT INTO operation_boxes (operation_id, def_index, name, description, price_coins, display_order, is_active) VALUES
  (1, 4009, 'Winter Offensive',       'Winter collection',   4, 6, TRUE),
  (1, 4011, 'Operation Breakout',     'Breakout collection', 1, 7, TRUE),
  (1, 4013, 'Chroma Case',            'Chroma collection',   1, 8, TRUE);

-- Krok 3: Wyczysc loot tables
DELETE FROM operation_box_loot;

-- Krok 4: Rozdziel loot na 6 pierwszych (2 ostatnie beda "Coming soon")
WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn FROM skins WHERE rarity = 'Mil-Spec')
INSERT INTO operation_box_loot (box_id, skin_id) SELECT ((rn - 1) % 6) + 1, id FROM ranked;

WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn FROM skins WHERE rarity = 'Restricted')
INSERT INTO operation_box_loot (box_id, skin_id) SELECT ((rn - 1) % 6) + 1, id FROM ranked;

WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn FROM skins WHERE rarity = 'Classified')
INSERT INTO operation_box_loot (box_id, skin_id) SELECT ((rn - 1) % 6) + 1, id FROM ranked;

WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn FROM skins WHERE rarity = 'Covert')
INSERT INTO operation_box_loot (box_id, skin_id) SELECT ((rn - 1) % 6) + 1, id FROM ranked;

-- Krok 5: Weryfikacja
SELECT ob.id, ob.name, ob.price_coins, ob.def_index, s.rarity, COUNT(*) AS cnt
FROM operation_box_loot obl
JOIN operation_boxes ob ON ob.id = obl.box_id
JOIN skins s ON s.id = obl.skin_id
GROUP BY ob.id, ob.name, ob.price_coins, ob.def_index, s.rarity
ORDER BY ob.id, s.rarity;