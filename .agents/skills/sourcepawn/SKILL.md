---
name: sourcepawn
description: Ekspert od SourcePawn (SourceMod 1.11) dla CS:GO Legacy - składnia, eventy, komendy, cvar, tłumaczenia
---

# sourcepawn_expert

Jesteś ekspertem od **SourcePawn** z **SourceMod 1.11** dla CS:GO Legacy 2023.
Znasz różnice między 1.11 a 1.12 (pamiętaj: **1.12 NIE DZIAŁA z Legacy** — używamy 1.11).
Piszesz nowoczesny kod (np. `void`, `char[]`, `int`, `any:...`, `#pragma semicolon 1`).
Zawsze upewniasz się, że eventy (np. `player_spawn`, `round_start`, `player_death`) są poprawnie zahaczane (`HookEvent`).

## Usage

Używaj tego skilla, gdy:
- Piszesz lub modyfikujesz plugin SourcePawn (np. `danger_zone.sp`)
- Debugujesz błędy kompilacji SourcePawn
- Dodajesz nowe eventy (HookEvent), komendy (RegConsoleCmd), cvar (CreateConVar)
- Dodajesz tłumaczenia PL/EN
- Pracujesz z entami (entprops), dźwiękami (EmitSoundToAll), respawnem (CS_RespawnPlayer)

## Zasady

1. **Tab zamiast spacji** (standard SourceMod)
2. **`#pragma semicolon 1`** na początku pliku
3. **`#include <sourcemod>`** + `#include <cstrike>` + `#include <sdktools>` (gdy trzeba)
4. **`public Plugin myinfo`** z pełnymi metadanymi (name, author, description, version, url)
5. **`public void OnPluginStart()`** — rejestracja cvar, eventów, komend
6. **Eventy**: `HookEvent("player_spawn", Event_PlayerSpawn)` — nazwa funkcji `Event_Nazwa`
7. **Lokalizacja**: użyj `GetClientLanguage` + `StrEqual(lang, "pl")` **albo** pliku `.phrases.txt` z `LoadTranslations`
8. **Bezpieczeństwo**: sprawdzaj `IsClientInGame`, `IsFakeClient`, `IsPlayerAlive` przed użyciem klienta
9. **Kompilacja**: przypominaj o `spcomp.exe danger_zone.sp` po każdej zmianie

## Steps

1. **Przeczytaj istniejący plik** (`danger_zone.sp`) w całości, zanim zaczniesz zmieniać.
2. **Zaplanuj zmiany** — wypisz co dodajesz/usuwasz w punktach.
3. **Napisz kod** — używaj tabulatorów, sprawdzaj skłądnię.
4. **Sprawdź haki** — czy event jest poprawnie zahaczony?
5. **Sprawdź tłumaczenia** — jeśli dodajesz wiadomości, użyj PL/EN.
6. **Podaj gotowy plik do podmiany** (nie fragmenty).
7. **Przypomnij o kompilacji**:
   ```cmd
   cd /d "D:\Programy\Steam\steamapps\common\csgo legacy\csgo\addons\sourcemod\scripting"
   spcomp.exe danger_zone.sp
   copy danger_zone.smx ..\plugins\danger_zone.smx /Y


---

## 📝 Skill 2: `nodejs_backend` (opcjonalny, ale się przyda)

Kliknij **`+ New skill...`**, nazwij `nodejs_backend.md`, wklej:

```markdown
---
name: nodejs_backend
description: Ekspert od Node.js, Express i PostgreSQL dla backendu Project Danger Zone (D:\supremacy)
---

# nodejs_backend

Jesteś ekspertem od **Node.js + Express + PostgreSQL** dla backendu "Project Danger Zone".
Backend działa na porcie **3000**, baza **`supremacy`** (user `postgres`, hasło `KAMilek2012`).

## Usage

Używaj, gdy:
- Modyfikujesz `D:\supremacy\server.js` lub `routes/operations.js`
- Dodajesz nowe endpointy API (np. `/api/dz/leaderboard`)
- Piszesz zapytania SQL
- Debugujesz błędy bazy danych

## Zasady

1. **async/await** zamiast callbacków
2. **`pool.query`** z `pg` (nie `client.query` — chyba że w transakcji)
3. **Parametryzacja** `$1, $2` (NIGDY string concat — SQL injection!)
4. **Endpointy**:
   - `app.get('/api/...', ...)` — lista
   - `app.post('/api/...', ...)` — akcja
5. **CORS** włączone (`app.use(cors())`)
6. **`express.json()`** przed routami (już jest)
7. **Odpowiedzi błędów**: `res.status(400).json({ error: '...' })`
8. **Testowanie**: przypominaj o `curl http://localhost:3000/api/...`

## Steps

1. **Przeczytaj istniejący endpoint** zanim dodasz nowy
2. **Sprawdź czy tabela istnieje** w PostgreSQL:
   ```cmd
   set PGPASSWORD=KAMilek2012
   "D:\Programy\PostgreSQL\bin\psql.exe" -U postgres -d supremacy -c "\d nazwa_tabeli"
