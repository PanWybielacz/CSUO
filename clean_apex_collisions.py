import subprocess
import sys

apex_nums = [1257, 71, 72, 73, 74, 75, 1258, 1259, 1260, 1261, 1262, 1263, 1264, 1265, 1266, 1267, 1268, 76, 77, 78, 79, 80, 87, 88, 89, 90, 91]

nums_str = ','.join(str(n) for n in apex_nums)

# Wypisz SQL do wykonania ręcznie
print("=== KROK 1: Zobacz kolizje ===")
print(f"SELECT id, name, weapon, paint_kit FROM skins WHERE paint_kit IN ({nums_str});")
print()
print("=== KROK 2: Usuń z loot tables ===")
print(f"DELETE FROM operation_box_loot WHERE skin_id IN (SELECT id FROM skins WHERE paint_kit IN ({nums_str}));")
print()
print("=== KROK 3: Usuń z tabeli skins (opcjonalnie) ===")
print(f"DELETE FROM skins WHERE paint_kit IN ({nums_str});")
print()
print("=== KROK 4: Sprawdź ile zostało ===")
print(f"SELECT COUNT(*) FROM operation_box_loot;")