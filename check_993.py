import re

p = r'D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt'
with open(p, 'r', encoding='utf-8', errors='ignore') as f:
    c = f.read()

pk_start = c.find('"paint_kits"')
pk_end = c.find('"paint_kits_rarity"', pk_start)
sec = c[pk_start:pk_end]

for num in [993, 434, 1289, 1886]:
    pat = re.compile(r'\n\s+"' + str(num) + r'"\s*\n\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*?)\}', re.DOTALL)
    m = pat.search(sec)
    if m:
        body = m.group(1)
        name = re.search(r'"name"\s+"([^"]+)"', body)
        print(f"Legacy paint_kit {num} = {name.group(1) if name else '?'}")
    else:
        print(f"Legacy NIE MA paint_kit {num}")