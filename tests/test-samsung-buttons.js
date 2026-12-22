// Samsung remote buttons: finding the real app and the stand-in, the stand-in package, and the job steps.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const JSZip = require("../nodejs-project/node_modules/jszip");
const B = require("../nodejs-project/src/platforms/samsung-buttons");

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok", name); };

const firstPart = (async () => {
  await t("finds the real app, the stand-in and the ID the button opens", () => {
    const apps = [
      { app_tizen_id: "RN1MCdNq8t.Netflix", app_title: "Netflix" },
      { app_tizen_id: "evKhCgZelL.AmazonIgnitionLauncher2", app_title: "Prime Video" },
      { app_tizen_id: "NuvBasic01.NuvioBasic", app_title: "Nuvio Basic" }
    ];
    const p = B.inspectButton(apps, "prime");
    assert.deepStrictEqual([p.real.app_title, p.stub, p.appId, p.packageId, p.builtIn], ["Prime Video", null, "evKhCgZelL.AmazonIgnitionLauncher2", "evKhCgZelL", false]);
    const nf = B.inspectButton(apps, "netflix");
    assert.strictEqual(nf.appId, "RN1MCdNq8t.Netflix");
  });

  await t("stand-in already there: recognised as ours, not as the real app", () => {
    const p = B.inspectButton([{ app_tizen_id: "evKhCgZelL.AmazonIgnitionLauncher2", app_title: "Nuvio (Prime Video button)" }], "prime");
    assert.ok(p.stub && !p.real && p.appId === "evKhCgZelL.AmazonIgnitionLauncher2");
  });

  await t("a different Netflix ID on this TV is the one the stand-in takes", () => {
    const p = B.inspectButton([{ app_tizen_id: "Ab12Cd34Ef.NetflixApp", app_title: "Netflix" }], "netflix");
    assert.strictEqual(p.appId, "Ab12Cd34Ef.NetflixApp");
  });

  await t("built into the firmware: can't be taken over", () => {
    const p = B.inspectButton([{ app_tizen_id: "org.tizen.netflix-app", app_title: "Netflix" }], "netflix");
    assert.ok(p.builtIn);
  });

  await t("not installed: the usual ID", () => {
    const p = B.inspectButton([], "prime");
    assert.ok(!p.real && !p.stub && p.appId === "evKhCgZelL.AmazonIgnitionLauncher2");
  });

  await t("stand-in package: right ID, opens Nuvio Basic then Classic, ES5", async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "btn-"));
    const built = await B.buildStub("prime", "basic", out, "evKhCgZelL.AmazonIgnitionLauncher2");
    const zip = await JSZip.loadAsync(fs.readFileSync(built.path));
    const xml = await zip.files["config.xml"].async("string");
    assert.ok(/<tizen:application id="evKhCgZelL\.AmazonIgnitionLauncher2" package="evKhCgZelL" required_version="3\.0"\/>/.test(xml));
    assert.ok(/application\.launch/.test(xml) && /<name>Nuvio \(Prime Video button\)<\/name>/.test(xml) && /version="99\.0\.0"/.test(xml));
    const js = await zip.files["launch.js"].async("string");
    assert.ok(js.indexOf('["NuvBasic01.NuvioBasic","NuvioTV002.Nuvio"]') > 0, "Basic first, Classic as fallback");
    assert.ok(!/=>|\blet\b|\bconst\b|`/.test(js), "ES5 only");
    new Function("var tizen={}, document={getElementById:function(){return {}}, addEventListener:function(){}}, window={};" + js);
    assert.ok(zip.files["icon.png"] && zip.files["index.html"]);
    const legacy = await B.buildStub("netflix", "legacy", out);
    const js2 = await (await JSZip.loadAsync(fs.readFileSync(legacy.path))).files["launch.js"].async("string");
    assert.ok(js2.indexOf('["NuvioTV002.Nuvio","NuvBasic01.NuvioBasic"]') > 0);
    await assert.rejects(B.buildStub("netflix", "basic", out, "org.tizen.netflix-app"), /can't be replaced/);
  });

  await t("job steps for the buttons", () => {
    assert.deepStrictEqual(B.buttonSteps({ buttons: { netflix: "", prime: "basic" } }).map((s) => s.label), ["Prime Video button opens Nuvio Basic"]);
    assert.deepStrictEqual(B.buttonSteps({ buttons: { netflix: "restore" } }).map((s) => s.id + ":" + s.label), ["btn-netflix:Give the Netflix button back"]);
    const samsung = require("../nodejs-project/src/platforms/samsung");
    assert.deepStrictEqual(samsung.stepsFor({ app: "basic", buttons: { prime: "basic" } }).map((s) => s.id), ["connect", "cert", "upload", "install", "btn-prime", "finish"]);
    assert.deepStrictEqual(samsung.stepsFor({ app: "basic", buttonsOnly: true, buttons: { prime: "basic", netflix: "legacy" } }).map((s) => s.id), ["connect", "btn-netflix", "btn-prime"]);
  });

  console.log(`Samsung buttons: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });

// ---- The TV side (main.js prepareSamsungButton) against a fake sdb that keeps an app list.
(async () => {
  await firstPart;
  const root = path.join(__dirname, "..", "nodejs-project");
  process.env.NUVIO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "btnmain-"));
  const src = fs.readFileSync(path.join(root, "src/main.js"), "utf8") + "\nmodule.exports.__t = { prepareSamsungButton, removableSamsungApps, samsungRemoveApp, pickLegacyVariant };";
  const tmpMain = path.join(root, "src", "__test_main_buttons.js");
  fs.writeFileSync(tmpMain, src);
  require(path.join(root, "src/net-patch"));
  require(path.join(root, "src/electron-shim"));
  const T = require(tmpMain).__t;
  fs.unlinkSync(tmpMain);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fakesdb-"));
  const state = path.join(dir, "apps.json");
  const fake = path.join(dir, "sdb");
  fs.writeFileSync(fake, `#!/usr/bin/env node
const fs = require("fs"); const st = ${JSON.stringify(state)};
const a = process.argv.slice(2); const apps = JSON.parse(fs.readFileSync(st, "utf8"));
const i = a.indexOf("shell");
if (a[i + 2] === "vd_applist") { for (const x of apps) { console.log("---------------------------------------------------------------------------------------------"); console.log("app_tizen_id = " + x.id); console.log("app_title = " + x.title); } console.log("---------------------------------------------------------------------------------------------"); }
else if (a[i + 2] === "vd_appuninstall") { const id = a[i + 3]; const left = apps.filter((x) => x.locked || (x.id !== id && x.id.split(".")[0] !== id)); fs.writeFileSync(st, JSON.stringify(left)); console.log(left.length < apps.length ? "spend time for uninstall is [500]ms" : "uninstall failed[118]"); }
`);
  fs.chmodSync(fake, 0o755);
  const tv = { type: "sdb", sdb: fake, target: "1.2.3.4:26101" };
  const ev = { sender: { send: () => {} } };
  const setApps = (a) => fs.writeFileSync(state, JSON.stringify(a));
  const apps = () => JSON.parse(fs.readFileSync(state, "utf8"));

  await t("TV: removes Prime Video and builds the stand-in under its ID", async () => {
    setApps([{ id: "evKhCgZelL.AmazonIgnitionLauncher2", title: "Prime Video" }, { id: "NuvBasic01.NuvioBasic", title: "Nuvio Basic" }]);
    const plan = await T.prepareSamsungButton(ev, tv, { button: "prime", target: "basic" });
    assert.ok(plan.packagePath && plan.appId === "evKhCgZelL.AmazonIgnitionLauncher2");
    assert.deepStrictEqual(apps().map((x) => x.id), ["NuvBasic01.NuvioBasic"], "Prime removed");
  });

  await t("TV: Prime that won't uninstall stops with the manual steps", async () => {
    setApps([{ id: "evKhCgZelL.AmazonIgnitionLauncher2", title: "Prime Video", locked: true }]);
    await assert.rejects(T.prepareSamsungButton(ev, tv, { button: "prime", target: "basic" }), /Apps → Settings \(gear\) → Prime Video → Delete/);
  });

  await t("TV: built-in Netflix can't be changed", async () => {
    setApps([{ id: "org.tizen.netflix-app", title: "Netflix" }]);
    await assert.rejects(T.prepareSamsungButton(ev, tv, { button: "netflix", target: "basic" }), /built into this TV/);
  });

  await t("TV: give it back removes the stand-in only", async () => {
    setApps([{ id: "RN1MCdNq8t.Netflix", title: "Nuvio (Netflix button)" }, { id: "evKhCgZelL.AmazonIgnitionLauncher2", title: "Prime Video" }]);
    const plan = await T.prepareSamsungButton(ev, tv, { button: "netflix", target: "restore" });
    assert.ok(plan.done);
    assert.deepStrictEqual(apps().map((x) => x.title), ["Prime Video"]);
  });

  await t("TV: app list offers store apps, not firmware, Nuvio first", () => {
    const list = T.removableSamsungApps([
      { app_tizen_id: "org.tizen.browser", app_title: "Internet" },
      { app_tizen_id: "9Ur5IzDKqV.TizenYouTube", app_title: "YouTube" },
      { app_tizen_id: "NuvioTV002.Nuvio", app_title: "Nuvio" },
      { app_tizen_id: "evKhCgZelL.AmazonIgnitionLauncher2", app_title: "Nuvio (Prime Video button)" },
      { app_tizen_id: "9Ur5IzDKqV.TizenYouTube", app_title: "YouTube" }
    ]);
    assert.deepStrictEqual(list.map((a) => a.kind + ":" + a.title), ["legacy:Nuvio", "button:Nuvio (Prime Video button)", "app:YouTube"]);
  });

  await t("TV: removing an app is checked against the app list", async () => {
    setApps([{ id: "9Ur5IzDKqV.TizenYouTube", title: "YouTube" }, { id: "AbCdEfGhIj.Locked", title: "Stuck", locked: true }]);
    assert.strictEqual(await T.samsungRemoveApp(ev, tv, (x) => x.app_tizen_id === "9Ur5IzDKqV.TizenYouTube", ["9Ur5IzDKqV.TizenYouTube"]), true);
    assert.strictEqual(await T.samsungRemoveApp(ev, tv, (x) => x.app_tizen_id === "AbCdEfGhIj.Locked", ["AbCdEfGhIj.Locked", "AbCdEfGhIj"]), false);
  });

  await t("Nuvio Legacy build: the TV's own Tizen version decides, then the model, then last time", async () => {
    const cap = (v) => { const f = path.join(dir, "cap" + v); fs.writeFileSync(f, `#!/bin/sh\necho "secure_protocol:enabled"\n${v ? `echo "platform_version:${v}"` : ""}\n`); fs.chmodSync(f, 0o755); return { type: "sdb", sdb: f, target: "x" }; };
    const said = []; const log = { sender: { send: (_c, p) => said.push(p.text) } };
    for (const [v, want] of [["4.0", "40"], ["5.5", "40"], ["6.0", "60"], ["6.5", "65"], ["7.0", "65"], ["8.0", "80"], ["9.0", "80"]]) assert.strictEqual(await T.pickLegacyVariant(log, cap(v), "auto", "10.0.0." + v, ""), want, v);
    assert.strictEqual(await T.pickLegacyVariant(log, cap("5.0"), "auto", "10.0.0.9", "80"), "40", "the TV beats a wrong model guess");
    assert.strictEqual(await T.pickLegacyVariant(log, cap("6.0"), "auto", "10.0.0.9", "80"), "60", "and beats what was remembered for that address");
    assert.strictEqual(await T.pickLegacyVariant(log, cap("5.0"), "65", "10.0.0.9", ""), "65", "picked by hand wins");
    assert.strictEqual(await T.pickLegacyVariant(log, cap(""), "auto", "10.0.0.50", "65"), "65", "silent TV: the model number");
    assert.strictEqual(await T.pickLegacyVariant(log, cap(""), "auto", "10.0.0.9", ""), "60", "then what it said before");
    assert.strictEqual(await T.pickLegacyVariant(log, cap(""), "auto", "10.0.0.51", ""), "40", "then the oldest build");
    assert.strictEqual(await T.pickLegacyVariant(log, null, "auto", "10.0.0.9", "80"), "60", "preparing without the TV");
    assert.ok(said.some((x) => /TV reports Tizen 5\.0; using/.test(x)));
  });

  await t("job steps: clean-up first, clean install label, clean-up only", () => {
    const samsung = require("../nodejs-project/src/platforms/samsung");
    const st = samsung.stepsFor({ app: "legacy", cleanInstall: true, legacyVersion: "v2.0.8", closeApps: true, removeApps: [{ id: "a", title: "A" }, { id: "b", title: "B" }] });
    assert.deepStrictEqual(st.map((x) => x.id), ["connect", "remove", "close", "cert", "upload", "install", "finish"]);
    assert.strictEqual(st.find((x) => x.id === "install").label, "Clean install Nuvio Legacy v2.0.8 on the TV");
    assert.deepStrictEqual(samsung.stepsFor({ app: "basic", skipInstall: true, removeApps: [{ id: "a", title: "A" }] }).map((x) => x.id), ["connect", "remove"]);
    assert.ok(samsung.stepsFor({ app: "basic", skipInstall: true }).some((x) => x.id === "install"), "nothing extra picked: normal setup");
  });

  console.log("Samsung buttons (TV side): checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
