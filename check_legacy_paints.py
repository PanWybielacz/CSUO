import re
import subprocess

# 1. Wyciągnij paint_kity z items_game.txt Legacy
items_game = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(items_game, 'r', encoding='utf-8', errors='ignore') as f:
    content = f.read()

# Znajdź sekcję paint_kits
pk_start = content.find('"paint_kits"')
pk_end = content.find('"paint_kits_rarity"', pk_start)
section = content[pk_start:pk_end]

# Wyciągnij numery paint_kits
all_kits = set()
for m in re.finditer(r'\n\s+"(\d+)"\s*\n\s*\{', section):
    all_kits.add(int(m.group(1)))

# Wyciągnij ApexGC (do wykluczenia)
apex_kits = {1257, 1258, 1259, 1260, 1261, 1262, 1263, 1264, 1265, 1266, 1267, 1268, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 87, 88, 89, 90, 91}
legacy_kits = all_kits - apex_kits

print(f"Wszystkich paint_kits w Legacy: {len(all_kits)}")
print(f"ApexGC: {len(apex_kits)}")
print(f"Prawdziwych Legacy: {len(legacy_kits)}")
print(f"Max Legacy paint_kit: {max(legacy_kits)}, Min: {min(legacy_kits)}")

with open(r'D:\supremacy\legacy_paints.txt', 'w') as f:
    for n in sorted(legacy_kits):
        f.write(f"{n}\n")
print("Zapisano do legacy_paints.txt")