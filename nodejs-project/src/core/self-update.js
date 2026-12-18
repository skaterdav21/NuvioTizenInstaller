// TV Setup checks its own GitHub releases for a newer version and fetches the update.
// Android: the APK is downloaded into the app's files folder and handed to the shell's
// tvsetup-update:// installer. iPad/iPhone: sideloaded apps can't replace themselves, so the UI
// offers AltStore/SideStore (which update from the release's source file) or the IPA link.
"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");

const REPO = "skaterdav21/NuvioTizenInstaller";
// Overridable for tests (a local mock of GitHub's API).
const latestApi = () => process.env.TVSETUP_UPDATE_API || `https://api.github.com/repos/${REPO}/releases/latest`;
const lib = (url) => (url.startsWith("http:") ? http : https);
const SOURCE_URL = `https://github.com/${REPO}/releases/latest/download/altstore-source.json`;
const IOS = process.env.TVSETUP_PLATFORM === "ios";

function versionParts(v) { return String(v || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0); }
function newer(a, b) {
  const x = versionParts(a), y = versionParts(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    lib(url).get(url, { headers: { "User-Agent": "TV-Setup", Accept: "application/vnd.github+json" }, timeout: 15000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        if (res.statusCode === 403 && /rate limit/i.test(body)) { reject(new Error("GitHub is rate-limiting update checks from this network. Try again in an hour.")); return; }
        if (res.statusCode !== 200) { reject(new Error(`GitHub answered ${res.statusCode}.`)); return; }
        try { resolve(JSON.parse(body)); } catch { reject(new Error("GitHub sent a reply TV Setup couldn't read.")); }
      });
    }).on("error", (e) => reject(new Error(`Couldn't reach GitHub: ${e.message}`))).on("timeout", function () { this.destroy(new Error("timed out")); });
  });
}

function download(url, file, onProgress, redirects = 6) {
  return new Promise((resolve, reject) => {
    lib(url).get(url, { headers: { "User-Agent": "TV-Setup" }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume(); resolve(download(new URL(res.headers.location, url).href, file, onProgress, redirects - 1)); return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`Download failed (HTTP ${res.statusCode}).`)); return; }
      const total = Number(res.headers["content-length"] || 0);
      let received = 0;
      const out = fs.createWriteStream(file);
      res.on("data", (chunk) => { received += chunk.length; onProgress?.(received, total); });
      res.pipe(out);
      out.on("finish", () => out.close(() => resolve({ received, total })));
      res.on("error", reject); out.on("error", reject);
    }).on("error", reject).on("timeout", function () { this.destroy(new Error("Download timed out.")); });
  });
}

function createUpdater({ currentVersion, userDataDir, store, broadcast }) {
  let cached = null; // last check result

  async function check({ force = false } = {}) {
    const settings = await store.getSettings();
    // Quiet checks at app start: at most every 6 hours. Taps on "Check for updates" always go out.
    if (!force && cached && Date.now() - cached.checkedAt < 6 * 3600 * 1000) return cached;
    if (!force && settings.updateCheckedAt && Date.now() - settings.updateCheckedAt < 6 * 3600 * 1000 && settings.updateLatest) {
      cached = { ...settings.updateLatest, current: currentVersion, available: newer(settings.updateLatest.version, currentVersion), checkedAt: settings.updateCheckedAt };
      return cached;
    }
    const release = await getJson(latestApi());
    const asset = (name) => (release.assets || []).find((a) => a.name === name);
    const apk = asset("NuvioTizenInstaller.apk") || (release.assets || []).find((a) => /\.apk$/i.test(a.name));
    const ipa = asset("TVSetup.ipa") || (release.assets || []).find((a) => /\.ipa$/i.test(a.name));
    const latest = {
      version: String(release.tag_name || "").replace(/^v/i, ""),
      notes: String(release.body || "").split(/\n## /)[0].replace(/^## [^\n]*\n/, "").trim().slice(0, 4000),
      publishedAt: release.published_at || "",
      pageUrl: release.html_url || `https://github.com/${REPO}/releases/latest`,
      apkUrl: apk?.browser_download_url || "",
      apkSize: apk?.size || 0,
      ipaUrl: ipa?.browser_download_url || "",
      ipaSize: ipa?.size || 0,
      sourceUrl: SOURCE_URL
    };
    await store.setSettings({ updateCheckedAt: Date.now(), updateLatest: latest });
    cached = { ...latest, current: currentVersion, available: newer(latest.version, currentVersion), checkedAt: Date.now(), ios: IOS };
    return cached;
  }

  // Android only: fetch the APK into files/installer-data/updates, return its path for the installer.
  async function fetchApk() {
    const info = cached?.apkUrl ? cached : await check({ force: true });
    if (!info.apkUrl) throw new Error("The latest release has no APK attached.");
    const dir = path.join(userDataDir, "..", "updates");
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, `TVSetup-${info.version}.apk`);
    const started = Date.now();
    let last = 0;
    await download(info.apkUrl, file, (received, total) => {
      if (Date.now() - last < 250 && received !== total) return;
      last = Date.now();
      const seconds = Math.max(0.5, (Date.now() - started) / 1000);
      broadcast("update:progress", { received, total: total || info.apkSize, rate: received / seconds });
    });
    const size = (await fsp.stat(file)).size;
    if (info.apkSize && size !== info.apkSize) throw new Error(`Download came out ${size} of ${info.apkSize} bytes. Try again.`);
    const head = Buffer.alloc(2); const fd = await fsp.open(file, "r"); await fd.read(head, 0, 2, 0); await fd.close();
    if (head.toString("latin1") !== "PK") throw new Error("That download isn't an APK. Try again.");
    return { path: file, version: info.version };
  }

  return { check, fetchApk };
}

module.exports = { createUpdater, newer, IOS, SOURCE_URL, REPO };
