"""Export case rewards from the installed CS:GO Legacy item schema."""
import argparse
import json
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TOKEN = re.compile(r'//[^\r\n]*|"((?:\\.|[^"\\])*)"|([{}])|([^\s{}"]+)')
RARITIES = {
    'common': 'Consumer', 'uncommon': 'Industrial', 'rare': 'Mil-Spec',
    'mythical': 'Restricted', 'legendary': 'Classified', 'ancient': 'Covert',
    'immortal': 'Contraband',
}


def read_sections(file):
    source = file.read_bytes()
    text = source.decode('utf-16') if source.startswith((b'\xff\xfe', b'\xfe\xff')) else source.decode('utf-8-sig')
    tokens = iter((m[1] if m[1] is not None else (m[2] or m[3]), bool(m[2]))
                  for m in TOKEN.finditer(text) if not m[0].startswith('//'))

    def read_block():
        entries = []
        for key, brace in tokens:
            if brace and key == '}':
                break
            value, brace = next(tokens)
            entries.append((key, read_block() if brace and value == '{' else value))
        return entries

    return dict(read_block())


def combined_sections(roots, name):
    result = {}
    for root in roots:
        for section, entries in root:
            if section == name:
                result.update(entries)
    return result


def build(game, extra):
    roots = [read_sections(extra)['items_game'], read_sections(game / 'scripts/items/items_game.txt')['items_game']]
    items = {int(key): dict(value) for key, value in combined_sections(roots, 'items').items() if key.isdigit()}
    prefabs = {key: dict(value) for key, value in combined_sections(roots, 'prefabs').items()}
    weapons = {item.get('name'): (index, item) for index, item in items.items()}
    paints = {paint.get('name'): (int(key), paint) for key, value in combined_sections(roots, 'paint_kits').items()
              if key.isdigit() for paint in [dict(value)]}
    paint_rarities = combined_sections(roots, 'paint_kits_rarity')
    series = combined_sections(roots, 'revolving_loot_lists')
    lists = combined_sections(roots, 'client_loot_lists')
    language = (game / 'resource/csgo_english.txt').read_text(encoding='utf-16')
    tokens = {key.lower(): value for key, value in re.findall(r'^\s*"([^"\r\n]+)"[ \t]+"((?:\\.|[^"\\\r\n])*)"', language, re.M)}
    catalog = json.loads((ROOT / 'data/csgo-legacy-skins.json').read_text(encoding='utf-8'))
    art = {(item['weapon_id'], item['paint_kit']): item for item in catalog}
    case_catalog = (ROOT / 'server.js').read_text(encoding='utf-8').split('const CSGO_LEGACY_CASES = [', 1)[1].split('];', 1)[0]
    case_ids = {int(index) for index in re.findall(r'\[(\d+),', case_catalog)}

    def localize(token, default):
        return tokens.get(str(token or '').lstrip('#').lower()) or default

    def item_name(item):
        if item.get('item_name'):
            return item['item_name']
        for prefab in item.get('prefab', '').split():
            if prefab in prefabs:
                token = item_name(prefabs[prefab])
                if token:
                    return token
        return None

    def walk(list_name, rarity, special, ancestors):
        if list_name in ancestors:
            raise ValueError(f'Circular loot list: {list_name}')
        special = special or 'unusual' in list_name
        rarity = RARITIES.get(list_name.rsplit('_', 1)[-1], rarity)
        for entry, _ in lists[list_name]:
            if entry in lists:
                yield from walk(entry, rarity, special, ancestors | {list_name})
                continue
            match = re.fullmatch(r'(?:\[([^\]]+)\])?(.+)', entry)
            paint_name, weapon_name = match.groups()
            if weapon_name not in weapons or (paint_name and paint_name not in paints):
                continue
            weapon_id, weapon = weapons[weapon_name]
            paint_id, paint = paints[paint_name] if paint_name else (0, {})
            if not paint_id and not special:
                continue
            metadata = art.get((weapon_id, paint_id), {})
            weapon_label = localize(item_name(weapon), weapon_name)
            name = weapon_label
            if paint_id:
                name += ' | ' + localize(paint.get('description_tag'), paint_name)
            display_rarity = rarity or RARITIES.get(paint_rarities.get(paint_name), 'Covert')
            if special:
                display_rarity = 'Extraordinary' if 'glove' in weapon_name or weapon_id >= 5000 else 'Covert'
            yield {
                'weapon_id': weapon_id, 'paint_kit': paint_id, 'name': metadata.get('name') or name, 'rarity': display_rarity,
                'special': special, 'min_float': float(paint.get('wear_remap_min', 0)),
                'max_float': float(paint.get('wear_remap_max', 1)),
                'image_url': metadata.get('image_url') or '',
            }

    result = {}
    for index, item in items.items():
        if index not in case_ids or not str(item.get('image_inventory', '')).startswith('econ/weapon_cases/'):
            continue
        attributes = dict(item.get('attributes', []))
        crate_series = dict(attributes.get('set supply crate series', [])).get('value')
        list_name = series.get(crate_series)
        if list_name not in lists:
            continue
        rewards = walk(list_name, None, False, set())
        unique = {(row['weapon_id'], row['paint_kit']): row for row in rewards}
        if unique:
            result[index] = sorted(unique.values(), key=lambda row: (
                row['special'], list(RARITIES.values()).index(row['rarity']) if row['rarity'] in RARITIES.values() else 99,
                row['name'], row['paint_kit']))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('game', type=Path, help='CSUO csgo content folder')
    parser.add_argument('extra', type=Path, help='The installed GC items_extra.txt')
    args = parser.parse_args()
    cases = build(args.game, args.extra)
    (ROOT / 'data/blackout-case-loot.json').write_text(
        json.dumps(cases, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f'Exported {len(cases)} case pools from the installed game')
