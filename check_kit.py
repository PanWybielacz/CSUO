import re
import sys

# Wczytaj items_game.txt
p = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p, 'r', encoding='utf-8', errors='ignore') as f:
    lines = f.readlines()

# Sprawdź konkretne paint_kity — wpisz z Kroku 1
kits_to_check = [282, 151, 253, 310]  # <- ZMIEŃ na paint_kity z Kroku 1!

for kit in kits_to_check:
    print(f"\n=== paint_kit {kit} ===")
    for i, line in enumerate(lines):
        m = re.match(r'\s*"' + str(kit) + r'"\s*$', line)
        if m:
            # pokaż 25 linii kontekstu
            for j in range(i, min(i+25, len(lines))):
                print(f"  {j}: {lines[j].rstrip()}")
            break