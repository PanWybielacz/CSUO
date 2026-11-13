import re
import subprocess
import os

# === KROK 1: Wczytaj Legacy items_game.txt ===
p_items = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p_items, 'r', encoding='utf-8', errors='ignore') as f:
    content = f.read()

# Sekcja paint_kits (do mapowania numer → nazwa)
pk_start = content.find('"paint_kits"')
pk_end = content.find('"paint_kits_rarity"', pk_start)
pk_section = content[pk_start:pk_end]

# Wyciągnij mapowanie: numer → name
num_to_name = {}
pattern = re.compile(r'\n\s+"(\d+)"\s*\n\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*?)\}', re.DOTALL)
for m in pattern.finditer(pk_section):
    num = int(m.group(1))
    body = m.group(2)
    name_m = re.search(r'"name"\s+"([^"]+)"', body)
    if name_m:
        num_to_name[num] = name_m.group(1)

print(f"Liczba paint_kits w Legacy: {len(num_to_name)}")

# Sekcja paint_kits_rarity (nazwa → rarity)
pr_start = content.find('"paint_kits_rarity"')
pr_end = content.find('\n        }', pr_start + 100)
rarity_section = content[pr_start:pr_end]

# Mapowanie rarity nazw
rarity_map = {
    'default': 'Consumer',
    'common': 'Industrial',
    'uncommon': 'Mil-Spec',
    'rare': 'Restricted',
    'mythical': 'Classified',
    'legendary': 'Covert',
    'ancient': 'Covert',
    'immortal': 'Covert',
}

name_to_rarity = {}
for m in re.finditer(r'"([^"]+)"\s+"(default|common|uncommon|rare|mythical|legendary|ancient|immortal)"', rarity_section):
    name, rar = m.group(1), m.group(2)
    name_to_rarity[name] = rarity_map.get(rar, rar)

print(f"Liczba rarity w Legacy: {len(name_to_rarity)}")

# Zbuduj: numer → rarity (Legacy)
num_to_rarity_legacy = {}
for num, name in num_to_name.items():
    if name in name_to_rarity:
        num_to_rarity_legacy[num] = name_to_rarity[name]

print(f"Pary numer → rarity Legacy: {len(num_to_rarity_legacy)}")

# === KROK 2: Wyciągnij z bazy paint_kit → rarity (baza) ===
env = os.environ.copy()
env['PGPASSWORD'] = 'KAMilek2012'
env['PGCLIENTENCODING'] = 'UTF8'

result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-t', '-A', '-F', '\t', '-c',
     'SELECT DISTINCT paint_kit, rarity FROM skins WHERE paint_kit > 0;'],
    capture_output=True, text=True, env=env
)

db_rarity = {}
for line in result.stdout.splitlines():
    parts = line.split('\t')
    if len(parts) == 2:
        try:
            db_rarity[int(parts[0])] = parts[1]
        except:
            pass

print(f"\nPary paint_kit → rarity w bazie: {len(db_rarity)}")

# === KROK 3: Porównaj ===
mismatch = []
for pk, rar_db in db_rarity.items():
    rar_legacy = num_to_rarity_legacy.get(pk)
    if rar_legacy and rar_legacy != rar_db:
        mismatch.append((pk, rar_db, rar_legacy))

print(f"\nNiezgodnosci: {len(mismatch)}")
for pk, db, lg in mismatch[:20]:
    print(f"  paint_kit {pk}: baza={db}, legacy={lg}")

# === KROK 4: Zapisz SQL do aktualizacji ===
with open(r'D:\supremacy\fix_rarity.sql', 'w', encoding='utf-8') as f:
    f.write("-- Aktualizacja rarity w bazie do wartosci z Legacy\n")
    for pk, rar_legacy in num_to_rarity_legacy.items():
        if db_rarity.get(pk) and db_rarity[pk] != rar_legacy:
            f.write(f"UPDATE skins SET rarity = '{rar_legacy}' WHERE paint_kit = {pk};\n")

print("\nSQL zapisane do fix_rarity.sql")