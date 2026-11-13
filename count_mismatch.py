import re
import subprocess
import os

# 1. Wyciągnij wszystkie paint_kits z Legacy
p = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p, 'r', encoding='utf-8', errors='ignore') as f:
    c = f.read()

pk_start = c.find('"paint_kits"')
pk_end = c.find('"paint_kits_rarity"', pk_start)
sec = c[pk_start:pk_end]

legacy_kits = set()
for m in re.finditer(r'\n\s+"(\d+)"\s*\n\s*\{', sec):
    legacy_kits.add(int(m.group(1)))

print(f"Legacy paint_kits: {len(legacy_kits)}")

# 2. Wyciągnij z bazy
env = os.environ.copy()
env['PGPASSWORD'] = 'KAMilek2012'
env['PGCLIENTENCODING'] = 'UTF8'

result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-t', '-A', '-c',
     'SELECT DISTINCT paint_kit FROM skins WHERE paint_kit > 0;'],
    capture_output=True, text=True, env=env
)

db_kits = set()
for line in result.stdout.splitlines():
    try:
        db_kits.add(int(line.strip()))
    except:
        pass

print(f"DB paint_kits: {len(db_kits)}")
print(f"Wspólne (OK): {len(db_kits & legacy_kits)}")
print(f"DB tylko (bez Legacy): {len(db_kits - legacy_kits)}")

# Zapisz złe
with open(r'D:\supremacy\bad_kits.txt', 'w') as f:
    for n in sorted(db_kits - legacy_kits):
        f.write(f"{n}\n")

print("Zle zapisane do bad_kits.txt")