-- ============================================================
-- PROJECT CLUTCH — STORE v3 (dzialajace obrazki z CSGO-API)
-- ============================================================

TRUNCATE store_items RESTART IDENTITY CASCADE;

INSERT INTO store_items (def_index, name, description, price_cp, image_url, display_order) VALUES
(4001, 'CS:GO Weapon Case', 'The original CS:GO case from 2013. Contains 20+ weapon skins.', 100,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_weapon_case_png.png', 1),

(4002, 'eSports 2013 Case', 'Vintage case from the first CS:GO eSports season.', 150,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_esports_2013_png.png', 2),

(4003, 'Operation Bravo Case', 'The first operation case. Contains exclusive skins.', 200,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_bravo_png.png', 3),

(4004, 'CS:GO Weapon Case 2', 'The sequel to the original CS:GO case.', 180,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_weapon_case_2_png.png', 4),

(4005, 'Winter Offensive Case', 'Winter-themed case with classic skins.', 220,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_winter_offensive_png.png', 5),

(4007, 'Operation Phoenix Case', 'Classic operation case with rare knives.', 250,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_phoenix_png.png', 6),

(4009, 'Operation Breakout Case', 'Breakout operation case.', 280,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_breakout_png.png', 7),

(4011, 'Chroma Case', 'Chroma finishes with colorful skins.', 320,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_chroma_png.png', 8),

(4012, 'Chroma 2 Case', 'Second Chroma case with exclusive finishes.', 340,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_chroma_2_png.png', 9),

(4013, 'Chroma 3 Case', 'Third Chroma case with rare knives.', 360,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_chroma_3_png.png', 10),

(4017, 'Huntsman Weapon Case', 'Community case with the Huntsman Knife.', 400,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_community_3_png.png', 11),

(4018, 'Operation Wildfire Case', 'Wildfire operation case.', 420,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_wildfire_png.png', 12),

(4019, 'Revolver Case', 'Revolver-themed case with unique items.', 450,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_revolver_png.png', 13),

(4020, 'Operation Hydra Case', 'Hydra operation case with exclusive rewards.', 480,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_operation_hydra_png.png', 14),

(4021, 'Spectrum Case', 'Modern case with vibrant skins.', 500,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_spectrum_png.png', 15),

(4022, 'Spectrum 2 Case', 'Second Spectrum case with premium finishes.', 520,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_spectrum_2_png.png', 16),

(4023, 'Clutch Case', 'Clutch case with themed skins.', 550,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_clutch_png.png', 17),

(4024, 'Horizon Case', 'Horizon case with futuristic skins.', 600,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_horizon_png.png', 18),

(4025, 'Danger Zone Case', 'Danger Zone themed case.', 650,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_danger_zone_png.png', 19),

(4026, 'Prisma Case', 'Prisma case with colorful finishes.', 700,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_prisma_png.png', 20),

(4027, 'CS20 Case', 'CS:GO 20th anniversary case with iconic skins.', 750,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_cs20_png.png', 21),

(4028, 'Shattered Web Case', 'Operation Shattered Web case with rare items.', 800,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_broken_web_png.png', 22),

(4029, 'Prisma 2 Case', 'Second Prisma case with unique finishes.', 850,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_prisma_2_png.png', 23),

(4030, 'Fracture Case', 'Fracture case with premium skins.', 900,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_fracture_png.png', 24),

(4031, 'Operation Broken Fang Case', 'Broken Fang operation case.', 1000,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_operation_brokenfang_png.png', 25),

(4032, 'Snakebite Case', 'Snakebite case with exclusive skins.', 1100,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_snakebite_png.png', 26),

(4033, 'Operation Riptide Case', 'Riptide operation case.', 1200,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_operation_riptide_png.png', 27),

(4034, 'Dreams & Nightmares Case', 'Dreams & Nightmares case with surreal skins.', 1300,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_dreams_nightmares_png.png', 28),

(4035, 'Recoil Case', 'Recoil case with modern skins.', 1400,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_recoil_png.png', 29),

(4036, 'Revolution Case', 'Revolution case with new-generation skins.', 1500,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_revolution_png.png', 30),

(4037, 'Kilowatt Case', 'Kilowatt case — the newest addition.', 1800,
 'https://raw.githubusercontent.com/ByMykel/counter-strike-image-tracker/main/static/panorama/images/econ/weapon_cases/crate_kilowatt_png.png', 31);