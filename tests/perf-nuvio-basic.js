// Nuvio Basic on a slow TV: Chromium with the CPU slowed 6x (about a 2017-2018 Samsung), full-size home rows
// (5 catalogs x 30 posters), a signed-in account with 8 shows in Continue Watching (one with 300 episodes).
// Prints how long remote presses take to show on screen and what a Continue Watching refresh costs.
//
//   NB_PERF_IMG=/dir/with/poster.jpg+bg.jpg node tests/perf-nuvio-basic.js
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const JSZip = require("../nodejs-project/node_modules/jszip");
const { chromium } = (() => { try { return require("playwright"); } catch { return require("/opt/npm-tools/node_modules/playwright"); } })();
const basic = require("../nodejs-project/src/platforms/nuvio-basic");

const IMG = process.env.NB_PERF_IMG;
const THROTTLE = Number(process.env.NB_PERF_CPU || 6);
let base = "";
const img = (kind, i) => `${base}/img/${kind}.jpg?i=${i}`;
const metas = (type, n, off) => Array.from({ length: n }, (_, i) => ({ id: `tt${off + i}`, type, name: `${type} ${i}`, poster: img("poster", off + i), background: img("bg", off + i), description: "Some description text for the hero area.", releaseInfo: "2024", imdbRating: "7.0", genres: ["Drama"] }));
const cats = ["a", "b", "c", "d", "e"];
const now = Date.now();

function route(u) {
  const m = /^\/catalog\/(movie|series)\/(\w)\.json$/.exec(u);
  if (m) return { metas: metas(m[1], 30, 1000 + cats.indexOf(m[2]) * 100) };
  const mm = /^\/meta\/series\/tt(\d+)\.json$/.exec(u);
  if (mm) {
    const n = mm[1] === "5000" ? 300 : 20;
    return { meta: { id: `tt${mm[1]}`, type: "series", name: `Show ${mm[1]}`, poster: img("poster", mm[1]), background: img("bg", mm[1]), description: "x".repeat(300),
      videos: Array.from({ length: n }, (_, i) => ({ id: `tt${mm[1]}:${1 + Math.floor(i / 20)}:${1 + (i % 20)}`, season: 1 + Math.floor(i / 20), episode: 1 + (i % 20), name: `Episode ${i}`, overview: "o".repeat(250), thumbnail: img("poster", 9000 + i), released: "2020-01-01T00:00:00.000Z" })) } };
  }
  if (u === "/manifest.json") return { id: "x", resources: ["stream"], types: ["movie", "series"] };
  return null;
}

function post(u, res) {
  const send = (j) => { res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); res.end(JSON.stringify(j)); };
  const tok = "h." + Buffer.from(JSON.stringify({ sub: "u", email: "m@x", exp: Math.floor(now / 1000) + 3600 })).toString("base64url") + ".s";
  if (/grant_type=refresh_token/.test(u)) return send({ access_token: tok, refresh_token: "R" + Math.random() });
  if (/sync_pull_watch_progress/.test(u)) return send([5000, 5001, 5002, 5003, 5004, 5005, 5006, 5007].map((id, i) => ({ content_id: `tt${id}`, content_type: "series", season: 1, episode: 2, position: i % 2 ? 2390000 : 600000, duration: 2400000, updated_at: new Date(now - i * 60000).toISOString() })));
  if (/sync_pull_profiles/.test(u)) return send([{ profile_index: 1, name: "M" }]);
  return send({});
}

(async () => {
  if (!IMG) throw new Error("Set NB_PERF_IMG to a folder with poster.jpg and bg.jpg");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nbperf-"));
  const appDir = path.join(dir, "app"); fs.mkdirSync(appDir);
  const srv = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, apikey, Authorization");
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    if (req.method === "POST") { req.on("data", () => {}); req.on("end", () => post(req.url, res)); return; }
    if (u.startsWith("/img/")) { res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "max-age=3600" }); return fs.createReadStream(path.join(IMG, path.basename(u))).pipe(res); }
    if (u === "/api/wait") { setTimeout(() => { res.writeHead(200); res.end('{"n":0}'); }, 20000); return; }
    if (u.startsWith("/app/")) { const f = path.join(appDir, u.slice(5)); if (fs.existsSync(f)) { res.writeHead(200); return fs.createReadStream(f).pipe(res); } }
    const j = route(u);
    if (j) { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(j)); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}`;

  const store = { s: { basic: { nuvio: { refresh: "R0", email: "m@x", profile: 1 } } }, async getSettings() { return this.s; }, async setSettings(p) { Object.assign(this.s, p); } };
  basic.init({ store });
  const built = await basic.build({ streamAddons: [`${base}/manifest.json`], metaAddon: base, maxRes: 1080, nuvioUrl: base, remoteUrl: "https://placeholder.invalid", room: "perfroom1234",
    catalogs: cats.map((c, i) => ({ name: `Row ${c}`, addon: base, type: i % 2 ? "series" : "movie", id: c })) }, dir);
  const zip = await JSZip.loadAsync(fs.readFileSync(built.path));
  for (const f of Object.keys(zip.files)) fs.writeFileSync(path.join(appDir, f), (await zip.files[f].async("nodebuffer")).toString("binary").replace("https://placeholder.invalid", base), "binary");

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
  let images = 0;
  page.on("request", (r) => { if (r.url().includes("/img/")) images++; });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // Stand in for an older TV's browser so Basic picks its default for those.
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { get: () => "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.36 (KHTML, like Gecko) 56.0.2924.0/4.0 TV Safari/537.36 Chrome/56.0.2924.0" }));
  const t0 = Date.now();
  await page.goto(`${base}/app/index.html`);
  await page.waitForFunction(() => document.querySelectorAll("#homeRows .row").length >= 5, null, { timeout: 60000 });
  const firstRows = Date.now() - t0;
  await page.waitForTimeout(6000); // sync + title info for Continue Watching
  const imagesAtStart = images;

  const press = (code) => page.evaluate((c) => new Promise((done) => {
    const t = performance.now();
    document.dispatchEvent(new KeyboardEvent("keydown", { keyCode: c, bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now() - t)));
  }), code);
  const stats = (a) => { const s = a.slice().sort((x, y) => x - y); return `median ${Math.round(s[s.length >> 1])} ms, worst ${Math.round(s[s.length - 1])} ms`; };

  const right = []; for (let i = 0; i < 15; i++) { right.push(await press(39)); await page.waitForTimeout(120); }
  const down = []; for (let i = 0; i < 4; i++) { down.push(await press(40)); await page.waitForTimeout(300); }
  const before = images;
  const cw = await page.evaluate(() => new Promise((done) => {
    const t = performance.now(); Home.draw(null, true);
    requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now() - t)));
  }));
  await page.waitForTimeout(1500);
  const lite = await page.evaluate(() => App.lite);
  console.log(`CPU ${THROTTLE}x slower, lite mode ${lite ? "on" : "off"}`);
  console.log(`home rows on screen after ${firstRows} ms; ${imagesAtStart} images loaded by then`);
  console.log(`right: ${stats(right)}`);
  console.log(`down:  ${stats(down)}`);
  console.log(`Continue Watching refresh: ${Math.round(cw)} ms, images reloaded: ${images - before}`);
  if (errors.length) console.log("errors:", errors.join("\n"));
  await browser.close(); srv.close();
})().catch((e) => { console.error(e); process.exit(1); });
