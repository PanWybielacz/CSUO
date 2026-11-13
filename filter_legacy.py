import subprocess
import os

# Wczytaj legacy paint_kits
with open(r'D:\supremacy\legacy_paints.txt', 'r') as f:
    legacy_paints = set(int(l.strip()) for l in f if l.strip())

# Wyciągnij paint_kity z bazy (przez psql)
env = os.environ.copy()
env['PGPASSWORD'] = 'KAMilek2012'
env['PGCLIENTENCODING'] = 'UTF8'

result = subprocess.run(
    ['D:\\Programy\\PostgreSQL\\bin\\psql.exe', '-U', 'postgres', '-d', 'supremacy', '-t', '-A', '-c',
     'SELECT DISTINCT paint_kit FROM skins WHERE paint_kit > 0;'],
    capture_output=True, text=True, env=env
)

db_paints = set()
for line in result.stdout.splitlines():
    try:
        db_paints.add(int(line.strip()))
    except:
        pass

print(f"Legacy paint_kits: {len(legacy_paints)}")
print(f"DB paint_kits: {len(db_paints)}")
print(f"Ilosc wspolnych (OK): {len(db_paints & legacy_paints)}")
print(f"Ilosc DB bez Legacy (zle): {len(db_paints - legacy_paints)}")

# Zapisz zle paint_kity
bad_paints = db_paints - legacy_paints
with open(r'D:\supremacy\bad_paints.txt', 'w') as f:
    for n in sorted(bad_paints):
        f.write(f"{n}\n")

print(f"\nZle paint_kity zapisane do bad_paints.txt")
print(f"Pierwsze 10 zlych: {sorted(bad_paints)[:10]}")
print(f"Ostatnie 10 zlych: {sorted(bad_paints)[-10:]}")