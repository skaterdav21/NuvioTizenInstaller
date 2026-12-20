// Nuvio Basic: a small, predictable Nuvio-style app for Samsung Tizen TVs (2018 and newer), offered
// next to Nuvio Legacy. It's a plain web app (WGT) built here with the user's addon links written into
// config.js, then signed and installed by the same Samsung code path as Nuvio Legacy.
//
// What it does differently from Nuvio Legacy: every stream lookup uses the exact episode id, sources
// whose file names a different episode are dropped, English sources rank first and multi-audio files
// switch to the English track, Dolby Vision-only, DTS and TrueHD files (which Samsung TVs can't play
// properly) rank last, and a source that fails to start is replaced by the next one automatically.
// Since 2.0 it can sign in to the same Nuvio account as Nuvio Classic (QR code on the TV, or email and
// password here on the phone): Continue Watching is shared, but what plays next is still decided by Basic.
// It also listens to the phone remote (remote/tv-remote-worker.js): a page for her iPhone and Siri.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const JSZip = require("jszip");

const APP_DIR = path.join(__dirname, "..", "..", "tizen", "nuvio_basic");
const APP_IDS = ["NuvBasic01.NuvioBasic", "NuvBasic01"];
const VERSION = "2.1.0";
const NUVIO_URL = "https://api.nuvio.tv";
// Public (anon) key of Nuvio's backend, the same one Nuvio's own apps ship. Row-level security does the rest.
const NUVIO_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzgxNTIxMzQ2LCJleHAiOjE5MzkyMDEzNDZ9.tmQaj682pwzehpqlgCDMnySOqiUvpgRbrE43T4VJpDI";
// The phone remote's mailbox (Cloudflare Worker). Settings can point it at your own copy.
const REMOTE_URL = "https://nuvio-basic-remote.skaterdav21.workers.dev";
const CINEMETA = "https://v3-cinemeta.strem.io";

const DEFAULT_CATALOGS = [
  { name: "Popular Movies", addon: CINEMETA, type: "movie", id: "top" },
  { name: "Popular Series", addon: CINEMETA, type: "series", id: "top" },
  { name: "Featured Movies", addon: CINEMETA, type: "movie", id: "imdbRating" },
  { name: "Featured Series", addon: CINEMETA, type: "series", id: "imdbRating" }
];

const DEFAULTS = { streamAddons: [], maxRes: 1080, lang: "en", autoNext: true, subs: "eng", catalogs: DEFAULT_CATALOGS, metaAddon: CINEMETA, scrapers: { torrentsdb: true, comet: true },
  remote: true, remoteUrl: REMOTE_URL, room: "", nuvio: null };

function newRoom() {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  let r = "";
  for (const b of crypto.randomBytes(12)) r += abc[b % abc.length];
  return r;
}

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
  delete cfg.extras; delete cfg.remoteLink; delete cfg.siriLink; delete cfg.nuvioProfile;
  cfg.lang = cfg.lang === "any" ? "any" : "en";
  cfg.autoNext = cfg.autoNext !== false;
  cfg.subs = cfg.subs === "off" ? "off" : "eng";
  if (!/^https?:\/\//i.test(cfg.metaAddon || "")) cfg.metaAddon = CINEMETA;
  cfg.catalogs = (Array.isArray(cfg.catalogs) ? cfg.catalogs : []).filter((c) => c && c.addon && c.type && c.id && c.name);
  if (!cfg.catalogs.length) cfg.catalogs = DEFAULT_CATALOGS;
  cfg.remote = cfg.remote !== false;
  cfg.remoteUrl = /^https:\/\//i.test(cfg.remoteUrl || "") ? String(cfg.remoteUrl).replace(/\/+$/, "") : REMOTE_URL;
  if (!/^[a-z0-9]{8,40}$/.test(cfg.room || "")) cfg.room = newRoom();
  cfg.nuvio = cfg.nuvio && cfg.nuvio.refresh ? { refresh: String(cfg.nuvio.refresh), email: String(cfg.nuvio.email || ""), profile: Number(cfg.nuvio.profile) || 1, profiles: Array.isArray(cfg.nuvio.profiles) ? cfg.nuvio.profiles : [] } : null;
  return cfg;
}

async function getConfig() {
  const settings = await store.getSettings();
  const stored = settings.basic || {};
  const cfg = normalize(stored);
  // The phone remote's code has to stay the same, or the link on her phone stops working.
  if (cfg.room !== stored.room) await store.setSettings({ basic: { ...stored, room: cfg.room } });
  // First time: start from the addon links already entered for the older-Samsung Nuvio Lite.
  if (!stored.streamAddons?.length && settings.orsay?.streamAddons?.length) {
    return withExtras(normalize({ ...cfg, streamAddons: settings.orsay.streamAddons }));
  }
  return withExtras(cfg);
}

// The phone sees the remote link and who's signed in, never the session itself.
function withExtras(cfg) {
  const out = { ...cfg, extras: extras(cfg), remoteLink: cfg.remote ? `${cfg.remoteUrl}/?tv=${cfg.room}` : "", siriLink: cfg.remote ? `${cfg.remoteUrl}/say?tv=${cfg.room}&q=` : "" };
  out.nuvio = cfg.nuvio ? { email: cfg.nuvio.email, profile: cfg.nuvio.profile, profiles: cfg.nuvio.profiles, signedIn: true } : null;
  return out;
}

async function saved() { return normalize((await store.getSettings()).basic || {}); }

async function nuvioPost(pathPart, body, token) {
  const r = await fetch(NUVIO_URL + pathPart, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: NUVIO_ANON, Authorization: `Bearer ${token || NUVIO_ANON}` },
    body: JSON.stringify(body || {})
  });
  const text = await r.text();
  let j = null;
  try { j = text ? JSON.parse(text) : {}; } catch {}
  if (!r.ok) {
    const msg = (j && (j.msg || j.error_description || j.message || j.error)) || `HTTP ${r.status}`;
    throw new Error(/invalid login|invalid_grant|invalid_credentials/i.test(msg) ? "Wrong email or password." : `Nuvio said: ${msg}`);
  }
  return j || {};
}

// Signs in here on the phone, so the TV starts signed in. Only the session goes into the app; the password
// is used once and not kept.
async function nuvioLogin({ email, password } = {}) {
  email = String(email || "").trim();
  if (!email || !password) throw new Error("Enter the Nuvio account's email and password.");
  const auth = await nuvioPost("/auth/v1/token?grant_type=password", { email, password });
  if (!auth.access_token || !auth.refresh_token) throw new Error("Nuvio didn't send a session back.");
  let profiles = [];
  try {
    const rows = await nuvioPost("/rest/v1/rpc/sync_pull_profiles", {}, auth.access_token);
    profiles = (rows || []).map((p) => ({ i: Number(p.profile_index || p.id), name: p.name || "" })).filter((p) => p.i > 0).sort((a, b) => a.i - b.i);
  } catch {}
  const cfg = await saved();
  cfg.nuvio = { refresh: auth.refresh_token, email: auth.user?.email || email, profile: profiles[0]?.i || 1, profiles };
  await store.setSettings({ basic: cfg });
  return withExtras(cfg);
}

async function nuvioLogout() {
  const cfg = await saved();
  cfg.nuvio = null;
  await store.setSettings({ basic: cfg });
  return withExtras(cfg);
}

async function setConfig(patch = {}) {
  const { nuvio: _drop, remoteLink: _l, siriLink: _s, nuvioProfile, ...rest } = patch;
  const base = await saved();
  const next = normalize({ ...(await getConfig()), ...rest, nuvio: base.nuvio, room: base.room || rest.room });
  if (nuvioProfile && next.nuvio) next.nuvio.profile = Number(nuvioProfile) || next.nuvio.profile;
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
    nuvio: { url: cfg.nuvioUrl || NUVIO_URL, anon: NUVIO_ANON, loginBase: "https://nuvio.tv/tv-login", ...(cfg.nuvio ? { refresh: cfg.nuvio.refresh, email: cfg.nuvio.email, profile: cfg.nuvio.profile } : {}) },
    remote: cfg.remote ? { url: cfg.remoteUrl, room: cfg.room } : { url: "", room: "" },
    // Tests point these at a mock; normally the app's built-in defaults are used.
    ...(cfg.subsAddon !== undefined ? { subsAddon: cfg.subsAddon } : {}),
    ...(cfg.updateUrl ? { updateUrl: cfg.updateUrl } : {}),
    ...(await relayFor())
  };
}

// Returns the path of an unsigned WGT. Signing and install happen in main.js like any Samsung package.
async function build(cfgInput, outDir) {
  // The phone's copy can't carry the session (withExtras strips it), so take that from storage.
  const cfg = cfgInput ? normalize({ ...cfgInput, nuvio: store ? (await saved()).nuvio : cfgInput.nuvio, room: cfgInput.room || (store ? (await saved()).room : "") }) : await getConfig();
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

// The self-update file each release publishes (nuvio-basic-bundle.json): the app's scripts, styles and
// screen layout in one JSON file. boot.js on the TV downloads it, checks it and runs it from the next start.
// config.js, images and config.xml are not in it; those still come with an install from TV Setup.
const BUNDLE_API = 1;
const BUNDLE_FILES = ["core.js", "qrcode.js", "account.js", "app.js"];
function bundle() {
  const read = (f) => fs.readFileSync(path.join(APP_DIR, f), "utf8");
  const page = read("index.html");
  const body = /<body>([\s\S]*)<\/body>/.exec(page);
  if (!body) throw new Error("index.html has no <body>");
  const files = {};
  for (const f of BUNDLE_FILES) files[f] = read(f);
  return { app: "Nuvio Basic", version: VERSION, api: BUNDLE_API, css: read("style.css"), html: body[1].trim(), files };
}
function writeBundle(file) { fs.writeFileSync(file, JSON.stringify(bundle())); return file; }

module.exports = { init, bundle, writeBundle, BUNDLE_FILES, getConfig, setConfig, build, normalize, cleanAddons, extras, debridFrom, cometConfig, nuvioLogin, nuvioLogout, APP_IDS, VERSION, APP_DIR, REMOTE_URL };
