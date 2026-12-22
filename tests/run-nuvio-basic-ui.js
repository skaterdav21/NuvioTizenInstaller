// Runs the built Nuvio Basic in headless Chrome at 1920x1080 against a mock addon, presses remote keys,
// and checks what plays: the right episode, English over Italian, fallback when a link is dead, and the
// next episode from the same release. Screenshots go to argv[2]. Needs Playwright and test videos
// (NB_MEDIA dir with v/*.mp4 and img/*), so it runs locally, not in CI.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = (() => { try { return require("playwright"); } catch { return require("/opt/npm-tools/node_modules/playwright"); } })();
const root = path.join(__dirname, "..", "nodejs-project");
const JSZip = require(path.join(root, "node_modules/jszip"));
const MEDIA = process.env.NB_MEDIA || "/home/claude/nbmock";
const OUT = process.argv[2] || "/tmp/nbshots";
fs.mkdirSync(OUT, { recursive: true });

const hits = [];
let base = "";
const img = (f) => `${base}/img/${f}`;
const tio = (q, t, file, bg, extra = {}) => ({ name: `[RD+] Torrentio\n${q}`, title: `${t}\n💾 2.1 GB ⚙️ ThePirateBay`, url: `${base}/v/${file}.mp4`, behaviorHints: { ...(bg ? { bingeGroup: bg } : {}), filename: `${t.split("\n")[0]}.mkv`, videoSize: 2254857830 }, ...extra });

function routes(u) {
  if (u === "/catalog/movie/top.json") return { metas: [{ id: "tt9", type: "movie", name: "Test Movie", poster: img("p0.jpg"), background: img("bg2.jpg"), description: "A movie for testing.", releaseInfo: "2024", imdbRating: "7.1" }]
    .concat([1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ id: "tt9" + i, type: "movie", name: "Movie " + i, poster: img(`p${i}.jpg`), background: img("bg2.jpg"), description: "Filler." }))) };
  if (u === "/catalog/series/top.json") return { metas: [{ id: "tt1", type: "series", name: "Test Show", poster: img("p10.jpg"), background: img("bg0.jpg"), description: "A show about picking the right file.", releaseInfo: "2023-", imdbRating: "8.4", genres: ["Drama", "Mystery"] },
    { id: "tt2", type: "series", name: "Other Show", poster: img("p11.jpg"), background: img("bg1.jpg"), description: "Another one." }] };
  if (/^\/catalog\/(movie|series)\/top\/search=/.test(u)) return { metas: /series/.test(u) ? [{ id: "tt1", type: "series", name: "Test Show", poster: img("p10.jpg") }] : [{ id: "tt9", type: "movie", name: "Test Movie", poster: img("p0.jpg") }] };
  if (u === "/meta/series/tt1.json") return { meta: { id: "tt1", type: "series", name: "Test Show", poster: img("p10.jpg"), background: img("bg0.jpg"), description: "A show about picking the right file. Nuvio Legacy kept grabbing the wrong episode and the Italian release.", releaseInfo: "2023-", imdbRating: "8.4", runtime: "52 min", genres: ["Drama", "Mystery"],
    videos: [1, 2, 3].map((e) => ({ id: `tt1:1:${e}`, season: 1, episode: e, name: ["The Wrong File", "Same Release", "Finale"][e - 1], overview: "Episode overview text that runs a couple of lines so the layout can be checked properly on a big screen.", thumbnail: img(`t${e - 1}.jpg`), released: "2023-01-0" + e + "T00:00:00.000Z" }))
      .concat([{ id: "tt1:2:1", season: 2, episode: 1, name: "Next Season", thumbnail: img("t3.jpg"), released: "2024-01-01T00:00:00.000Z" }, { id: "tt1:0:1", season: 0, episode: 1, name: "Special", released: "2023-06-01T00:00:00.000Z" }]) } };
  if (u === "/meta/movie/tt9.json") return { meta: { id: "tt9", type: "movie", name: "Test Movie", poster: img("p0.jpg"), background: img("bg2.jpg"), description: "A movie for testing.", releaseInfo: "2024", runtime: "1h 50m" } };
  if (u === "/stream/series/tt1:1:1.json") return { streams: [
    tio("4k", "Test.Show.S01E01.2160p.ITA.WEB-DL 🇮🇹", "ita", "tio|4k|ITA"),
    tio("1080p", "Test.Show.S01E02.1080p.WEB-DL-NTb", "wrong", "tio|1080p|NTb"),
    tio("1080p", "Test.Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-NTb", "dead", "tio|1080p|NTb"),
    tio("1080p", "Test.Show.S01E01.1080p.AMZN.WEB-DL-FLUX", "s1e1_flux", "tio|1080p|FLUX")
  ] };
  if (u === "/stream/series/tt1:1:2.json") return { streams: [
    tio("1080p", "Test.Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-NTb", "s1e2_ntb", "tio|1080p|NTb"),
    tio("1080p", "Test.Show.S01E02.1080p.AMZN.WEB-DL-FLUX", "s1e2_flux", "tio|1080p|FLUX")
  ] };
  if (u === "/stream/series/tt1:1:3.json") return { streams: [tio("1080p", "Test.Show.S01E03.1080p.AMZN.WEB-DL-FLUX", "s1e3_flux", "tio|1080p|FLUX")] };
  if (u === "/stream/movie/tt9.json") return { streams: [tio("1080p", "Test.Movie.2024.1080p.WEB-DL-GRP", "movie", "")] };
  if (u === "/stream/movie/tt91.json") return { streams: [tio("1080p", "Movie.1.ITA.1080p.WEB-DL-GRP", "movie", ""), tio("1080p", "Movie.1.TRUEFRENCH.1080p-GRP", "movie", "")] };
  if (u === "/stream/movie/tt92.json") return { streams: [tio("1080p", "Movie.2.1080p.WEB-DL-AAA", "ita", ""), tio("1080p", "Movie.2.1080p.WEBRip-BBB", "movie", "")] };
  if (/^\/stream\//.test(u)) return { streams: [] };
  if (/^\/slow\/stream\//.test(u)) return "SLOW";
  if (/^\/subs\/subtitles\//.test(u)) return { subtitles: [{ id: "1", lang: "spa", url: `${base}/srt/es.srt` }, { id: "2", lang: "eng", url: `${base}/srt/en.srt` }] };
  if (u === "/meta/series/tt2.json") return { meta: { id: "tt2", type: "series", name: "Other Show", poster: img("p11.jpg"), background: img("bg1.jpg"), description: "Another one.",
    videos: [1, 2].map((e) => ({ id: `tt2:1:${e}`, season: 1, episode: e, name: ["Pilot", "Second"][e - 1], released: "2022-01-0" + e + "T00:00:00.000Z" })) } };
  if (u === "/gh/latest") return release;
  if (u === "/bundle.json") return selfUpdate;
  return null;
}

// Self-update mocks: first a release without the bundle (the old "run TV Setup" notice), later one with it.
let release = { tag_name: "v99.0.0", assets: [{ name: "TVSetup-99.0.0.apk" }, { name: "nuvio-basic-9.9.9.json" }] };
let selfUpdate = null;

// Nuvio account and phone remote mocks.
const acct = { polls: 0, pushes: [], watched: [], states: [], mailbox: { n: 0, cmd: null, at: 0 }, waiting: [], approved: false };
function post(u, body, req, res) {
  const send = (j, st = 200) => { res.writeHead(st, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); res.end(JSON.stringify(j)); };
  if (u === "/auth/v1/signup") return send({ access_token: "anon.e30.x", refresh_token: "anonR" });
  if (u === "/rest/v1/rpc/start_tv_login_session") return send({ code: "ABC123", web_url: "https://nuvio.tv/tv-login?code=ABC123", poll_interval_seconds: 1, expires_in_seconds: 300 });
  if (u === "/rest/v1/rpc/poll_tv_login_session") return send({ status: ++acct.polls > 1 && acct.approved ? "approved" : "pending" });
  const tok = "h." + Buffer.from(JSON.stringify({ sub: "u1", email: "maggie@example.com", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url") + ".s";
  if (u === "/functions/v1/tv-logins-exchange" || /grant_type=refresh_token/.test(req.url)) return send({ access_token: tok, refresh_token: "R2" });
  if (u === "/rest/v1/rpc/sync_pull_profiles") return send([{ profile_index: 1, name: "Maggie" }, { profile_index: 2, name: "Kids" }]);
  if (u === "/rest/v1/rpc/sync_pull_watch_progress") return send([{ content_id: "tt2", content_type: "series", season: 1, episode: 1, position: 2390000, duration: 2400000, updated_at: new Date().toISOString() }]);
  if (u === "/rest/v1/rpc/sync_push_watch_progress") { acct.pushes.push(body); return send(null); }
  if (u === "/rest/v1/rpc/sync_push_watched_items") { acct.watched.push(body); return send(null); }
  if (u === "/rest/v1/rpc/sync_delete_watch_progress") return send(null);
  if (u === "/api/state") { acct.states.push(body); return send({ ok: true }); }
  return send({ error: "no mock" }, 404);
}
function queueCmd(cmd) {
  acct.mailbox = { n: acct.mailbox.n + 1, cmd, at: Date.now() };
  for (const w of acct.waiting.splice(0)) w();
}

function serve(appDir) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const u = decodeURIComponent(req.url.split("?")[0]);
      hits.push(u);
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, apikey, Authorization");
      if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
      if (req.method === "POST") { let b = ""; req.on("data", (c) => b += c); req.on("end", () => { let j = null; try { j = JSON.parse(b); } catch {} post(u, j, req, res); }); return; }
      if (u === "/api/wait") {
        const after = +new URL(req.url, "http://x").searchParams.get("after");
        const answer = () => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(acct.mailbox.n > after ? { n: acct.mailbox.n, cmd: acct.mailbox.cmd, age: Date.now() - acct.mailbox.at } : { n: acct.mailbox.n })); };
        if (acct.mailbox.n > after) return answer();
        const w = () => { clearTimeout(t); answer(); };
        const t = setTimeout(() => { acct.waiting = acct.waiting.filter((x) => x !== w); answer(); }, 3000);
        acct.waiting.push(w);
        return;
      }
      const j = routes(u);
      if (u.startsWith("/srt/")) { res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("1\r\n00:00:00,300 --> 00:02:30,000\r\n<i>Hello from subtitles</i>\r\n"); }
      if (j === "SLOW") { setTimeout(() => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ streams: [] })); }, 15000); return; }
      if (j) { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(j)); }
      let file = null;
      if (u.startsWith("/v/") || u.startsWith("/img/")) file = path.join(MEDIA, u);
      else if (u.startsWith("/app/")) file = path.join(appDir, u.slice(5));
      if (file && fs.existsSync(file)) {
        const data = fs.readFileSync(file);
        const type = { ".mp4": "video/mp4", ".jpg": "image/jpeg", ".png": "image/png", ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[path.extname(file)] || "application/octet-stream";
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
        if (m) {
          const a = +m[1], b = m[2] ? +m[2] : data.length - 1;
          res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${a}-${b}/${data.length}`, "Accept-Ranges": "bytes", "Content-Length": b - a + 1 });
          return res.end(data.subarray(a, b + 1));
        }
        res.writeHead(200, { "Content-Type": type, "Content-Length": data.length, "Accept-Ranges": "bytes" });
        return res.end(data);
      }
      res.writeHead(404); res.end();
    });
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
}

async function zip0(file) { return (await JSZip.loadAsync(fs.readFileSync(file))).files["config.js"].async("string"); }

(async () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "nbapp-"));
  const server = await serve(appDir);
  base = `http://127.0.0.1:${server.address().port}`;

  // Build the real WGT with this mock as the only addon, and unpack it to serve.
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nbui-"));
  const store = require(path.join(root, "src/core/store")); store.init(dataDir);
  const basic = require(path.join(root, "src/platforms/nuvio-basic")); basic.init({ store, userDataDir: dataDir });
  const cat = (name, type) => ({ name, addon: base, type, id: "top" });
  const built = await basic.build({ streamAddons: [`${base}/manifest.json`, `${base}/slow/manifest.json`], metaAddon: base, catalogs: [cat("Popular Movies", "movie"), cat("Popular Series", "series")], maxRes: 1080, subsAddon: `${base}/subs`, updateUrl: `${base}/gh/latest`, nuvioUrl: base, remoteUrl: "https://placeholder.invalid", room: "testroom1234" }, dataDir);
  // The remote's mailbox is this mock too (the builder only takes https links, so swap it in after).
  const cfgJs = await zip0(built.path);
  fs.writeFileSync(path.join(appDir, "config.js"), cfgJs.replace("https://placeholder.invalid", base));
  const zip = await JSZip.loadAsync(fs.readFileSync(built.path));
  for (const f of Object.keys(zip.files)) if (f !== "config.js") fs.writeFileSync(path.join(appDir, f), await zip.files[f].async("nodebuffer"));

  const browser = await chromium.launch({ ...(fs.existsSync("/usr/bin/google-chrome") ? { executablePath: "/usr/bin/google-chrome" } : {}), args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const K = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 10009, blue: 406, red: 403 };
  const key = async (k, wait = 250) => { await page.evaluate((c) => document.dispatchEvent(new KeyboardEvent("keydown", { keyCode: c, bubbles: true })), K[k] || k); await page.waitForTimeout(wait); };
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + ".png") });
  const playing = () => page.evaluate(() => ({ active: Play.active, src: document.getElementById("h5video").currentSrc || "", first: Play.firstTime, video: Play.video && Play.video.id, upnext: !!Play.upNext }));
  const waitFor = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { const r = await fn(); if (r) return r; await page.waitForTimeout(200); } throw new Error("timed out waiting"); };

  await page.goto(`${base}/app/index.html`);
  await page.waitForSelector("#homeRowsc0_0.focus");
  await page.waitForTimeout(800);
  await shot("01-home");

  // Series row, open Test Show.
  await key("down"); await page.waitForTimeout(500);
  await shot("02-home-series-row");
  await key("ok", 1200);
  await shot("03-detail");
  const btn = await page.evaluate(() => document.querySelector("#dBtns .btn.focus").textContent);
  assert.ok(/Play S1 E1/.test(btn), "detail offers S1 E1: " + btn);

  // Episode list view.
  await key("down"); await key("down", 500);
  await shot("04-detail-episodes");
  await key("up"); await key("up");

  // Play: dead link first in rank, must fall back to the FLUX release, never the ITA or wrong-episode file.
  const t0 = Date.now();
  await key("ok", 300);
  await shot("05-finding-source");
  const p1 = await waitFor(async () => { const p = await playing(); return p.first && p.src ? p : null; });
  assert.ok(/s1e1_flux/.test(p1.src), "fell back to the working English S1E1: " + p1.src);
  assert.ok(hits.includes("/v/dead.mp4"), "tried the top-ranked link first");
  const waited = Date.now() - t0;
  assert.ok(waited < 12000, "didn't wait for the 15 s scraper: " + waited + " ms");
  console.log("ok started in", waited, "ms with one scraper hanging");
  await page.waitForTimeout(700);
  const picked = await page.evaluate(() => document.getElementById("picked").className + "|" + document.getElementById("picked").innerText.replace(/\s+/g, " "));
  assert.ok(/^\|/.test(picked) && /Switched to the next best source/.test(picked) && /1080p · 2\.1 GB/.test(picked) && /English \(online\) subtitles/.test(picked) && /picked from 3 sources/.test(picked), "confirmation card: " + picked);
  console.log("ok card:", picked.slice(1));
  const sub = await page.evaluate(() => document.getElementById("subs").textContent);
  assert.strictEqual(sub, "Hello from subtitles", "English subtitles on by default");
  await shot("05b-picked-card-subs");
  await key(404, 300);
  assert.strictEqual(await page.evaluate(() => document.getElementById("subs").textContent), "", "Green turns them off");
  await key(404, 600);
  assert.strictEqual(await page.evaluate(() => Play.subLabel(Play.sub)), "English (online)", "and back on");
  console.log("ok English subtitles on by default, Green cycles");
  const subReq = hits.filter((h) => /^\/subs\/subtitles\//.test(h));
  assert.ok(subReq.some((h) => /videoSize=2254857830&filename=.+\.mkv\.json$/.test(h)), "subtitles asked for this exact file: " + subReq.join(", "));
  console.log("ok subtitles requested for the exact file:", subReq[subReq.length - 1]);
  // Subtitle timing: Down opens it, Right twice = 0.5 s later, OK closes without pausing; kept for the episode.
  await key("down", 300);
  assert.strictEqual(await page.evaluate(() => document.getElementById("picked").className), "timing", "timing panel opens");
  await key("right", 150); await key("right", 300);
  const tm = await page.evaluate(() => ({ d: Subs.delay, txt: document.getElementById("picked").textContent, saved: Subs.savedDelay() }));
  assert.ok(tm.d === 500 && tm.saved === 500 && /later 0\.50 s/.test(tm.txt), "timing moved and saved: " + JSON.stringify(tm));
  await key("ok", 300);
  assert.deepStrictEqual(await page.evaluate(() => [document.getElementById("picked").className, Play.paused]), ["hidden", false], "OK closes the panel, doesn't pause");
  await page.evaluate(() => Subs.setDelay(0));
  console.log("ok subtitle timing panel");
  // AutoSync inside the app: a reference 2.4 s later than these subtitles moves them, and says so.
  const as = await page.evaluate(() => {
    const cues = []; let t = 5000;
    for (let i = 0; i < 200; i++) { cues.push({ s: t, e: t + 1800, t: "l" + i }); t += 2100 + ((i * 7919) % 3000); }
    Subs.cues = cues; Subs.off = 0; Subs.scale = 1; Subs.synced = false;
    Subs.ref = cues.slice(10, 22).map((c) => c.s + 2400);
    Subs.evaluate();
    return { off: Subs.off, synced: Subs.synced, toast: document.getElementById("toast").textContent, label: Play.subLabel(Play.sub) };
  });
  assert.ok(Math.abs(as.off - 2400) <= 100 && as.synced && /lined up/.test(as.toast) && /synced/.test(as.label), "AutoSync applied: " + JSON.stringify(as));
  console.log("ok AutoSync shifted the subtitles", as.off, "ms:", as.toast);
  const osdSrc = await page.evaluate(() => document.getElementById("osdSrc").textContent);
  assert.ok(/1080p {2}· {2}2\.1 GB {2}· {2}Torrentio/.test(osdSrc), "size shown on the player: " + osdSrc);
  assert.ok(!hits.includes("/v/ita.mp4") && !hits.includes("/v/wrong.mp4"), "never touched the Italian or wrong-episode file");
  console.log("ok S1E1 plays FLUX after the dead NTb link; ITA and wrong-episode untouched");
  await key("ok", 400); // pause shows OSD
  await shot("06-player-paused-osd");
  await key("ok", 300);

  // Let it end: up next countdown, then OK plays S1E2 from the same release (FLUX), not NTb.
  await waitFor(async () => (await playing()).upnext, 20000);
  await page.waitForTimeout(400);
  await shot("07-up-next");
  await key("ok", 300);
  const p2 = await waitFor(async () => { const p = await playing(); return p.first && /s1e2/.test(p.src) ? p : null; });
  assert.ok(/s1e2_flux/.test(p2.src), "next episode stayed on the FLUX release: " + p2.src);
  assert.strictEqual(p2.video, "tt1:1:2");
  console.log("ok next episode S1E2 from the same release");

  // A 130 s episode whose "ended" event never comes: the countdown card shows in the last 20 s and
  // S1E3 starts on its own, with no key press.
  await page.evaluate(() => { const v = document.getElementById("h5video"); v.src = v.currentSrc.replace("s1e2_flux", "s1e2_long"); v.play(); });
  await page.waitForFunction(() => document.getElementById("h5video").duration > 100);
  await page.evaluate(() => { const v = document.getElementById("h5video"); Play.dur = v.duration * 1000; v.onended = null; v.currentTime = v.duration - 14; });
  await waitFor(async () => (await playing()).upnext, 8000);
  await page.waitForTimeout(1200);
  const card = await page.evaluate(() => document.getElementById("upnext").textContent);
  assert.ok(/^\d+Next episodeS1 E3/.test(card), "countdown card: " + card);
  await shot("07b-up-next-countdown");
  const p3 = await waitFor(async () => { const p = await playing(); return p.first && /s1e3/.test(p.src) ? p : null; }, 30000);
  assert.strictEqual(p3.video, "tt1:1:3");
  console.log("ok S1E3 started by itself after the countdown, without an ended event");
  await page.waitForTimeout(1500);

  // Back out mid-episode: Continue Watching should show S1 E2 with progress.
  await key("back", 600);
  await shot("08-detail-after");
  const resume = await page.evaluate(() => document.querySelector("#dBtns .btn").textContent);
  assert.ok(/S1 E3/.test(resume), "detail now offers S1 E3: " + resume);
  await key("back", 800);
  await shot("09-home-continue");
  const cw = await page.evaluate(() => document.querySelector("#homeRowsr0 .rt").textContent + " | " + document.querySelector("#homeRowsc0_0 .badge").textContent);
  assert.ok(/Continue Watching \| S1 E3/.test(cw), cw);
  console.log("ok Continue Watching:", cw);

  // Source list for an episode (Blue on an episode).
  await key("ok", 1200);
  await key("down"); await key("down", 400);
  await key("blue", 1200);
  await shot("10-sources");
  const firstSrc = await page.evaluate(() => [document.querySelector(".src .q").textContent, document.querySelector(".src .f").textContent]);
  assert.ok(/1080p2\.1 GB/.test(firstSrc[0]), "size in the source list: " + firstSrc[0]);
  console.log("ok sources:", firstSrc.join(" | "));
  await key("back"); await key("back"); await key("back", 600);

  // Search and settings from the top bar.
  await key("up"); await key("up"); await key("up", 300);
  await key("right"); await key("ok", 400);
  for (const k of [84, 69, 83]) await key(k, 120);
  await page.waitForTimeout(1500);
  await shot("11-search");
  await key("up"); await key("up"); await key("up"); await key("up", 300);
  await key("right"); await key("ok", 500);
  await shot("12-settings");
  const upd = await page.evaluate(() => document.getElementById("setList").textContent);
  assert.ok(/Update ready: Nuvio Basic 9\.9\.9/.test(upd), "update shown in Settings: " + upd);
  console.log("ok update notice in Settings");

  // ---- Nuvio account: sign in with the QR code, then Continue Watching comes from the account.
  const at = await page.evaluate(() => Settings.items.map((x) => x.id).indexOf("signin"));
  assert.ok(at >= 0 && at <= 1, "Sign in is at the top of Settings");
  await page.evaluate((i) => { Top.leave(); Settings.f = i; Settings.paint(); }, at);
  await key("ok", 1500);
  await page.waitForSelector("#signinBody .si-qr img");
  const code = await page.evaluate(() => document.querySelector(".si-code").textContent);
  assert.strictEqual(code, "ABC123");
  await shot("13-signin-qr");
  acct.approved = true;
  await waitFor(() => page.evaluate(() => Account.on() && App.top() === "settings"), 15000);
  console.log("ok signed in with the QR code");
  await waitFor(() => page.evaluate(() => { const c = Store.cw(); return c.some((e) => e.id === "tt2" && e.upNext && e.episode === 2); }), 15000);
  await shot("14-settings-signed-in");
  const sset = await page.evaluate(() => document.getElementById("setList").textContent);
  assert.ok(/maggie@example\.com/.test(sset) && /Profile/.test(sset), "account in Settings: " + sset.slice(0, 200));
  await key("back", 300); await key("back", 900);
  // The row redraws once the remote has been still for a moment.
  const rowText = () => page.evaluate(() => Array.prototype.map.call(document.querySelectorAll("#homeRowsr0 .card"), (c) => c.textContent).join(" | "));
  await waitFor(async () => /Other Show.*Next: S1 E2/.test(await rowText()), 8000).catch(() => {});
  const cwRow = await rowText();
  assert.ok(/Other Show.*Next: S1 E2/.test(cwRow), "finished episode on another device shows the next one: " + cwRow);
  await shot("15-home-account-cw");
  console.log("ok account Continue Watching:", cwRow);

  // ---- Phone remote: "play Test Movie" from the phone; progress goes back to the account.
  queueCmd({ t: "play", id: "tt9", type: "movie", name: "Test Movie", from: "From your phone" });
  const pm = await waitFor(async () => { const p = await playing(); return p.first && /movie/.test(p.src) ? p : null; }, 20000);
  assert.ok(pm.active);
  console.log("ok phone remote started Test Movie");
  await page.evaluate(() => { document.getElementById("h5video").currentTime = 60; });
  await page.waitForTimeout(1500);
  queueCmd({ t: "pause" });
  await waitFor(() => page.evaluate(() => Play.paused), 8000);
  console.log("ok phone remote paused it");
  await page.waitForTimeout(700);
  const pz = await page.evaluate(() => ({ cls: document.getElementById("paused").className, txt: document.getElementById("pzInfo").textContent }));
  assert.ok(pz.cls === "info" && /You're watching/.test(pz.txt) && /Test Movie/.test(pz.txt), "Nuvio-style pause screen: " + JSON.stringify(pz));
  await shot("16-remote-paused");
  queueCmd({ t: "stop" });
  await waitFor(() => page.evaluate(() => !Play.active), 8000);
  await waitFor(async () => acct.pushes.some((b) => b.p_entries.some((e) => e.content_id === "tt9")), 8000);
  const pushed = acct.pushes.find((b) => b.p_entries.some((e) => e.content_id === "tt9"));
  assert.ok(pushed.p_profile_id === 1 && /^[0-9a-f-]{36}$/.test(pushed.p_origin_client_id), "push carries profile and client id");
  console.log("ok progress pushed to the account:", JSON.stringify(pushed.p_entries.find((e) => e.content_id === "tt9")));
  await waitFor(async () => acct.states.some((s) => (s.cw || []).some((e) => e.name === "Other Show")), 8000);
  console.log("ok phone page gets Continue Watching from the TV");

  // ---- Search: QR code to type on the phone; the text shows up on the TV as it's typed.
  queueCmd({ t: "type", q: "test" });
  await waitFor(() => page.evaluate(() => App.top() === "search" && Search.q === "TEST"), 8000);
  const sp = await page.evaluate(() => ({ qr: !!document.querySelector("#sPhone img"), q: document.getElementById("sQuery").textContent }));
  assert.ok(sp.qr && sp.q === "TEST", "search QR and phone typing: " + JSON.stringify(sp));
  await page.waitForTimeout(1800);
  await shot("18-search-phone-typing");
  console.log("ok typing from the phone fills Search");

  assert.deepStrictEqual(errors, [], "no script errors: " + errors.join("\n"));

  // ---- English only: foreign-only titles don't start, and a file that turns out to be Italian is skipped.
  await page.evaluate(() => { Play.close(); Play.start({ id: "tt91", type: "movie", name: "Movie 1" }, null, {}); });
  await waitFor(() => page.evaluate(() => /No English source found \(2 in other languages\)/.test(document.body.innerText)), 15000);
  assert.strictEqual((await playing()).active, false, "foreign-only movie must not start");
  await page.evaluate(() => {
    const real = H5.tracks;
    H5.tracks = function () { return Play.ci === 0 ? [{ type: "AUDIO", index: 1, extra_info: '{"language":"ita"}' }] : [{ type: "AUDIO", index: 1, extra_info: '{"language":"eng"}' }]; };
    window.__undoTracks = () => { H5.tracks = real; };
    Play.start({ id: "tt92", type: "movie", name: "Movie 2" }, null, {});
  });
  const eng = await waitFor(async () => { const p = await playing(); return p.active && p.first && p; }, 25000);
  assert.ok(/movie\.mp4/.test(eng.src), "skipped the file with Italian audio: " + eng.src);
  await page.evaluate(() => { window.__undoTracks(); Play.close(); });
  console.log("ok English only: foreign-only title refused, mislabelled Italian file skipped");

  // ---- A Samsung-like player: track switches before PLAYING are ignored without an error, the file starts on
  // its Italian track, and the first switch gets undone once (as after a resume).
  const av = await page.evaluate(() => new Promise((done) => {
    const s = { state: "NONE", cur: 1, calls: [], undo: true }; let L = {}, t = null, ms = 0;
    window.__av = s;
    const lang = (l) => JSON.stringify({ language: l });
    window.webapis = { avplay: {
      getState: () => s.state, open: () => { s.state = "IDLE"; }, close: () => { clearInterval(t); s.state = "NONE"; }, stop: () => { clearInterval(t); s.state = "IDLE"; },
      setDisplayRect() {}, setDisplayMethod() {}, setBufferingParam() {}, setSilentSubtitle() {}, suspend() {}, restore() {}, getDuration: () => 5400000,
      setListener: (l) => { L = l; }, prepareAsync: (ok) => { setTimeout(() => { s.state = "READY"; ok(); }, 50); }, seekTo: (m, ok) => { ms = m; if (ok) ok(); },
      pause: () => { s.state = "PAUSED"; }, play: () => { s.state = "PLAYING"; clearInterval(t); t = setInterval(() => { ms += 250; L.oncurrentplaytime(ms); }, 250); },
      getTotalTrackInfo: () => [{ type: "VIDEO", index: 0, extra_info: "{}" }, { type: "AUDIO", index: 1, extra_info: lang("ita") }, { type: "AUDIO", index: 2, extra_info: lang("eng") }],
      getCurrentStreamInfo: () => [{ type: "VIDEO", index: 0 }, { type: "AUDIO", index: s.cur }],
      setSelectTrack: (type, i) => { s.calls.push(s.state + ":" + type + i); if (s.state !== "PLAYING" && s.state !== "PAUSED") return; if (type === "AUDIO") { s.cur = i; if (s.undo) { s.undo = false; setTimeout(() => { s.cur = 1; }, 600); } } }
    } };
    Play.start({ id: "tt92", type: "movie", name: "Movie 2" }, null, {});
    setTimeout(() => {
      const r = { cur: s.cur, calls: s.calls.slice(), keys: document.getElementById("osdKeys").textContent };
      Play.cycleAudio(); r.toggled = s.cur; r.keys2 = document.getElementById("osdKeys").textContent;
      Play.close(); delete window.webapis; done(r);
    }, 6500);
  }));
  assert.strictEqual(av.cur, 2, "really on the English track: " + JSON.stringify(av));
  assert.ok(av.calls.every((c) => /^PLAYING/.test(c)) && /Audio: ENG/.test(av.keys), JSON.stringify(av));
  assert.ok(av.toggled === 1 && /Audio: ITA/.test(av.keys2), "one press of Yellow switches: " + JSON.stringify(av));
  console.log("ok English audio is really playing, and the label matches:", av.calls.join(" "));

  // ---- Self-update: a newer release with the bundle is downloaded, checked, kept, and runs after a restart.
  selfUpdate = { ...basic.bundle(), version: "9.9.10" };
  release = { tag_name: "v99.0.1", assets: [{ name: "nuvio-basic-9.9.10.json" }, { name: "nuvio-basic-bundle.json", browser_download_url: `${base}/bundle.json` }] };
  await page.evaluate(() => Update.check());
  await waitFor(() => page.evaluate(() => Update.ready === "9.9.10"), 15000);
  console.log("ok downloaded Nuvio Basic 9.9.10 in the background");
  await page.reload();
  await page.waitForSelector("#homeRowsc0_0.focus", { timeout: 20000 });
  const v1 = await page.evaluate(() => ({ b: Boot.fromBundle, v: CFG.version, i: CFG.installedVersion, rows: document.querySelectorAll("#homeRows .row").length }));
  assert.deepStrictEqual([v1.b, v1.v, v1.i], [true, "9.9.10", basic.VERSION], "runs the downloaded copy: " + JSON.stringify(v1));
  assert.ok(v1.rows >= 2, "home works on the downloaded copy");
  await page.waitForTimeout(900);
  assert.ok(await page.evaluate(() => document.getElementById("heroLogo").textContent.length > 0), "hero filled in");
  await shot("17-after-self-update");
  console.log("ok running the downloaded copy:", JSON.stringify(v1));
  assert.deepStrictEqual(errors, [], "no script errors after the update: " + errors.join("\n"));

  // ---- A broken download can't brick it: two failed starts, then back to the installed copy.
  await page.evaluate((b) => { localStorage.setItem("nb.bundle", JSON.stringify(b)); localStorage.removeItem("nb.boot"); },
    { ...basic.bundle(), version: "9.9.11", files: { ...basic.bundle().files, "app.js": "throw new Error('broken on purpose'); var padding = 1;" } });
  for (let i = 0; i < 3; i++) { await page.reload(); await page.waitForTimeout(1200); }
  await page.waitForSelector("#homeRowsc0_0.focus", { timeout: 20000 });
  const v2 = await page.evaluate(() => ({ b: Boot.fromBundle, v: CFG.version, bad: JSON.parse(localStorage.getItem("nb.boot")).bad }));
  assert.deepStrictEqual([v2.b, v2.v, v2.bad], [false, basic.VERSION, "9.9.11"], "fell back to the installed copy: " + JSON.stringify(v2));
  console.log("ok broken download skipped after two failed starts");
  console.log(`\nNuvio Basic UI: all checks passed, screenshots in ${OUT}`);
  await browser.close(); server.close();
})().catch((e) => { console.error(e); process.exit(1); });
