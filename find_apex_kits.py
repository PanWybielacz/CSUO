import re

p = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p, 'r', encoding='utf-8', errors='ignore') as f:
    content = f.read()

# Znajdź sekcję paint_kits
pk_start = content.find('"paint_kits"')
if pk_start == -1:
    print("ERROR: paint_kits section not found")
    exit(1)

pk_end = content.find('"paint_kits_rarity"', pk_start)
if pk_end == -1:
    pk_end = len(content)

section = content[pk_start:pk_end]

# Znajdź bloki: "NUMER" { "name" "cu_apex_xxx" ... }
pattern = re.compile(r'"(\d+)"\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*?)\}', re.DOTALL)

apex_kits = []
for m in pattern.finditer(section):
    num = m.group(1)
    body = m.group(2)
    if 'apexgc' in body.lower() or 'cu_apex' in body.lower() or '"apex' in body.lower():
        # Extract name
        name_match = re.search(r'"name"\s+"([^"]+)"', body)
        name = name_match.group(1) if name_match else '?'
        apex_kits.append((num, name))

print(f"Znaleziono {len(apex_kits)} paint_kits ApexGC:")
for num, name in apex_kits:
    print(f"  {num} = {name}")

# Zapisz do pliku
with open(r'D:\supremacy\apex_kits.txt', 'w') as f:
    for num, name in apex_kits:
        f.write(f"{num}\n")

print("\nZapisano numery do D:\\supremacy\\apex_kits.txt")