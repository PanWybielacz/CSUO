import re

p = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p, 'r', encoding='utf-8', errors='ignore') as f:
    content = f.read()

# Znajdź sekcję paint_kits (a nie stickers!)
pk_start = content.find('"paint_kits"')
pk_end = content.find('"paint_kits_rarity"', pk_start)
section = content[pk_start:pk_end]

# Sprawdź konkretny numer
kit_num = 434

# Wzorzec: "\n        "434"\n        {"
pattern = re.compile(r'\n\s+"' + str(kit_num) + r'"\s*\n\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*?)\}', re.DOTALL)
m = pattern.search(section)

if m:
    body = m.group(1)
    # wyciągnij name i pattern
    name_m = re.search(r'"name"\s+"([^"]+)"', body)
    pattern_m = re.search(r'"pattern"\s+"([^"]+)"', body)
    print(f"paint_kit {kit_num}:")
    print(f"  name: {name_m.group(1) if name_m else '?'}")
    print(f"  pattern: {pattern_m.group(1) if pattern_m else '?'}")
else:
    print(f"paint_kit {kit_num} NIE ZNALEZIONY w sekcji paint_kits!")
    # może jest w paint_kits_rarity?
    pr_start = content.find('"paint_kits_rarity"')
    pr_end = content.find('}', pr_start + 100)
    rarity_sec = content[pr_start:pr_start+50000]  # 50k znaków
    # szukaj "434"
    found = False
    for line in rarity_sec.splitlines():
        if '"434"' in line or ' 434 ' in line:
            print(f"Znaleziono w paint_kits_rarity: {line.strip()}")
            found = True
    if not found:
        print("Nie ma tez w paint_kits_rarity")