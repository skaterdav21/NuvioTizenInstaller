// Rename and swap names on two mock Android TV boxes (an onn and a Shield) through the real handler.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const mock = require("./mock-adbd.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "renametest-"));
process.env.NUVIO_DATA_DIR = tmp;
const store = require("../nodejs-project/src/core/store");
const jobs = require("../nodejs-project/src/core/jobs");
const android = require("../nodejs-project/src/platforms/android");
const appHandlers = require("../nodejs-project/src/app-handlers");

// One fake box: global/secure settings that understand single-quoted shell values, and a reboot counter.
function fakeBox(initialName) {
  const box = { global: { device_name: initialName }, secure: { bluetooth_name: initialName }, reboots: 0 };
  const unquote = (text) => text.slice(1, -1).replace(/'\\''/g, "'");
  box.shell = (command) => {
    for (const [, ns, key, value] of command.matchAll(/settings put (global|secure) (\w+) ('(?:[^']|'\\'')*')/g)) box[ns][key] = unquote(value);
    const get = command.match(/^settings get (global|secure) (\w+)/);
    if (get) return `${box[get[1]][get[2]] ?? "null"}\n`;
    if (command === "reboot") { box.reboots += 1; return ""; }
    return "";
  };
  return box;
}

const waitJob = (id) => new Promise((resolve) => {
  const tick = () => { const job = jobs.getJob(id); if (job && job.status !== "running") resolve(job); else setTimeout(tick, 20); };
  tick();
});

(async () => {
  const handlers = new Map();
  appHandlers.register(handlers, { userDataDir: tmp, bundledDir: path.join(tmp, "bundled"), broadcast: () => {} });
  const call = (name, arg) => handlers.get(name)({}, arg);

  const onn = fakeBox("Living Room onn");
  const shield = fakeBox("Bedroom Shield");
  const a = await mock.start({ port: 25571, shell: onn.shell });
  const b = await mock.start({ port: 25572, shell: shield.shell });
  await store.saveDevice({ id: "android-onn1", platform: "android", profile: "onn", ip: "127.0.0.1:25571", name: "onn 4K Pro", tvName: "Living Room onn" });
  await store.saveDevice({ id: "android-shield1", platform: "android", profile: "shield", ip: "127.0.0.1:25572", name: "NVIDIA SHIELD Android TV", tvName: "Bedroom Shield" });

  // Validation
  assert.throws(() => android.cleanName("   "), /Type a name/);
  assert.throws(() => android.cleanName("x".repeat(41)), /40 characters/);
  assert.strictEqual(android.cleanName("  Bedroom\t\n onn "), "Bedroom onn");
  await assert.rejects(call("device:rename", { targets: [] }), /Pick one TV/);
  await assert.rejects(call("device:rename", { targets: [{ ip: "127.0.0.1:25571", deviceKey: "android-onn1", name: "Same" }, { ip: "127.0.0.1:25572", deviceKey: "android-shield1", name: "same" }] }), /same name/);
  await assert.rejects(call("device:rename", { targets: [{ ip: "bad ip; reboot", name: "X" }] }), /no saved IP/);

  // Swap the two names (the exact "moved rooms" case), with restart.
  const swap = await call("device:rename", { targets: [
    { ip: "127.0.0.1:25571", deviceKey: "android-onn1", name: "Bedroom onn" },
    { ip: "127.0.0.1:25572", deviceKey: "android-shield1", name: "Living Room Shield" }
  ] });
  const swapped = await waitJob(swap.jobId);
  console.log("swap:", swapped.steps.map((s) => `${s.label} = ${s.status} (${s.detail})`).join("\n      "));
  assert.strictEqual(swapped.status, "done");
  assert.ok(swapped.steps.every((s) => s.status === "done"), "both steps done");
  assert.strictEqual(swapped.result.kind, "rename");
  assert.strictEqual(onn.global.device_name, "Bedroom onn");
  assert.strictEqual(onn.secure.bluetooth_name, "Bedroom onn");
  assert.strictEqual(shield.global.device_name, "Living Room Shield");
  assert.strictEqual(shield.secure.bluetooth_name, "Living Room Shield");
  assert.strictEqual(onn.reboots, 1, "onn restarted");
  assert.strictEqual(shield.reboots, 1, "Shield restarted");
  assert.strictEqual((await store.getDevice("android-onn1")).tvName, "Bedroom onn");
  assert.strictEqual((await store.getDevice("android-shield1")).previousTvName, "Bedroom Shield");

  // Rename without restart; quotes and shell characters stay literal.
  const tricky = `Dave's "Den"; reboot $(id)`;
  const one = await call("device:rename", { targets: [{ ip: "127.0.0.1:25572", deviceKey: "android-shield1", name: tricky }], restart: false });
  const renamed = await waitJob(one.jobId);
  assert.strictEqual(renamed.status, "done");
  assert.strictEqual(shield.global.device_name, tricky, "name stored literally");
  assert.strictEqual(shield.reboots, 1, "no restart when turned off");
  assert.ok(/next restart/.test(renamed.result.message));

  assert.strictEqual(a.state.violations + b.state.violations, 0);
  a.server.close(); b.server.close();
  console.log("android rename: all checks passed");
  process.exit(0);
})().catch((error) => { console.error("FAIL", error); process.exit(1); });
