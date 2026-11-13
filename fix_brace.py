p = r'D:\supremacy\routes\operations.js'
with open(p, 'r', encoding='utf-8', newline='') as f:
    d = f.read()

# Znajdź koniec finally + komentarz GET
old = "            opsBusy = false;\r\n        }\r\n    // GET /api/operations/open-box"

if old not in d:
    # Spróbuj z LF
    old = old.replace('\r\n', '\n')
    if old not in d:
        print("ERROR: marker not found!")
        # Pokaż co jest wokół
        idx = d.find('opsBusy = false;')
        if idx > 0:
            print("Context:")
            print(repr(d[idx:idx+200]))
        exit(1)

new = "            opsBusy = false;\r\n        }\r\n    }  // <-- FIX: close opsWatcherLoop\r\n\r\n    // GET /api/operations/open-box"

if '\r\n' not in d:
    new = new.replace('\r\n', '\n')

d = d.replace(old, new, 1)
print("[OK] Missing } added to close opsWatcherLoop")

with open(p, 'w', encoding='utf-8', newline='') as f:
    f.write(d)
print("New size:", len(d))