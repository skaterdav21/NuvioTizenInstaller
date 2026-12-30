// Android TV / Fire TV / Google TV root detection, verdict and su takeover.
"use strict";
const assert = require("node:assert");
const r = require("../nodejs-project/src/platforms/android-root");

let n = 0;
const ok = (name, cond) => { n++; assert.ok(cond, name); };

// ---- detectSoc ----
ok("mediatek soc", r.detectSoc("mt8696", "mt8696", "") === "mediatek");
ok("amlogic soc", r.detectSoc("", "amlogic", "g12a") === "amlogic");
ok("qualcomm soc", r.detectSoc("", "qcom", "msmnile") === "qualcomm");
ok("tegra soc", r.detectSoc("tegra", "", "") === "tegra");
ok("rockchip soc", r.detectSoc("", "rk3328", "") === "rockchip");
ok("unknown soc", r.detectSoc("", "", "") === "");

// ---- parseProbe ----
const locked = r.parseProbe("@@id=2000\n@@ro.boot.flash.locked=1\n@@ro.boot.verifiedbootstate=green\n@@ro.board.platform=mt8696\n");
ok("locked not rooted", locked.rooted === false && locked.adbRoot === false);
ok("locked bootloader", locked.bootloaderLocked === true && locked.bootloaderUnlocked === false);
ok("locked soc", locked.soc === "mediatek");

const unlocked = r.parseProbe("@@id=2000\n@@ro.boot.flash.locked=0\n@@ro.boot.verifiedbootstate=orange\n");
ok("unlocked bootloader", unlocked.bootloaderUnlocked === true && unlocked.bootloaderLocked === false);

const magisk = r.parseProbe("@@id=2000\n@@su=/system/bin/su\n@@magiskpkg=1\n");
ok("magisk rooted", magisk.rooted === true && magisk.magisk === true);

const adbroot = r.parseProbe("@@id=0\n@@ro.build.type=userdebug\n");
ok("adb root", adbroot.rooted === true && adbroot.adbRoot === true && adbroot.debuggable === true);

// oem_unlock_allowed must NOT count as actually unlocked
const canUnlock = r.parseProbe("@@id=2000\n@@sys.oem_unlock_allowed=1\n@@ro.boot.flash.locked=1\n");
ok("oem-unlock-allowed is not unlocked", canUnlock.bootloaderUnlocked === false && canUnlock.oemUnlockAllowed === true);

// ---- rootOutlook ----
const shield = r.rootOutlook({ manufacturer: "NVIDIA", model: "SHIELD Android TV", device: "sif" }, locked);
ok("shield likely", shield.level === "likely" && /Shield/.test(shield.title) && shield.url.includes("lineageos"));

const onn = r.rootOutlook({ manufacturer: "Walmart", model: "onn. 4K Streaming Box", device: "dopinder" }, locked);
ok("onn likely", onn.level === "likely" && onn.url.includes("github.com"));

const cube = r.rootOutlook({ isFire: true, manufacturer: "Amazon", model: "AFTGAZL", device: "gazelle" }, locked);
ok("fire cube maybe + aftvnews", cube.level === "maybe" && cube.url.includes("aftvnews"));

const cc = r.rootOutlook({ manufacturer: "Google", model: "Chromecast", device: "sabrina" }, locked);
ok("chromecast unlikely", cc.level === "unlikely" && cc.canTakeover === false);

const mtk = r.rootOutlook({ manufacturer: "Generic" }, locked);
ok("generic mediatek maybe", mtk.level === "maybe" && /mtk-su/.test(mtk.title));

const rooted = r.rootOutlook({ manufacturer: "Amazon", isFire: true }, magisk);
ok("rooted canTakeover", rooted.level === "rooted" && rooted.canTakeover === true);

// every verdict carries the wipe/brick/PC caution except an already-rooted or no-method one
for (const o of [shield, onn, cube, mtk]) ok(`caution present (${o.title})`, /wipe|brick|PC|fastboot/i.test(o.text));

// ---- fullTakeover with a fake rooted adb ----
(async () => {
  const log = [];
  const fakeAdb = {
    async shell(cmd) {
      log.push(cmd);
      if (/pm path com\.gathin\.tvhome/.test(cmd)) return "yes\n";
      if (/pm path com\.amazon\.tv\.launcher/.test(cmd)) return "yes\n";
      if (/pm path /.test(cmd)) return ""; // other stock homes absent
      if (/id -u/.test(cmd)) return "0\n";
      if (/set-home-activity/.test(cmd)) return "Success\n";
      if (/disable-user/.test(cmd)) return "Package com.amazon.tv.launcher new state: disabled-user\n";
      return "";
    }
  };
  const res = await r.fullTakeover(fakeAdb, { style: "clean" });
  ok("takeover set home activity", log.some((c) => /set-home-activity --user 0 com\.gathin\.tvhome\/\.MainActivity/.test(c)));
  ok("takeover disabled amazon home", res.disabled.includes("com.amazon.tv.launcher"));
  ok("takeover used su -c", log.some((c) => /su -c /.test(c)));

  // refuses when root doesn't answer
  const noRoot = { async shell(cmd) { return /pm path com\.gathin\.tvhome/.test(cmd) ? "yes\n" : /id -u/.test(cmd) ? "nosu\n" : ""; } };
  let threw = false;
  try { await r.fullTakeover(noRoot, { style: "clean" }); } catch { threw = true; }
  ok("takeover refuses without root", threw);

  // refuses when launcher not installed
  let threw2 = false;
  try { await r.fullTakeover({ async shell() { return ""; } }, { style: "clean" }); } catch { threw2 = true; }
  ok("takeover refuses without launcher", threw2);

  console.log(`android-root: ${n} checks passed`);
})();
