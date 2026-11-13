-- 1. Usuń wszystkie skiny z paint_kit które ApexGC nadpisał
DELETE FROM skins WHERE paint_kit IN (71,72,73,74,75,76,77,78,79,80,87,88,89,90,91,1257,1258,1259,1260,1261,1262,1263,1264,1265,1266,1267,1268);

-- 2. Wyczyść loot tables
DELETE FROM operation_box_loot;

-- 3. Rozdziel Mil-Spec (równo na 5 skrzynek)
WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn FROM skins WHERE rarity = 'Mil-Spec')
INSERT INTO operation_box_loot (box_id, skin_id)
SELECT (rn % 5) + 1, id FROM ranked;

-- 4. Rozdziel Restricted
WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn FROM skins WHERE rarity = 'Restricted')
INSERT INTO operation_box_loot (box_id, skin_id)
SELECT (rn % 5) + 1, id FROM ranked;

-- 5. Rozdziel Classified
WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn FROM skins WHERE rarity = 'Classified')
INSERT INTO operation_box_loot (box_id, skin_id)
SELECT (rn % 5) + 1, id FROM ranked;

-- 6. Rozdziel Covert
WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY RANDOM()) AS rn FROM skins WHERE rarity = 'Covert')
INSERT INTO operation_box_loot (box_id, skin_id)
SELECT (rn % 5) + 1, id FROM ranked;

-- 7. Weryfikacja
SELECT ob.id, ob.name, s.rarity, COUNT(*) AS cnt
FROM operation_box_loot obl
JOIN operation_boxes ob ON ob.id = obl.box_id
JOIN skins s ON s.id = obl.skin_id
GROUP BY ob.id, ob.name, s.rarity
ORDER BY ob.id, s.rarity;