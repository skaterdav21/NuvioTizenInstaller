"use strict";
// Nuvio TV Launcher and Nuvio ReSeq (the forks with a Sports Hub): right download per CPU, dock,
// saved app for "Open Nuvio", and the launcher fork not taking Home from the screen already there.
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "forks-"));
process.env.NUVIO_DATA_DIR = tmp;
const root = path.join(__dirname, "..", "nodejs-project", "src");
const mock = require("./mock-adbd");
const { tv, shell, homeOwner, LAUNCHER } = require("./fake-shield");
const assets = require(path.join(root, "core/assets"));
const store = require(path.join(root, "core/store"));
const jobs = require(path.join(root, "core/jobs"));
const android = require(path.join(root, "platforms/android"));

// Asset names as published on 2026-12-18.
const RESEQ = ["DOWNLOADS.md", "Nuvio-ReSeq-v2.1.1-arm64-v8a.apk", "Nuvio-ReSeq-v2.1.1-armeabi-v7a.apk", "Nuvio-ReSeq-v2.1.1-universal.apk", "Nuvio-ReSeq-v2.1.1-x86.apk", "Nuvio-ReSeq-v2.1.1-x86_64.apk", "SHA256SUMS.txt"];
const RESEQ_MOBILE = ["Nuvio-ReSeq-Mobile-v2.1.1-arm64-v8a.apk", "Nuvio-ReSeq-Mobile-v2.1.1-universal.apk"];
const NTVL = ["app-full-arm64-v8a-release.apk", "app-full-armeabi-v7a-release.apk", "app-full-universal-release.apk"];
const pick = (id, abi, names) => names.filter((n) => assets.CATALOG[id].patterns[abi].test(n));

function fakeApk(repo, tag, name, pkg) {
  const dir = path.join(tmp, "packages", repo, tag);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), Buffer.concat([Buffer.from(pkg.padEnd(40, " ")), crypto.randomBytes(1 << 20)]));
}

(async () => {
  assert.deepStrictEqual(pick("nuvio-reseq", "arm64", [...RESEQ_MOBILE, ...RESEQ]), [RESEQ[1]]);
  assert.deepStrictEqual(pick("nuvio-reseq", "armv7", [...RESEQ_MOBILE, ...RESEQ]), [RESEQ[2]]);
  assert.deepStrictEqual(pick("nuvio-launcher", "arm64", NTVL), [NTVL[0]]);
  assert.deepStrictEqual(pick("nuvio-launcher", "armv7", NTVL), [NTVL[1]]);

  store.init(tmp); assets.init(tmp, path.join(tmp, "bundled")); android.init(tmp);
  fakeApk("Br0ck25__NuvioTVLauncher", "1.2.5", NTVL[0], "com.nuvio.tv.launcher");
  fakeApk("abbaskip__Nuvio-ReSeq", "v2.1.1", RESEQ[1], "io.github.abbaskip.nuvioreseq");
  global.fetch = async () => { throw new Error("offline"); };

  // This TV already has the clean home screen. Like Android, adding a Home app drops the saved choice.
  tv.installed.add(LAUNCHER); tv.installed.add("com.nuvio.tv"); tv.home = LAUNCHER;
  let choosers = 0;
  const wrapped = (command, state) => {
    const had = tv.installed.has("com.nuvio.tv.launcher");
    const out = shell(command, state);
    if (!had && tv.installed.has("com.nuvio.tv.launcher")) { tv.home = "com.google.android.tvlauncher"; choosers += 1; }
    return out;
  };
  const { server } = await mock.start({ port: 25561, maxdata: 4096, shell: wrapped, banner: "device::ro.product.name=sif;ro.product.model=SHIELD Android TV;ro.product.device=sif;" });
  const ip = "127.0.0.1:25561";

  for (const [id, pkg, label] of [["nuvio-launcher", "com.nuvio.tv.launcher", "Nuvio TV Launcher"], ["nuvio-reseq", "io.github.abbaskip.nuvioreseq", "Nuvio ReSeq"]]) {
    const choices = { nuvio: id, homeMode: "none", debloat: [], speed: true };
    let last;
    jobs.setBroadcaster((channel, payload) => { if (channel === "job:update") last = payload; });
    const job = jobs.createJob(label, android.stepsFor(choices));
    const { deviceKey } = await android.run({ ip, profile: "shield", choices }, job);
    job.finish({});
    for (const step of last.steps) assert.strictEqual(step.status, "done", `${id}: ${step.id} done (${step.detail})`);
    assert.ok(last.steps.find((s) => s.id === "nuvio").detail.startsWith(label), "step names the fork");
    assert.ok(tv.installed.has(pkg) && tv.installed.has("com.nuvio.tv"), `${label} sits next to official Nuvio`);
    assert.strictEqual(homeOwner(), LAUNCHER, "the clean home screen is still Home");
    const saved = await store.getDevice(deviceKey);
    assert.strictEqual(saved.nuvioPkg, pkg, "Open Nuvio opens the fork");
  }
  assert.strictEqual(choosers, 1, "the Home guard was exercised");
  const summary = await android.inspect({ ip, profile: "shield" });
  assert.deepStrictEqual(summary.installed.nuvio, ["com.nuvio.tv", "com.nuvio.tv.launcher", "io.github.abbaskip.nuvioreseq"]);
  assert.strictEqual(summary.recommendations.nuvio, "nuvio-official", "default pick unchanged");

  // "Keep the installed one" keeps pointing at a fork when it's the only Nuvio there.
  tv.installed.delete("com.nuvio.tv"); tv.installed.delete("com.nuvio.tv.launcher");
  const skip = { nuvio: "skip", homeMode: "none", debloat: [] };
  const job = jobs.createJob("skip", android.stepsFor(skip));
  const { deviceKey } = await android.run({ ip, profile: "shield", choices: skip }, job); job.finish({});
  assert.strictEqual((await store.getDevice(deviceKey)).nuvioPkg, "io.github.abbaskip.nuvioreseq");

  server.close();
  console.log("Nuvio forks: all checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
