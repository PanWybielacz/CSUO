import subprocess
import os

with open(r'D:\supremacy\bad_paints.txt', 'r') as f:
    bad = [int(l.strip()) for l in f if l.strip()]

if not bad:
    print("Brak złych paint_kits — nic do usunięcia")
    exit(0)

print(f"Usuwam {len(bad)} złych paint_kits z loot tables...")

env = os.environ.copy()
env['PGPASSWORD'] = 'KAMilek2012'
env['PGCLIENTENCODING'] = 'UTF8'

# Podziel na chunki po 500 (limit SQL)
chunk_size = 500
total_deleted = 0

for i in range(0, len(bad), chunk_size):
    chunk = bad[i:i+chunk_size]
    nums = ','.join(str(n) for n in chunk)
    sql = f"DELETE FROM operation_box_loot WHERE skin_id IN (SELECT id FROM skins WHERE paint_kit IN ({nums}));"
    
    result = subprocess.run(
        ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-c', sql],
        capture_output=True, text=True, env=env
    )
    print(f"Chunk {i//chunk_size+1}: {result.stdout.strip()}")

# Sprawdź rozkład po
result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-c',
     'SELECT ob.id, ob.name, s.rarity, COUNT(*) FROM operation_box_loot obl JOIN operation_boxes ob ON ob.id = obl.box_id JOIN skins s ON s.id = obl.skin_id GROUP BY ob.id, ob.name, s.rarity ORDER BY ob.id, s.rarity;'],
    capture_output=True, text=True, env=env
)
print("\n=== Rozklad po czyszczeniu ===")
print(result.stdout)