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

// ---------------------------------------------------------------- account sync
t("progress rows from the Nuvio account", () => {
  const rows = Core.parseProgressRows([
    { content_id: "tt1", content_type: "series", season: 1, episode: 2, position: 600000, duration: 2400000, updated_at: "2026-12-10T10:00:00Z" },
    { content_id: "tt1", content_type: "series", season: 1, episode: 1, position: 2390000, duration: 2400000, last_watched: 1765300000000 },
    { content_id: "tt2:3:4", content_type: "series", position_ms: 100000, duration_ms: 3000000, position: 100, duration: 3000, updated_at: 1797000000 },
    { content_id: "tt9", content_type: "movie", position: 5000000, duration: 5400000, updated_at: "2026-12-11T00:00:00Z" },
    { content_id: "tt8", content_type: "movie", position: 600000, duration: 6000000, updated_at: "2026-12-12T00:00:00Z" },
    { content_id: "tt7", content_type: "movie", position: 10, duration: 30000 }
  ]);
  assert.strictEqual(rows.length, 5, "too-short rows dropped");
  assert.deepStrictEqual([rows[0].videoId, rows[0].key, rows[0].t], ["tt1:1:2", "tt1_s1e2", Date.parse("2026-12-10T10:00:00Z")]);
  assert.deepStrictEqual([rows[2].contentId, rows[2].season, rows[2].episode, rows[2].pos, rows[2].t], ["tt2", 3, 4, 100000, 1797000000000], "old composite id, ms columns win, seconds timestamp");
  const cw = Core.cwFromProgress(rows, { tt8: Date.parse("2026-12-13T00:00:00Z") });
  assert.deepStrictEqual(cw.map((x) => x.videoId), ["tt2:3:4", "tt1:1:2"], "newest per title; finished movie and removed title left out");
  const fin = Core.cwFromProgress(Core.parseProgressRows([{ content_id: "tt1", season: 1, episode: 3, position: 2300000, duration: 2400000, updated_at: 5 }]));
  assert.ok(fin.length === 1 && Core.finished(fin[0]), "finished episode stays, so the next one can be offered");
  const row = Core.pushRow("tt1", "series", 1, 3, 1234.4, 2400000, 99);
  assert.deepStrictEqual(row, { content_id: "tt1", content_type: "series", video_id: "tt1:1:3", season: 1, episode: 3, position: 1234, duration: 2400000, last_watched: 99, progress_key: "tt1_s1e3" });
  assert.deepStrictEqual(Core.pushRow("tt9", "movie", null, null, 5, 6000000, 1).season, null);
});

t("subtitles: asked for by file, and AutoSync against the file's own track", () => {
  assert.strictEqual(Core.subsExtra({ behaviorHints: { videoHash: "8e245d9679d31e12", videoSize: 1234, filename: "Show S01E02 1080p.mkv" } }), "videoHash=8e245d9679d31e12&videoSize=1234&filename=Show%20S01E02%201080p.mkv");
  assert.strictEqual(Core.subsExtra({ behaviorHints: { bingeGroup: "x" } }), "");
  const cues = []; let at = 5000;
  for (let i = 0; i < 600; i++) { const d = 1500 + ((i * 7919) % 2500); cues.push({ s: at, e: at + d, t: "line " + i }); at += d + 300 + ((i * 104729) % 4000); }
  const ref = (scale, off, n, skip) => { const r = []; for (let i = 0; i < cues.length && r.length < n; i++) { if (i % skip === 0) continue; r.push(cues[i].s * scale + off + ((i * 31) % 120) - 60); } return r; };
  let f = Core.syncFit(ref(1, 1700, 12, 5), cues);
  assert.ok(f && f.scale === 1 && Math.abs(f.offset - 1700) <= 80, "plain shift after 12 lines: " + JSON.stringify(f));
  f = Core.syncFit(ref(1, -3200, 30, 3), cues);
  assert.ok(f && Math.abs(f.offset + 3200) <= 80, "subtitles early: " + JSON.stringify(f));
  f = Core.syncFit(ref(25 / 23.976, 900, 300, 4), cues);
  assert.ok(f && Math.abs(f.scale - 25 / 23.976) < 1e-9 && Math.abs(f.offset - 900) <= 80, "25 vs 23.976 fps found: " + JSON.stringify(f));
  assert.strictEqual(Core.syncFit(ref(1, 500, 5, 9), cues), null, "too little reference: wait");
  // A reference from a different cut: lines spaced unlike any of these subtitles.
  const other = []; for (let i = 0; i < 60; i++) other.push(1000 + i * 61000);
  const o = Core.syncFit(other, cues);
  assert.ok(o === null || o.none, "no fit for another cut: " + JSON.stringify(o));
  // Showing: video time -> cue time with shift, stretch and her delay.
  const c = [{ s: 10000, e: 12000, t: "hi" }];
  assert.strictEqual(Core.cueAtSynced(c, 11500, 1500, 1, 0), "hi");
  assert.strictEqual(Core.cueAtSynced(c, 11000, 1500, 1, 0), "", "not yet");
  assert.strictEqual(Core.cueAtSynced(c, 10900, 0, 1, 1000), "", "her delay pushes it later");
  assert.strictEqual(Core.cueAtSynced(c, 10427 + 500, 0, 25 / 23.976, 0), "hi", "stretched");
});

t("phone and Siri commands", () => {
  const c = Core.sayCommand;
  assert.deepStrictEqual(c("Continue"), { t: "continue" });
  assert.deepStrictEqual(c("keep watching on the TV"), { t: "continue" });
  assert.deepStrictEqual(c("pause"), { t: "pause" });
  assert.deepStrictEqual(c("Play"), { t: "resume" });
  assert.deepStrictEqual(c("next episode"), { t: "next" });
  assert.deepStrictEqual(c("stop"), { t: "stop" });
  assert.deepStrictEqual(c("go back 30 seconds"), { t: "seek", by: -30000 });
  assert.deepStrictEqual(c("skip ahead 2 minutes"), { t: "seek", by: 120000 });
  assert.deepStrictEqual(c("Play The Office"), { t: "search", q: "the office" });
  assert.deepStrictEqual(c("watch Severance season 2 episode 3"), { t: "search", q: "severance", season: 2, episode: 3 });
  assert.deepStrictEqual(c("bluey s3e10"), { t: "search", q: "bluey", season: 3, episode: 10 });
  assert.deepStrictEqual(c("the bear show"), { t: "search", q: "the bear" });
  const res = [{ id: "a", name: "The Office (UK)" }, { id: "b", name: "The Office" }, { id: "c", name: "Office Space" }];
  assert.strictEqual(Core.bestMatch(res, "the office").id, "b", "exact title wins");
  assert.strictEqual(Core.bestMatch(res, "office", { c: 1 }).id, "c", "one she's watching wins a close call");
  // The Worker carries its own copy of the same rules.
  const w = fs.readFileSync(path.join(__dirname, "..", "remote", "tv-remote-worker.js"), "utf8");
  const ws = new Function(/function sayCommand[\s\S]*?\n}\n/.exec(w)[0] + "; return sayCommand;")();
  for (const q of ["Continue", "pause", "Play", "go back 30 seconds", "watch Severance season 2 episode 3", "bluey s3e10", "the bear show", "next episode"]) assert.deepStrictEqual(ws(q), c(q), "worker agrees on: " + q);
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
t("sources that carry their own subtitles get a nudge", () => {
  const r = Core.rank([
    S("[RD+] Torrentio\n1080p", "Movie.2024.1080p.BluRay.x264-GROUP\n\uD83D\uDCBE 4.0 GB"),
    S("[RD+] Torrentio\n1080p", "Movie.2024.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX\n\uD83D\uDCBE 4.0 GB")
  ], { maxRes: 1080, lang: "en" });
  assert.ok(/AMZN/.test(r[0].s.title));
});

t("big files and remuxes rank below a normal 1080p", () => {
  const r = Core.rank([
    S("[RD+] Torrentio\n1080p", "Movie.2024.1080p.BluRay.REMUX.AVC.DTS-HD.MA-FGT\n\uD83D\uDCBE 32 GB"),
    S("[RD+] Torrentio\n1080p", "Movie.2024.1080p.WEB-DL.DDP5.1.H.264-FLUX\n\uD83D\uDCBE 4.2 GB")
  ], { maxRes: 1080, lang: "en" });
  assert.ok(/WEB-DL/.test(r[0].s.title));
});

t("ranking: just a good 1080p English source", () => {
  const list = [
    S("[RD+] Torrentio\n4k", "The.Show.S02E03.2160p.ITA.WEB-DL \uD83C\uDDEE\uD83C\uDDF9\n\uD83D\uDCBE 6.1 GB"),
    S("[RD+] Torrentio\n1080p", "The.Show.S02E04.1080p.WEB-DL-NTb\n\uD83D\uDCBE 1.9 GB"),
    S("[RD download] Torrentio\n1080p", "The.Show.S02E03.1080p.WEB-DL-GRP\n\uD83D\uDCBE 2 GB"),
    S("[RD+] Torrentio\n1080p", "The.Show.S02E03.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb\n\uD83D\uDCBE 2.4 GB"),
    S("[RD+] Torrentio\n4k HDR", "The.Show.S02E03.2160p.WEB-DL.DDP5.1.HDR.H.265-NTb\n\uD83D\uDCBE 8 GB"),
    S("[RD+] Torrentio\n720p", "The.Show.S02E03.720p.WEB-DL-NTb\n\uD83D\uDCBE 0.9 GB"),
    S("[RD+] Torrentio\n1080p", "The.Show.S01-S05.COMPLETE.1080p.WEB-DL\n\uD83D\uDCBE 120 GB"),
    { name: "Torrentio", title: "The.Show.S02E03.1080p", infoHash: "abc" }
  ];
  const r = Core.rank(list, { maxRes: 1080, lang: "en", season: 2, episode: 3 });
  const first = (x) => x.s.title.split("\n")[0];
  assert.strictEqual(first(r[0]), "The.Show.S02E03.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb", "plain 1080p wins");
  assert.ok(r[0].r.reasons.includes("2.4 GB"), "size shown: " + r[0].r.reasons);
  assert.deepStrictEqual(r.filter((x) => x.r.reject).map((x) => x.r.reject).sort(), ["no direct link (needs debrid)", "not English"], "only the link-less and the foreign source are ruled out");
  assert.ok(r.findIndex((x) => /S02E04/.test(x.s.title)) > r.findIndex((x) => /720p/.test(x.s.title)), "other-episode file sits low but stays playable");
  assert.ok(r.findIndex((x) => /COMPLETE/.test(x.s.title)) < 3, "multi-season pack is not punished");
  assert.ok(r.findIndex((x) => /ITA/.test(x.s.title)) > r.findIndex((x) => /S02E04/.test(x.s.title)), "foreign at the bottom");
  const r4 = Core.rank(list, { maxRes: 2160, lang: "en", season: 2, episode: 3 });
  assert.ok(/2160p/.test(first(r4[0])), "4K setting picks 4K");
  const pick = Core.autoPick(r, 3);
  assert.strictEqual(pick.length, 3);
  assert.ok(pick.every((x) => !x.r.reject && x.r.cache !== "uncached"));
  assert.strictEqual(Core.sizeOf({ behaviorHints: { videoSize: 3221225472 } }), 3);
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

t("English only: foreign files never start by themselves, titles don't count as languages", () => {
  const L = Core.language;
  assert.strictEqual(L("The.Chi.S01E02.1080p.WEB-DL", ["The Chi"]), "unknown");
  assert.strictEqual(L("The Italian Job (2003) 1080p BluRay", ["The Italian Job"]), "unknown");
  assert.strictEqual(L("The.Italian.Job.2003.iTA.1080p", ["The Italian Job"]), "foreign", "still caught when the release says so");
  assert.strictEqual(L("Show.S01E05.The.French.Exit.1080p.WEB-DL", ["Show", "The French Exit"]), "unknown", "episode name");
  assert.strictEqual(L("Dan.and.Fin.2020.1080p"), "unknown", "names aren't language codes");
  assert.strictEqual(L("Movie.2020.DAN.1080p"), "foreign");
  assert.strictEqual(L("Movie 2020 1080p Korean ENG SUBS"), "foreign", "English subtitles aren't English audio");
  assert.strictEqual(L("Movie 2020 1080p WEB-DL Dutch subs"), "unknown", "foreign subtitles aren't foreign audio");
  assert.strictEqual(L("Movie 1080p\n\uD83C\uDDEC\uD83C\uDDE7 / \uD83C\uDDEE\uD83C\uDDF9"), "multi");
  const only = Core.rank([S("a", "Movie.ITA.1080p"), S("b", "Movie.TRUEFRENCH.1080p")], { maxRes: 1080, lang: "en" });
  assert.strictEqual(Core.autoPick(only, 5).length, 0, "nothing plays when only foreign files exist");
  assert.strictEqual(only.length, 2, "but they're still listed");
  assert.strictEqual(Core.autoPick(Core.rank([S("a", "Movie.ITA.1080p")], { maxRes: 1080, lang: "any" }), 5).length, 1, "Any still plays them");
  const A = (...langs) => langs.map((language, index) => ({ type: "AUDIO", index, extra_info: JSON.stringify({ language }) }));
  assert.strictEqual(Core.foreignAudio(A("ita")), true);
  assert.strictEqual(Core.foreignAudio(A("ita", "eng")), false);
  assert.strictEqual(Core.foreignAudio(A("und")), false);
  assert.strictEqual(Core.foreignAudio(A("")), false);
  assert.strictEqual(Core.foreignAudio(A("notSet", "notSet")), false, "2020 TVs");
  assert.strictEqual(Core.trackLanguage(A("notSet")[0]), "");
  assert.strictEqual(Core.foreignAudio(A("jpn", "")), false);
  assert.strictEqual(Core.foreignAudio([]), false);
});

t("the Classic/Nuvio filter pattern is English only", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../nodejs-project/ui/index.html"), "utf8");
  const pattern = new Function(html.match(/const FOREIGN_FLAGS[^\n]+/)[0] + "\n" + html.match(/const ENGLISH_ONLY[^\n]+/)[0] + "\nreturn ENGLISH_ONLY;")();
  const re = new RegExp(pattern, "i");
  assert.ok(Buffer.byteLength(pattern) <= 500, "Classic keeps 500 bytes: " + Buffer.byteLength(pattern));
  for (const ok of ["Torrentio 1080p\nThe.Chi.S01E02.1080p.WEB-DL", "Torrentio\nMovie.MULTI.ITA.ENG", "Torrentio\nMovie\n\u{1F1EC}\u{1F1E7} / \u{1F1EE}\u{1F1F9}"]) assert.ok(re.test(ok), ok);
  for (const no of ["Torrentio\n1080p\nMovie.ITA.1080p", "Torrentio\nMovie\n\u{1F1EE}\u{1F1F9}", "x\ny\nSerie LATINO 1080p", "Torrentio 1080p Hindi"]) assert.ok(!re.test(no), no);
  if (process.env.PRINT_PATTERN) require("node:fs").writeFileSync(process.env.PRINT_PATTERN, pattern);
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

t("subtitles and versions", () => {
  const cues = Core.parseSubs("\uFEFF1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Hi</i>\r\n\r\n2\r\n01:02:03,040 --> 01:02:04,000\r\nLate line\r\nsecond row\r\n");
  assert.deepStrictEqual(cues, [{ s: 1000, e: 2500, t: "Hi" }, { s: 3723040, e: 3724000, t: "Late line\nsecond row" }]);
  assert.strictEqual(Core.cueAt(cues, 1200), "Hi");
  assert.strictEqual(Core.cueAt(cues, 2600), "");
  assert.strictEqual(Core.cueAt(cues, 3723500), "Late line\nsecond row");
  assert.strictEqual(Core.parseSubs("WEBVTT\n\n00:05.000 --> 00:06.250 align:start\nvtt").length, 1);
  assert.ok(Core.isEnglish("eng") && Core.isEnglish("EN") && !Core.isEnglish("spa"));
  assert.ok(Core.newer("1.2.0", "1.1.9") && Core.newer("1.10.0", "1.9.0") && !Core.newer("1.2.0", "1.2.0") && !Core.newer("", "1.0.0"));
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
  assert.strictEqual(cfg.maxRes, 1080, "1080p by default");
  assert.ok(cfg.extras.every((x) => !x.available), "no debrid key yet: extra scrapers unavailable");
  cfg = await basic.setConfig({ streamAddons: "stremio://comet.example/abc/manifest.json\nhttps://torrentio.strem.fun/rd=KEY/manifest.json\nhttps://torrentio.strem.fun/rd=KEY\nnot-a-link", lang: "en" });
  assert.deepStrictEqual(cfg.streamAddons, ["https://comet.example/abc/manifest.json", "https://torrentio.strem.fun/rd=KEY/manifest.json"]);

  // Extra scrapers from the Torrentio debrid key.
  const KEY = "ABCDEFGHIJKLMNOP1234567890QRSTUV";
  const d = basic.debridFrom([`https://torrentio.strem.fun/sort=qualitysize|qualityfilter=4k|realdebrid=${KEY}/manifest.json`]);
  assert.deepStrictEqual([d.service, d.key], ["realdebrid", KEY]);
  cfg = await basic.setConfig({ streamAddons: [`https://torrentio.strem.fun/sort=qualitysize|realdebrid=${KEY}/manifest.json`] });
  const tdb = cfg.extras.find((x) => x.id === "torrentsdb"), comet = cfg.extras.find((x) => x.id === "comet");
  assert.strictEqual(tdb.url, `https://torrentsdb.com/sort=qualitysize|realdebrid=${KEY}/manifest.json`, "TorrentsDB keeps the Torrentio options");
  const seg = /comet\.elfhosted\.com\/([^/]+)\/manifest\.json$/.exec(comet.url)[1];
  assert.ok(!/[/+]/.test(seg), "Comet config fits in one path segment");
  assert.deepStrictEqual(JSON.parse(Buffer.from(seg, "base64").toString()), { debridService: "realdebrid", debridApiKey: KEY, cachedOnly: true });
  for (let i = 0; i < 200; i++) { const k = require("node:crypto").randomBytes(24).toString("base64").replace(/[^A-Za-z0-9]/g, ""); assert.ok(!/[/+]/.test(basic.cometConfig({ service: "torbox", key: k }))); }
  assert.strictEqual(basic.debridFrom(["https://other.example/abc/manifest.json"]), null);
  cfg = await basic.setConfig({ scrapers: { comet: false } });
  assert.deepStrictEqual(cfg.extras.map((x) => x.on), [true, false], "Comet can be turned off");
  cfg = await basic.setConfig({ scrapers: { comet: true }, streamAddons: ["stremio://comet.example/abc/manifest.json", "https://torrentio.strem.fun/rd=KEY/manifest.json"], maxRes: 1080 });
  n++; console.log("ok config");

  const out = fs.mkdtempSync(path.join(os.tmpdir(), "nbwgt-"));
  const built = await basic.build(null, out);
  const zip = await JSZip.loadAsync(fs.readFileSync(built.path));
  for (const f of ["config.xml", "index.html", "app.js", "core.js", "style.css", "icon.png", "config.js"]) assert.ok(zip.files[f], `${f} in the WGT`);
  const conf = await zip.files["config.js"].async("string");
  const CFG = new Function(conf + "; return CFG;")();
  assert.strictEqual(CFG.streamAddons.length, 2, "no debrid key in these links, so no extra scrapers");
  assert.strictEqual(CFG.maxRes, 1080);
  assert.strictEqual(CFG.relay, "https://relay.example.workers.dev", "Worker relay used over https as a fallback");
  assert.strictEqual(CFG.relayKey, "k1");
  const xml = await zip.files["config.xml"].async("string");
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const appEl = doc.getElementsByTagName("tizen:application")[0];
  assert.strictEqual(appEl.getAttribute("package"), "NuvBasic01");
  assert.ok(/^[A-Za-z0-9]{10}$/.test(appEl.getAttribute("package")), "Tizen package id is 10 alphanumerics");
  assert.strictEqual(appEl.getAttribute("id"), "NuvBasic01.NuvioBasic");
  assert.strictEqual(appEl.getAttribute("required_version"), "3.0", "installs on 2017 (Tizen 3) TVs too");
  for (const f of ["account.js", "qrcode.js", "wordmark.png"]) assert.ok(zip.files[f], `${f} in the WGT`);
  const html = await zip.files["index.html"].async("string");
  assert.ok(zip.files["boot.js"] && html.indexOf("config.js") < html.indexOf("boot.js") && !/src="app\.js"/.test(html), "boot.js loads the app after config.js");
  // The self-update file: complete, the same version, and its scripts compile.
  const bun = basic.bundle();
  assert.strictEqual(bun.version, basic.VERSION);
  for (const f of basic.BUNDLE_FILES) { assert.ok(bun.files[f].length > 100, f); new Function(bun.files[f]); }
  assert.ok(/id="homeRows"/.test(bun.html) && !/<script/.test(bun.html.replace(/<script src="\$WEBAPIS[^>]*><\/script>/, "")), "layout without script tags");
  const bootJs = await zip.files["boot.js"].async("string");
  assert.ok(bootJs.indexOf("'core.js', 'qrcode.js', 'account.js', 'app.js'") > 0 && basic.BUNDLE_FILES.join() === "core.js,qrcode.js,account.js,app.js", "loader and bundle list the same files");
  assert.strictEqual(CFG.nuvio.url, "https://api.nuvio.tv");
  assert.ok(!CFG.nuvio.refresh, "not signed in: no session in the app");
  assert.ok(/^https:\/\/.+workers\.dev$/.test(CFG.remote.url) && /^[a-z0-9]{12}$/.test(CFG.remote.room), "phone remote configured");
  assert.strictEqual(CFG.remote.room, (await basic.getConfig()).room, "remote code stays the same between builds");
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
  assert.deepStrictEqual(samsung.stepsFor({ app: "legacy", openAfter: false }).map((s) => s.id), ["connect", "cert", "upload", "install"]);
  assert.deepStrictEqual(samsung.stepsFor({ app: "none", closeApps: true }).map((s) => s.id), ["connect", "close"]);
  assert.deepStrictEqual(samsung.stepsFor({ app: "none" }).map((s) => s.id), ["connect"]);
  assert.deepStrictEqual(samsung.stepsFor({}).map((s) => s.id), ["connect", "cert", "upload", "install", "finish"]);
  n++; console.log("ok steps");

  // Nuvio account from the phone: the session goes into the app, never back to the phone UI or a backup.
  await store.setSettings({ basic: { ...(await store.getSettings()).basic, nuvio: { refresh: "RT123", email: "m@example.com", profile: 2, profiles: [{ i: 1, name: "Dave" }, { i: 2, name: "Maggie" }] } } });
  const shown = await basic.getConfig();
  assert.deepStrictEqual([shown.nuvio.email, shown.nuvio.profile, shown.nuvio.signedIn, shown.nuvio.refresh], ["m@example.com", 2, true, undefined], "phone sees who, not the session");
  const b3 = await basic.build(shown, out);
  const c3 = new Function((await (await JSZip.loadAsync(fs.readFileSync(b3.path))).files["config.js"].async("string")) + "; return CFG;")();
  assert.deepStrictEqual([c3.nuvio.refresh, c3.nuvio.profile], ["RT123", 2], "session handed to the TV");
  const kept = await basic.setConfig({ ...shown, nuvioProfile: 1, maxRes: 1080 });
  assert.strictEqual(kept.nuvio.profile, 1, "profile pick saved");
  assert.strictEqual((await store.getSettings()).basic.nuvio.refresh, "RT123", "saving other settings keeps the session");
  assert.strictEqual((await basic.nuvioLogout()).nuvio, null);
  n++; console.log("ok nuvio account config");

  // English subtitles default on, and passed to the TV.
  assert.strictEqual((await basic.getConfig()).subs, "eng");
  const b2 = await basic.build({ streamAddons: ["https://x.example/manifest.json"], subs: "off" }, out);
  const c2 = new Function((await (await JSZip.loadAsync(fs.readFileSync(b2.path))).files["config.js"].async("string")) + "; return CFG;")();
  assert.strictEqual(c2.subs, "off");
  assert.strictEqual(c2.version, basic.VERSION);
  n++; console.log("ok subtitle setting");

  // TV Setup update check against a fake GitHub release.
  const http = require("node:http");
  let tag = "v99.0.0";
  const gh = http.createServer((req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ tag_name: tag, published_at: "2026-12-17T00:00:00Z",
    body: "## 99.0.0\n\n- **Big thing.** It does stuff.\n- Small thing.\n\n## 1.0.0\n\n- old", assets: [{ name: "NuvioTizenInstaller.apk", browser_download_url: "http://x/a.apk", size: 1 }, { name: "TVSetup-99.0.0.apk", browser_download_url: "http://x/TVSetup-99.0.0.apk", size: 50000000 }, { name: "nuvio-basic-1.2.0.json" }] })); });
  await new Promise((r) => gh.listen(0, "127.0.0.1", r));
  process.env.TVSETUP_UPDATE_API = `http://127.0.0.1:${gh.address().port}/latest`;
  const verFile = path.join(root, "VERSION"), madeVer = !fs.existsSync(verFile);
  if (madeVer) fs.copyFileSync(path.join(root, "..", "VERSION"), verFile);
  const handlers = new Map();
  require(path.join(root, "src/app-handlers")).register(handlers, { userDataDir: process.env.NUVIO_DATA_DIR, bundledDir: path.join(root, "bundled"), broadcast() {} });
  const h = handlers.get("update:check");
  if (h) {
    let u = await h(null, { force: true });
    assert.strictEqual(u.available, true);
    assert.strictEqual(u.version, "99.0.0");
    assert.strictEqual(u.apkUrl, "http://x/a.apk", "picks the release's main APK");
    assert.ok(/^- \*\*Big thing\.\*\* It does stuff\.\n- Small thing\.$/.test(u.notes), "notes are just this version's section: " + JSON.stringify(u.notes));
    tag = "v0.0.1";
    u = await h(null, { force: true });
    assert.strictEqual(u.available, false, "older release is not an update");
    n++; console.log("ok TV Setup update check");
  } else console.log("skip update check: handlers not reachable");
  if (madeVer) fs.unlinkSync(verFile);
  gh.close();

  console.log(`\nNuvio Basic: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
