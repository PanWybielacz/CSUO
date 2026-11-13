"""Build the site's CS:GO item icon map from the installed game's items_game.txt."""

import json
import re
import sys
from pathlib import Path

DEFAULT_SCHEMA = Path(r"D:\Programy\Steam\steamapps\common\csgo legacy\csgo\scripts\items\items_game.txt")
DEFAULT_LOCALIZATION = Path(r"D:\Programy\Steam\steamapps\common\csgo legacy\csgo\resource\csgo_english.txt")
OUTPUT = Path(__file__).resolve().parents[1] / "data" / "csgo-item-icons.json"
URL_MAP = Path(__file__).resolve().parents[1] / "data" / "csgo-image-url-map.json"
TOKEN = re.compile(r'"(?:\\.|[^"\\])*"|//[^\r\n]*|[{}]|[^\s{}]+')


def decode(token):
    if token.startswith('"'):
        return token[1:-1].replace('\\"', '"').replace('\\\\', '\\')
    return token


def parse_object(tokens, pos):
    result = {}
    while pos < len(tokens):
        key = decode(tokens[pos])
        pos += 1
        if key == "}":
            return result, pos
        if key == "{":
            continue
        if pos >= len(tokens):
            break
        if tokens[pos] == "{":
            value, pos = parse_object(tokens, pos + 1)
        else:
            value = decode(tokens[pos])
            pos += 1
        if isinstance(result.get(key), dict) and isinstance(value, dict):
            result[key] = merge(result[key], value)
        else:
            result[key] = value
    return result, pos


def merge(parent, child):
    result = dict(parent)
    for key, value in child.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge(result[key], value)
        else:
            result[key] = value
    return result


def resolve(item, prefabs, seen=None):
    seen = set() if seen is None else seen
    result = {}
    prefab_names = str(item.get("prefab", "")).split()
    for name in prefab_names:
        if name in prefabs and name not in seen:
            result = merge(result, resolve(prefabs[name], prefabs, seen | {name}))
    return merge(result, item)


def image_url(path, url_map):
    if not path:
        return None
    path = str(path).strip().replace("\\", "/")
    path = re.sub(r"\.(?:png|jpe?g|svg)$", "", path, flags=re.IGNORECASE)
    return url_map.get(path)


def localized(value, tokens):
    if not value:
        return None
    key = str(value).lstrip("#")
    translated = tokens.get(key)
    if translated:
        return translated
    readable = key.removeprefix("musickit_").removesuffix("_01").replace("_", " ")
    readable = " ".join(part.upper() if part.lower() == "cs2" else part.capitalize() for part in readable.split())
    return readable or None


def main():
    schema_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SCHEMA
    source = schema_path.read_text(encoding="utf-8-sig")
    url_map = json.loads(URL_MAP.read_text(encoding="utf-8"))
    tokens = [token for token in TOKEN.findall(source) if not token.startswith("//")]
    root, _ = parse_object(tokens, 0)
    game = root.get("items_game", {})
    prefabs = game.get("prefabs", {})

    localization_path = DEFAULT_LOCALIZATION
    localization_bytes = localization_path.read_bytes()
    localization_encoding = "utf-16" if localization_bytes.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    localization_source = localization_bytes.decode(localization_encoding)
    localization_tokens = [token for token in TOKEN.findall(localization_source) if not token.startswith("//")]
    localization = {}
    for index in range(len(localization_tokens) - 1):
        key_token, value_token = localization_tokens[index:index + 2]
        if key_token.startswith('"') and value_token.startswith('"'):
            localization[decode(key_token)] = decode(value_token)

    items = {}
    for def_index, raw in game.get("items", {}).items():
        if not def_index.isdigit() or not isinstance(raw, dict):
            continue
        item = resolve(raw, prefabs)
        icon = image_url(item.get("image_inventory"), url_map)
        if icon:
            items[def_index] = {
                "image_url": icon,
                "name": localized(item.get("item_name") or item.get("name"), localization) or f"Item #{def_index}",
            }

    music_kits = {}
    for music_index, kit in game.get("music_definitions", {}).items():
        if not music_index.isdigit() or not isinstance(kit, dict):
            continue
        icon = image_url(kit.get("image_inventory"), url_map)
        if icon:
            music_kits[music_index] = {
                "image_url": icon,
                "name": localized(kit.get("loc_name") or kit.get("name"), localization) or f"Music Kit #{music_index}",
            }

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps({"items": items, "music_kits": music_kits}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {len(items)} item icons and {len(music_kits)} music kit icons to {OUTPUT}")


if __name__ == "__main__":
    main()
