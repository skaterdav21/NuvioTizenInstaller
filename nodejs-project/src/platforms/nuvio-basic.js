// Nuvio Basic: a small, predictable Nuvio-style app for Samsung Tizen TVs (2018 and newer), offered
// next to Nuvio Legacy. It's a plain web app (WGT) built here with the user's addon links written into
// config.js, then signed and installed by the same Samsung code path as Nuvio Legacy.
//
// What it does differently from Nuvio Legacy: every stream lookup uses the exact episode id, sources
// whose file names a different episode are dropped, English sources rank first and multi-audio files
// switch to the English track, Dolby Vision-only, DTS and TrueHD files (which Samsung TVs can't play
// properly) rank last, and a source that fails to start is replaced by the next one automatically.
// It has no Nuvio account: Continue Watching lives on the TV.
"use strict";

const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const JSZip = require("jszip");

const APP_DIR = path.join(__dirname, "..", "..", "tizen", "nuvio_basic");
const APP_IDS = ["NuvBasic01.NuvioBasic", "NuvBasic01"];
const VERSION = "1.2.0";
const CINEMETA = "https://v3-cinemeta.strem.io";

const DEFAULT_CATALOGS = [
  { name: "Popular Movies", addon: CINEMETA, type: "movie", id: "top" },
  { name: "Popular Series", addon: CINEMETA, type: "series", id: "top" },
  { name: "Featured Movies", addon: CINEMETA, type: "movie", id: "imdbRating" },
  { name: "Featured Series", addon: CINEMETA, type: "series", id: "imdbRating" }
];

const DEFAULTS = { streamAddons: [], maxRes: 1080, lang: "en", autoNext: true, subs: "eng", catalogs: DEFAULT_CATALOGS, metaAddon: CINEMETA, scrapers: { torrentsdb: true, comet: true } };

// ---- Extra scrapers, made from the debrid key already in a Torrentio-style link.
const DEBRID = ["realdebrid", "alldebrid", "premiumize", "torbox", "debridlink", "offcloud", "easydebrid"];
const COMET_DEBRID = new Set(["realdebrid", "alldebrid", "premiumize", "torbox", "debridlink", "offcloud", "easydebrid"]);

function debridFrom(addons) {
  for (const u of addons) {
    const m = /^https?:\/\/([^/]+)\/([^/]+)\/manifest\.json/i.exec(u);
    if (!m) continue;
    const seg = decodeURIComponent(m[2]);
    for (const part of seg.split("|")) {
      const kv = /^([a-z]+)=(.+)$/.exec(part);
      if (kv && DEBRID.includes(kv[1]) && kv[2].length > 8) {
        return { service: kv[1], key: kv[2], torrentioOpts: /torrentio\.strem\.fun$/i.test(m[1]) ? m[2] : "" };
      }
    }
  }
  return null;
}

// Comet reads standard base64 JSON from one path segment, so the encoding must not contain "/".
// Extra spaces in the JSON shift the encoding until it's clean.
function cometConfig(d) {
  const body = { debridService: d.service, debridApiKey: d.key, cachedOnly: true };
  let json = JSON.stringify(body);
  for (let i = 0; i < 12; i++) {
    const b = Buffer.from(json).toString("base64");
    if (!/[/+]/.test(b)) return b;
    json = json.replace(/}$/, " }");
  }
  return encodeURIComponent(Buffer.from(JSON.stringify(body)).toString("base64"));
}

const SCRAPERS = [
  { id: "torrentsdb", name: "TorrentsDB", note: "Torrentio fork with more sites", url: (d) => `https://torrentsdb.com/${d.torrentioOpts || `${d.service}=${d.key}`}/manifest.json` },
  { id: "comet", name: "Comet", note: "Fast debrid search", url: (d) => (COMET_DEBRID.has(d.service) ? `https://comet.elfhosted.com/${cometConfig(d)}/manifest.json` : null) }
];

function extras(cfg) {
  const d = debridFrom(cfg.streamAddons);
  return SCRAPERS.map((s) => {
    const url = d ? s.url(d) : null;
    return { id: s.id, name: s.name, note: s.note, available: !!url, on: !!url && cfg.scrapers?.[s.id] !== false, url };
  });
}

function allAddons(cfg) {
  return cleanAddons(cfg.streamAddons.concat(extras(cfg).filter((x) => x.on).map((x) => x.url)));
}

let store = null;
let dataDir = "";
function init(deps) { store = deps.store; dataDir = deps.userDataDir || ""; }

function cleanAddons(list) {
  const raw = Array.isArray(list) ? list : String(list || "").split(/\s+/);
  const seen = new Set();
  const out = [];
  for (let u of raw) {
    u = String(u || "").trim();
    // stremio:// install links are the same addon over https.
    u = u.replace(/^stremio:\/\//i, "https://");
    if (!/^https?:\/\//i.test(u)) continue;
    const key = u.replace(/\/manifest\.json(\?.*)?$/i, "").replace(/\/+$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
  }
  return out;
}

function normalize(input = {}) {
  const cfg = { ...DEFAULTS, ...input };
  cfg.streamAddons = cleanAddons(cfg.streamAddons);
  cfg.maxRes = Number(cfg.maxRes) >= 2160 ? 2160 : 1080;
  cfg.scrapers = { ...DEFAULTS.scrapers, ...(cfg.scrapers || {}) };
  delete cfg.extras;
  cfg.lang = cfg.lang === "any" ? "any" : "en";
  cfg.autoNext = cfg.autoNext !== false;
  cfg.subs = cfg.subs === "off" ? "off" : "eng";
  if (!/^https?:\/\//i.test(cfg.metaAddon || "")) cfg.metaAddon = CINEMETA;
  cfg.catalogs = (Array.isArray(cfg.catalogs) ? cfg.catalogs : []).filter((c) => c && c.addon && c.type && c.id && c.name);
  if (!cfg.catalogs.length) cfg.catalogs = DEFAULT_CATALOGS;
  return cfg;
}

async function getConfig() {
  const settings = await store.getSettings();
  const saved = settings.basic || {};
  // First time: start from the addon links already entered for the older-Samsung Nuvio Lite.
  if (!saved.streamAddons?.length && settings.orsay?.streamAddons?.length) {
    return withExtras(normalize({ ...saved, streamAddons: settings.orsay.streamAddons }));
  }
  return withExtras(normalize(saved));
}

function withExtras(cfg) { return { ...cfg, extras: extras(cfg) }; }

async function setConfig(patch = {}) {
  const next = normalize({ ...(await getConfig()), ...patch });
  await store.setSettings({ basic: next });
  return withExtras(next);
}

// The Orsay Relay Worker (if the user deployed one) doubles as a fallback for hosts the TV can't
// reach directly. Tizen 4+ handles modern HTTPS, so it's https here and only used on failures.
async function relayFor() {
  const settings = await store.getSettings();
  const o = settings.orsay || {};
  if (o.relayMode === "worker" && o.relayUrl && o.key) return { relay: String(o.relayUrl).replace(/^http:/i, "https:"), relayKey: o.key };
  return { relay: "", relayKey: "" };
}

async function tvConfig(cfg) {
  return {
    version: VERSION,
    builtAt: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace("T", " "),
    streamAddons: allAddons(cfg),
    metaAddon: cfg.metaAddon,
    catalogs: cfg.catalogs,
    maxRes: cfg.maxRes,
    lang: cfg.lang,
    autoNext: cfg.autoNext,
    subs: cfg.subs,
    // Tests point these at a mock; normally the app's built-in defaults are used.
    ...(cfg.subsAddon !== undefined ? { subsAddon: cfg.subsAddon } : {}),
    ...(cfg.updateUrl ? { updateUrl: cfg.updateUrl } : {}),
    ...(await relayFor())
  };
}

// Returns the path of an unsigned WGT. Signing and install happen in main.js like any Samsung package.
async function build(cfgInput, outDir) {
  const cfg = cfgInput ? normalize(cfgInput) : await getConfig();
  const zip = new JSZip();
  for (const name of await fsp.readdir(APP_DIR)) {
    if (name === "config.js" || name.startsWith(".")) continue;
    zip.file(name, await fsp.readFile(path.join(APP_DIR, name)));
  }
  const conf = await tvConfig(cfg);
  zip.file("config.js", `var CFG = ${JSON.stringify(conf, null, 1)};\n`);
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 } });
  const dir = outDir || (dataDir ? path.join(dataDir, "tvsetup", "basic") : path.join(os.tmpdir(), "tvsetup-basic"));
  await fsp.mkdir(dir, { recursive: true });
  const out = path.join(dir, `NuvioBasic-${VERSION}.wgt`);
  await fsp.writeFile(out, buffer);
  return { path: out, config: conf, addons: conf.streamAddons.length };
}

module.exports = { init, getConfig, setConfig, build, normalize, cleanAddons, extras, debridFrom, cometConfig, APP_IDS, VERSION, APP_DIR };
