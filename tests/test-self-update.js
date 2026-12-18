// Self-update: version compare, GitHub latest-release parsing, APK download through a redirect
// with progress and size check, the 6-hour quiet-check cache, and a forced re-check.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const apk = Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(200000, 7)]);
  let apiHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/latest") {
      apiHits++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        tag_name: "v1.13.0", html_url: "http://x/release", published_at: "2026-12-18T00:00:00Z",
        body: "## 1.13.0\n\n- **Updates from GitHub.** New.\n- Second line.\n\n## 1.12.0\n\n- old",
        assets: [
          { name: "NuvioTizenInstaller.apk", size: apk.length, browser_download_url: `http://127.0.0.1:${server.address().port}/redirect` },
          { name: "TVSetup.ipa", size: 10, browser_download_url: "http://x/TVSetup.ipa" }
        ]
      }));
    } else if (req.url === "/redirect") {
      res.writeHead(302, { Location: "/file.apk" }); res.end();
    } else if (req.url === "/file.apk") {
      res.writeHead(200, { "Content-Length": apk.length }); res.end(apk);
    } else { res.writeHead(404); res.end(); }
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  process.env.TVSETUP_UPDATE_API = `http://127.0.0.1:${server.address().port}/latest`;

  const store = require("../nodejs-project/src/core/store");
  const { createUpdater, newer } = require("../nodejs-project/src/core/self-update");
  assert.ok(newer("1.13.0", "1.12.9") && newer("v2.0.0", "1.99.99") && !newer("1.12.0", "1.12.0") && !newer("1.11.5", "1.12.0"));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "selfupd-"));
  const userData = path.join(tmp, "installer-data", "userData");
  fs.mkdirSync(userData, { recursive: true });
  store.init(userData);
  const events = [];
  const updater = createUpdater({ currentVersion: "1.12.0", userDataDir: userData, store, broadcast: (c, p) => events.push([c, p]) });

  const info = await updater.check({});
  assert.strictEqual(info.available, true);
  assert.strictEqual(info.version, "1.13.0");
  assert.ok(info.notes.startsWith("- **Updates from GitHub.**") && !info.notes.includes("1.12.0"), info.notes);
  assert.ok(info.ipaUrl.endsWith("TVSetup.ipa") && info.sourceUrl.endsWith("altstore-source.json"));

  await updater.check({});
  assert.strictEqual(apiHits, 1, "quiet check within 6 hours uses the cache");
  await updater.check({ force: true });
  assert.strictEqual(apiHits, 2, "forced check goes out");

  const got = await updater.fetchApk();
  assert.ok(got.path.startsWith(path.join(tmp, "installer-data", "updates")), got.path);
  assert.ok(fs.readFileSync(got.path).equals(apk), "APK byte-identical through the redirect");
  assert.ok(events.some(([c, p]) => c === "update:progress" && p.received === apk.length), "progress reported");

  const same = createUpdater({ currentVersion: "1.13.0", userDataDir: userData, store, broadcast: () => {} });
  assert.strictEqual((await same.check({})).available, false, "no update when already current");

  server.close();
  console.log("self-update: compare, release parse, cache, forced check, APK download passed");
  process.exit(0);
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
