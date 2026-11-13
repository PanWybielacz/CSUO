-- ============================================================
-- PROJECT CLUTCH — STORE v2 (bez rarity, z obrazkami)
-- ============================================================

-- Usuń stare kolumny
ALTER TABLE store_items DROP COLUMN IF EXISTS rarity;
ALTER TABLE store_items DROP COLUMN IF EXISTS emoji;
ALTER TABLE store_items DROP COLUMN IF EXISTS color_1;
ALTER TABLE store_items DROP COLUMN IF EXISTS color_2;

-- Dodaj kolumnę na obrazek
ALTER TABLE store_items ADD COLUMN IF NOT EXISTS image_url TEXT;

-- Wyczyść stare przedmioty
TRUNCATE store_items RESTART IDENTITY CASCADE;

-- Nowe skrzynki z obrazkami (Steam CDN)
INSERT INTO store_items (def_index, name, description, price_cp, image_url, display_order) VALUES
(4001, 'CS:GO Weapon Case', 'The original CS:GO case from 2013. Contains 20+ weapon skins.', 100,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310776952/330x192', 1),

(4002, 'eSports 2013 Case', 'Vintage case from the first CS:GO eSports season.', 150,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310776974/330x192', 2),

(4003, 'Operation Bravo Case', 'The first operation case. Contains exclusive skins.', 200,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310776981/330x192', 3),

(4004, 'CS:GO Weapon Case 2', 'The sequel to the original CS:GO case.', 180,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310776988/330x192', 4),

(4005, 'Winter Offensive Case', 'Winter-themed case with classic skins.', 220,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310776993/330x192', 5),

(4007, 'Operation Phoenix Case', 'Classic operation case with rare knives.', 250,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777011/330x192', 6),

(4009, 'Operation Breakout Case', 'Breakout operation case.', 280,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777047/330x192', 7),

(4011, 'Chroma Case', 'Chroma finishes with colorful skins.', 320,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777423/330x192', 8),

(4012, 'Chroma 2 Case', 'Second Chroma case with exclusive finishes.', 340,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777489/330x192', 9),

(4013, 'Chroma 3 Case', 'Third Chroma case with rare knives.', 360,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777543/330x192', 10),

(4017, 'Huntsman Weapon Case', 'Community case with the Huntsman Knife.', 400,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777234/330x192', 11),

(4018, 'Operation Wildfire Case', 'Wildfire operation case.', 420,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777605/330x192', 12),

(4019, 'Revolver Case', 'Revolver-themed case with unique items.', 450,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777685/330x192', 13),

(4020, 'Operation Hydra Case', 'Hydra operation case with exclusive rewards.', 480,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777702/330x192', 14),

(4021, 'Spectrum Case', 'Modern case with vibrant skins.', 500,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777742/330x192', 15),

(4022, 'Spectrum 2 Case', 'Second Spectrum case with premium finishes.', 520,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777809/330x192', 16),

(4023, 'Clutch Case', 'Clutch case with themed skins.', 550,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777837/330x192', 17),

(4024, 'Horizon Case', 'Horizon case with futuristic skins.', 600,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777886/330x192', 18),

(4025, 'Danger Zone Case', 'Danger Zone themed case.', 650,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777926/330x192', 19),

(4026, 'Prisma Case', 'Prisma case with colorful finishes.', 700,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777947/330x192', 20),

(4027, 'CS20 Case', 'CS:GO 20th anniversary case with iconic skins.', 750,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777986/330x192', 21),

(4028, 'Shattered Web Case', 'Operation Shattered Web case with rare items.', 800,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310777911/330x192', 22),

(4029, 'Prisma 2 Case', 'Second Prisma case with unique finishes.', 850,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778001/330x192', 23),

(4030, 'Fracture Case', 'Fracture case with premium skins.', 900,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778032/330x192', 24),

(4031, 'Operation Broken Fang Case', 'Broken Fang operation case.', 1000,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778086/330x192', 25),

(4032, 'Snakebite Case', 'Snakebite case with exclusive skins.', 1100,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778114/330x192', 26),

(4033, 'Operation Riptide Case', 'Riptide operation case.', 1200,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778181/330x192', 27),

(4034, 'Dreams & Nightmares Case', 'Dreams & Nightmares case with surreal skins.', 1300,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778244/330x192', 28),

(4035, 'Recoil Case', 'Recoil case with modern skins.', 1400,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778400/330x192', 29),

(4036, 'Revolution Case', 'Revolution case with new-generation skins.', 1500,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778544/330x192', 30),

(4037, 'Kilowatt Case', 'Kilowatt case — the newest addition.', 1800,
 'https://community.cloudflare.steamstatic.com/economy/image/class/730/310778695/330x192', 31);