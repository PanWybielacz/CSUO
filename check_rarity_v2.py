import re

p = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p, 'r', encoding='utf-8', errors='ignore') as f:
    content = f.read()

# Znajdź sekcję paint_kits_rarity
pr_start = content.find('"paint_kits_rarity"')
if pr_start == -1:
    print("ERROR: not found")
    exit(1)

# Znajdź koniec sekcji (następny "    }" po 30k znaków)
pr_end = content.find('\n        }', pr_start + 100)
if pr_end == -1:
    pr_end = pr_start + 100000
rarity_sec = content[pr_start:pr_end]

print(f"Sekcja rarity: {len(rarity_sec)} znaków")
print("Pierwsze 20 linii:")
for line in rarity_sec.splitlines()[:20]:
    print(f"  {line}")
print("...")

# Szukaj konkretnych paint_kitów
for kit_num in [434, 282, 151, 253]:
    print(f"\n=== paint_kit {kit_num} w rarity ===")
    # Wzorzec: "kit_name"  "rarity"
    # Ale paint_kits_rarity używa nazw nie numerów
    # Więc musimy sprawdzić odwrotnie — nazwę paint_kita
    pass

# Wyciągnij wszystkie pary (name rarity)
pairs = re.findall(r'"([^"]+)"\s+"(default|common|uncommon|rare|mythical|legendary|ancient|unusual)"', rarity_sec)
print(f"\nZnaleziono {len(pairs)} par name->rarity")

# Zapisz do pliku
with open(r'D:\supremacy\legacy_rarity_map.txt', 'w', encoding='utf-8') as f:
    for name, rarity in pairs:
        f.write(f"{name}\t{rarity}\n")
print("Zapisano do legacy_rarity_map.txt")