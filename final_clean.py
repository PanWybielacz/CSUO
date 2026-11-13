import subprocess
import os

with open(r'D:\supremacy\legacy_paints.txt', 'r') as f:
    legacy_kits = [int(l.strip()) for l in f if l.strip()]

env = os.environ.copy()
env['PGPASSWORD'] = 'KAMilek2012'
env['PGCLIENTENCODING'] = 'UTF8'

# Krok 1: Usuń złe z operation_box_loot
print("=== Usuwam zle skiny z operation_box_loot ===")
nums = ','.join(str(n) for n in legacy_kits)
sql1 = f"DELETE FROM operation_box_loot WHERE skin_id IN (SELECT id FROM skins WHERE paint_kit NOT IN ({nums}));"

result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-c', sql1],
    capture_output=True, text=True, env=env
)
print(result.stdout.strip())

# Krok 2: Sprawdź nowy rozkład
sql2 = """SELECT ob.id, ob.name, s.rarity, COUNT(*) 
FROM operation_box_loot obl 
JOIN operation_boxes ob ON ob.id = obl.box_id 
JOIN skins s ON s.id = obl.skin_id 
GROUP BY ob.id, ob.name, s.rarity 
ORDER BY ob.id, s.rarity;"""

result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-c', sql2],
    capture_output=True, text=True, env=env
)
print("\nRozklad po filtrach:")
print(result.stdout)

# Krok 3: Sprawdź luki (skrzynka × rarity bez skinów)
sql3 = """SELECT ob.id, s.rarity
FROM operation_boxes ob
CROSS JOIN (SELECT DISTINCT rarity FROM skins WHERE rarity IN ('Mil-Spec','Restricted','Classified','Covert')) s
WHERE NOT EXISTS (
    SELECT 1 FROM operation_box_loot obl 
    JOIN skins sk ON sk.id = obl.skin_id 
    WHERE obl.box_id = ob.id AND sk.rarity = s.rarity
);"""

result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-c', sql3],
    capture_output=True, text=True, env=env
)
print("\nLuki (skrzynka × rarity bez skinow):")
print(result.stdout if result.stdout.strip() else "  Brak luk — wszystkie kombinacje maja skiny!")