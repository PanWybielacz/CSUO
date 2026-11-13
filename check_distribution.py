import subprocess
import os

# Wczytaj wspólne paint_kity (OK)
env = os.environ.copy()
env['PGPASSWORD'] = 'KAMilek2012'
env['PGCLIENTENCODING'] = 'UTF8'

# Krok 1: Zbuduj listę OK paint_kitów
legacy_p = r'D:\supremacy\legacy_paints.txt'
with open(legacy_p, 'r') as f:
    legacy_kits = set(int(l.strip()) for l in f if l.strip())

print(f"Legacy paint_kits: {len(legacy_kits)}")

# Krok 2: Sprawdź rozkład w bazie dla OK paint_kitów
nums = ','.join(str(n) for n in sorted(legacy_kits))
sql = f"SELECT rarity, COUNT(*) FROM skins WHERE paint_kit IN ({nums}) GROUP BY rarity ORDER BY rarity;"

result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-c', sql],
    capture_output=True, text=True, env=env
)
print("\nRozklad w bazie (tylko OK paint_kits):")
print(result.stdout)