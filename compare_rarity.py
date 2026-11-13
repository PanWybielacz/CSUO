import re
import subprocess
import os

# 1. Wczytaj paint_kits_rarity z Legacy
p = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p, 'r', encoding='utf-8', errors='ignore') as f:
    content = f.read()

# Znajdź sekcję paint_kits_rarity
pk_rarity_start = content.find('"paint_kits_rarity"')
if pk_rarity_start == -1:
    print("ERROR: paint_kits_rarity not found")
    exit(1)
pk_rarity_end = content.find('"paint_kits"', pk_rarity_start + 20)
if pk_rarity_end == -1:
    pk_rarity_end = content.find('}', pk_rarity_start + 1000)

rarity_section = content[pk_rarity_start:pk_rarity_end]

# Mapowanie: nazwa rarity w Legacy -> nasza nazwa
rarity_map = {
    'default': 'Consumer',
    'common': 'Industrial',
    'uncommon': 'Mil-Spec',
    'rare': 'Restricted',
    'mythical': 'Classified',
    'legendary': 'Covert',
    'ancient': 'Covert',
    'immortal': 'Covert',
    'unusual': 'Covert',
}

# Wyciągnij pary "kit_name" "rarity"
kit_rarity = {}
for m in re.finditer(r'"([^"]+)"\s+"([^"]+)"', rarity_section):
    name, rarity = m.group(1), m.group(2)
    if rarity in rarity_map:
        kit_rarity[name] = rarity_map[rarity]

print(f"Znaleziono {len(kit_rarity)} paint_kits z rarity w Legacy")
print("Przykład:", list(kit_rarity.items())[:5])

# 2. Wyciągnij z bazy: paint_kit -> name (kit name) i rarity
env = os.environ.copy()
env['PGPASSWORD'] = 'KAMilek2012'
env['PGCLIENTENCODING'] = 'UTF8'

# Nie mamy name paint_kita w bazie — spróbujmy wyciągnąć przez id
# Właściwie sprawdźmy tylko ile w bazie ma rarity != rarity z Legacy
# Ale nie mamy nazwy paint_kita w bazie...

print("\n=== Porównanie wymaga nazwy paint_kita w bazie ===")
print("Sprawdźmy strukture tabeli skins:")
result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-c',
     '\\d skins'],
    capture_output=True, text=True, env=env
)
print(result.stdout)