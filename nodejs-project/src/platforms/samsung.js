// Samsung Tizen setup. The proven install code lives in main.js (certificate creation, signing,
// flow-controlled upload, vd_appinstall); this wraps it in the step UI by reading its log lines.
"use strict";

const store = require("../core/store");
const scan = require("../core/scan");
const { yearFromModel } = require("./samsung-year");
const nuvioBasic = require("./nuvio-basic");
const buttons = require("./samsung-buttons");

let handlers = null;
function init(handlerMap) {
  handlers = handlerMap;
}

const VARIANTS = {
  auto: "Detect automatically",
  "40": "2018-2020 TV (Tizen 4 / 5 / 5.5)",
  "60": "2021 TV (Tizen 6)",
  "65": "2022-2023 TV (Tizen 6.5 / 7)",
  "80": "2024+ TV (Tizen 8 / 9)"
};

function variantFromYear(year) {
  if (!year) return "";
  if (year <= 2020) return "40";
  if (year === 2021) return "60";
  if (year <= 2023) return "65";
  return "80";
}

// Samsung model codes carry a year letter: QN55Q60BAFXZA -> B (2022), UN50TU7000 -> T (2020),
// QN65QN90B -> B, QN55LS03B -> B. The TV's REST API also reports e.g. "22_PONTUSM_UHD".
function variantFromModel(model, apiModel = "") {
  const { year } = yearFromModel(model, apiModel);
  return year >= 2018 ? variantFromYear(year) : "";
}

async function inspect({ ip }) {
  const ports = await scan.check(ip, "samsung");
  const info = await scan.identify(ip, ["samsung", ports[26101] ? "tizen-dev" : ""].filter(Boolean));
  const deviceKey = `samsung-${ip}`;
  const saved = await store.getDevice(deviceKey);
  const certStatus = await handlers.get("certs:status")?.(null).catch(() => ({ tvCount: 0 }));
  // Only a hint: setup asks the TV for its Tizen version and uses that. variantPick is a build chosen by hand.
  const variantHint = variantFromModel(info.model, info.apiModel);
  const age = yearFromModel(info.model, info.apiModel);
  await store.saveDevice({ id: deviceKey, platform: "samsung", profile: "samsung", ip, name: info.name || "Samsung TV", model: info.model, os: info.os || "Tizen", variantHint });
  return {
    platform: "samsung", profile: "samsung", ip, deviceKey,
    name: info.name || "Samsung TV", model: info.model, os: info.os || "Tizen",
    devMode: Boolean(ports[26101]),
    reachable: Boolean(ports[8001] || ports[26101]),
    certificateSaved: (certStatus?.tvCount || 0) > 0,
    variants: VARIANTS, variantHint, openAfter: saved?.choices?.openAfter !== false,
    // 2017 and older: no Nuvio build runs there, so the UI offers the streaming-stick route instead.
    age,
    tooOld: Boolean(age.year && age.year < 2018) || Boolean(info.legacy),
    recommendations: { nuvio: "legacy", legacyVariant: saved?.choices?.variantPick || "auto", app: saved?.choices?.app || "legacy" },
    buttons: saved?.choices?.buttons || {}, legacyVersion: saved?.choices?.legacyVersion || "", buttonNames: Object.fromEntries(Object.entries(buttons.BUTTONS).map(([k, b]) => [k, b.label])),
    apps: APPS
  };
}

const APPS = { none: "Don't install Nuvio", legacy: "Nuvio Legacy", basic: "Nuvio Basic", both: "Nuvio Legacy + Nuvio Basic" };

function appChoice(choices) {
  return ["legacy", "basic", "both", "none"].includes(choices?.app) ? choices.app : "legacy";
}

/* Clean-up steps: remove the apps she picked, close what's running in the background. */
function cleanupSteps(choices = {}) {
  const out = [];
  const n = (choices.removeApps || []).length;
  if (n) out.push({ id: "remove", label: `Remove ${n} app${n === 1 ? "" : "s"}` });
  if (choices.closeApps) out.push({ id: "close", label: "Close apps running in the background" });
  return out;
}
function extrasOnly(choices) {
  if (appChoice(choices) === "none") return true;
  return Boolean((choices.skipInstall || choices.buttonsOnly) && (buttons.buttonSteps(choices).length || cleanupSteps(choices).length));
}

function stepsFor(choices = {}) {
  const app = appChoice(choices);
  /* Only the extras this time (buttons, clean-up): no reinstall of Nuvio. */
  if (extrasOnly(choices)) return [{ id: "connect", label: "Connect to the TV" }, ...cleanupSteps(choices), ...buttons.buttonSteps(choices)];
  const first = app === "basic" ? "Nuvio Basic" : "Nuvio Legacy";
  const steps = [
    { id: "connect", label: "Connect to the TV" },
    ...cleanupSteps(choices),
    { id: "cert", label: "Samsung certificate for this TV" },
    { id: "upload", label: `Upload ${first}` },
    { id: "install", label: `${choices.cleanInstall ? "Clean install" : "Install"} ${first}${choices.legacyVersion && first === "Nuvio Legacy" ? ` ${choices.legacyVersion}` : ""} on the TV` }
  ];
  if (app === "both") steps.push({ id: "basic", label: "Build and install Nuvio Basic" });
  steps.push(...buttons.buttonSteps(choices));
  if (choices.openAfter !== false) steps.push({ id: "finish", label: app === "legacy" ? "Open Nuvio" : "Open Nuvio Basic" });
  return steps;
}

/* Netflix / Prime Video button -> Nuvio: remove the real app, install the stand-in under its ID. */
async function runButtons({ ip, choices }, job, steps) {
  for (const def of buttons.buttonSteps(choices)) {
    const button = def.id.replace("btn-", ""), target = choices.buttons[button], step = steps[def.id];
    step.start(target === "restore" ? "Removing the stand-in…" : "Checking the TV's apps…");
    let lastInfo = "";
    const result = await handlers.get("installer:run")({
      sender: {
        send: (_channel, payload) => {
          const text = String(payload?.text || "");
          job.log(text, payload?.type || "info");
          if (/Direct Samsung connection is active/.test(text) && steps.connect.status !== "done") steps.connect.done("Connected");
          if (/Samsung sign-in needed|Opening Samsung login/.test(text)) step.waiting("Sign in to Samsung in Chrome, then come back here.");
          else if (/Creating the Samsung certificate/.test(text)) step.resume("Creating the certificate (30-60s)…");
          else if (/Removing .* so its button|Removed the stand-in|removed\. Reinstall|already opens|Built the .* stand-in/.test(text)) { lastInfo = text; step.detail(text); }
          else if (/Uploading to TV: (\d+)%/.test(text)) step.progress(Number(text.match(/(\d+)%/)[1]) / 100, "Uploading the stand-in");
          else if (/vd_appinstall|Installing on the TV/.test(text)) step.detail("Installing the stand-in…");
        }
      }
    }, { platform: "samsung", action: "install", options: { app: "button", ip, button, target, mode: "simple", samsungCert: { auto: true } } });
    const label = buttons.BUTTONS[button].label;
    if (!result?.ok) { step.fail(result?.error || `Couldn't change the ${label} button`); continue; }
    step.done(target === "restore" ? (/already opens/.test(lastInfo) ? `Already opens ${label}` : `Back to ${label}. Press it to reinstall ${label} from the store.`) : `Press ${label} on the remote to open ${buttons.TARGETS[target].label}`);
  }
}

async function runCleanup({ ip, choices }, job, steps) {
  const pipe = (step) => ({ sender: { send: (_c, p) => {
    const text = String(p?.text || "");
    job.log(text, p?.type || "info");
    if (/Direct Samsung connection is active/.test(text) && steps.connect.status !== "done") steps.connect.done("Connected");
    if (/^(Removing|Removed|Closed) /.test(text)) step.detail(text);
  } } });
  if (steps.remove) {
    steps.remove.start("Removing…");
    let summary = "";
    const r = await handlers.get("installer:run")({ sender: { send: (c, p) => { if (/^Removed \d+ of/.test(String(p?.text || ""))) summary = p.text; pipe(steps.remove).sender.send(c, p); } } },
      { platform: "samsung", action: "remove", options: { ip, apps: choices.removeApps, mode: "simple" } });
    if (r?.ok) steps.remove.done(summary || "Removed"); else steps.remove.fail(r?.error || "Couldn't remove them");
  }
  if (steps.close) {
    steps.close.start("Asking the TV…");
    let summary = "";
    const r = await handlers.get("installer:run")({ sender: { send: (c, p) => { if (/^Closed \d+ background|didn't answer/.test(String(p?.text || ""))) summary = p.text; pipe(steps.close).sender.send(c, p); } } },
      { platform: "samsung", action: "close", options: { ip, mode: "simple" } });
    if (r?.ok) steps.close.done(summary || "Done"); else steps.close.skip(r?.error || "The TV didn't answer");
  }
}

async function run({ ip, choices }, job) {
  const app = appChoice(choices);
  if (extrasOnly(choices)) {
    const steps = Object.fromEntries(stepsFor(choices).map((def) => [def.id, job.step(def.id)]));
    steps.connect.start(`Connecting to ${ip}…`);
    if (Object.keys(steps).length === 1) { steps.connect.skip("Nothing was picked, so nothing changed on the TV"); return { deviceKey: `samsung-${ip}` }; }
    await runCleanup({ ip, choices }, job, steps);
    await runButtons({ ip, choices }, job, steps);
    if (steps.connect.status !== "done") steps.connect.done("Connected");
    const saved = await store.getDevice(`samsung-${ip}`);
    await store.saveDevice({ id: `samsung-${ip}`, platform: "samsung", profile: "samsung", ip, choices: { ...(saved?.choices || {}), buttons: keptButtons(choices) } });
    return { deviceKey: `samsung-${ip}` };
  }
  const first = app === "basic" ? "basic" : "legacy";
  const steps = Object.fromEntries(stepsFor(choices).map((def) => [def.id, job.step(def.id)]));
  let current = "connect", fit = "";
  const begin = (id, detail = "") => {
    const order = stepsFor(choices).map((def) => def.id);
    for (const earlier of order.slice(0, order.indexOf(id))) {
      if (steps[earlier].status === "running" || steps[earlier].status === "waiting" || steps[earlier].status === "pending") steps[earlier].done();
    }
    if (steps[id].status === "pending") steps[id].start(detail);
    current = id;
  };
  begin("connect", `Connecting to ${ip}…`);

  const event = {
    sender: {
      send: (_channel, payload) => {
        const text = String(payload?.text || "");
        job.log(text, payload?.type || "info");
        if (/Direct Samsung connection is active/.test(text)) steps.connect.done("Connected");
        else if (/Samsung sign-in needed|Opening Samsung login/.test(text)) { begin("cert"); steps.cert.waiting("Sign in to Samsung in Chrome, then come back here."); }
        else if (/Creating the Samsung certificate/.test(text)) { begin("cert"); steps.cert.resume("Creating the certificate (30-60s)…"); }
        else if (/certificate created|already saved for this TV|pre-signed package|Signed in \d+s/.test(text)) { begin("cert"); steps.cert.done(/created/.test(text) ? "Created and saved" : "Using the saved one"); }
        else if (/Using the .* build|TV reports Tizen|did not report its Tizen/.test(text)) { fit = text; if (current === "connect") steps.connect.detail(text); }
        else if (/Downloading .*: (\d+)%/.test(text)) { steps[current].detail(text); }
        else if (/Uploading to TV: (\d+)%/.test(text)) { begin("upload"); const pct = Number(text.match(/(\d+)%/)[1]); steps.upload.progress(pct / 100, text.replace("Uploading to TV: ", "")); }
        else if (/Verified on TV|Upload finished/.test(text)) { begin("upload"); if (/Verified/.test(text)) steps.upload.done(text.replace("Verified on TV: ", "")); }
        else if (/vd_appinstall|pkgcmd/.test(text) && payload?.type === "command") { begin("install", "Installing (native apps can take a few minutes)…"); }
        else if (/Installing on the TV/.test(text)) { begin("install", text); }
        else if (/was_execute|Launching/.test(text) && steps.finish) { begin("finish"); }
      }
    }
  };

  if (cleanupSteps(choices).length) {
    const cleanSteps = Object.fromEntries(cleanupSteps(choices).map((def) => [def.id, steps[def.id]]));
    await runCleanup({ ip, choices }, job, { ...cleanSteps, connect: steps.connect });
    current = "connect";
  }

  const basicConfig = app === "legacy" ? null : await nuvioBasic.getConfig();
  const result = await handlers.get("installer:run")(event, {
    platform: "samsung",
    action: "install",
    options: { app: first, ip, mode: "simple", legacyVariant: choices.legacyVariant || "auto", variantHint: (await store.getDevice(`samsung-${ip}`))?.variantHint || "", legacyVersion: first === "legacy" ? (choices.legacyVersion || "") : "", cleanInstall: Boolean(choices.cleanInstall), samsungCert: { auto: true }, basicConfig }
  });
  if (!result?.ok) {
    const failing = Object.values(steps).find((step) => step.status === "running" || step.status === "waiting") || steps[current];
    failing.fail(result?.error || "Install failed");
    throw new Error(result?.error || "Install failed");
  }
  for (const id of ["connect", "cert", "upload"]) if (steps[id].status !== "done") steps[id].done();
  /* Say which build went on and why, e.g. "TV reports Tizen 5.0; using the Tizen 4 / 5 / 5.5 build." */
  if (first === "legacy" && fit) steps.install.done(fit); else if (steps.install.status !== "done") steps.install.done();
  for (const def of cleanupSteps(choices)) if (steps[def.id].status === "pending") steps[def.id].skip();

  // Both: Nuvio Basic goes on second, over the connection and certificate that just worked.
  if (app === "both") {
    steps.basic.start("Building Nuvio Basic with your addons…");
    const second = await handlers.get("installer:run")({
      sender: {
        send: (_channel, payload) => {
          const text = String(payload?.text || "");
          job.log(text, payload?.type || "info");
          if (/Uploading to TV: (\d+)%/.test(text)) steps.basic.progress(Number(text.match(/(\d+)%/)[1]) / 100, "Uploading");
          else if (/vd_appinstall|Installing on the TV/.test(text)) steps.basic.detail("Installing…");
        }
      }
    }, {
      platform: "samsung", action: "install",
      options: { app: "basic", ip, mode: "simple", cleanInstall: Boolean(choices.cleanInstall), samsungCert: { auto: true }, basicConfig }
    });
    if (second?.ok) steps.basic.done("Installed");
    else steps.basic.fail(second?.error || "Nuvio Basic install failed");
  }

  if (buttons.buttonSteps(choices).length) await runButtons({ ip, choices }, job, steps);

  const launchApp = app === "legacy" ? "legacy" : "basic";
  const name = launchApp === "basic" ? "Nuvio Basic" : "Nuvio";
  if (steps.finish && steps.finish.status !== "done") {
    begin("finish", `Opening ${name}…`);
    const launched = await handlers.get("installer:run")({ sender: { send: (_c, p) => job.log(String(p?.text || "")) } }, {
      platform: "samsung", action: "launch", options: { app: launchApp, ip, mode: "simple", samsungCert: { auto: true } }
    }).catch(() => null);
    steps.finish.done(launched?.ok ? `${name} is opening on the TV` : `Installed. Open ${name} from the TV's apps.`);
  }
  await store.saveDevice({ id: `samsung-${ip}`, platform: "samsung", profile: "samsung", ip, lastSetup: Date.now(), choices: { variantPick: choices.legacyVariant && choices.legacyVariant !== "auto" ? choices.legacyVariant : "", openAfter: choices.openAfter !== false, legacyVersion: choices.legacyVersion || "", app, buttons: keptButtons(choices) } });
  return { deviceKey: `samsung-${ip}` };
}

/* What the buttons do now, for next time's plan ("restore" means back to the real app). */
function keptButtons(choices) {
  const out = {};
  for (const [k, v] of Object.entries(choices.buttons || {})) if (v && v !== "restore") out[k] = v;
  return out;
}

module.exports = { init, inspect, run, stepsFor, cleanupSteps, variantFromModel, VARIANTS, APPS };
