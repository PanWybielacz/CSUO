import re

p = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p, 'r', encoding='utf-8', errors='ignore') as f:
    lines = f.readlines()

print(f"Total lines: {len(lines)}")

apex_kits = []
for i, line in enumerate(lines):
    # linia typu: "        "1257""
    m = re.match(r'\s*"(\d+)"\s*$', line)
    if m:
        num = int(m.group(1))
        # sprawdź następne 15 linii
        block = ''.join(lines[i:i+15]).lower()
        if 'apexgc' in block or 'cu_apex' in block:
            # znajdź name
            name_m = re.search(r'"name"\s+"([^"]+)"', block)
            name = name_m.group(1) if name_m else '?'
            apex_kits.append((num, name))

print(f"\nZnaleziono {len(apex_kits)} paint_kits ApexGC:")
for num, name in apex_kits:
    print(f"  {num} = {name}")

with open(r'D:\supremacy\apex_kits.txt', 'w') as f:
    for num, name in apex_kits:
        f.write(f"{num}\t{name}\n")

print(f"\nZapisano do D:\\supremacy\\apex_kits.txt")

# Generuj listę do SQL
nums = ','.join(str(n) for n, _ in apex_kits)
print(f"\nSQL do wklejenia:")
print(f"SELECT id, name, weapon, paint_kit FROM skins WHERE paint_kit IN ({nums}) ORDER BY paint_kit;")