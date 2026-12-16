// Nuvio Basic: source ranking, episode matching, next episode, track picking, WGT build, Samsung signing.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.join(__dirname, "..", "nodejs-project");
process.env.NUVIO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "nbasic-"));

const Core = require(path.join(root, "tizen/nuvio_basic/core.js"));
const JSZip = require(path.join(root, "node_modules/jszip"));
const forge = require(path.join(root, "node_modules/node-forge"));
const { DOMParser } = require(path.join(root, "node_modules/@xmldom/xmldom"));

let n = 0;
function t(name, fn) { fn(); n++; console.log("ok", name); }

// ---------------------------------------------------------------- language
t("language", () => {
  assert.strictEqual(Core.language("The.Show.S02E03.1080p.WEB-DL.DDP5.1.H.264-NTb"), "unknown");
  assert.strictEqual(Core.language("The.Show.S02E03.2160p.ITA.ENG.WEB-DL"), "multi");
  assert.strictEqual(Core.language("La.Serie.S02E03.2160p.LATINO.WEB-DL"), "foreign");
  assert.strictEqual(Core.language("Torrentio 4k The.Show.S02E03 🇮🇹"), "foreign");
  assert.strictEqual(Core.language("The.Show.S02E03.1080p.ENG.WEB"), "en");
  assert.strictEqual(Core.language("The.Show.MULTi.1080p.WEB 🇬🇧 / 🇫🇷"), "multi");
  assert.strictEqual(Core.language("Show S02E03 Dublado PT-BR"), "foreign");
  assert.strictEqual(Core.language("Showtime.S01E01.1080p"), "unknown", "Showtime must not read as foreign");
  assert.deepStrictEqual(Core.flags("a 🇮🇹 b 🇺🇸"), ["IT", "US"]);
});

// ---------------------------------------------------------------- episodes
t("episode matching", () => {
  assert.strictEqual(Core.matchesEpisode("The.Show.S02E03.1080p", 2, 3), true);
  assert.strictEqual(Core.matchesEpisode("The.Show.S02E04.1080p", 2, 3), false);
  assert.strictEqual(Core.matchesEpisode("The.Show.S01E03.1080p", 2, 3), false);
  assert.strictEqual(Core.matchesEpisode("The.Show.S02.1080p.WEB-DL", 2, 3), true, "season pack");
  assert.strictEqual(Core.matchesEpisode("The.Show.S03.1080p.WEB-DL", 2, 3), false, "other season pack");
  assert.strictEqual(Core.matchesEpisode("The.Show.S02E01-E05.1080p", 2, 3), true, "multi-episode file");
  assert.strictEqual(Core.matchesEpisode("The Show 2x03 720p", 2, 3), true);
  assert.strictEqual(Core.matchesEpisode("The Show 1080p", 2, 3), null);
  assert.strictEqual(Core.matchesEpisode("The.Show.S02.Complete\nThe.Show.S02E03.mkv", 2, 3), true, "pack plus file name");
  assert.strictEqual(Core.matchesEpisode("The.Show.S02.Complete\nThe.Show.S02E07.mkv", 2, 3), false);
});

const meta = {
  id: "tt1", type: "series", name: "Show",
  videos: [
    { id: "tt1:0:1", season: 0, episode: 1, name: "Special" },
    { id: "tt1:1:2", season: 1, episode: 2, name: "B" },
    { id: "tt1:1:1", season: 1, episode: 1, name: "A" },
    { id: "tt1:2:1", season: 2, episode: 1, name: "C", released: "2020-01-01T00:00:00.000Z" },
    { id: "tt1:2:2", season: 2, episode: 2, name: "D", released: "2099-01-01T00:00:00.000Z" }
  ]
};
t("next episode", () => {
  assert.strictEqual(Core.episodes(meta)[0].id, "tt1:1:1");
  assert.strictEqual(Core.episodes(meta).slice(-1)[0].season, 0, "specials last");
  assert.strictEqual(Core.nextEpisode(meta, 1, 1).id, "tt1:1:2");
  assert.strictEqual(Core.nextEpisode(meta, 1, 2).id, "tt1:2:1", "crosses into the next season");
  assert.strictEqual(Core.nextEpisode(meta, 2, 1, Date.parse("2026-12-15")), null, "unreleased episode is not next");
  assert.strictEqual(Core.nextEpisode(meta, 0, 1), null);
  assert.deepStrictEqual(Core.parseVideoId("tt1:2:3"), { base: "tt1", season: 2, episode: 3 });
});

// ---------------------------------------------------------------- ranking
const S = (name, title, extra = {}) => ({ name, title, url: "http://x/" + encodeURIComponent(title), ...extra });
t("ranking for an episode", () => {
  const list = [
    S("[RD+] Torrentio\n4k", "The.Show.S02E03.2160p.ITA.WEB-DL 🇮🇹\n💾 6.1 GB"),
    S("[RD+] Torrentio\n1080p", "The.Show.S02E04.1080p.WEB-DL-NTb\n💾 1.9 GB"),
    S("[RD+] Torrentio\n4k DV", "The.Show.S02E03.2160p.DV.WEB-DL.DDP5.1-FLUX\n💾 9 GB"),
    S("[RD download] Torrentio\n1080p", "The.Show.S02E03.1080p.WEB-DL-GRP\n💾 2 GB"),
    S("[RD+] Torrentio\n1080p", "The.Show.S02E03.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb\n💾 2.4 GB"),
    S("[RD+] Torrentio\n4k", "The.Show.S02E03.2160p.BluRay.REMUX.HEVC.TrueHD.7.1.Atmos-FGT\n💾 60 GB"),
    S("[RD+] Torrentio\n4k HDR", "The.Show.S02E03.2160p.WEB-DL.DDP5.1.HDR.H.265-NTb\n💾 8 GB"),
    { name: "Torrentio", title: "The.Show.S02E03.1080p", infoHash: "abc" }
  ];
  const r4k = Core.rank(list, { maxRes: 2160, lang: "en", season: 2, episode: 3 });
  const titles = r4k.map((x) => x.s.title.split("\n")[0]);
  assert.strictEqual(titles[0], "The.Show.S02E03.2160p.WEB-DL.DDP5.1.HDR.H.265-NTb", "4K HDR10 English wins on a 4K TV");
  assert.strictEqual(titles[1], "The.Show.S02E03.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb");
  const bad = r4k.filter((x) => x.r.reject).map((x) => x.r.reject);
  assert.ok(bad.includes("file is a different episode"));
  assert.ok(bad.some((b) => /no direct link/.test(b)));
  assert.ok(r4k.findIndex((x) => /ITA/.test(x.s.title)) > r4k.findIndex((x) => /DV\./.test(x.s.title)), "foreign below Dolby Vision-only");
  assert.ok(r4k.findIndex((x) => /REMUX/.test(x.s.title)) > 1, "TrueHD remux is not picked");

  const r1080 = Core.rank(list, { maxRes: 1080, lang: "en", season: 2, episode: 3 });
  assert.strictEqual(r1080[0].s.title.split("\n")[0], "The.Show.S02E03.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb", "1080p TV picks 1080p");

  const pick = Core.autoPick(r4k, 3);
  assert.strictEqual(pick.length, 3);
  assert.ok(pick.every((x) => !x.r.reject && x.r.cache !== "uncached"), "auto-play skips rejects and uncached when others exist");

  const anyLang = Core.rank(list, { maxRes: 2160, lang: "any", season: 2, episode: 3 });
  assert.ok(anyLang.findIndex((x) => /ITA/.test(x.s.title)) < 3, "language off: ITA 4K back near the top");
});

t("next episode keeps the same release", () => {
  const prev = { name: "[RD+] Torrentio\n1080p", title: "The.Show.S02E03.1080p.WEB-DL-FLUX", behaviorHints: { bingeGroup: "torrentio|1080p|WEB-DL|FLUX" } };
  const list = [
    S("[RD+] Torrentio\n4k", "The.Show.S02E04.2160p.WEB-DL.HDR-NTb", { behaviorHints: { bingeGroup: "torrentio|4k|NTb" } }),
    S("[RD+] Torrentio\n1080p", "The.Show.S02E04.1080p.WEB-DL-FLUX", { behaviorHints: { bingeGroup: "torrentio|1080p|WEB-DL|FLUX" } }),
    S("[RD+] Torrentio\n1080p", "The.Show.S02E04.1080p.WEB-DL.ITA-FLUX", { behaviorHints: { bingeGroup: "torrentio|1080p|ITA|FLUX" } })
  ];
  const r = Core.rank(list, { maxRes: 2160, lang: "en", season: 2, episode: 4, prev });
  assert.strictEqual(r[0].s.behaviorHints.bingeGroup, "torrentio|1080p|WEB-DL|FLUX");
  assert.ok(/same release/.test(r[0].r.reasons.join()));
  // No binge group: release group + resolution still steer it.
  const prev2 = { name: "x", title: "The.Show.S02E03.1080p.WEB-DL-FLUX.mkv" };
  const r2 = Core.rank([S("a", "The.Show.S02E04.1080p.WEB-DL-NTb"), S("b", "The.Show.S02E04.1080p.WEB-DL-FLUX.mkv")], { maxRes: 2160, lang: "en", season: 2, episode: 4, prev: prev2 });
  assert.strictEqual(r2[0].s.name, "b");
  assert.strictEqual(Core.releaseGroup("The.Show.S02E03.1080p.WEB-DL-FLUX.mkv"), "flux");
  assert.strictEqual(Core.releaseGroup("The.Show.S02E03.1080p.WEB-DL"), "");
});

t("audio track", () => {
  const tracks = [
    { type: "VIDEO", index: 0, extra_info: "{}" },
    { type: "AUDIO", index: 1, extra_info: JSON.stringify({ language: "ita", channels: 6 }) },
    { type: "AUDIO", index: 2, extra_info: JSON.stringify({ language: "eng", channels: 6 }) },
    { type: "TEXT", index: 3, extra_info: JSON.stringify({ language: "eng" }) }
  ];
  assert.strictEqual(Core.pickAudioTrack(tracks, "en"), 2);
  assert.strictEqual(Core.pickAudioTrack(tracks, "any"), 1);
  assert.strictEqual(Core.pickAudioTrack(tracks.slice(0, 2), "en"), 1, "no English track: keep the first");
  assert.strictEqual(Core.pickAudioTrack([], "en"), -1);
});

t("cache markers", () => {
  assert.strictEqual(Core.cacheState({ name: "[RD+] Torrentio\n1080p" }), "cached");
  assert.strictEqual(Core.cacheState({ name: "[RD download] Torrentio" }), "uncached");
  assert.strictEqual(Core.cacheState({ name: "[TB+] Torrentio" }), "cached");
  assert.strictEqual(Core.cacheState({ name: "Comet ⚡" }), "cached");
  assert.strictEqual(Core.cacheState({ name: "MediaFusion" }), "unknown");
});

// ---------------------------------------------------------------- build + sign
(async () => {
  const store = require(path.join(root, "src/core/store"));
  store.init(process.env.NUVIO_DATA_DIR);
  const basic = require(path.join(root, "src/platforms/nuvio-basic"));
  basic.init({ store, userDataDir: process.env.NUVIO_DATA_DIR });

  // Starts from the older-Samsung addon list, cleans and dedupes links.
  await store.setSettings({ orsay: { streamAddons: ["https://torrentio.strem.fun/rd=KEY/manifest.json"], relayMode: "worker", relayUrl: "http://relay.example.workers.dev", key: "k1" } });
  let cfg = await basic.getConfig();
  assert.deepStrictEqual(cfg.streamAddons, ["https://torrentio.strem.fun/rd=KEY/manifest.json"]);
  cfg = await basic.setConfig({ streamAddons: "stremio://comet.example/abc/manifest.json\nhttps://torrentio.strem.fun/rd=KEY/manifest.json\nhttps://torrentio.strem.fun/rd=KEY\nnot-a-link", maxRes: 1080, lang: "en" });
  assert.deepStrictEqual(cfg.streamAddons, ["https://comet.example/abc/manifest.json", "https://torrentio.strem.fun/rd=KEY/manifest.json"]);
  assert.strictEqual(cfg.maxRes, 1080);
  n++; console.log("ok config");

  const out = fs.mkdtempSync(path.join(os.tmpdir(), "nbwgt-"));
  const built = await basic.build(null, out);
  const zip = await JSZip.loadAsync(fs.readFileSync(built.path));
  for (const f of ["config.xml", "index.html", "app.js", "core.js", "style.css", "icon.png", "config.js"]) assert.ok(zip.files[f], `${f} in the WGT`);
  const conf = await zip.files["config.js"].async("string");
  const CFG = new Function(conf + "; return CFG;")();
  assert.strictEqual(CFG.streamAddons.length, 2);
  assert.strictEqual(CFG.maxRes, 1080);
  assert.strictEqual(CFG.relay, "https://relay.example.workers.dev", "Worker relay used over https as a fallback");
  assert.strictEqual(CFG.relayKey, "k1");
  const xml = await zip.files["config.xml"].async("string");
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const appEl = doc.getElementsByTagName("tizen:application")[0];
  assert.strictEqual(appEl.getAttribute("package"), "NuvBasic01");
  assert.ok(/^[A-Za-z0-9]{10}$/.test(appEl.getAttribute("package")), "Tizen package id is 10 alphanumerics");
  assert.strictEqual(appEl.getAttribute("id"), "NuvBasic01.NuvioBasic");
  assert.strictEqual(appEl.getAttribute("required_version"), "4.0");
  assert.ok(/tv\.inputdevice/.test(xml) && /privilege\/internet/.test(xml));
  n++; console.log("ok build", path.basename(built.path), fs.statSync(built.path).size, "bytes");

  // Sign it the way a real install does (author + distributor), with throwaway certificates.
  const src = fs.readFileSync(path.join(root, "src/main.js"), "utf8") + "\nmodule.exports.__t = { signTizenPackageUncached, parseTizenPackageMetadata };";
  const tmpMain = path.join(root, "src", "__test_main_basic.js");
  fs.writeFileSync(tmpMain, src);
  require(path.join(root, "src/net-patch"));
  require(path.join(root, "src/electron-shim"));
  let T;
  try { T = require(tmpMain).__t; } finally { fs.unlinkSync(tmpMain); }
  const p12 = (cn) => {
    const keys = forge.pki.rsa.generateKeyPair(1024);
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey; cert.serialNumber = "01";
    cert.validity.notBefore = new Date(); cert.validity.notAfter = new Date(Date.now() + 864e5);
    cert.setSubject([{ name: "commonName", value: cn }]); cert.setIssuer([{ name: "commonName", value: cn }]);
    cert.sign(keys.privateKey, forge.md.sha256.create());
    const asn = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], "pw", { algorithm: "3des" });
    return Buffer.from(forge.asn1.toDer(asn).getBytes(), "binary").toString("base64");
  };
  const signed = await T.signTizenPackageUncached({ sender: { send() {} } }, built.path, { authorCert: p12("author"), distributorCert: p12("dist"), password: "pw" });
  const sz = await JSZip.loadAsync(fs.readFileSync(signed));
  assert.ok(sz.files["author-signature.xml"] && sz.files["signature1.xml"], "signed with author and distributor signatures");
  const sig = await sz.files["author-signature.xml"].async("string");
  for (const f of ["app.js", "core.js", "config.js", "config.xml"]) assert.ok(sig.includes(`URI="${f}"`), `${f} covered by the signature`);
  const md = await T.parseTizenPackageMetadata(signed);
  assert.deepStrictEqual([md.packageId, md.appId, md.extension], ["NuvBasic01", "NuvBasic01.NuvioBasic", "wgt"]);
  n++; console.log("ok signed", path.basename(signed));

  // Samsung steps for each choice.
  const samsung = require(path.join(root, "src/platforms/samsung"));
  assert.deepStrictEqual(samsung.stepsFor({ app: "legacy" }).map((s) => s.id), ["connect", "cert", "upload", "install", "finish"]);
  assert.ok(/Nuvio Basic/.test(samsung.stepsFor({ app: "basic" })[2].label));
  assert.deepStrictEqual(samsung.stepsFor({ app: "both" }).map((s) => s.id), ["connect", "cert", "upload", "install", "basic", "finish"]);
  assert.deepStrictEqual(samsung.stepsFor({}).map((s) => s.id), ["connect", "cert", "upload", "install", "finish"]);
  n++; console.log("ok steps");

  console.log(`\nNuvio Basic: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
