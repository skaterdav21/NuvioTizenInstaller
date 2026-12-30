// Android TV / Google TV / Fire TV rooting: what TV Setup can and can't do.
//
// Full root on these devices (Shield, onn, Mi Box, Fire TV Cube, generic boxes) means unlocking the
// bootloader and flashing a Magisk-patched boot image over fastboot from a PC. A phone app can't do the
// fastboot step, so TV Setup does what it can over ADB, the same way the LG module does:
//   1. read the TV's root and bootloader state (verified boot, lock flag, su, Magisk, build type);
//   2. tell the owner whether the TV is rootable and with which community method, with a link to it;
//   3. when a box already has root (su present, or adb runs as root on a userdebug build), use it for a
//      full Home takeover that sticks even on Fire TV and Google TV, where a non-root takeover can only
//      redirect the Home button.
// Nothing here flashes firmware or runs an exploit: rooting itself stays the owner's deliberate, PC-side
// choice. Everything the su takeover changes (home activity, disabled stock launcher) is undoable.
"use strict";

function sq(value) { return `'${String(value).replace(/'/g, "'\\''")}'`; }

// Stock launchers TV Setup replaces when it takes Home over with root.
const STOCK_HOMES = ["com.google.android.tvlauncher", "com.google.android.apps.tv.launcherx", "com.amazon.tv.launcher", "com.amazon.firetv.tv"];
const OUR_LAUNCHERS = { horizon: "com.horizon.home/.HomeActivity", clean: "com.gathin.tvhome/.MainActivity" };

// ---------------------------------------------------------------- probing the device
const PROBE_PROPS = ["ro.boot.verifiedbootstate", "ro.boot.flash.locked", "sys.oem_unlock_allowed",
  "ro.oem_unlock_supported", "ro.secure", "ro.debuggable", "ro.build.type", "ro.board.platform",
  "ro.hardware", "ro.product.board", "ro.boot.vbmeta.device_state"];

async function probe(adb) {
  const propCmd = PROBE_PROPS.map((p) => `echo "@@${p}=$(getprop ${p})"`).join("; ");
  // su / Magisk detection that never triggers a superuser prompt: look for the binaries and the Magisk
  // package, and read the current uid (userdebug builds already answer adb shell as root).
  const checkCmd = `echo "@@id=$(id -u 2>/dev/null)"; ` +
    `for p in /sbin/su /system/bin/su /system/xbin/su /su/bin/su /debug_ramdisk/su /sbin/.magisk /data/adb/magisk; do [ -e "$p" ] && echo "@@su=$p"; done; ` +
    `(pm path com.topjohnwu.magisk >/dev/null 2>&1 && echo "@@magiskpkg=1"); ` +
    `(command -v magisk >/dev/null 2>&1 && echo "@@magiskbin=1"); true`;
  return parseProbe(await adb.shell(`${propCmd}; ${checkCmd}`));
}

// Pure: turns the @@key=value lines into a probe result. Kept separate so it can be unit-tested.
function parseProbe(out) {
  const info = {}; const su = [];
  for (const line of String(out).split("\n")) {
    const m = line.match(/^@@([^=]+)=(.*)$/);
    if (!m) continue;
    if (m[1] === "su") su.push(m[2].trim()); else info[m[1]] = m[2].trim();
  }
  const uid = info.id === "0";
  const locked = info["ro.boot.flash.locked"];
  const vbs = (info["ro.boot.verifiedbootstate"] || "").toLowerCase();
  const vbmeta = (info["ro.boot.vbmeta.device_state"] || "").toLowerCase();
  const magisk = info.magiskpkg === "1" || info.magiskbin === "1" || su.some((p) => /magisk/.test(p));
  return {
    rooted: su.length > 0 || magisk || uid,
    adbRoot: uid,
    suPaths: su,
    magisk,
    // "unlocked" only when the TV actually reports an unlocked bootloader; oem_unlock_allowed means it
    // *can* be unlocked, which is a different thing, so it never counts as unlocked here.
    bootloaderUnlocked: locked === "0" || vbs === "orange" || vbmeta === "unlocked",
    bootloaderLocked: locked === "1" || vbs === "green" || vbmeta === "locked",
    oemUnlockAllowed: info["sys.oem_unlock_allowed"] === "1" || info["ro.oem_unlock_supported"] === "1",
    debuggable: info["ro.debuggable"] === "1" || info["ro.build.type"] === "userdebug" || info["ro.build.type"] === "eng",
    buildType: info["ro.build.type"] || "",
    soc: detectSoc(info["ro.board.platform"], info["ro.hardware"], info["ro.product.board"])
  };
}

function detectSoc(platform, hardware, board) {
  const s = `${platform || ""} ${hardware || ""} ${board || ""}`.toLowerCase();
  if (/tegra|\bt210\b|\bt194\b/.test(s)) return "tegra";
  if (/mt\d{3,}|mediatek|\bmt\b/.test(s)) return "mediatek";
  if (/amlogic|meson|^gxl|g12[ab]|sm1|\baml\b/.test(s)) return "amlogic";
  if (/rockchip|rk3\d/.test(s)) return "rockchip";
  if (/allwinner|sun\d/.test(s)) return "allwinner";
  if (/exynos/.test(s)) return "exynos";
  if (/msm|qcom|sdm|snapdragon|kona|lito|bengal/.test(s)) return "qualcomm";
  return "";
}

// ---------------------------------------------------------------- rootability verdict
// device: the readDevice/summary object (manufacturer, brand, model, device codename, isFire, isGoogleTv, sdk).
// p: a probe() result. Returns { level, title, text, method, url, canTakeover }.
// level: rooted | likely | maybe | unlikely.
function rootOutlook(device = {}, p = {}) {
  const man = (device.manufacturer || "").toLowerCase();
  const brand = (device.brand || "").toLowerCase();
  const model = (device.model || "").toLowerCase();
  const code = (device.device || device.codename || "").toLowerCase();
  const name = `${man} ${brand} ${model} ${code}`;
  const warn = "Rooting unlocks the bootloader, which wipes the TV and can brick it. The flashing step needs a PC with fastboot, so TV Setup can't do it for you. Confirm your exact model and firmware on the guide first.";

  if (p.rooted) {
    return {
      level: "rooted", canTakeover: true, title: p.adbRoot && !p.magisk ? "Root over ADB" : "Rooted",
      text: p.magisk ? "Magisk root is active on this TV. TV Setup can use it to fully take over the Home button, even where Amazon or Google normally won't allow it."
        : p.adbRoot ? "This TV answers ADB as root (a userdebug build). TV Setup can use that to fully take over the Home button."
        : "This TV has root (su is present). TV Setup can use it to fully take over the Home button."
    };
  }

  const likely = (title, text, url) => ({ level: "likely", canTakeover: false, title, text: `${text} ${warn}`, method: title, url });
  const maybe = (title, text, url) => ({ level: "maybe", canTakeover: false, title, text: `${text} ${warn}`, method: title, url });
  const unlikely = (title, text, url) => ({ level: "unlikely", canTakeover: false, title, text, url });

  // NVIDIA Shield TV (foster 2015/2017, darcy/sif 2019, mdarcy 2019 Pro): bootloader unlocks, Magisk flashes.
  if (/nvidia|shield/.test(name) || ["foster", "darcy", "sif", "mdarcy"].includes(code)) {
    return likely("NVIDIA Shield (fastboot + Magisk)",
      "The Shield's bootloader unlocks with `fastboot oem unlock` and takes a Magisk-patched boot image. It's one of the most root-friendly TV devices.",
      "https://wiki.lineageos.org/devices/#nvidia");
  }
  // Walmart onn. 4K / onn. 4K Pro: Gen 1 (2021) has a well-documented unlock + Magisk method.
  if (/onn/.test(name) || /walmart/.test(man)) {
    return likely("Walmart onn. 4K (fastboot + Magisk)",
      "The 2021 onn. 4K box unlocks over fastboot and roots with Magisk; later onn. models vary.",
      "https://github.com/amit-raut/Onn.-4k-Streaming-Box-Rooting-and-Remote-Button-Remapping");
  }
  // Xiaomi Mi Box S / TV Stick (oneday, jaws): community fastboot + Magisk without teardown.
  if (/xiaomi|mibox|mi box/.test(name) || ["oneday", "jaws"].includes(code)) {
    return likely("Xiaomi Mi Box S (fastboot + Magisk)",
      "The Mi Box S unlocks over fastboot and takes a Magisk-patched boot image, no teardown needed.",
      "https://gist.github.com/supechicken/3c8378be3469bc2f82b7b319f202ed82");
  }
  // Fire TV: Amazon locks these hard; root is model + firmware specific and often needs an older build.
  if (device.isFire || /amazon|fire ?tv|aft/.test(name)) {
    const cube3 = /aftgazl|gazelle/.test(name);
    return maybe(cube3 ? "Fire TV Cube 3 (gazelle, PS7718 or older)" : "Fire TV (model + firmware specific)",
      cube3 ? "The 3rd-gen Cube on firmware PS7718 or older has a public bootloader unlock and persistent Magisk root."
        : "Some Fire TV models root on specific (usually older) firmware; MediaTek models can get temporary root over ADB. Check your exact model and firmware before updating it, since newer firmware is often patched.",
      "https://www.aftvnews.com/root/");
  }
  // Chromecast with Google TV (sabrina HD, boreal 4K): bootloader is locked with no public unlock.
  if (/chromecast|sabrina|boreal/.test(name)) {
    return unlikely("Chromecast with Google TV",
      "Google locks the Chromecast bootloader and there's no public root for it, so TV Setup's non-root clean home (which redirects the Home button) is the way to go here.",
      "");
  }
  // Generic MediaTek / Amlogic boxes: cheap boxes are the most likely to have an ADB-run temp-root path,
  // and many already ship rootable or pre-rooted.
  if (p.soc === "mediatek") {
    return maybe("Generic MediaTek box (mtk-su)",
      "MediaTek TV boxes can often get temporary root over ADB with mtk-su, and some ship rootable. Search your exact box plus \"root\" to confirm.",
      "https://forum.xda-developers.com/t/mtk-su.3915714/");
  }
  if (p.soc === "amlogic" || p.soc === "rockchip" || p.soc === "allwinner") {
    return maybe(`Generic ${p.soc[0].toUpperCase()}${p.soc.slice(1)} box`,
      "Many cheap Amlogic, Rockchip and Allwinner TV boxes ship with an unlockable or already-unlocked bootloader, or even pre-rooted. Search your exact box plus \"root\" to confirm.",
      "");
  }
  if (p.bootloaderUnlocked) {
    return likely("Bootloader already unlocked",
      "This TV's bootloader is already unlocked, so flashing a Magisk-patched boot image for your model should get you root.",
      "");
  }
  return maybe("Depends on the model",
    "Whether this TV can be rooted depends on its chipset and bootloader. Search your exact model plus \"root xda\" to see what the community has found.",
    "");
}

// ---------------------------------------------------------------- full Home takeover with root
// Uses su to make our launcher the real default Home and disable the stock launcher, which sticks even on
// Fire TV and Google TV. Everything is undoable (re-enable the stock package, clear the home activity).
async function fullTakeover(adb, { style = "clean", extraStock = [] } = {}) {
  const activity = OUR_LAUNCHERS[style] || OUR_LAUNCHERS.clean;
  const pkg = activity.split("/")[0];
  const installed = (await adb.shell(`pm path ${pkg} >/dev/null 2>&1 && echo yes`)).trim();
  if (!installed.includes("yes")) throw new Error(`${style === "horizon" ? "Horizon Home" : "The clean home screen"} isn't installed yet. Run setup and set it up first.`);
  // Confirm root responds (quickly) before leaning on it.
  const who = (await adb.shell(`su -c id -u 2>/dev/null || echo nosu`, 15000)).trim();
  if (!/^0\b/.test(who)) throw new Error("This TV didn't grant root. If it has Magisk, allow the Shell request on the TV and try again.");
  const su = (cmd) => adb.shell(`su -c ${sq(cmd)} 2>&1`, 20000);
  await su(`cmd package set-home-activity --user 0 ${activity}`);
  await su(`cmd package compile -m speed -f ${pkg} || true`);
  const disabled = [];
  const wanted = [...new Set([...STOCK_HOMES, ...extraStock])].filter((s) => s && s !== pkg);
  for (const stock of wanted) {
    const present = (await adb.shell(`pm path ${stock} >/dev/null 2>&1 && echo yes`)).trim();
    if (!present.includes("yes")) continue;
    const r = await su(`pm disable-user --user 0 ${stock}`);
    if (/new state|disabled/i.test(r)) disabled.push(stock);
  }
  return { activity, disabled };
}

async function undoTakeover(adb, { disabled = [] } = {}) {
  const su = (cmd) => adb.shell(`su -c ${sq(cmd)} 2>&1`, 20000);
  for (const pkg of disabled) await su(`pm enable ${pkg}`);
  return { enabled: disabled };
}

module.exports = { probe, parseProbe, detectSoc, rootOutlook, fullTakeover, undoTakeover, STOCK_HOMES, OUR_LAUNCHERS };
