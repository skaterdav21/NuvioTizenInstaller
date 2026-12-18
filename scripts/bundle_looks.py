#!/usr/bin/env python3
"""Copy the home screen looks into the app.

usage: bundle_looks.py <cleanyourtv checkout> <repo root>
  -> nodejs-project/bundled/themes/<id>/{config.json,wallpaper.jpg,wallpapers/*}
  -> nodejs-project/bundled/themes/index.json   (id, name, desc, oled, pictures, remote)
  -> nodejs-project/ui/looks/<id>.jpg           (preview shown on the phone)

The looks in launcher/looks.json are bundled whole. Every other CleanYourTV theme is added after them with
only its config.json and preview: its pictures are listed in index.json under "remote" and the phone
fetches them from the same CleanYourTV commit the first time that look is applied (keeps the APK small).
"""
import json, os, re, shutil, subprocess, sys

cyt, root = sys.argv[1], sys.argv[2]
spec = json.load(open(os.path.join(root, "launcher", "looks.json")))
out = os.path.join(root, "nodejs-project", "bundled", "themes")
shots = os.path.join(root, "nodejs-project", "ui", "looks")
shutil.rmtree(out, ignore_errors=True); shutil.rmtree(shots, ignore_errors=True)
os.makedirs(out); os.makedirs(shots)
IMG = (".jpg", ".jpeg", ".png", ".webp")
NAME_OK = re.compile(r"^[A-Za-z0-9_.-]+$")
# Festival themes past their date, and the raw default (bundled as "cleanyourtv").
SKIP = {"default", "diwali", "dussehra", "halloween"}
OWNED = ("dock_apps", "hidden_apps", "fill_dock_apps", "app_keys", "race_calendar")
try:
    commit = subprocess.check_output(["git", "-C", cyt, "rev-parse", "HEAD"], text=True).strip()
except Exception:
    commit = ""

def clean_config(config):
    for k in OWNED:
        config.pop(k, None)
    return config

def copy_shot(lid, theme):
    shot = os.path.join(cyt, "themes", theme, "screenshot.jpg") if theme else os.path.join(cyt, "docs", "new-home.jpg")
    if os.path.isfile(shot):
        shutil.copy(shot, os.path.join(shots, f"{lid}.jpg"))
        return True
    return False

index, used = [], set()
for look in spec["looks"]:
    lid = look["id"]
    dest = os.path.join(out, lid)
    os.makedirs(dest)
    src = os.path.join(cyt, "themes", look["from"]) if look.get("from") else None
    if look.get("from"): used.add(look["from"])
    cfg_dir = os.path.join(root, look["config"]) if look.get("config") else src
    config = clean_config(json.load(open(os.path.join(cfg_dir, "config.json"))) if cfg_dir else {})
    json.dump(config, open(os.path.join(dest, "config.json"), "w"), indent=1)
    pics_src = os.path.join(cyt, "themes", look.get("wallpapersFrom") or look.get("from") or "", "")
    pictures = 0
    if src and os.path.isfile(os.path.join(src, "wallpaper.jpg")):
        shutil.copy(os.path.join(src, "wallpaper.jpg"), dest); pictures += 1
    wall = os.path.join(pics_src, "wallpapers")
    if (look.get("from") or look.get("wallpapersFrom")) and os.path.isdir(wall):
        os.makedirs(os.path.join(dest, "wallpapers"))
        for name in sorted(os.listdir(wall)):
            if name.lower().endswith(IMG) or name == "captions.txt":
                shutil.copy(os.path.join(wall, name), os.path.join(dest, "wallpapers", name))
                pictures += name != "captions.txt"
    has_shot = copy_shot(lid, look.get("shot") or look.get("from"))
    index.append({"id": lid, "name": look["name"], "desc": look["desc"], "oled": bool(look.get("oled")), "pictures": pictures, "shot": has_shot})

# Descriptions from CleanYourTV's themes/README.md table: | `name/` | what it does | screenshot |
descs = {}
readme = os.path.join(cyt, "themes", "README.md")
if os.path.isfile(readme):
    for line in open(readme, encoding="utf-8"):
        m = re.match(r"^\|\s*`([^`/]+)/`\s*\|\s*(.+?)\s*\|\s*<img", line)
        if m:
            text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", m.group(2)).replace("`", "")
            text = re.split(r"(?<=[.!])\s|\. The (photos|pictures|wallpaper|drawings|illustration)", text)[0].rstrip(".") + "."
            descs[m.group(1)] = text[:220]

added = 0
for theme in sorted(os.listdir(os.path.join(cyt, "themes"))):
    folder = os.path.join(cyt, "themes", theme)
    if theme in SKIP or theme in used or not os.path.isfile(os.path.join(folder, "config.json")):
        continue
    try:
        config = clean_config(json.load(open(os.path.join(folder, "config.json"))))
    except Exception:
        continue
    files = []
    if os.path.isfile(os.path.join(folder, "wallpaper.jpg")): files.append("wallpaper.jpg")
    wall = os.path.join(folder, "wallpapers")
    if os.path.isdir(wall):
        for name in sorted(os.listdir(wall)):
            if (name.lower().endswith(IMG) or name == "captions.txt") and NAME_OK.match(name):
                files.append(f"wallpapers/{name}")
    lid = f"cyt-{theme}"
    os.makedirs(os.path.join(out, lid))
    json.dump(config, open(os.path.join(out, lid, "config.json"), "w"), indent=1)
    has_shot = copy_shot(lid, theme)
    pictures = sum(1 for f in files if not f.endswith("captions.txt"))
    name = theme.replace("_v2", " 2").replace("-", " ").replace("_", " ").title().replace("Prismui", "PrismUI")
    index.append({"id": lid, "name": name, "desc": descs.get(theme, "A CleanYourTV theme."), "oled": config.get("background_color", "").lower() in ("#000", "#000000"),
                  "pictures": pictures, "shot": has_shot, "remote": {"commit": commit, "theme": theme, "files": files} if files else None})
    added += 1

json.dump(index, open(os.path.join(out, "index.json"), "w"), indent=1)
size = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(out) for f in fs)
print(f"{len(index)} looks ({added} more CleanYourTV themes fetched on demand, commit {commit[:8]}), {size / 1048576:.1f} MB bundled")
