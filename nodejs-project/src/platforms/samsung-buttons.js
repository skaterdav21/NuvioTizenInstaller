// Samsung remote buttons: make the Netflix or Prime Video button open Nuvio.
//
// Samsung has no setting for these buttons. A button simply opens whatever app is installed under that
// service's app ID (if none is, it opens the store page). So the real app is removed and a tiny stand-in
// is installed under the same ID; the stand-in opens Nuvio Basic (or Nuvio Classic) and closes itself.
// Same idea as the Fire TV "Remapper" apps. Undo: remove the stand-in, and the button opens the store
// page for the real app again.
"use strict";

const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const JSZip = require("jszip");

// The IDs these buttons open, as Samsung's own app list shows them. Detected from the TV when the app
// is installed; these are the fallbacks (2016-2023 TVs use them).
const BUTTONS = {
  netflix: { label: "Netflix", ids: ["RN1MCdNq8t.Netflix"], match: /netflix/i },
  prime: { label: "Prime Video", ids: ["evKhCgZelL.AmazonIgnitionLauncher2"], match: /prime ?video|amazon ?(instant|prime|ignition)/i }
};

// Where a button can go. Each falls back to the other Nuvio if the first isn't on the TV.
const TARGETS = {
  basic: { label: "Nuvio Basic", ids: ["NuvBasic01.NuvioBasic", "NuvioTV002.Nuvio"] },
  legacy: { label: "Nuvio Classic", ids: ["NuvioTV002.Nuvio", "NuvBasic01.NuvioBasic"] }
};

const STUB_NAME = (button) => `Nuvio (${BUTTONS[button].label} button)`;
const TIZEN_ID = /^[A-Za-z0-9]{10}\.[A-Za-z0-9_-]+$/;

function ids(app) {
  return [app.app_tizen_id, app.app_id, app.app_package_id, app.package_id].map((v) => String(v || "").trim()).filter(Boolean);
}
function title(app) {
  return String(app.app_title || app.app_name || app.name || app.title || "").trim();
}

// From the TV's app list: the button's real app, our stand-in, and which ID the button opens.
function inspectButton(apps, button) {
  const b = BUTTONS[button];
  if (!b) throw new Error(`Unknown button: ${button}`);
  let real = null, stub = null;
  for (const app of apps || []) {
    const appIds = ids(app), name = title(app);
    const isButtonApp = appIds.some((id) => b.ids.includes(id)) || b.match.test(name) || appIds.some((id) => b.match.test(id));
    if (!isButtonApp) continue;
    if (/^Nuvio\b/i.test(name)) stub = app; else real = real || app;
  }
  const realId = real ? ids(real).find((id) => TIZEN_ID.test(id)) || "" : "";
  const appId = realId || (stub ? ids(stub).find((id) => TIZEN_ID.test(id)) : "") || b.ids[0];
  return {
    real, stub, appId, packageId: appId.split(".")[0],
    // A real app whose ID isn't a normal store-app ID (e.g. org.tizen.something) is part of the TV's
    // firmware: it can't be removed, so its button can't be taken over.
    builtIn: Boolean(real) && !realId
  };
}

// The stand-in: a black screen for a moment, then Nuvio. Plain ES5 for 2017+ TVs.
async function buildStub(button, target, outDir, appIdOverride) {
  const b = BUTTONS[button], t = TARGETS[target];
  if (!b || !t) throw new Error("Pick a button and where it should go.");
  const appId = appIdOverride || b.ids[0];
  const pkg = appId.split(".")[0];
  if (!TIZEN_ID.test(appId)) throw new Error(`${b.label}'s app on this TV can't be replaced (${appId}).`);
  const zip = new JSZip();
  zip.file("config.xml", `<?xml version="1.0" encoding="UTF-8"?>
<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="http://tvsetup.local/button-${button}" version="99.0.0" viewmodes="maximized">
    <tizen:application id="${appId}" package="${pkg}" required_version="3.0"/>
    <content src="index.html"/>
    <feature name="http://tizen.org/feature/screen.size.normal.1080.1920"/>
    <icon src="icon.png"/>
    <name>${STUB_NAME(button)}</name>
    <tizen:profile name="tv-samsung"/>
    <tizen:privilege name="http://tizen.org/privilege/application.launch"/>
    <tizen:setting screen-orientation="landscape" context-menu="disable" background-support="disable" encryption="disable" install-location="auto" hwkey-event="enable"/>
</widget>
`);
  zip.file("index.html", `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${STUB_NAME(button)}</title>
<style>html,body{margin:0;width:1920px;height:1080px;background:#000;overflow:hidden;font-family:sans-serif;color:#fff}
#m{position:absolute;left:0;right:0;top:500px;text-align:center;font-size:34px;color:#bbb}</style>
<script src="launch.js"></script></head><body><div id="m"></div></body></html>
`);
  zip.file("launch.js", `/* ${STUB_NAME(button)}: opens ${t.label} and closes itself. Installed by TV Setup. */
var TARGETS = ${JSON.stringify(t.ids)};
function quit() { try { tizen.application.getCurrentApplication().exit(); } catch (e) {} }
function go(i) {
  if (i >= TARGETS.length) {
    document.getElementById('m').innerHTML = 'Nuvio isn\\'t installed on this TV. Run Samsung setup in TV Setup on your phone.';
    setTimeout(quit, 8000);
    return;
  }
  try { tizen.application.launch(TARGETS[i], function () { setTimeout(quit, 1500); }, function () { go(i + 1); }); }
  catch (e) { go(i + 1); }
}
window.onload = function () { go(0); };
document.addEventListener('keydown', function (e) { if (e.keyCode === 10009) quit(); });
`);
  zip.file("icon.png", await fsp.readFile(path.join(__dirname, "..", "..", "tizen", "nuvio_basic", "icon.png")));
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const dir = outDir || path.join(os.tmpdir(), "tvsetup-buttons");
  await fsp.mkdir(dir, { recursive: true });
  const out = path.join(dir, `NuvioButton-${button}-${target}.wgt`);
  await fsp.writeFile(out, buffer);
  return { path: out, appId, packageId: pkg };
}

// Steps for the Samsung job: one per button that changes.
function buttonSteps(choices = {}) {
  const out = [];
  for (const button of Object.keys(BUTTONS)) {
    const to = (choices.buttons || {})[button];
    if (!to) continue;
    out.push({ id: `btn-${button}`, label: to === "restore" ? `Give the ${BUTTONS[button].label} button back` : `${BUTTONS[button].label} button opens ${TARGETS[to]?.label || "Nuvio"}` });
  }
  return out;
}

module.exports = { BUTTONS, TARGETS, inspectButton, buildStub, buttonSteps, STUB_NAME };
