// Android home screen looks and remote buttons for the CleanYourTV launcher (com.gathin.tvhome).
//
// A look is a CleanYourTV theme (config.json plus a wallpaper.jpg or a wallpapers/ collection) bundled by
// scripts/bundle_looks.py. TV Setup merges it with what it owns (dock, Home takeover, remote buttons, the app
// that opens at power-on) and pushes it the way tools/theme.sh does: through the launcher's theme provider,
// falling back to a copy into Android/data, then a theme_revision bump and a Home restart that puts the
// launcher's accessibility helpers back (a force-stop unbinds them).
//
// Remote buttons are learnt with `getevent` on the TV: the first key-down of a button the owner presses is
// its scancode, which the launcher's app_keys read as "scan:<code>:<target>" ("hold:" for a long press).
"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const https = require("node:https");
const path = require("node:path");

const PKG = "com.gathin.tvhome";
const ACTIVITY = `${PKG}/.MainActivity`;
const URI = `content://${PKG}.theme`;
const DIR = `/sdcard/Android/data/${PKG}/files`;
const TMP = "/data/local/tmp/tvsetup-look";
const THEMES_DIR = path.join(__dirname, "..", "..", "bundled", "themes");
const IMAGE = /^[A-Za-z0-9_.-]+\.(jpg|jpeg|png|webp)$/i;
// The look TV Setup uses when none was picked: CleanYourTV's own screen. "plain" was its old name.
const DEFAULT_LOOK = "cleanyourtv";
const ALIASES = { plain: DEFAULT_LOOK };
function resolveLookId(id) { return ALIASES[id] || id || DEFAULT_LOOK; }
// Pictures of the CleanYourTV themes that aren't bundled, fetched once from GitHub and kept here.
const RAW = "https://raw.githubusercontent.com/Gathin23/cleanyourtv";
function cacheRoot() {
  try { return path.join(require("../electron-shim").app.getPath("userData"), "looks-cache"); } catch { return path.join(THEMES_DIR, "..", "looks-cache"); }
}

// Keys TV Setup owns: a look never sets these, the device's own choices do.
const OWNED = ["dock_apps", "hidden_apps", "fill_dock", "stock_home_redirect", "power_on_home_always", "app_keys",
  "open_on_start_choice", "open_on_start_app", "open_on_start_network_wait"];

// ---------------------------------------------------------------- customization (per TV tweaks)
// The launcher (com.gathin.tvhome) reads these keys from config.json. A TV keeps its own set of
// overrides on top of whichever look is picked, so "Customize" tweaks survive a look change.
// Every control's range and options mirror the launcher's own validation (Config.java), so a value
// from here can never push the TV past what it accepts.
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

// The launcher's effective defaults (res/values), so a slider starts in the right place even when the
// look leaves a key unset. The look's own config.json is layered over these, then the TV's overrides.
const DEFAULTS = {
  background_color: "#000000", accent_color: "",
  wallpaper: false, wallpaper_dim: 0, wallpaper_rotation_minutes: 15, wallpaper_order: "shuffle",
  wallpaper_true_color: false, wallpaper_captions: false,
  cinematic_home: false, cinematic_art: 50, cinematic_scrim: 100, cinematic_dots: true, cinematic_white_focus: false,
  columns: 4, rows_below_dock: 0, dock_glass: false, dock_opacity: 100, dock_band: true,
  dock_even_padding: false, dock_title: true, uniform_tiles: false, icon_only_buttons: false, always_show_names: false,
  app_glow: false, ambient_glow: true, glow_style: "radial", glass_style: "glass", glow_snap: false,
  advanced_effects: false, reduced_motion: false, focus_overshoot: true, fade_rows: false,
  show_greeting: true, greeting: "", date_below_clock: false, clock_format: "system", clock_glow: true,
  home_idle_clock_minutes: 0, clock_wallpaper: false, clock_wallpaper_dim: 50, back_opens_clock: false,
  show_network_pill: true, show_inputs_pill: true, show_library_pill: true, header_white: false
};

// Grouped for the phone's Customize sheet. type: bool | int | enum | color | text.
const CUSTOM_GROUPS = [
  { id: "backdrop", title: "Backdrop", controls: [
    { key: "wallpaper", type: "bool", label: "Show a wallpaper", hint: "Off uses the background colour alone." },
    { key: "background_color", type: "color", label: "Background colour", hint: "Shows when there's no wallpaper." },
    { key: "wallpaper_dim", type: "int", label: "Dim the wallpaper", min: 0, max: 90, step: 5, unit: "%" },
    { key: "wallpaper_true_color", type: "bool", label: "True colour", hint: "Full colour instead of a muted tint. Heavier on old TVs." },
    { key: "wallpaper_rotation_minutes", type: "int", label: "Change picture every", min: 0, max: 240, step: 5, unit: " min", zero: "Never" },
    { key: "wallpaper_order", type: "enum", label: "Picture order", options: [["shuffle", "Shuffle"], ["sequential", "In order"]] },
    { key: "wallpaper_captions", type: "bool", label: "Show the place name" }
  ] },
  { id: "hero", title: "Focused app artwork", controls: [
    { key: "cinematic_home", type: "bool", label: "Fill the top with its artwork", hint: "The focused app's banner spreads across the top." },
    { key: "cinematic_art", type: "int", label: "Artwork strength", min: 0, max: 100, step: 5, unit: "%" },
    { key: "cinematic_scrim", type: "int", label: "Darken behind it", min: 0, max: 100, step: 5, unit: "%" },
    { key: "cinematic_dots", type: "bool", label: "Show the row dots" },
    { key: "cinematic_white_focus", type: "bool", label: "White focus ring" }
  ] },
  { id: "layout", title: "Tiles & dock", controls: [
    { key: "columns", type: "int", label: "Apps across", min: 4, max: 7, step: 1 },
    { key: "rows_below_dock", type: "int", label: "Extra rows below the dock", min: 0, max: 3, step: 1 },
    { key: "uniform_tiles", type: "bool", label: "Even-sized tiles" },
    { key: "always_show_names", type: "bool", label: "Always show app names" },
    { key: "dock_glass", type: "bool", label: "Frosted glass dock" },
    { key: "dock_band", type: "bool", label: "Dock band", hint: "Off leaves tiles floating on the wallpaper." },
    { key: "dock_opacity", type: "int", label: "Dock band opacity", min: 30, max: 100, step: 5, unit: "%" },
    { key: "dock_even_padding", type: "bool", label: "Even dock spacing" },
    { key: "dock_title", type: "bool", label: "Name above the dock" },
    { key: "icon_only_buttons", type: "bool", label: "Icon-only side buttons" }
  ] },
  { id: "glow", title: "Glow & motion", controls: [
    { key: "accent_color", type: "color", label: "Accent colour", hint: "Highlights and glow. Blank keeps the app's own colour." },
    { key: "app_glow", type: "bool", label: "Glow in the app's colour" },
    { key: "ambient_glow", type: "bool", label: "Ambient glow" },
    { key: "glass_style", type: "enum", label: "Focus highlight", options: [["glass", "Glass"], ["rim", "Rim"], ["halo", "Halo"]] },
    { key: "glow_style", type: "enum", label: "Glow shape", options: [["radial", "Radial"], ["horizon", "Horizon"]] },
    { key: "glow_snap", type: "bool", label: "Glow snaps to the tile" },
    { key: "focus_overshoot", type: "bool", label: "Springy focus" },
    { key: "fade_rows", type: "bool", label: "Fade rows as you scroll" },
    { key: "advanced_effects", type: "bool", label: "Advanced effects", hint: "Blur and depth. Turn off if the home screen stutters." },
    { key: "reduced_motion", type: "bool", label: "Reduce motion", hint: "Calmer animations." }
  ] },
  { id: "clock", title: "Clock & greeting", controls: [
    { key: "show_greeting", type: "bool", label: "Show the greeting" },
    { key: "greeting", type: "text", label: "Greeting words", hint: "Blank uses Good morning / evening.", max: 40 },
    { key: "date_below_clock", type: "bool", label: "Date under the clock" },
    { key: "clock_format", type: "enum", label: "Clock", options: [["system", "System"], ["12", "12-hour"], ["24", "24-hour"]] },
    { key: "clock_glow", type: "bool", label: "Glowing clock" },
    { key: "home_idle_clock_minutes", type: "int", label: "Clock screensaver after", min: 0, max: 120, step: 1, unit: " min", zero: "Off" },
    { key: "clock_wallpaper", type: "bool", label: "Keep the wallpaper on the clock" },
    { key: "clock_wallpaper_dim", type: "int", label: "Dim the clock wallpaper", min: 0, max: 90, step: 5, unit: "%" },
    { key: "back_opens_clock", type: "bool", label: "Back opens the clock" }
  ] },
  { id: "chrome", title: "Pills & header", controls: [
    { key: "show_network_pill", type: "bool", label: "Wi-Fi pill" },
    { key: "show_inputs_pill", type: "bool", label: "Inputs pill" },
    { key: "show_library_pill", type: "bool", label: "App library pill" },
    { key: "header_white", type: "bool", label: "White header text" }
  ] }
];

// Fast lookup: key -> control spec.
const CONTROLS = new Map();
for (const g of CUSTOM_GROUPS) for (const c of g.controls) CONTROLS.set(c.key, c);

// Keep only known keys, each coerced and clamped to what the launcher accepts. Anything invalid is dropped.
function sanitizeOverrides(overrides) {
  const out = {};
  if (!overrides || typeof overrides !== "object") return out;
  for (const [key, raw] of Object.entries(overrides)) {
    const c = CONTROLS.get(key);
    if (!c || OWNED.includes(key)) continue;
    if (c.type === "bool") { if (typeof raw === "boolean") out[key] = raw; }
    else if (c.type === "int") {
      const n = Math.round(Number(raw));
      if (Number.isFinite(n)) out[key] = Math.min(c.max, Math.max(c.min, n));
    } else if (c.type === "enum") {
      if (c.options.some(([v]) => v === raw)) out[key] = raw;
    } else if (c.type === "color") {
      const v = String(raw || "").trim();
      if (v === "") { if (key === "accent_color") out[key] = ""; } // blank accent = app's own colour
      else if (COLOR_RE.test(v)) out[key] = v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}` : v;
    } else if (c.type === "text") {
      const v = String(raw || "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, c.max || 40);
      out[key] = v;
    }
  }
  return out;
}

function customSchema() {
  return { groups: CUSTOM_GROUPS, defaults: DEFAULTS };
}

// Buttons that would break the remote if they did something else.
const PROTECTED = new Map([
  [103, "Up"], [108, "Down"], [105, "Left"], [106, "Right"], [28, "OK"], [96, "OK"], [352, "OK"], [353, "OK"],
  [158, "Back"], [1, "Back"], [102, "Home"], [172, "Home"], [116, "Power"], [115, "Volume up"], [114, "Volume down"],
  [113, "Mute"]
]);
const KNOWN = new Map([
  [139, "Menu"], [217, "Search"], [582, "Assistant"], [358, "Info"], [365, "Guide"], [402, "Channel up"],
  [403, "Channel down"], [377, "TV"], [394, "Input"], [398, "Red"], [399, "Green"], [400, "Yellow"], [401, "Blue"],
  [164, "Play/Pause"], [207, "Play"], [119, "Pause"], [128, "Stop"], [208, "Fast forward"], [168, "Rewind"],
  [163, "Next"], [165, "Previous"], [393, "Live TV"], [362, "Program guide"], [388, "Text"], [370, "Subtitles"],
  [372, "Zoom"], [226, "Media"], [130, "Properties"], [142, "Sleep"], [431, "Apps"]
]);

const ACTIONS = {
  inputs: "Inputs menu", mute: "Mute", sleep: "Standby", screensaver: "Screensaver", settings: "Settings",
  recents: "Recent apps", library: "App library", ignore: "Do nothing"
};

let themeIndex = null;
async function listLooks() {
  if (!themeIndex) {
    try { themeIndex = JSON.parse(await fsp.readFile(path.join(THEMES_DIR, "index.json"), "utf8")); } catch { themeIndex = []; }
  }
  return themeIndex;
}

function sq(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function buttonName(code) {
  return PROTECTED.get(code) || KNOWN.get(code) || `Button ${code}`;
}

// The launcher config for a device: the look's keys, the TV's own tweaks, then TV Setup's. `owned` comes
// from the device's saved choices (dock, takeover, buttons, power-on app); `overrides` are the Customize
// tweaks; `device` adjusts for low memory. Order matters: Customize goes over the look, then the low-memory
// trim goes over Customize (a slow TV can't be pushed into heavy effects), then TV Setup's owned keys win.
function mergeConfig(lookConfig, owned, device = {}, overrides = null) {
  const config = { ...lookConfig };
  for (const key of OWNED) delete config[key];
  Object.assign(config, sanitizeOverrides(overrides));
  const lowMem = device.memMb && device.memMb < 1700;
  if (lowMem) {
    config.reduced_motion = true;
    config.advanced_effects = false;
    config.wallpaper_true_color = false;
  } else if (device.memMb && device.memMb < 2600) {
    config.wallpaper_true_color = false;
  }
  if (owned.dockApps?.length) { config.dock_apps = owned.dockApps; config.fill_dock = true; }
  if (owned.stockHome) { config.stock_home_redirect = owned.stockHome; config.power_on_home_always = !owned.openOnStart; }
  const keys = buttonEntries(owned.buttons || []);
  if (keys.length) config.app_keys = keys;
  if (owned.openOnStart) {
    config.open_on_start_choice = true;
    config.open_on_start_app = owned.openOnStart;
    config.open_on_start_network_wait = 45;
    config.open_on_start_on_wake = Boolean(owned.openOnWake);
  }
  return config;
}

// [{ code, press: "tap"|"hold", target }] -> app_keys entries. Protected buttons are dropped.
function buttonEntries(buttons) {
  const out = [];
  for (const b of buttons) {
    const code = Number(b.code);
    if (!Number.isInteger(code) || code <= 0 || PROTECTED.has(code)) continue;
    const target = String(b.target || "").trim();
    if (!/^([a-zA-Z][\w.]*(\/[\w.$]+)?|inputs)$/.test(target) || /^(back|home)$/.test(target)) continue;
    out.push(`${b.press === "hold" ? "hold:" : ""}scan:${code}:${target}`);
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------- pushing files
async function putFile(adb, name, data) {
  const staged = `${TMP}-${name.replace(/\//g, "-")}`;
  await adb.push(Buffer.isBuffer(data) ? data : Buffer.from(data), staged);
  const out = await adb.shell(
    `rm -f ${DIR}/${name} 2>/dev/null; w=; { o=$(content write --uri ${URI}/${name} < ${staged} 2>&1) && case "$o" in *'Unsupported operation'*|*'Error while accessing provider'*) false ;; esac && w=1; } || ` +
    `{ mkdir -p $(dirname ${DIR}/${name}) 2>/dev/null; cp ${staged} ${DIR}/${name} 2>/dev/null && w=1; }; ` +
    `s=$(wc -c < ${staged} 2>/dev/null); rm -f ${staged}; ` +
    `[ -n "$w" ] && { { [ -e ${DIR}/${name} ] && [ "$(wc -c < ${DIR}/${name})" = "$s" ]; } || [ "$(content read --uri ${URI}/${name} 2>/dev/null | wc -c)" = "$s" ]; } && echo written || echo failed`
  );
  if (!out.includes("written")) throw new Error(`The TV wouldn't take ${name}.`);
}

function del(name) {
  return `rm -f ${DIR}/${name} 2>/dev/null; content delete --uri ${URI}/${name} >/dev/null 2>&1`;
}
const CLEAR_WALLPAPERS = `rm -f ${DIR}/wallpapers/*.[jJ][pP][gG] ${DIR}/wallpapers/*.[jJ][pP][eE][gG] ${DIR}/wallpapers/*.[pP][nN][gG] ${DIR}/wallpapers/*.[wW][eE][bB][pP] 2>/dev/null; content delete --uri ${URI}/wallpapers >/dev/null 2>&1`;

function getFile(url, file, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { "User-Agent": "TV-Setup" }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume(); resolve(getFile(new URL(res.headers.location, url).href, file, redirects - 1)); return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`GitHub answered ${res.statusCode} for ${path.basename(file)}`)); return; }
      const tmp = `${file}.part`;
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on("finish", () => out.close(() => fsp.rename(tmp, file).then(resolve, reject)));
      res.on("error", reject); out.on("error", reject);
    }).on("error", reject).on("timeout", function () { this.destroy(new Error("Download timed out")); });
  });
}

// A CleanYourTV theme that isn't bundled: fetch its pictures (once) into the cache, the same files its
// tools/theme.sh pushes. Returns the folder that now holds wallpaper.jpg / wallpapers/.
async function fetchRemote(remote, onProgress = () => {}) {
  const dir = path.join(cacheRoot(), remote.commit.slice(0, 12), remote.theme);
  const files = remote.files || [];
  for (let i = 0; i < files.length; i++) {
    const rel = files[i];
    if (!/^(wallpaper\.jpg|wallpapers\/[A-Za-z0-9_.-]+)$/.test(rel)) continue;
    const file = path.join(dir, rel);
    if (fs.existsSync(file)) continue;
    await fsp.mkdir(path.dirname(file), { recursive: true });
    onProgress(i / files.length, `Downloading pictures, ${i + 1} of ${files.length}`);
    await getFile(`${RAW}/${remote.commit}/themes/${remote.theme}/${rel}`, file);
  }
  return dir;
}

async function lookFiles(lookId, onProgress) {
  const dir = path.join(THEMES_DIR, lookId);
  const entry = (await listLooks()).find((l) => l.id === lookId) || {};
  const config = JSON.parse(await fsp.readFile(path.join(dir, "config.json"), "utf8"));
  const pics = entry.remote?.commit ? await fetchRemote(entry.remote, onProgress) : dir;
  let wallpaper = null;
  try { wallpaper = await fsp.readFile(path.join(pics, "wallpaper.jpg")); } catch {}
  const pictures = [];
  let captions = null;
  for (const name of await fsp.readdir(path.join(pics, "wallpapers")).catch(() => [])) {
    if (name === "captions.txt") captions = await fsp.readFile(path.join(pics, "wallpapers", name));
    else if (IMAGE.test(name)) pictures.push(name);
  }
  pictures.sort();
  return { dir: pics, config, wallpaper, pictures, captions };
}

// Restart Home so the launcher reads the new theme, and put its accessibility helpers back afterwards.
async function restartHome(adb) {
  const services = (await adb.shell("settings get secure enabled_accessibility_services")).trim();
  const ours = services && services !== "null" ? services.split(":").filter((s) => s.startsWith(`${PKG}/`)) : [];
  const home = (await adb.shell("cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME 2>/dev/null | tail -n 1")).trim();
  const start = home.startsWith(`${PKG}/`) ? "-a android.intent.action.MAIN -c android.intent.category.HOME" : `-n ${ACTIVITY}`;
  await adb.shell(`am force-stop ${PKG}; am start ${start} >/dev/null 2>&1; true`);
  if (!ours.length) return;
  const rest = services.split(":").filter((s) => s && !s.startsWith(`${PKG}/`));
  await new Promise((r) => setTimeout(r, 1000));
  // Android drops force-stopped services; toggling the list off and on rebinds them (Xiaomi and TCL need both).
  await adb.shell(`settings put secure enabled_accessibility_services ${sq(rest.join(":") || "null")}`);
  await new Promise((r) => setTimeout(r, 2000));
  await adb.shell(`settings put secure enabled_accessibility_services ${sq([...rest, ...ours].join(":"))}; settings put secure accessibility_enabled 1`);
}

// Apply a look with TV Setup's own keys. onProgress(fraction, text).
async function applyLook(adb, { lookId, owned = {}, device = {}, overrides = null, onProgress = () => {}, configOnly = false }) {
  lookId = resolveLookId(lookId);
  const looks = await listLooks();
  if (!looks.some((l) => l.id === lookId)) throw new Error(`Unknown look: ${lookId}`);
  const files = await lookFiles(lookId, (f, text) => onProgress(f * 0.3, text));
  const config = mergeConfig(files.config, owned, device, overrides);
  const total = 3 + files.pictures.length;
  let done = 0;
  const tick = (text) => onProgress(++done / total, text);
  await adb.shell(`mkdir -p ${DIR} 2>/dev/null; true`);
  await putFile(adb, "config.json", JSON.stringify(config, null, 1));
  tick("Settings sent");
  if (configOnly) {
    await putFile(adb, "theme_revision", `tvsetup-${lookId}-${Date.now()}`);
    if (config.app_keys?.length || owned.stockHome) await ensureKeyService(adb);
    await restartHome(adb);
    onProgress(1, "Home restarted");
    return config;
  }
  if (files.wallpaper) await putFile(adb, "wallpaper.jpg", files.wallpaper);
  else await adb.shell(`${del("wallpaper.jpg")}; true`);
  await adb.shell(`${CLEAR_WALLPAPERS}; true`);
  tick("Wallpaper ready");
  for (const name of files.pictures) {
    await putFile(adb, `wallpapers/${name}`, await fsp.readFile(path.join(files.dir, "wallpapers", name)));
    tick(`Pictures ${done - 1} of ${files.pictures.length}`);
  }
  if (files.captions) await putFile(adb, "wallpapers/captions.txt", files.captions);
  else await adb.shell(`${del("wallpapers/captions.txt")}; true`);
  await putFile(adb, "theme_revision", `tvsetup-${lookId}-${Date.now()}`);
  if (config.app_keys?.length || owned.stockHome) await ensureKeyService(adb);
  await restartHome(adb);
  tick("Home restarted");
  return config;
}

async function ensureKeyService(adb) {
  const component = `${PKG}/.HomeKeyService`;
  const before = (await adb.shell("settings get secure enabled_accessibility_services")).trim();
  const list = before && before !== "null" ? before.split(":").filter(Boolean) : [];
  if (!list.includes(component)) {
    list.push(component);
    await adb.shell(`cmd appops set ${PKG} AUTO_START allow 2>/dev/null; settings put secure enabled_accessibility_services ${sq(list.join(":"))}; settings put secure accessibility_enabled 1`);
  }
  return before;
}

// ---------------------------------------------------------------- learning a button
// Waits for one key press on the TV's remote. Resolves { code, name, protected } or throws on timeout.
function parseGetevent(text) {
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/:\s*0001\s+([0-9a-f]{4})\s+00000001\s*$/i);
    if (m) {
      const code = parseInt(m[1], 16);
      return { code, name: buttonName(code), protected: PROTECTED.has(code) };
    }
  }
  return null;
}

async function learnButton(adb, seconds = 12) {
  // grep stops at the first key-down, so a press answers at once instead of after the whole wait.
  const out = await adb.shell(`timeout ${seconds} getevent -q 2>/dev/null | grep -m 1 -E ' 0001 [0-9a-f]{4} 00000001'; true`, (seconds + 8) * 1000);
  const found = parseGetevent(out);
  if (!found) throw new Error("No button press reached the TV. Point the remote at the TV and try again.");
  return found;
}

// The look's own config.json (unmerged), so the Customize sheet can show where each control starts.
async function lookConfig(lookId) {
  lookId = resolveLookId(lookId);
  try { return JSON.parse(await fsp.readFile(path.join(THEMES_DIR, lookId, "config.json"), "utf8")); } catch { return {}; }
}

module.exports = {
  listLooks, mergeConfig, resolveLookId, DEFAULT_LOOK, fetchRemote, buttonEntries, parseGetevent, learnButton, applyLook, restartHome, ensureKeyService,
  buttonName, ACTIONS, PROTECTED, PKG, sanitizeOverrides, customSchema, lookConfig, CUSTOM_GROUPS, DEFAULTS
};
