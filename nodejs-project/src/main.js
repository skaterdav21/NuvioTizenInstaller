
const { app, BrowserWindow, clipboard, dialog, ipcMain, shell } = require("./electron-shim");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const querystring = require("node:querystring");
const { Readable } = require("node:stream");
const adbhost = require("adbhost");
const AdbPacket = require("adbhost/lib/packet.js");
const JSZip = require("jszip");
const forge = require("node-forge");
const { DOMParser, XMLSerializer } = require("@xmldom/xmldom");
const { Signature, SamsungCertificateCreator } = require("tizen");

const configPath = path.join(__dirname, "..", "installer.config.json");
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

const appDisplayName = "Nuvio TV Installer";
const legacyUserDataNames = ["Nuvio WebTV Installer"];
const isWindows = process.platform === "win32";
const appIconPath = path.join(__dirname, "..", "build", "icon.png");
const adbCommands = AdbPacket.commands;
const tizenEngineFsServicePath = "services/tizen/enginefs-service.js";
const tizenEngineFsRuntimePaths = [
  "services/tizen/runtime/media-http.cjs",
  "services/tizen/runtime/tx3g-subtitle-parser.cjs",
  "services/tizen/runtime/tx3g-subtitle-service.cjs",
  "services/tizen/runtime/embedded-text-subtitle-parser.cjs"
];
const tizenEngineFsServicePort = 2710;
const tizenPluginServicePath = "services/tizen/plugin-service.js";
const tizenPluginServiceSourcePath = "services/plugin-http.cjs";
const tizenPluginServicePort = 2711;
let migratedLegacySamsungCertificateCount = 0;
// Android port: the Plex client (SamSUCKS fork) ships inside the app as an unsigned WGT.
const bundledPlexPackagePath = path.join(__dirname, "..", "bundled", "plex.wgt");
const plexAppIds = ["PlexTizen1.plex", "PlexTizen1"];
// Nuvio Legacy: native C/SDL2 build (iqui27/nuvio-native-legacy), shipped as unsigned TPKs per Tizen generation.
const legacyRepo = "iqui27/nuvio-native-legacy";
const legacyAppIds = ["NuvioTV002.Nuvio", "NuvioTV002"];
const nuvioBasic = require("./platforms/nuvio-basic");
const basicAppIds = nuvioBasic.APP_IDS;
const samsungButtons = require("./platforms/samsung-buttons");
const legacyVariants = {
  "40": { pattern: /-NuvioTpk40\.tpk$/i, label: "Tizen 4 / 5 / 5.5 (2018-2020)" },
  "60": { pattern: /-NuvioTpk60\.tpk$/i, label: "Tizen 6 (2021)" },
  "65": { pattern: /-NuvioTpk65\.tpk$/i, label: "Tizen 6.5 / 7 (2022-2023)" },
  "80": { pattern: /-NuvioTpk\.tpk$/i, label: "Tizen 8 / 9 (2024+)" }
};

app.setName(appDisplayName);
if (isWindows) {
  app.setAppUserModelId("space.nuvio.webtvinstaller");
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 1000,
    minHeight: 640,
    title: appDisplayName,
    icon: appIconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.loadFile(path.join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(async () => {
  await migrateLegacySamsungCertificateStore();
  createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

function emit(event, payload) {
  event.sender.send("installer:log", payload);
}

function getLocalIPv4Addresses() {
  // Android 11+ blocks os.networkInterfaces(); the Android UI supplies the Wi-Fi IP instead.
  let interfaces = {};
  try {
    interfaces = os.networkInterfaces();
  } catch {}
  return Object.values(interfaces)
    .flat()
    .filter((entry) => entry && entry.family === "IPv4" && !entry.internal)
    .map((entry) => entry.address);
}

function executableCandidates(command) {
  const names = isWindows ? [`${command}.exe`, `${command}.bat`, `${command}.cmd`, command] : [command];
  const home = os.homedir();
  const localBinDir = path.join(__dirname, "..", "node_modules", ".bin");
  const roots = isWindows
    ? [
        "C:\\tizen-studio",
        path.join(process.env.LOCALAPPDATA || "", "tizen-studio")
      ]
    : [
        path.join(home, "tizen-studio"),
        "/opt/tizen-studio"
      ];

  const tizenSubdir = command === "tizen" ? path.join("tools", "ide", "bin") : "tools";
  return [
    ...names.map((name) => path.join(localBinDir, name)),
    ...webOsCliCandidates(command),
    ...roots.flatMap((root) => names.map((name) => path.join(root, tizenSubdir, name)))
  ];
}

function webOsCliCandidates(command) {
  if (!command.startsWith("ares")) {
    return [];
  }

  try {
    const packageJsonPath = require.resolve("@webos-tools/cli/package.json");
    const packageRoot = path.dirname(packageJsonPath);
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    const binPath = packageJson.bin?.[command];
    return binPath ? [path.join(packageRoot, binPath)] : [];
  } catch {
    return [];
  }
}

function lookupCommand(command) {
  return new Promise((resolve) => {
    const lookup = isWindows ? "where" : "which";
    const child = spawn(lookup, [command], { shell: false });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.on("exit", (code) => {
      const firstMatch = stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
      resolve(code === 0 && firstMatch ? firstMatch : "");
    });
    child.on("error", () => resolve(""));
  });
}

async function resolveCommand(command) {
  if (command.startsWith("ares")) {
    const packagedCommand = await resolveCandidateCommand(command);
    if (packagedCommand) {
      return packagedCommand;
    }
  }

  const fromPath = await lookupCommand(command);
  if (fromPath) {
    return fromPath;
  }

  return resolveCandidateCommand(command);
}

async function resolveCandidateCommand(command) {
  for (const candidate of executableCandidates(command)) {
    try {
      await fsp.access(candidate, candidate.endsWith(".js") ? fs.constants.R_OK : fs.constants.X_OK);
      return candidate;
    } catch {}
  }

  return "";
}

function runCommand(event, command, args, options = {}) {
  const spawnSpec = resolveSpawnSpec(command, args);
  emit(event, { type: "command", text: `$ ${spawnSpec.displayCommand} ${formatCommandArgs(spawnSpec.args)}` });

  return new Promise((resolve, reject) => {
    const child = spawn(spawnSpec.command, spawnSpec.args, {
      shell: spawnSpec.shell,
      cwd: options.cwd || undefined,
      env: spawnSpec.env
    });

    let stderr = "";
    child.stdout.on("data", (chunk) => emit(event, { type: "stdout", text: chunk.toString() }));
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      emit(event, { type: "stderr", text });
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        const error = new Error(`${command} exited with code ${code}`);
        error.code = code;
        error.stderr = stderr;
        reject(error);
      }
    });
  });
}

function captureCommand(event, command, args, options = {}) {
  const spawnSpec = resolveSpawnSpec(command, args);
  emit(event, { type: "command", text: `$ ${spawnSpec.displayCommand} ${formatCommandArgs(spawnSpec.args)}` });

  return new Promise((resolve, reject) => {
    const child = spawn(spawnSpec.command, spawnSpec.args, {
      shell: spawnSpec.shell,
      cwd: options.cwd || undefined,
      env: spawnSpec.env
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    function finish(error, result) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      if (error) {
        reject(error);
        return;
      }
      resolve(result);
    }

    const timeout = options.timeoutMs ? setTimeout(() => {
      child.kill();
      finish(new Error(`${command} timed out after ${options.timeoutMs}ms`));
    }, options.timeoutMs) : null;

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      emit(event, { type: "stdout", text });
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      emit(event, { type: "stderr", text });
    });
    child.on("error", finish);
    child.on("exit", (code) => {
      if (code === 0) {
        finish(null, { stdout, stderr });
      } else {
        const error = new Error(`${command} exited with code ${code}`);
        error.code = code;
        error.stdout = stdout;
        error.stderr = stderr;
        finish(error);
      }
    });
  });
}

function resolveSpawnSpec(command, args) {
  if (String(command).endsWith(".js")) {
    const sshCompatPatch = path.join(__dirname, "webos-ssh-compat-patch.js");
    return {
      command: process.execPath,
      args: ["--require", sshCompatPatch, command, ...args],
      displayCommand: command,
      shell: false,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1"
      }
    };
  }

  return {
    command,
    args,
    displayCommand: command,
    shell: isWindows && /\.(?:bat|cmd)$/i.test(String(command)),
    env: process.env
  };
}

function formatCommandArgs(args) {
  const hiddenValueFlags = new Set(["--passphrase"]);
  return args
    .map((arg, index) => hiddenValueFlags.has(args[index - 1]) ? "********" : arg)
    .join(" ");
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      "Accept": "application/vnd.github+json",
      "User-Agent": "Nuvio-TV-Installer"
    }
  });

  if (!response.ok) {
    throw new Error(`GitHub request failed: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

const inFlightJobs = new Map();

// Runs one job per key at a time; a second caller (e.g. Install while Prepare is
// still downloading) waits for the same promise instead of starting over.
function singleFlight(key, job) {
  if (inFlightJobs.has(key)) {
    return inFlightJobs.get(key);
  }
  const promise = Promise.resolve().then(job).finally(() => inFlightJobs.delete(key));
  inFlightJobs.set(key, promise);
  return promise;
}

function formatMb(bytes) {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

async function downloadFile(event, url, targetPath) {
  return singleFlight(`download:${targetPath}`, async () => {
    emit(event, { type: "info", text: `Download ${url}` });
    const response = await fetch(url, {
      headers: { "User-Agent": "Nuvio-TV-Installer" }
    });

    if (!response.ok) {
      throw new Error(`Download failed: ${response.status} ${response.statusText}`);
    }

    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    const total = Number(response.headers.get("content-length") || 0);
    const partialPath = `${targetPath}.part`;
    const file = fs.createWriteStream(partialPath);
    let received = 0;
    let nextReport = 10;
    await new Promise((resolve, reject) => {
      const body = Readable.fromWeb(response.body);
      body.on("data", (chunk) => {
        received += chunk.length;
        if (total > 0) {
          const percent = Math.floor((received / total) * 100);
          if (percent >= nextReport) {
            emit(event, { type: "info", text: `Downloading ${path.basename(targetPath)}: ${percent}% (${formatMb(received)} of ${formatMb(total)})` });
            nextReport = Math.min(100, Math.floor(percent / 10) * 10 + 10);
          }
        }
      });
      body.pipe(file);
      body.on("error", reject);
      file.on("finish", resolve);
      file.on("error", reject);
    });
    if (total > 0 && received !== total) {
      await fsp.rm(partialPath, { force: true });
      throw new Error(`Download was cut off at ${formatMb(received)} of ${formatMb(total)}. Try again.`);
    }
    await fsp.rename(partialPath, targetPath);
  });
}

function releaseAssetForPlatform(release, platform) {
  const platformConfig = config[platform];
  const matcher = new RegExp(platformConfig.assetPattern, "i");
  return Array.isArray(release?.assets)
    ? release.assets.find((item) => matcher.test(item.name))
    : null;
}

function normalizeReleasePlatform(platform) {
  const normalized = String(platform || "").trim().toLowerCase();
  if (normalized === "lg") return "webos";
  if (normalized === "samsung") return "tizen";
  return normalized;
}

async function getRecentReleases(platform, limit = 3) {
  const releasePlatform = normalizeReleasePlatform(platform);
  if (!config[releasePlatform]) {
    throw new Error(`Unsupported platform: ${platform}`);
  }

  const releases = await fetchJson(`https://api.github.com/repos/${config.githubRepo}/releases?per_page=20`);
  return releases
    .filter((release) => !release.draft && releaseAssetForPlatform(release, releasePlatform))
    .slice(0, limit)
    .map((release) => ({
      id: release.id,
      tagName: release.tag_name,
      name: release.name || release.tag_name,
      publishedAt: release.published_at,
      prerelease: Boolean(release.prerelease)
    }));
}

async function resolveReleaseAsset(event, platform, releaseId) {
  const normalizedReleaseId = String(releaseId || "").trim();
  if (normalizedReleaseId && !/^\d+$/.test(normalizedReleaseId)) {
    throw new Error("Invalid GitHub release selection.");
  }

  const releaseUrl = normalizedReleaseId
    ? `https://api.github.com/repos/${config.githubRepo}/releases/${normalizedReleaseId}`
    : `https://api.github.com/repos/${config.githubRepo}/releases/latest`;
  const release = await fetchJson(releaseUrl);
  const asset = releaseAssetForPlatform(release, platform);

  if (!asset) {
    throw new Error(`No ${platform} package was found in GitHub release ${release.tag_name || normalizedReleaseId || "latest"}.`);
  }

  const cacheKey = String(release.tag_name || normalizedReleaseId || "latest").replace(/[^a-z0-9._-]+/gi, "-");
  const cacheDir = path.join(app.getPath("userData"), "packages", cacheKey);
  const targetPath = path.join(cacheDir, asset.name);

  try {
    await fsp.access(targetPath, fs.constants.R_OK);
    emit(event, { type: "info", text: `Using already downloaded package: ${targetPath}` });
  } catch {
    await downloadFile(event, asset.browser_download_url, targetPath);
  }

  return targetPath;
}

function legacyVariantForTizen(version) {
  const parts = parseTizenVersion(version);
  if (parts.length === 0) return "";
  const [major, minor] = parts;
  if (major < 6) return "40";
  if (major === 6 && minor < 5) return "60";
  if (major < 8) return "65";
  return "80";
}

// Every Nuvio Legacy release with its Samsung packages, newest first, so a broken update can be rolled back.
async function listLegacyReleases() {
  let rows = [];
  try {
    rows = await fetchJson(`https://api.github.com/repos/${legacyRepo}/releases?per_page=20`);
  } catch {
    const feed = await fetch(`https://github.com/${legacyRepo}/releases.atom`, { headers: { "User-Agent": "Nuvio-TV-Installer" } });
    const text = feed.ok ? await feed.text() : "";
    rows = [...text.matchAll(/<entry>[\s\S]*?<updated>([^<]+)<\/updated>[\s\S]*?\/releases\/tag\/([^"<\s]+)/g)].map((m) => ({ tag_name: decodeURIComponent(m[2]), published_at: m[1], assets: null }));
  }
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && r.tag_name && !r.draft)
    .map((r) => ({
      tag: r.tag_name,
      date: String(r.published_at || r.created_at || "").slice(0, 10),
      prerelease: Boolean(r.prerelease),
      variants: Array.isArray(r.assets) ? Object.keys(legacyVariants).filter((v) => r.assets.some((a) => legacyVariants[v].pattern.test(a.name))) : null
    }))
    .filter((r) => r.variants === null || r.variants.length);
}

async function getLegacyRelease(event, tag) {
  if (!tag) return getLatestLegacyRelease(event);
  try {
    return await fetchJson(`https://api.github.com/repos/${legacyRepo}/releases/tags/${encodeURIComponent(tag)}`);
  } catch (error) {
    emit(event, { type: "info", text: `GitHub API unavailable (${error?.message || error}); using the usual package names for ${tag}.` });
  }
  const version = tag.replace(/^v/i, "");
  const names = [`Nuvio-${version}-NuvioTpk40.tpk`, `Nuvio-${version}-NuvioTpk60.tpk`, `Nuvio-${version}-NuvioTpk65.tpk`, `Nuvio-${version}-NuvioTpk.tpk`];
  return { tag_name: tag, assets: names.map((name) => ({ name, browser_download_url: `https://github.com/${legacyRepo}/releases/download/${tag}/${name}` })) };
}

async function getLatestLegacyRelease(event) {
  try {
    return await fetchJson(`https://api.github.com/repos/${legacyRepo}/releases/latest`);
  } catch (error) {
    emit(event, { type: "info", text: `GitHub API unavailable (${error?.message || error}); resolving the latest Nuvio Legacy tag from the releases page.` });
  }
  const tagPattern = /\/releases\/tag\/([^/?#"<\s]+)/;
  let tag = "";
  try {
    const response = await fetch(`https://github.com/${legacyRepo}/releases/latest`, {
      redirect: "manual",
      headers: { "User-Agent": "Nuvio-TV-Installer" }
    });
    const match = (response.headers.get("location") || response.url || "").match(tagPattern);
    if (match) tag = decodeURIComponent(match[1]);
  } catch {}
  if (!tag) {
    try {
      const feed = await fetch(`https://github.com/${legacyRepo}/releases.atom`, { headers: { "User-Agent": "Nuvio-TV-Installer" } });
      const match = feed.ok ? (await feed.text()).match(tagPattern) : null;
      if (match) tag = decodeURIComponent(match[1]);
    } catch {}
  }
  if (!tag) throw new Error("Could not find the latest Nuvio Legacy release on GitHub. Check the phone's internet connection and try again.");
  const version = tag.replace(/^v/i, "");
  const names = [`Nuvio-${version}-NuvioTpk40.tpk`, `Nuvio-${version}-NuvioTpk60.tpk`, `Nuvio-${version}-NuvioTpk65.tpk`, `Nuvio-${version}-NuvioTpk.tpk`];
  return {
    tag_name: tag,
    assets: names.map((name) => ({ name, browser_download_url: `https://github.com/${legacyRepo}/releases/download/${tag}/${name}` }))
  };
}

function legacyVariantStorePath() {
  return path.join(app.getPath("userData"), "legacy-variants.json");
}

async function readRememberedLegacyVariants() {
  try {
    return JSON.parse(await fsp.readFile(legacyVariantStorePath(), "utf8")) || {};
  } catch {
    return {};
  }
}

async function rememberLegacyVariant(ip, variant) {
  if (!ip || !legacyVariants[variant]) return;
  const store = await readRememberedLegacyVariants();
  if (store[ip] === variant && store.last === variant) return;
  store[ip] = variant;
  store.last = variant;
  await fsp.mkdir(path.dirname(legacyVariantStorePath()), { recursive: true });
  await fsp.writeFile(legacyVariantStorePath(), JSON.stringify(store, null, 2));
}

async function findCachedLegacyPackage(variant) {
  const packagesDir = path.join(app.getPath("userData"), "packages");
  const found = [];
  for (const dir of await fsp.readdir(packagesDir).catch(() => [])) {
    if (!dir.startsWith("legacy-")) continue;
    for (const name of await fsp.readdir(path.join(packagesDir, dir)).catch(() => [])) {
      if (!legacyVariants[variant].pattern.test(name)) continue;
      const fullPath = path.join(packagesDir, dir, name);
      const stat = await fsp.stat(fullPath).catch(() => null);
      if (stat?.size) found.push({ fullPath, mtimeMs: stat.mtimeMs });
    }
  }
  found.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return found[0]?.fullPath || "";
}

// Which Nuvio Legacy build fits this TV. A build picked by hand wins. Otherwise the TV itself is asked
// for its Tizen version every time (the only sure answer: addresses move between TVs and model numbers
// can mislead), then the model number, then what this TV reported before.
async function pickLegacyVariant(event, transport, requestedVariant, ip = "", hint = "") {
  const requested = String(requestedVariant || "auto").trim();
  if (legacyVariants[requested]) {
    emit(event, { type: "info", text: `Using the ${legacyVariants[requested].label} build of Nuvio Legacy, picked by hand.` });
    return requested;
  }
  if (transport) {
    emit(event, { type: "info", text: "Asking the TV for its Tizen version to pick the right Nuvio Legacy build." });
    const tizenVersion = await readSamsungPlatformVersion(event, transport);
    const variant = legacyVariantForTizen(tizenVersion);
    if (variant) {
      emit(event, { type: "info", text: `TV reports Tizen ${tizenVersion}; using the ${legacyVariants[variant].label} build.` });
      await rememberLegacyVariant(ip, variant);
      return variant;
    }
  }
  const remembered = await readRememberedLegacyVariants();
  // Preparing ahead without the TV: what this TV said last time beats its model number.
  if (!transport && legacyVariants[remembered[ip]]) return remembered[ip];
  if (legacyVariants[hint]) {
    emit(event, { type: "info", text: `Using the ${legacyVariants[hint].label} build, going by the TV's model number.` });
    return hint;
  }
  const fallback = [remembered[ip], transport ? "" : remembered.last].find((v) => legacyVariants[v]) || "40";
  emit(event, { type: "info", text: `The TV did not report its Tizen version, so the ${legacyVariants[fallback].label} build is used. If it won't install or open, pick the TV generation by hand and run setup again.` });
  return fallback;
}

async function resolveLegacyPackage(event, transport, requestedVariant, ip = "", version = "", hint = "") {
  const variant = await pickLegacyVariant(event, transport, requestedVariant, ip, hint);

  let release;
  try {
    release = await getLegacyRelease(event, version);
  } catch (error) {
    if (version) throw error;
    const cached = await findCachedLegacyPackage(variant);
    if (!cached) throw error;
    emit(event, { type: "info", text: `Couldn't check GitHub for a newer Nuvio Legacy (${error?.message || error}); using the downloaded ${path.basename(cached)}.` });
    return { packagePath: cached, variant };
  }
  const asset = Array.isArray(release.assets) ? release.assets.find((item) => legacyVariants[variant].pattern.test(item.name)) : null;
  if (!asset) {
    throw new Error(`Nuvio Legacy ${release.tag_name || "latest"} has no ${legacyVariants[variant].label} package.`);
  }
  emit(event, { type: "info", text: `Nuvio Legacy release ${release.tag_name}: ${asset.name}` });

  const cacheKey = `legacy-${String(release.tag_name || "latest").replace(/[^a-z0-9._-]+/gi, "-")}`;
  const targetPath = path.join(app.getPath("userData"), "packages", cacheKey, asset.name);
  try {
    const stat = await fsp.stat(targetPath);
    if (!stat.size) throw new Error("empty");
    emit(event, { type: "info", text: `Using already downloaded package: ${targetPath}` });
  } catch {
    await downloadFile(event, asset.browser_download_url, targetPath);
  }
  return { packagePath: targetPath, variant };
}

function requireValue(value, label) {
  const normalized = String(value || "").trim();
  if (!normalized) {
    throw new Error(`${label} is required.`);
  }
  return normalized;
}

async function runLg(event, action, options) {
  const ip = String(options.ip || "").trim();
  const passphrase = String(options.lgPassphrase || "").trim();
  let device;
  if (passphrase) {
    device = await configureLgDevice(event, ip, options.deviceName, passphrase);
  } else {
    device = await resolveExistingLgDevice(event, options.deviceName, ip);
  }
  const aresInstall = await resolveCommand("ares-install");
  if (!aresInstall) {
    throw new Error("ares-install was not found in the app package.");
  }

  if (action === "launch") {
    const aresLaunch = await resolveCommand("ares-launch");
    if (!aresLaunch) {
      throw new Error("ares-launch was not found in the app package.");
    }
    await runCommand(event, aresLaunch, ["--device", device, config.webos.appId]);
    return;
  }

  if (action === "uninstall") {
    await runCommand(event, aresInstall, ["--device", device, "--remove", config.webos.appId]);
    return;
  }

  const packagePath = options.packagePath || await resolveReleaseAsset(event, "webos", options.releaseId);
  try {
    await runCommand(event, aresInstall, ["--device", device, packagePath]);
  } catch (error) {
    const errorDetails = `${error?.message || ""}\n${error?.stderr || ""}`;
    if (!passphrase && /authentication methods failed|ssh exec failure/i.test(errorDetails)) {
      throw new Error(
        `LG authentication failed for device "${device}". Enter the current Developer Mode passphrase and press Install again to overwrite the saved profile and SSH key.`
      );
    }
    throw error;
  }
}

function defaultLgDeviceName(ip) {
  return `nuvio-lg-${String(ip || "").trim().replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "") || "tv"}`;
}

function lgDeviceInfoArgs(host) {
  return [
    "--info", "username=prisoner",
    "--info", `host=${host}`,
    "--info", "port=9922",
    "--info", "default=true"
  ];
}

function getWebOsCliDataDirectory() {
  // @webos-tools/cli resolves its data directory from APPDATA first on
  // Windows, then HOME/USERPROFILE. Mirror that resolution so the installer
  // reads and updates the same novacom-devices.json as ares-setup-device.
  const cliHome = process.env.APPDATA || process.env.HOME || process.env.USERPROFILE || os.homedir();
  return path.resolve(cliHome, ".webos", "tv");
}

function getWebOsCliSshDirectory() {
  // ares-novacom resolves SSH keys from HOME/USERPROFILE, independently of
  // the CLI data directory. Keep key discovery aligned with that behavior.
  const cliHome = process.env.HOME || process.env.USERPROFILE || os.homedir();
  return path.resolve(cliHome, ".ssh");
}

async function readLgDevices() {
  const devicesPath = path.join(getWebOsCliDataDirectory(), "novacom-devices.json");

  try {
    const devices = JSON.parse(await fsp.readFile(devicesPath, "utf8"));
    return Array.isArray(devices) ? devices : [];
  } catch {
    return [];
  }
}

async function listRegisteredLgDevices() {
  const devices = await readLgDevices();
  const registered = await Promise.all(devices.map(async (entry) => {
    const name = String(entry?.name || "").trim();
    const host = String(entry?.host || "").trim();
    const privateKey = String(entry?.privateKey?.openSsh || "").trim();
    if (!name) {
      return null;
    }

    let keyReady = false;
    if (privateKey) {
      try {
        await fsp.access(path.join(getWebOsCliSshDirectory(), privateKey), fs.constants.R_OK);
        keyReady = true;
      } catch {}
    }

    return {
      name,
      host,
      default: isDefaultLgDevice(entry),
      keyReady,
      removable: entry?.indelible !== true
    };
  }));

  const uniqueDevices = new Map();
  registered.filter(Boolean).forEach((device) => {
    const key = device.name.toLowerCase();
    const existing = uniqueDevices.get(key);
    const deviceScore = Number(device.keyReady) * 2 + Number(device.default);
    const existingScore = existing ? Number(existing.keyReady) * 2 + Number(existing.default) : -1;
    if (deviceScore > existingScore) {
      uniqueDevices.set(key, device);
    }
  });

  return Array.from(uniqueDevices.values())
    .sort((left, right) => Number(right.default) - Number(left.default) || left.name.localeCompare(right.name));
}

function isDefaultLgDevice(entry) {
  return entry?.default === true || String(entry?.default || "").toLowerCase() === "true";
}

async function findExistingLgDeviceWithPrivateKey(deviceName, host, options = {}) {
  const devices = await readLgDevices();
  const normalizedDeviceName = String(deviceName || "").trim();
  const normalizedHost = String(host || "").trim();
  const devicesWithKeys = devices.filter((entry) => entry?.privateKey?.openSsh);
  const hostMatches = normalizedHost
    ? devicesWithKeys.filter((entry) => String(entry.host || "") === normalizedHost)
    : devicesWithKeys;

  let device = normalizedDeviceName
    ? hostMatches.find((entry) => entry.name === normalizedDeviceName)
    : null;

  if (!device && options.allowDifferentHostForName && normalizedDeviceName) {
    device = devicesWithKeys.find((entry) => entry.name === normalizedDeviceName);
  }

  if (!device && !normalizedDeviceName && !normalizedHost) {
    device = hostMatches.find(isDefaultLgDevice);
  }

  if (!device) {
    device = hostMatches[0];
  }

  if (!device) {
    return null;
  }

  const keyPath = path.join(getWebOsCliSshDirectory(), device.privateKey.openSsh);
  try {
    await fsp.access(keyPath, fs.constants.R_OK);
    return {
      deviceName: device.name,
      host: String(device.host || ""),
      keyPath
    };
  } catch {
    return null;
  }
}

async function resolveExistingLgDevice(event, requestedDeviceName, ip) {
  const deviceName = String(requestedDeviceName || "").trim();
  const host = String(ip || "").trim();
  const existingDevice = await findExistingLgDeviceWithPrivateKey(deviceName, host, {
    allowDifferentHostForName: Boolean(deviceName && host)
  });

  if (!existingDevice) {
    throw new Error(
      "No usable SSH key was found for this LG device. Enter the TV IP and current Developer Mode passphrase, then press Install to create or overwrite the saved profile."
    );
  }

  if (!deviceName && !host) {
    const deviceLabel = existingDevice.host
      ? `${existingDevice.deviceName} (${existingDevice.host})`
      : existingDevice.deviceName;
    emit(event, { type: "info", text: `Using saved LG webOS device profile: ${deviceLabel}.` });
  }

  if (deviceName && host && existingDevice.deviceName === deviceName && existingDevice.host !== host) {
    const aresSetupDevice = await resolveCommand("ares-setup-device");
    if (!aresSetupDevice) {
      throw new Error("ares-setup-device was not found in the app package.");
    }

    emit(event, { type: "info", text: `Updating LG device profile "${deviceName}" from ${existingDevice.host || "unknown host"} to ${host}.` });
    await runCommand(event, aresSetupDevice, ["--modify", deviceName, ...lgDeviceInfoArgs(host)]);
    emit(event, { type: "success", text: "LG device IP updated." });
  }

  return existingDevice.deviceName;
}

async function configureLgDevice(event, ip, requestedDeviceName, passphrase) {
  const host = requireValue(ip, "IP LG TV");
  const deviceName = String(requestedDeviceName || "").trim() || defaultLgDeviceName(host);
  const aresSetupDevice = await resolveCommand("ares-setup-device");
  const aresNovacom = await resolveCommand("ares-novacom");

  if (!aresSetupDevice || !aresNovacom) {
    throw new Error("webOS commands ares-setup-device/ares-novacom were not found in the app package.");
  }

  emit(event, { type: "info", text: `Automatically configuring LG webOS device: ${deviceName}` });
  const deviceInfoArgs = lgDeviceInfoArgs(host);
  const matchingDevices = (await readLgDevices()).filter((entry) => entry?.name === deviceName);
  const canReplace = matchingDevices.length > 0 && matchingDevices.every((entry) => entry?.indelible !== true);

  if (canReplace) {
    emit(event, { type: "info", text: `Replacing existing LG device profile "${deviceName}" and its saved authentication.` });
    await runCommand(event, aresSetupDevice, ["--remove", deviceName]);
    await runCommand(event, aresSetupDevice, ["--add", deviceName, ...deviceInfoArgs]);
  } else if (matchingDevices.length > 0) {
    emit(event, { type: "info", text: `Updating protected LG device profile "${deviceName}".` });
    await runCommand(event, aresSetupDevice, ["--modify", deviceName, ...deviceInfoArgs]);
  } else {
    await runCommand(event, aresSetupDevice, ["--add", deviceName, ...deviceInfoArgs]);
  }

  emit(event, { type: "info", text: `Downloading and overwriting the SSH key for "${deviceName}".` });
  await runCommand(event, aresNovacom, ["--device", deviceName, "--getkey", "--passphrase", passphrase]);
  emit(event, { type: "success", text: "LG profile and SSH key saved." });
  return deviceName;
}

async function deleteLgDevice(event, requestedDeviceName) {
  const deviceName = requireValue(requestedDeviceName, "LG device name");
  const matchingDevices = (await readLgDevices()).filter((entry) => entry?.name === deviceName);
  if (!matchingDevices.length) {
    throw new Error(`LG device profile "${deviceName}" was not found.`);
  }
  if (matchingDevices.some((entry) => entry?.indelible === true)) {
    throw new Error(`LG device profile "${deviceName}" is protected by the webOS CLI and cannot be deleted.`);
  }

  const aresSetupDevice = await resolveCommand("ares-setup-device");
  if (!aresSetupDevice) {
    throw new Error("ares-setup-device was not found in the app package.");
  }

  await runCommand(event, aresSetupDevice, ["--remove", deviceName]);
  emit(event, { type: "success", text: `LG device profile "${deviceName}" deleted.` });
}

function parseSdbTarget(output, ip) {
  const normalizedIp = String(ip || "").trim();
  return String(output || "")
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/)[0])
    .find((target) => target && target !== "List" && target.includes(normalizedIp)) || "";
}

async function connectSamsungDevice(event, sdb, ip) {
  await runCommand(event, sdb, ["connect", ip]);
  const devices = await captureCommand(event, sdb, ["devices"]);
  const target = parseSdbTarget(devices.stdout, ip);
  if (!target) {
    throw new Error(`Samsung TV was not found in "sdb devices" after connecting to ${ip}. Check Developer Mode and Host PC IP on the TV.`);
  }
  emit(event, { type: "info", text: `Detected SDB target: ${target}` });
  return target;
}

function connectSamsungAdb(event, ip) {
  emit(event, { type: "info", text: `Direct connection to Samsung TV ${ip}:26101.` });

  return new Promise((resolve, reject) => {
    const adbClient = adbhost.createConnection({ host: ip, port: 26101 });
    let settled = false;

    function finish(error) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      if (error) {
        try {
          adbClient._stream?.destroy();
        } catch {}
        reject(error);
        return;
      }
      emit(event, { type: "success", text: "Direct Samsung connection is active." });
      resolve(adbClient);
    }

    const timeout = setTimeout(() => {
      finish(new Error("Timed out while opening direct Samsung connection."));
    }, 6000);

    adbClient._stream.on("connect", () => {
      setTimeout(() => finish(), 800);
    });
    adbClient._stream.on("error", (error) => {
      if (error?.code === "ECONNREFUSED") {
        finish(new Error("Samsung TV refused the direct connection. Check that Developer Mode is enabled and the TV IP is correct."));
        return;
      }
      if (error?.code === "ECONNRESET") {
        finish(new Error("Samsung TV reset the direct connection. Check that Host PC IP on the TV matches this phone's IP and restart the TV by holding Power until the Samsung logo appears."));
        return;
      }
      finish(error);
    });
    adbClient._stream.on("close", () => {
      if (!settled) {
        finish(new Error("Direct Samsung connection was closed."));
      }
    });
  });
}

async function connectSamsungTransport(event, ip) {
  // The TV accepts one debug session at a time and can take a few seconds to
  // release the previous one, so retry before giving up (added in 1.2.1).
  const attempts = 4;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let adbClient = null;
    try {
      adbClient = await connectSamsungAdb(event, ip);
      await captureSamsungShell(event, { type: "adb", adbClient, target: ip }, ["0", "getduid"], { timeoutMs: 8000, logOutput: false });
      return { type: "adb", adbClient, target: ip };
    } catch (error) {
      lastError = error;
      try {
        adbClient?._stream?.destroy();
      } catch {}
      if (attempt < attempts) {
        emit(event, { type: "info", text: `Direct connection attempt ${attempt}/${attempts} failed (${error.message}). Retrying in 5 seconds...` });
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }
  emit(event, { type: "info", text: `Direct connection failed (${lastError?.message}). Trying sdb fallback.` });

  const sdb = await resolveCommand("sdb");
  if (!sdb) {
    throw new Error("Unable to connect to the TV. Check Developer Mode, Host PC IP, and that the PC/TV are on the same network. sdb fallback is not available.");
  }

  const target = await connectSamsungDevice(event, sdb, ip);
  return { type: "sdb", sdb, target };
}

async function connectSamsungSdbTransport(event, ip) {
  const sdb = await resolveCommand("sdb");
  if (!sdb) {
    throw new Error("Samsung sdb fallback is not available on this computer because sdb was not found. Direct Samsung install failed before fallback. Check the vd_appinstall error shown above, or install Samsung/Tizen sdb if you want fallback install/uninstall.");
  }

  const target = await connectSamsungDevice(event, sdb, ip);
  return { type: "sdb", sdb, target };
}

function closeSamsungTransport(transport) {
  if (transport?.type !== "adb") {
    return;
  }

  try {
    transport.adbClient?._stream?.end();
    transport.adbClient?._stream?.destroy();
  } catch {}
}

function adbCreateStream(adbClient, command, options = {}) {
  const timeoutMs = options.timeoutMs || 120000;
  const idleAfterDataMs = options.idleAfterDataMs || 500;
  const noOutputSuccessMs = options.noOutputSuccessMs || 0;
  const completeWhen = options.completeWhen || null;

  return new Promise((resolve, reject) => {
    const stream = adbClient.createStream(command);
    let output = "";
    let settled = false;
    let idleTimer = null;
    let noOutputTimer = null;

    function finish(error) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      clearTimeout(idleTimer);
      clearTimeout(noOutputTimer);
      try {
        stream.destroy();
      } catch {}
      if (error) {
        reject(error);
        return;
      }
      resolve(output);
    }

    const timeout = setTimeout(() => {
      try {
        stream.destroy();
      } catch {}
      finish(new Error(`Timed out waiting for Samsung shell command: ${command}`));
    }, timeoutMs);

    if (noOutputSuccessMs > 0) {
      noOutputTimer = setTimeout(() => finish(), noOutputSuccessMs);
    }

    stream.on("data", (chunk) => {
      output += chunk.toString();
      clearTimeout(noOutputTimer);
      clearTimeout(idleTimer);
      if (completeWhen && completeWhen.test(output)) {
        finish();
        return;
      }
      if (!completeWhen && idleAfterDataMs > 0) {
        idleTimer = setTimeout(() => finish(), idleAfterDataMs);
      }
    });
    stream.on("error", finish);
    stream.on("end", () => finish());
    stream.on("close", () => finish());
  });
}

async function captureSamsungShell(event, transport, args, options = {}) {
  if (transport.type === "adb") {
    const command = `shell:${args.join(" ")}`;
    emit(event, { type: "command", text: `$ adbhost ${command}` });
    const stdout = await adbCreateStream(transport.adbClient, command, options);
    if (stdout && options.logOutput !== false) {
      emit(event, { type: "stdout", text: stdout });
    }
    return { stdout, stderr: "" };
  }

  return captureCommand(event, transport.sdb, ["-s", transport.target, "shell", ...args], options);
}

async function runSamsungShell(event, transport, args, options = {}) {
  const result = await captureSamsungShell(event, transport, args, options);
  return result.stdout;
}

function isSamsungShellClosedOutput(output) {
  return String(output || "")
    .split(/\r?\n/)
    .some((line) => line.trim().toLowerCase() === "closed");
}

function isSamsungShellClosedError(error) {
  return isSamsungShellClosedOutput(error?.stdout)
    || isSamsungShellClosedOutput(error?.stderr)
    || /\bclosed\b/i.test(String(error?.message || ""));
}

async function ensureSamsungTempDirectory(event, transport) {
  try {
    const output = await runSamsungShell(event, transport, ["0", "mkdir", "-p", "/home/owner/share/tmp/sdk_tools"], {
      noOutputSuccessMs: 1500
    });
    if (isSamsungShellClosedOutput(output)) {
      emit(event, {
        type: "info",
        text: "Samsung TV closed the generic shell setup command; continuing with direct push and vd_appinstall."
      });
      return false;
    }
    return true;
  } catch (error) {
    if (isSamsungShellClosedError(error)) {
      emit(event, {
        type: "info",
        text: "Samsung TV closed the generic shell setup command; continuing with direct push and vd_appinstall."
      });
      return false;
    }
    throw error;
  }
}

// adbhost doesn't surface per-stream OKAY/CLSE packets, so wrap its dispatcher once
// per client. Each OKAY after the OPEN reply acknowledges one WRTE we sent.
function instrumentAdbClient(adbClient) {
  if (adbClient.__nuvioInstrumented) return;
  adbClient.__nuvioInstrumented = true;
  const original = adbClient._onPacket;
  adbClient._onPacket = function patchedOnPacket() {
    const packet = this._packet;
    const userStream = packet ? this._userStreams[packet.arg2] : null;
    const wasOpen = Boolean(userStream && userStream._remoteId !== -1);
    if (packet && packet.command === adbCommands.CLSE && userStream) {
      userStream.emit("_closed");
    }
    original.call(this);
    if (packet && userStream) {
      if (packet.command === adbCommands.OKAY) {
        userStream.emit(wasOpen ? "_ack" : "_opened");
      }
    }
  };
}

// Opens a sync: service stream and gives a small request/response API on it with
// proper ADB flow control (one WRTE in flight, wait for OKAY), so large uploads
// arrive intact instead of flooding the TV's sdbd.
function packetFor(stream, data) {
  const header = Buffer.alloc(24);
  let sum = 0;
  for (let index = 0; index < data.length; index += 1) sum = (sum + data[index]) >>> 0;
  header.writeUInt32LE(adbCommands.WRTE, 0);
  header.writeUInt32LE(stream._localId, 4);
  header.writeUInt32LE(stream._remoteId, 8);
  header.writeUInt32LE(data.length, 12);
  header.writeUInt32LE(sum, 16);
  header.writeUInt32LE((adbCommands.WRTE ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([header, data]);
}

function openAdbSync(adbClient, timeoutMs = 30000) {
  instrumentAdbClient(adbClient);
  return new Promise((resolve, reject) => {
    const stream = adbClient.createStream("sync:");
    let received = Buffer.alloc(0);
    const waiters = [];
    let closed = false;
    let ackResolver = null;

    const fail = (error) => {
      closed = true;
      if (ackResolver) { ackResolver.reject(error); ackResolver = null; }
      while (waiters.length) waiters.shift().reject(error);
    };

    stream.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      pump();
    });
    stream.on("_ack", () => {
      if (ackResolver) { const resolveAck = ackResolver.resolve; ackResolver = null; resolveAck(); }
    });
    stream.on("_closed", () => fail(new Error("TV closed the upload connection.")));
    stream.on("error", (error) => fail(error));

    function pump() {
      while (waiters.length && received.length >= waiters[0].bytes) {
        const waiter = waiters.shift();
        const chunk = received.subarray(0, waiter.bytes);
        received = received.subarray(waiter.bytes);
        waiter.resolve(Buffer.from(chunk));
      }
    }

    // adbhost tells the TV "4096" in its CNXN; older Tizen sdbd sizes its buffers from that, even
    // when its own CNXN advertises 256 KB. Packets above 4 KB stall it, so never send more.
    const maxPayload = () => Math.min(4096, Number(adbClient._hostMaxData) || 4096);

    let acks = 0;
    stream.on("_ack", () => { acks += 1; });
    const api = {
      maxPayload,
      get acks() { return acks; },
      // Sends one WRTE without waiting for its OKAY; resolves when the socket has room again.
      send(buffer) {
        if (closed) return Promise.reject(new Error("Upload connection is closed."));
        const ok = adbClient._stream.write(packetFor(stream, buffer));
        return ok ? Promise.resolve() : new Promise((resolveDrain) => adbClient._stream.once("drain", resolveDrain));
      },
      // Sends one WRTE and waits for the TV's OKAY.
      write(buffer, ackTimeoutMs = timeoutMs) {
        if (closed) return Promise.reject(new Error("Upload connection is closed."));
        return new Promise((resolveWrite, rejectWrite) => {
          const timer = setTimeout(() => {
            ackResolver = null;
            rejectWrite(new Error(`TV stopped acknowledging the upload (no reply in ${Math.round(ackTimeoutMs / 1000)}s).`));
          }, ackTimeoutMs);
          ackResolver = {
            resolve: () => { clearTimeout(timer); resolveWrite(); },
            reject: (error) => { clearTimeout(timer); rejectWrite(error); }
          };
          adbClient._writePacket(adbCommands.WRTE, stream._localId, stream._remoteId, buffer);
        });
      },
      read(bytes, readTimeoutMs = timeoutMs) {
        return new Promise((resolveRead, rejectRead) => {
          if (closed && received.length < bytes) { rejectRead(new Error("Upload connection is closed.")); return; }
          const timer = setTimeout(() => {
            const index = waiters.indexOf(waiter);
            if (index >= 0) waiters.splice(index, 1);
            rejectRead(new Error(`TV didn't answer in ${Math.round(readTimeoutMs / 1000)}s.`));
          }, readTimeoutMs);
          const waiter = {
            bytes,
            resolve: (data) => { clearTimeout(timer); resolveRead(data); },
            reject: (error) => { clearTimeout(timer); rejectRead(error); }
          };
          waiters.push(waiter);
          pump();
        });
      },
      async quit() {
        if (closed) return;
        const quit = Buffer.alloc(8);
        quit.write("QUIT", 0);
        await api.write(quit, 5000).catch(() => {});
        closed = true;
      }
    };

    const openTimer = setTimeout(() => {
      fail(new Error(`TV did not open the upload channel in ${Math.round(timeoutMs / 1000)}s.`));
      reject(new Error(`TV did not open the upload channel in ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    stream.once("_opened", () => { clearTimeout(openTimer); resolve(api); });
  });
}

function syncRequest(id, payload) {
  const body = Buffer.from(payload);
  const header = Buffer.alloc(8);
  header.write(id, 0);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

async function readSyncStatus(sync, timeoutMs) {
  const header = await sync.read(8, timeoutMs);
  const id = header.toString("ascii", 0, 4);
  const length = header.readUInt32LE(4);
  if (id === "OKAY") return;
  if (id === "FAIL") {
    const message = length ? (await sync.read(length, 10000)).toString("utf8") : "unknown error";
    throw new Error(`TV refused the upload: ${message}`);
  }
  throw new Error(`Unexpected upload reply from TV: ${id}`);
}

// Returns { mode, size, mtime } of a remote path, or null if it doesn't exist.
async function statFileAdb(adbClient, remotePath) {
  const sync = await openAdbSync(adbClient, 15000);
  try {
    await sync.send(syncRequest("STAT", remotePath));
    const reply = await sync.read(16, 15000);
    if (reply.toString("ascii", 0, 4) !== "STAT") throw new Error("Unexpected STAT reply from TV.");
    const mode = reply.readUInt32LE(4);
    const size = reply.readUInt32LE(8);
    const mtime = reply.readUInt32LE(12);
    return mode === 0 && size === 0 && mtime === 0 ? null : { mode, size, mtime };
  } finally {
    await sync.quit();
  }
}

async function pushFileAdb(adbClient, remotePath, data, onProgress = () => {}) {
  const sync = await openAdbSync(adbClient, 30000);
  try {
    // One sync record per WRTE, each at most 4 KB (the layout the original working uploader used).
    const packetSize = sync.maxPayload();
    const records = [syncRequest("SEND", `${remotePath},33261`)];
    for (let offset = 0; offset < data.length; offset += packetSize - 8) {
      const chunk = data.subarray(offset, offset + packetSize - 8);
      const header = Buffer.alloc(8);
      header.write("DATA", 0);
      header.writeUInt32LE(chunk.length, 4);
      records.push(Buffer.concat([header, chunk]));
    }
    const done = Buffer.alloc(8);
    done.write("DONE", 0);
    done.writeUInt32LE(Math.floor(Date.now() / 1000), 4);
    records.push(done);

    // A few packets in flight, paced by the TV's acknowledgements. Some Tizen builds don't
    // acknowledge sync writes one by one; if none arrive, keep sending (as the original uploader
    // did) and let the final OKAY plus the size check on the TV decide.
    const WINDOW = 16;
    let sent = 0;
    let ackMode = true;
    let lastProgress = Date.now();
    let nextReport = 10;
    for (let index = 0; index < records.length; index += 1) {
      if (ackMode) {
        const waitStarted = Date.now();
        while (index - sync.acks >= WINDOW) {
          if (sync.acks === 0 && Date.now() - waitStarted > 6000) { ackMode = false; break; }
          if (Date.now() - lastProgress > 30000) throw new Error("TV stopped acknowledging the upload (no reply in 30s).");
          await new Promise((resolveTick) => setTimeout(resolveTick, 5));
        }
      }
      await sync.send(records[index]);
      if (sync.acks) lastProgress = Date.now();
      if (index > 0 && index < records.length - 1) sent += records[index].length - 8;
      const percent = Math.floor((sent / Math.max(1, data.length)) * 100);
      if (percent >= nextReport) {
        onProgress(Math.min(100, percent - (percent % 10)), sent, data.length);
        nextReport = percent - (percent % 10) + 10;
      }
    }
    // The TV answers once the whole file is written (or with FAIL and a reason).
    await readSyncStatus(sync, 180000);
  } finally {
    await sync.quit();
  }
}

async function pushSamsungFile(event, transport, localPath, remotePath) {
  if (transport.type === "adb") {
    emit(event, { type: "command", text: `$ adbhost push ${localPath} ${remotePath}` });
    const data = fs.readFileSync(localPath);
    const started = Date.now();
    let lastError = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await pushFileAdb(transport.adbClient, remotePath, data, (percent, sent, total) => {
          if (total < 1048576) return;
          const seconds = Math.max(1, (Date.now() - started) / 1000);
          emit(event, { type: "info", text: `Uploading to TV: ${percent}% (${formatMb(sent)} of ${formatMb(total)}, ${formatMb(sent / seconds)}/s)` });
        });
        if (data.length >= 1048576) {
          emit(event, { type: "info", text: `Upload finished in ${Math.round((Date.now() - started) / 1000)}s.` });
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < 3) {
          emit(event, { type: "info", text: `Upload attempt ${attempt} failed (${error?.message || error}); reconnecting to the TV and retrying.` });
          // A stalled sync stream can leave this connection unusable, so start a new one.
          try { transport.adbClient?._stream?.destroy(); } catch {}
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 3000));
          const fresh = await connectSamsungTransport(event, transport.target).catch((reconnectError) => {
            emit(event, { type: "error", text: `Reconnect failed: ${reconnectError?.message || reconnectError}` });
            return null;
          });
          if (fresh?.type === "adb") transport.adbClient = fresh.adbClient;
        }
      }
    }
    throw new Error(`Timeout push ${remotePath}: ${lastError?.message || lastError}`);
  }

  await runCommand(event, transport.sdb, ["-s", transport.target, "push", localPath, remotePath]);
}

async function verifySamsungRemotePackage(event, transport, localPath, remotePath) {
  const expectedSize = fs.statSync(localPath).size;
  if (transport.type === "adb") {
    try {
      const remote = await statFileAdb(transport.adbClient, remotePath);
      if (!remote) throw new Error("Samsung package upload failed: the file isn't on the TV.");
      if (remote.size !== expectedSize) {
        throw new Error(`Samsung package upload failed: TV has ${remote.size} bytes, expected ${expectedSize}.`);
      }
      emit(event, { type: "info", text: `Verified on TV: ${formatMb(remote.size)} uploaded intact.` });
      return;
    } catch (error) {
      if (/upload failed/.test(error?.message || "")) throw error;
      emit(event, { type: "info", text: `Couldn't confirm the upload size (${error?.message || error}); continuing.` });
    }
  }
  let output = "";
  try {
    output = await runSamsungShell(event, transport, ["ls", "-l", remotePath], {
      idleAfterDataMs: 800,
      noOutputSuccessMs: transport.type === "adb" ? 2500 : 0,
      timeoutMs: 10000
    });
  } catch (error) {
    if (isSamsungShellClosedError(error)) {
      emit(event, {
        type: "info",
        text: "Samsung package upload check was closed by the TV; continuing because the push command completed."
      });
      return;
    }
    throw error;
  }

  if (isSamsungShellClosedOutput(output)) {
    emit(event, {
      type: "info",
      text: "Samsung package upload check was closed by the TV; continuing because the push command completed."
    });
    return;
  }

  const remoteSize = Number(String(output || "").trim().split(/\s+/)[4] || 0);

  if (!remoteSize && transport.type === "adb") {
    emit(event, {
      type: "info",
      text: "Samsung package upload check did not return ls output on direct connection; continuing because adbhost push completed."
    });
    return;
  }

  if (!remoteSize || remoteSize !== expectedSize) {
    throw new Error(`Samsung package upload failed: remote size ${remoteSize || "unknown"}, expected ${expectedSize}.`);
  }

  emit(event, { type: "info", text: `Samsung package uploaded correctly (${remoteSize} bytes).` });
}

function isSamsungCertificateRejection(value) {
  if (isSamsungPlatformIncompatibility(value)) {
    return false;
  }
  const output = String(value?.stdout || "") + "\n" + String(value?.stderr || "") + "\n" + String(value?.message || value || "");
  return /install failed\s*\[\s*(?:118012|118(?:\s*,[^\]]*)?)\s*\]/i.test(output)
    || /check certificate error/i.test(output)
    || /invalid certificate chain/i.test(output)
    || /Samsung TV rejected the signed package/i.test(output);
}

function isSamsungPlatformIncompatibility(value) {
  if (value?.code === "SAMSUNG_UNSUPPORTED_PLATFORM") {
    return true;
  }
  const output = String(value?.stdout || "") + "\n" + String(value?.stderr || "") + "\n" + String(value?.message || value || "");
  return /install failed\s*\[\s*(?:118019|118\s*,\s*-?19)\s*\]/i.test(output);
}

function parseTizenVersion(value) {
  const match = String(value || "").match(/\b(\d+)(?:\.(\d+))?(?:\.(\d+))?\b/);
  if (!match) {
    return [];
  }
  return [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)];
}

function compareTizenVersions(left, right) {
  const leftParts = parseTizenVersion(left);
  const rightParts = parseTizenVersion(right);
  if (leftParts.length === 0 || rightParts.length === 0) {
    return null;
  }
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] > rightParts[index] ? 1 : -1;
    }
  }
  return 0;
}

function extractSamsungPlatformVersion(output) {
  const match = String(output || "").match(/(?:^|\n)\s*platform_version\s*[:=]\s*([^\s\r\n]+)/i);
  return match ? match[1].trim() : "";
}

async function readSamsungPlatformVersion(event, transport) {
  try {
    const result = transport.type === "sdb"
      ? await captureCommand(event, transport.sdb, ["-s", transport.target, "capability"], { timeoutMs: 10000 })
      : await captureSamsungShell(event, transport, ["0", "capability"], { timeoutMs: 10000 });
    return extractSamsungPlatformVersion(result.stdout);
  } catch (error) {
    emit(event, {
      type: "info",
      text: `Samsung platform capability check was unavailable; continuing with package validation. ${error?.message || String(error)}`
    });
    return "";
  }
}

async function validateSamsungPlatformVersion(event, transport, requiredVersion) {
  if (!requiredVersion) {
    return;
  }

  const actualVersion = await readSamsungPlatformVersion(event, transport);
  if (!actualVersion) {
    emit(event, {
      type: "info",
      text: "Samsung TV did not expose platform_version; the installer will continue without guessing the TV version."
    });
    return;
  }

  if (compareTizenVersions(actualVersion, requiredVersion) < 0) {
    throw samsungPlatformIncompatibilityError(requiredVersion, actualVersion);
  }

  emit(event, { type: "info", text: `Samsung TV reports Tizen ${actualVersion}; package requires Tizen ${requiredVersion} or later.` });
}

function samsungPlatformIncompatibilityError(requiredVersion = "", actualVersion = "") {
  const modelRange = requiredVersion === "5.0" ? " (Samsung TVs from 2019 onward)" : "";
  const requirement = requiredVersion
    ? `This package requires Tizen ${requiredVersion} or later${modelRange}. `
    : "This package requires a newer Samsung Tizen version. ";
  const detected = actualVersion ? ` The TV reported Tizen ${actualVersion}.` : "";
  const error = new Error(
    "This Samsung TV is not compatible with this package. " +
    requirement +
    `The standalone WGT was not installed.${detected}`
  );
  error.code = "SAMSUNG_UNSUPPORTED_PLATFORM";
  return error;
}

function throwIfSamsungOutputFailed(output, context) {
  const normalizedOutput = String(output || "");
  const failedLine = normalizedOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /install failed|uninstall failed|download failed|check certificate error|invalid certificate chain|error/i.test(line) || line.toLowerCase() === "closed");

  if (failedLine) {
    if (failedLine.toLowerCase() === "closed") {
      throw new Error(`${context}: Samsung TV closed the shell command before installation completed.`);
    }
    if (isSamsungCertificateRejection(normalizedOutput)) {
      throw new Error(
        `${context}: ${failedLine}\n\nSamsung TV rejected the signed package. ` +
        "The installer will retry any previous signing identities saved for this TV DUID. " +
        "The failure can indicate an invalid certificate chain, a DUID mismatch, or a signing profile with insufficient privileges."
      );
    }
    throw new Error(`${context}: ${failedLine}`);
  }
}

const samsungPackageCommandCompletePattern = /spend time|install failed|uninstall failed|download failed|check certificate error|invalid certificate chain/i;

function getSamsungCertificateDirectory(userDataPath = app.getPath("userData")) {
  return path.join(userDataPath, "samsung-certificates");
}

async function copyLegacySamsungCertificateStore(sourceDirectory, targetDirectory) {
  let entries;
  try {
    entries = await fsp.readdir(sourceDirectory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return 0;
    }
    throw error;
  }

  const certificateEntries = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".json"));
  if (certificateEntries.length === 0) {
    return 0;
  }

  await fsp.mkdir(targetDirectory, { recursive: true });
  let copiedCount = 0;
  for (const entry of certificateEntries) {
    const sourcePath = path.join(sourceDirectory, entry.name);
    const targetPath = path.join(targetDirectory, `legacy-${entry.name}`);
    try {
      await fsp.copyFile(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
      await fsp.chmod(targetPath, 0o600).catch(() => {});
      copiedCount += 1;
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw error;
      }
    }
  }

  return copiedCount;
}

async function migrateLegacySamsungCertificateStore() {
  const currentUserDataPath = path.resolve(app.getPath("userData"));
  const targetDirectory = getSamsungCertificateDirectory(currentUserDataPath);
  let copiedCount = 0;

  for (const legacyUserDataName of legacyUserDataNames) {
    const legacyUserDataPath = path.resolve(app.getPath("appData"), legacyUserDataName);
    if (legacyUserDataPath === currentUserDataPath) {
      continue;
    }

    try {
      copiedCount += await copyLegacySamsungCertificateStore(
        getSamsungCertificateDirectory(legacyUserDataPath),
        targetDirectory
      );
    } catch (error) {
      console.warn(`Unable to migrate Samsung certificates from ${legacyUserDataPath}: ${error?.message || String(error)}`);
    }
  }

  migratedLegacySamsungCertificateCount = copiedCount;
  return copiedCount;
}

function getSamsungCertificateConfigPath(target) {
  const safeTarget = String(target || "default").replace(/[^a-z0-9_.-]+/gi, "_");
  return path.join(getSamsungCertificateDirectory(), `${safeTarget}.json`);
}

function getSamsungCertificateDuidConfigPath(duid) {
  const duidHash = crypto.createHash("sha256").update(String(duid || "")).digest("hex");
  return path.join(getSamsungCertificateDirectory(), `duid-${duidHash}.json`);
}

function getSamsungCertificateFingerprint(certificateConfig) {
  const authorCert = String(certificateConfig?.authorCert || "");
  if (!authorCert) {
    return "";
  }
  return crypto.createHash("sha256").update(authorCert).digest("hex");
}

function isUsableSamsungCertificateConfig(certificateConfig, duid = "") {
  return Boolean(
    certificateConfig?.authorCert
    && certificateConfig?.distributorCert
    && certificateConfig?.password
    && (!duid || certificateConfig?.duid === duid)
  );
}

async function readSamsungCertificateConfigFile(configPath) {
  try {
    return JSON.parse(await fsp.readFile(configPath, "utf8"));
  } catch {
    return null;
  }
}

async function writeSamsungCertificateConfigFile(configPath, certificateConfig) {
  await fsp.mkdir(path.dirname(configPath), { recursive: true });
  const temporaryPath = `${configPath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fsp.writeFile(temporaryPath, JSON.stringify(certificateConfig, null, 2), { mode: 0o600 });
  await fsp.rename(temporaryPath, configPath);
  await fsp.chmod(configPath, 0o600).catch(() => {});
}

async function readSamsungCertificateConfig(target) {
  return readSamsungCertificateConfigFile(getSamsungCertificateConfigPath(target));
}

async function writeSamsungCertificateConfig(target, certificateConfig) {
  await writeSamsungCertificateConfigFile(getSamsungCertificateConfigPath(target), certificateConfig);
}

async function writeSamsungCertificateConfigForDuid(duid, certificateConfig) {
  await writeSamsungCertificateConfigFile(getSamsungCertificateDuidConfigPath(duid), certificateConfig);
}

async function readSamsungCertificateCandidates(duid, target) {
  const certificateDirectory = getSamsungCertificateDirectory();
  let configPaths = [];
  try {
    configPaths = (await fsp.readdir(certificateDirectory))
      .filter((entry) => entry.toLowerCase().endsWith(".json"))
      .map((entry) => path.join(certificateDirectory, entry));
  } catch {
    return [];
  }

  const canonicalPath = getSamsungCertificateDuidConfigPath(duid);
  const targetPath = getSamsungCertificateConfigPath(target);
  const candidates = [];
  for (const configPath of configPaths) {
    const certificateConfig = await readSamsungCertificateConfigFile(configPath);
    if (!isUsableSamsungCertificateConfig(certificateConfig, duid)) {
      continue;
    }
    await fsp.chmod(configPath, 0o600).catch(() => {});
    candidates.push({
      certificateConfig,
      configPath,
      priority: configPath === canonicalPath ? 0 : (configPath === targetPath ? 1 : 2),
      createdAt: Date.parse(certificateConfig.createdAt || "") || 0
    });
  }

  candidates.sort((left, right) => left.priority - right.priority || right.createdAt - left.createdAt);
  const seenFingerprints = new Set();
  return candidates.filter((candidate) => {
    const fingerprint = getSamsungCertificateFingerprint(candidate.certificateConfig);
    if (!fingerprint || seenFingerprints.has(fingerprint)) {
      return false;
    }
    seenFingerprints.add(fingerprint);
    return true;
  });
}

function samsungAccessInfoHtml(status = "waiting") {
  const isDone = status === "done";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Nuvio Samsung Login</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,700&display=swap" rel="stylesheet">
  <style>
    :root { color-scheme: dark; --bg: #0d0d0d; --panel: rgba(24,24,24,0.72); --border: rgba(255,255,255,0.1); --text: #fff; --muted: #a8a8a8; --success: #34d399; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; font-family: "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: var(--text); background: radial-gradient(circle at 18% 12%, rgba(255,255,255,0.08), transparent 32%), radial-gradient(circle at 82% 78%, rgba(52,211,153,0.08), transparent 30%), var(--bg); display: grid; place-items: center; overflow: hidden; }
    body::before { content: ""; position: fixed; inset: 0; background-image: linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px); background-size: 52px 52px; mask-image: radial-gradient(circle at center, #000 0 48%, transparent 76%); pointer-events: none; }
    main { position: relative; width: min(680px, calc(100vw - 40px)); padding: 42px; border: 1px solid var(--border); border-radius: 28px; background: linear-gradient(180deg, rgba(255,255,255,0.08), transparent 34%), var(--panel); box-shadow: 0 28px 80px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.12); backdrop-filter: blur(28px); }
    .brand { display: flex; align-items: center; gap: 12px; color: var(--muted); font-size: 13px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; margin-bottom: 34px; }
    .mark { width: 12px; height: 12px; border-radius: 50%; background: var(--success); box-shadow: 0 0 0 8px rgba(52,211,153,0.12), 0 0 34px rgba(52,211,153,0.46); }
    .status { display: inline-flex; align-items: center; gap: 10px; padding: 8px 12px; border: 1px solid rgba(52,211,153,0.28); border-radius: 999px; color: var(--success); background: rgba(52,211,153,0.08); font-size: 13px; font-weight: 700; margin-bottom: 18px; }
    .pulse { width: 8px; height: 8px; border-radius: 50%; background: currentColor; animation: pulse 1.4s ease-in-out infinite; }
    h1 { margin: 0; max-width: 560px; font-size: clamp(34px, 7vw, 58px); line-height: 0.95; letter-spacing: -0.055em; font-weight: 500; }
    p { margin: 20px 0 0; max-width: 520px; color: var(--muted); font-size: 17px; line-height: 1.6; }
    .rail { margin-top: 34px; height: 1px; background: linear-gradient(90deg, transparent, rgba(255,255,255,0.38), transparent); }
    .hint { margin-top: 22px; color: #d7d7d7; font-size: 14px; }
    @keyframes pulse { 0%, 100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.8); opacity: 0.35; } }
  </style>
</head>
<body>
  <main>
    <div class="brand"><span class="mark"></span>Nuvio Installer</div>
    <div class="status"><span class="pulse"></span>${isDone ? "Authorized" : "Waiting for Samsung"}</div>
    <h1>${isDone ? "Samsung authorization complete" : "Samsung authorization in progress"}</h1>
    <p>${isDone ? "You can close this window and return to the Nuvio installer. The process will continue automatically." : "Complete the Samsung login in the opened window. The Nuvio installer will receive authorization automatically."}</p>
    <div class="rail"></div>
    <div class="hint">${isDone ? "Certificate generation is continuing in the desktop app." : "Keep this page open until authorization finishes."}</div>
  </main>
</body>
</html>`;
}

function parseSamsungAccessInfo(rawValue) {
  if (!rawValue) {
    return null;
  }

  if (typeof rawValue === "object") {
    return rawValue;
  }

  const value = String(rawValue).trim();
  if (!value) {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch {}

  const parsed = querystring.parse(value);
  return Object.keys(parsed).length > 0 ? parsed : null;
}

function extractSamsungAccessInfoFromRequest(request, body = "") {
  const url = new URL(request.url, "http://127.0.0.1:4794");
  const queryInfo = parseSamsungAccessInfo(url.searchParams.get("code") || url.searchParams.get("accessInfo"));
  if (queryInfo) {
    return queryInfo;
  }

  const queryObject = Object.fromEntries(url.searchParams.entries());
  if (queryObject.access_token || queryObject.accessToken) {
    return queryObject;
  }

  const formBody = querystring.parse(body);
  return parseSamsungAccessInfo(formBody.code || formBody.accessInfo) || formBody;
}

function hasSamsungAccessInfo(accessInfo) {
  return Boolean(accessInfo && (accessInfo.access_token || accessInfo.accessToken));
}

function waitForSamsungAccessInfo(event) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let server;

    function finish(accessInfo, response) {
      if (settled) {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(samsungAccessInfoHtml("done"));
        return;
      }

      settled = true;
      clearTimeout(timeout);
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(samsungAccessInfoHtml("done"));
      server.close();
      resolve(accessInfo);
    }

    const timeout = setTimeout(() => {
      if (server) {
        server.close();
      }
      reject(new Error("Samsung login timed out. Try the installation again and complete the login within 5 minutes."));
    }, 5 * 60 * 1000);

    server = http.createServer((request, response) => {
      if (request.method === "POST") {
        let body = "";
        request.on("data", (chunk) => {
          body += chunk.toString();
        });
        request.on("end", () => {
          try {
            const accessInfo = extractSamsungAccessInfoFromRequest(request, body);
            if (!hasSamsungAccessInfo(accessInfo)) {
              response.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
              response.end(samsungAccessInfoHtml());
              return;
            }
            finish(accessInfo, response);
          } catch (error) {
            response.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
            response.end(samsungAccessInfoHtml());
          }
        });
        return;
      }

      const accessInfo = extractSamsungAccessInfoFromRequest(request);
      if (hasSamsungAccessInfo(accessInfo)) {
        finish(accessInfo, response);
        return;
      }

      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(samsungAccessInfoHtml());
    });

    server.on("error", (error) => {
      clearTimeout(timeout);
      reject(new Error(`Unable to open the local Samsung server on port 4794: ${error.message}`));
    });

    server.listen(4794, "127.0.0.1", () => {
      const authUrl = "https://account.samsung.com/mobile/account/check.do?serviceID=v285zxnl3h&actionID=StartOAuth2&accessToken=Y&redirect_uri=http://localhost:4794/signin/callback";
      emit(event, { type: "info", text: "Opening Samsung login. Complete sign-in in the browser, then return to the installer." });
      shell.openExternal(authUrl);
    });
  });
}

async function getSamsungDuid(event, transport) {
  const result = await captureSamsungShell(event, transport, ["0", "getduid"], { timeoutMs: 10000 });
  const duid = result.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  if (!duid) {
    throw new Error("Unable to read the Samsung TV DUID.");
  }
  emit(event, { type: "info", text: `Detected Samsung DUID: ${duid}` });
  return duid;
}

async function createSamsungCertificateForTarget(event, transport, knownDuid = "") {
  const duid = knownDuid || await getSamsungDuid(event, transport);

  // Make sure Samsung's CA files are present BEFORE asking for a login (1.2.2).
  const samsungCa = require("./samsung-ca");
  if (!samsungCa.status().installed) {
    emit(event, { type: "info", text: "Downloading Samsung CA files (one time only)..." });
    try {
      await new SamsungCertificateCreator()._downloadVDCertificates();
    } catch (error) {
      emit(event, { type: "info", text: `Automatic download failed: ${error?.message || String(error)}` });
    }
    if (!samsungCa.status().installed) {
      throw new Error("Couldn't download Samsung's CA files from this phone. In \"Samsung CA files\" below, tap Copy download link, open it in Chrome, then tap Load zip and pick the downloaded file. Then run the install again.");
    }
    emit(event, { type: "success", text: "Samsung CA files ready." });
  }

  const accessInfo = await waitForSamsungAccessInfo(event);
  const accessToken = accessInfo.access_token || accessInfo.accessToken;
  const userId = accessInfo.userId || accessInfo.user_id;
  if (!accessToken || !userId) {
    throw new Error("Samsung did not return valid authorization data. Try signing in again.");
  }
  const password = crypto.randomBytes(18).toString("base64url");
  const authorInfo = {
    name: "Nuvio",
    email: accessInfo.inputEmailID || accessInfo.email || userId,
    password,
    privilegeLevel: "Partner"
  };

  emit(event, { type: "info", text: "Creating the Samsung certificate for this TV. This may take 30-60 seconds." });
  const creator = new SamsungCertificateCreator();
  const certificate = await creator.createCertificate(authorInfo, {
    accessToken,
    userId
  }, [duid]);

  if (!certificate.authorCert || !certificate.distributorCert) {
    throw new Error("Samsung did not return a valid certificate.");
  }

  const certificateConfig = {
    authorCert: Buffer.from(certificate.authorCert, "binary").toString("base64"),
    distributorCert: Buffer.from(certificate.distributorCert, "binary").toString("base64"),
    distributorXML: certificate.distributorXML ? Buffer.from(certificate.distributorXML, "utf8").toString("base64") : "",
    password,
    duid,
    createdAt: new Date().toISOString()
  };

  await writeSamsungCertificateConfigForDuid(duid, certificateConfig);
  await writeSamsungCertificateConfig(transport.target, certificateConfig);

  if (certificate.distributorXML) {
    const profilePath = path.join(app.getPath("userData"), "samsung-certificates", `${String(transport.target).replace(/[^a-z0-9_.-]+/gi, "_")}-device-profile.xml`);
    await fsp.writeFile(profilePath, certificate.distributorXML, "utf8");
    try {
      await ensureSamsungTempDirectory(event, transport);
      await pushSamsungFile(event, transport, profilePath, "/home/owner/share/tmp/sdk_tools/device-profile.xml");
    } catch (error) {
      emit(event, {
        type: "info",
        text: `Skipping Samsung device profile upload because the TV rejected the helper path: ${error?.message || String(error)}`
      });
    }
  }

  emit(event, { type: "success", text: "Samsung certificate created and saved for this TV." });
  return certificateConfig;
}

async function readManualSamsungCertificateConfig(options) {
  const manual = options?.samsungCert;
  if (!manual || manual.auto !== false) {
    return null;
  }

  const profileName = String(manual.profileName || "").trim();
  if (profileName) {
    return {
      authorCert: "",
      distributorCert: "",
      distributorXML: "",
      password: "",
      profileName,
      duid: "",
      createdAt: new Date().toISOString()
    };
  }

  const authorPath = requireValue(manual.authorPath, "Samsung author certificate");
  const distributorPath = requireValue(manual.distributorPath, "Samsung distributor certificate");
  const password = requireValue(manual.password, "Samsung certificate password");

  return {
    authorCert: (await fsp.readFile(authorPath)).toString("base64"),
    distributorCert: (await fsp.readFile(distributorPath)).toString("base64"),
    distributorXML: "",
    password,
    profileName: "",
    duid: "",
    createdAt: new Date().toISOString()
  };
}

async function getSamsungCertificateCandidates(event, transport, options = {}) {
  const manualCertificate = await readManualSamsungCertificateConfig(options);
  if (manualCertificate) {
    emit(event, { type: "info", text: "Using the Samsung certificates selected manually." });
    return {
      duid: "",
      candidates: [{ certificateConfig: manualCertificate, configPath: "", priority: 0, createdAt: Date.now() }]
    };
  }

  const duid = await getSamsungDuid(event, transport);
  if (migratedLegacySamsungCertificateCount > 0) {
    emit(event, {
      type: "info",
      text: `Recovered ${migratedLegacySamsungCertificateCount} Samsung signing identity file${migratedLegacySamsungCertificateCount === 1 ? "" : "s"} from the previous Nuvio WebTV Installer data folder.`
    });
  }
  const candidates = await readSamsungCertificateCandidates(duid, transport.target);
  if (candidates.length > 0) {
    emit(event, {
      type: "info",
      text: candidates.length === 1
        ? "Using the Samsung certificate already saved for this TV DUID."
        : `Found ${candidates.length} saved Samsung signing identities for this TV DUID; previous identities will be available for update recovery.`
    });
    return { duid, candidates };
  }

  const existing = await readSamsungCertificateConfig(transport.target);
  if (existing?.duid && existing.duid !== duid) {
    emit(event, { type: "info", text: "Saved Samsung certificate belongs to a different TV, creating a new one." });
  }
  const certificateConfig = await createSamsungCertificateForTarget(event, transport, duid);
  return {
    duid,
    candidates: [{
      certificateConfig,
      configPath: getSamsungCertificateDuidConfigPath(duid),
      priority: 0,
      createdAt: Date.parse(certificateConfig.createdAt || "") || Date.now()
    }]
  };
}

async function parseTizenPackageMetadata(packagePath) {
  const zip = await JSZip.loadAsync(fs.readFileSync(packagePath));
  const configFile = zip.files["config.xml"];
  const manifestFile = zip.files["tizen-manifest.xml"];

  if (configFile) {
    const xml = await configFile.async("string");
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const application = doc.getElementsByTagName("tizen:application")[0]
      || doc.getElementsByTagNameNS("http://tizen.org/ns/widgets", "application")[0];
    if (!application) {
      throw new Error("config.xml does not contain tizen:application.");
    }
    return {
      packageId: application.getAttribute("package") || "",
      appId: application.getAttribute("id") || "",
      requiredVersion: application.getAttribute("required_version") || "",
      extension: "wgt"
    };
  }

  if (manifestFile) {
    const xml = await manifestFile.async("string");
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const manifest = doc.getElementsByTagName("manifest")[0];
    return {
      packageId: manifest?.getAttribute("package") || "",
      appId: manifest?.getAttribute("package") || "",
      requiredVersion: "",
      extension: "tpk"
    };
  }

  throw new Error("Invalid Tizen package: config.xml or tizen-manifest.xml is missing.");
}

function isValidSamsungPackageId(packageId) {
  return /^[A-Za-z0-9]{10}$/.test(String(packageId || ""));
}

function elementsByTagName(doc, tagName, namespaceUri, localName) {
  const elements = Array.from(doc.getElementsByTagName(tagName));
  try {
    elements.push(...Array.from(doc.getElementsByTagNameNS(namespaceUri, localName)));
  } catch {}

  return Array.from(new Set(elements));
}

async function validateSamsungEngineFsWebServicePackage(event, packagePath) {
  const zip = await JSZip.loadAsync(fs.readFileSync(packagePath));
  const configFile = zip.files["config.xml"];
  const mainFile = zip.files["main.js"];
  const missing = [];

  if (!configFile) {
    throw new Error("Invalid Samsung WGT: config.xml is missing.");
  }

  if (!mainFile || mainFile.dir) {
    missing.push("main.js");
  }

  [tizenEngineFsServicePath, ...tizenEngineFsRuntimePaths].forEach((filename) => {
    if (!zip.files[filename] || zip.files[filename].dir) {
      missing.push(filename);
    }
  });

  const engineFsServiceEntry = zip.files[tizenEngineFsServicePath];
  const engineFsServiceSource = engineFsServiceEntry && !engineFsServiceEntry.dir
    ? await engineFsServiceEntry.async("string")
    : "";
  if (!new RegExp(
    `process\\.env\\.PORT\\s*=\\s*process\\.env\\.PORT\\s*\\|\\|\\s*["']${tizenEngineFsServicePort}["']`
  ).test(engineFsServiceSource)) {
    missing.push(`EngineFS fixed port ${tizenEngineFsServicePort}`);
  }
  if (/11470|11471|FALLBACK_PORT|candidateIndex/.test(engineFsServiceSource)) {
    missing.push("EngineFS fallback port logic");
  }

  const xml = await configFile.async("string");
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const features = elementsByTagName(doc, "feature", "http://www.w3.org/ns/widgets", "feature");
  const hasWebServiceFeature = features.some((feature) => (
    feature.getAttribute("name") === "http://tizen.org/feature/web.service"
  ));

  if (!hasWebServiceFeature) {
    missing.push("config.xml feature http://tizen.org/feature/web.service");
  }

  const services = elementsByTagName(doc, "tizen:service", "http://tizen.org/ns/widgets", "service");
  const hasEngineFsService = services.some((service) => {
    const contents = elementsByTagName(service, "tizen:content", "http://tizen.org/ns/widgets", "content");
    return contents.some((content) => content.getAttribute("src") === tizenEngineFsServicePath);
  });

  if (!hasEngineFsService) {
    missing.push(`config.xml tizen:service -> ${tizenEngineFsServicePath}`);
  }

  if (missing.length > 0) {
    throw new Error(`Samsung WGT is missing the local Tizen P2P Web Service: ${missing.join(", ")}.`);
  }

  emit(event, { type: "info", text: "Samsung WGT includes the local Tizen P2P Web Service." });
}

async function validateSamsungPluginWebServicePackage(event, packagePath) {
  const zip = await JSZip.loadAsync(fs.readFileSync(packagePath));
  const configFile = zip.files["config.xml"];
  const mainFile = zip.files["main.js"];
  if (!configFile || !mainFile || mainFile.dir) {
    throw new Error("Invalid Samsung WGT: config.xml and main.js are required for local Tizen services.");
  }

  const mainJs = await mainFile.async("string");
  const pluginBridgePath = "services/tizen/wrt-service-bridge.js";
  const pluginServiceEntry = zip.files[tizenPluginServicePath];
  const pluginHttpEntry = zip.files[tizenPluginServiceSourcePath];
  const pluginBridgeEntry = zip.files[pluginBridgePath];
  const hasPluginFiles = [pluginServiceEntry, pluginHttpEntry].some(
    (entry) => entry && !entry.dir
  );
  const hasLegacyPluginBridge = pluginBridgeEntry && !pluginBridgeEntry.dir;
  const pluginEnabled = /__NUVIO_TIZEN_PLUGIN_SERVICE_ENABLED__\s*=\s*true\b/.test(mainJs);
  if (!pluginEnabled && !hasPluginFiles && !hasLegacyPluginBridge) {
    return;
  }

  const missing = [];
  if (!pluginServiceEntry || pluginServiceEntry.dir) {
    missing.push(tizenPluginServicePath);
  }

  const pluginServiceSource = pluginServiceEntry && !pluginServiceEntry.dir
    ? await pluginServiceEntry.async("string")
    : "";
  if (!pluginHttpEntry || pluginHttpEntry.dir) {
    missing.push(tizenPluginServiceSourcePath);
  }
  if (!pluginServiceSource.includes('require("../plugin-http.cjs")')) {
    missing.push("PluginService canonical relative plugin-http loader");
  }
  if (!pluginServiceSource.includes(`var DEFAULT_PORT = ${tizenPluginServicePort};`)) {
    missing.push(`PluginService fixed port ${tizenPluginServicePort}`);
  }
  if (/11470|11471|FALLBACK_PORT|candidateIndex/.test(pluginServiceSource)) {
    missing.push("PluginService fallback port logic");
  }

  const xml = await configFile.async("string");
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const application = doc.getElementsByTagName("tizen:application")[0]
    || doc.getElementsByTagNameNS("http://tizen.org/ns/widgets", "application")[0];
  const packageId = application?.getAttribute("package") || "";
  const pluginServiceId = packageId ? `${packageId}.PluginService` : "";
  const features = elementsByTagName(doc, "feature", "http://www.w3.org/ns/widgets", "feature");
  if (!features.some((feature) => feature.getAttribute("name") === "http://tizen.org/feature/web.service")) {
    missing.push("config.xml feature http://tizen.org/feature/web.service");
  }

  const privileges = elementsByTagName(doc, "tizen:privilege", "http://tizen.org/ns/widgets", "privilege");
  if (!privileges.some((privilege) => privilege.getAttribute("name") === "http://tizen.org/privilege/application.launch")) {
    missing.push("config.xml privilege http://tizen.org/privilege/application.launch");
  }

  const services = elementsByTagName(doc, "tizen:service", "http://tizen.org/ns/widgets", "service");
  const declaredPluginService = services.find((service) => {
    const contents = elementsByTagName(service, "tizen:content", "http://tizen.org/ns/widgets", "content");
    return service.getAttribute("id") === pluginServiceId
      && contents.some((content) => content.getAttribute("src") === tizenPluginServicePath);
  });
  if (!declaredPluginService) {
    missing.push(`config.xml tizen:service -> ${pluginServiceId || "<package>.PluginService"}`);
  }

  const indexHtml = await zip.files["index.html"]?.async("string") || "";
  const hasInlineWrtServiceBridge = /<script\b[^>]*\btype=["']module["'][^>]*>[\s\S]*?\bimport\s+\*\s+as\s+service\s+from\s+["']wrt:service["']\s*;?/i.test(indexHtml);
  if (!hasInlineWrtServiceBridge) {
    missing.push("index.html wrt:service module bridge");
  }
  if (pluginBridgeEntry && !pluginBridgeEntry.dir) {
    missing.push(`${pluginBridgePath} must not be packaged; use the inline wrt:service bridge`);
  }
  if (!/__NUVIO_TIZEN_PLUGIN_SERVICE_ENABLED__\s*=\s*true\b/.test(mainJs)) {
    missing.push("main.js PluginService enable flag");
  }
  const declaredPluginServiceId = declaredPluginService?.getAttribute("id") || "";
  if (!pluginServiceId || !mainJs.includes(JSON.stringify(pluginServiceId))) {
    missing.push(`main.js PluginService id ${declaredPluginServiceId || pluginServiceId || "<package>.PluginService"}`);
  }

  for (const obsoletePath of [
    "services/tizen/plugin-http.cjs",
    "assets/libs/quickjs-emscripten-legacy.global.js",
    "assets/libs/quickjs-emscripten-legacy.LICENSE"
  ]) {
    const obsoleteEntry = zip.files[obsoletePath];
    if (obsoleteEntry && !obsoleteEntry.dir) {
      missing.push(`${obsoletePath} must not be packaged`);
    }
  }

  const engineFsFile = zip.files[tizenEngineFsServicePath];
  if (engineFsFile && /require\(["']\.\/plugin-service\.js["']\)/.test(await engineFsFile.async("string"))) {
    missing.push("independent EngineFS and PluginService lifecycles");
  }

  if (missing.length > 0) {
    throw new Error(`Samsung WGT is missing the local Tizen Plugin Web Service contract: ${missing.join(", ")}.`);
  }

  emit(event, {
    type: "info",
    text: "Samsung WGT includes the canonical local Tizen Plugin Web Service contract (external helper and inline wrt:service bridge)."
  });
}

async function normalizeSamsungPackageMetadata(event, packagePath) {
  const targetPackageId = String(config.tizen.packageId || "").trim();
  const targetAppId = String(config.tizen.appId || "").trim();

  if (!isValidSamsungPackageId(targetPackageId) || !targetAppId.startsWith(`${targetPackageId}.`)) {
    return packagePath;
  }

  const zip = await JSZip.loadAsync(fs.readFileSync(packagePath));
  const configFile = zip.files["config.xml"];
  if (!configFile) {
    return packagePath;
  }

  const xml = await configFile.async("string");
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const application = doc.getElementsByTagName("tizen:application")[0]
    || doc.getElementsByTagNameNS("http://tizen.org/ns/widgets", "application")[0];

  if (!application) {
    return packagePath;
  }

  const currentPackageId = application.getAttribute("package") || "";
  const currentAppId = application.getAttribute("id") || "";
  if (isValidSamsungPackageId(currentPackageId) && currentAppId.startsWith(`${currentPackageId}.`)) {
    return packagePath;
  }

  application.setAttribute("package", targetPackageId);
  application.setAttribute("id", targetAppId);

  const outputDir = path.join(app.getPath("userData"), "prepared");
  await fsp.mkdir(outputDir, { recursive: true });
  const parsed = path.parse(packagePath);
  const normalizedPath = path.join(outputDir, `${parsed.name}-samsung-normalized-${Date.now()}${parsed.ext || ".wgt"}`);

  zip.file("config.xml", new XMLSerializer().serializeToString(doc));
  await fsp.writeFile(normalizedPath, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  emit(event, { type: "info", text: `Normalized Samsung package id: ${currentPackageId || "(empty)"} -> ${targetPackageId}` });
  return normalizedPath;
}

function parseVdAppList(output) {
  return String(output || "")
    .split("---------------------------------------------------------------------------------------------")
    .map((entry) => entry
      .replace(/--------------/g, "")
      .replace(/-------------/g, "")
      .replace(/\s+=/g, "=")
      .replace(/\r/g, "")
      .trim())
    .filter(Boolean)
    .map((entry) => {
      const app = {};
      entry.split(/\n/).forEach((line) => {
        const separatorIndex = line.indexOf("=");
        if (separatorIndex <= 0) {
          return;
        }
        const key = line.slice(0, separatorIndex).trim();
        const value = line.slice(separatorIndex + 1).trim();
        app[key] = value;
      });
      return app;
    })
    .filter((app) => Object.keys(app).length > 0);
}

function tizenIdentifierCandidates(...values) {
  return Array.from(new Set(values
    .flatMap((value) => Array.isArray(value) ? value : [value])
    .map((value) => String(value || "").trim())
    .filter(Boolean)));
}

async function listSamsungApps(event, transport) {
  const result = await captureSamsungShell(event, transport, ["0", "vd_applist"]);
  return parseVdAppList(result.stdout);
}

async function findSamsungInstalledApp(event, transport, identifiers) {
  const candidates = tizenIdentifierCandidates(identifiers);
  if (candidates.length === 0) {
    return null;
  }

  const apps = await listSamsungApps(event, transport);
  return apps.find((app) => [
    app.app_id,
    app.app_tizen_id,
    app.app_package_id,
    app.package_id
  ].some((value) => candidates.includes(String(value || "").trim()))) || null;
}

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    fs.createReadStream(filePath).on("data", (chunk) => hash.update(chunk)).on("end", resolve).on("error", reject);
  });
  return hash.digest("hex");
}

function signedCacheDirectory() {
  return path.join(app.getPath("userData"), "signed-cache");
}

async function pruneSignedCache(keep = 8) {
  const directory = signedCacheDirectory();
  const entries = [];
  for (const name of await fsp.readdir(directory).catch(() => [])) {
    const stat = await fsp.stat(path.join(directory, name)).catch(() => null);
    if (stat) entries.push({ name, atimeMs: Math.max(stat.atimeMs, stat.mtimeMs) });
  }
  entries.sort((left, right) => right.atimeMs - left.atimeMs);
  for (const entry of entries.slice(keep)) {
    await fsp.rm(path.join(directory, entry.name), { force: true }).catch(() => {});
  }
}

// Signing ~1,100 files takes a while on a phone, so signed packages are cached
// by (input package content, author certificate). Prepare fills this ahead of time.
async function resignTizenPackageWithSamsungCertificate(event, packagePath, certificateConfig) {
  if (certificateConfig?.profileName) {
    return signTizenPackageWithStudioProfile(event, packagePath, certificateConfig.profileName);
  }
  const fingerprint = getSamsungCertificateFingerprint(certificateConfig);
  if (!fingerprint) {
    return signTizenPackageUncached(event, packagePath, certificateConfig);
  }
  const contentHash = await hashFile(packagePath);
  const extension = path.extname(packagePath) || ".wgt";
  const cachedPath = path.join(signedCacheDirectory(), `${contentHash.slice(0, 24)}-${fingerprint.slice(0, 16)}${extension}`);
  return singleFlight(`sign:${cachedPath}`, async () => {
    const stat = await fsp.stat(cachedPath).catch(() => null);
    if (stat?.size) {
      const now = new Date();
      await fsp.utimes(cachedPath, now, now).catch(() => {});
      emit(event, { type: "info", text: `Using pre-signed package ${path.basename(cachedPath)}.` });
      return cachedPath;
    }
    const started = Date.now();
    const signedPath = await signTizenPackageUncached(event, packagePath, certificateConfig);
    await fsp.mkdir(signedCacheDirectory(), { recursive: true });
    await fsp.rename(signedPath, cachedPath).catch(async () => {
      await fsp.copyFile(signedPath, cachedPath);
      await fsp.rm(signedPath, { force: true });
    });
    emit(event, { type: "info", text: `Signed in ${Math.round((Date.now() - started) / 1000)}s and cached for next time.` });
    await pruneSignedCache();
    return cachedPath;
  });
}

async function signTizenPackageUncached(event, packagePath, certificateConfig) {

  emit(event, { type: "info", text: `Automatically signing the ${path.extname(packagePath).slice(1).toUpperCase() || "package"} with the saved Samsung certificate.` });

  const zip = await JSZip.loadAsync(fs.readFileSync(packagePath));
  const unsignedFiles = await Promise.all(Object.keys(zip.files).map(async (filename) => {
    const file = zip.files[filename];
    if (file.dir || filename === "author-signature.xml" || filename === "signature1.xml") {
      return null;
    }
    return {
      uri: encodeURIComponent(filename),
      data: await file.async("nodebuffer")
    };
  }));

  const authorDer = forge.util.createBuffer(Buffer.from(certificateConfig.authorCert, "base64").toString("binary"));
  const distributorDer = forge.util.createBuffer(Buffer.from(certificateConfig.distributorCert, "base64").toString("binary"));
  const authorKey = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(authorDer), false, certificateConfig.password);
  const distributorKey = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(distributorDer), false, certificateConfig.password);

  const authorSignature = new Signature("AuthorSignature", unsignedFiles.filter(Boolean));
  const authorFiles = await authorSignature.sign(authorKey);
  const distributorSignature = new Signature("DistributorSignature", authorFiles);
  const distributorFiles = await distributorSignature.sign(distributorKey);

  const outputZip = new JSZip();
  distributorFiles.forEach((file) => {
    outputZip.file(decodeURIComponent(file.uri), file.data);
  });

  const outputDir = path.join(app.getPath("userData"), "resigned");
  await fsp.mkdir(outputDir, { recursive: true });
  const parsed = path.parse(packagePath);
  const resignedPackage = path.join(outputDir, `${parsed.name}-samsung-signed-${Date.now()}${parsed.ext || ".wgt"}`);
  const zipData = await outputZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await fsp.writeFile(resignedPackage, zipData);

  emit(event, { type: "info", text: `Automatically signed package: ${resignedPackage}` });
  return resignedPackage;
}

async function signTizenPackageWithStudioProfile(event, packagePath, profileName) {
  const tizen = await resolveCommand("tizen");
  if (!tizen) {
    throw new Error("Tizen Studio CLI was not found. Install Tizen Studio or leave the profile name empty to use the built-in signer.");
  }

  emit(event, { type: "info", text: `Signing WGT with Tizen Studio security profile "${profileName}".` });
  const parsed = path.parse(packagePath);
  const workRoot = path.join(app.getPath("temp"), `nuvio-tizen-sign-${Date.now()}`);
  const unpackDir = path.join(workRoot, "package");
  const outputDir = path.join(workRoot, "out");
  await fsp.mkdir(unpackDir, { recursive: true });
  await fsp.mkdir(outputDir, { recursive: true });

  const zip = await JSZip.loadAsync(fs.readFileSync(packagePath));
  await Promise.all(Object.keys(zip.files).map(async (filename) => {
    const file = zip.files[filename];
    if (file.dir || filename === "author-signature.xml" || filename === "signature1.xml") {
      return;
    }
    const targetPath = path.join(unpackDir, filename);
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    await fsp.writeFile(targetPath, await file.async("nodebuffer"));
  }));

  await runCommand(event, tizen, ["package", "-t", "wgt", "-s", profileName, "-o", outputDir, "--", unpackDir], {
    cwd: workRoot
  });

  const signedCandidates = (await fsp.readdir(outputDir))
    .filter((entry) => entry.toLowerCase().endsWith(".wgt"))
    .map((entry) => path.join(outputDir, entry));
  if (!signedCandidates.length) {
    throw new Error("Tizen Studio signing completed but no signed WGT was produced.");
  }

  const outputPath = path.join(app.getPath("userData"), "resigned", `${parsed.name}-tizen-studio-signed-${Date.now()}${parsed.ext || ".wgt"}`);
  await fsp.mkdir(path.dirname(outputPath), { recursive: true });
  await fsp.copyFile(signedCandidates[0], outputPath);
  emit(event, { type: "info", text: `Tizen Studio signed WGT: ${outputPath}` });
  return outputPath;
}

async function prepareSamsungPackage(event, transport, packagePath, options = {}) {
  // The Nuvio id normalization and companion-service checks don't apply to the Plex package.
  const isNuvio = options.app !== "plex" && options.app !== "legacy" && options.app !== "basic";
  if (isNuvio) {
    packagePath = await normalizeSamsungPackageMetadata(event, packagePath);
  }
  const metadata = await parseTizenPackageMetadata(packagePath);
  await validateSamsungPlatformVersion(event, transport, metadata.requiredVersion);
  if (isNuvio) {
    await validateSamsungEngineFsWebServicePackage(event, packagePath);
    await validateSamsungPluginWebServicePackage(event, packagePath);
  }
  const certificateSelection = await getSamsungCertificateCandidates(event, transport, options);
  return { packagePath, ...certificateSelection };
}

async function markSamsungCertificateInstallSuccessful(event, transport, duid, certificateConfig, metadata) {
  if (!duid || !isUsableSamsungCertificateConfig(certificateConfig, duid)) {
    return;
  }
  const persistedConfig = {
    ...certificateConfig,
    duid,
    lastSuccessfulInstallAt: new Date().toISOString(),
    lastSuccessfulPackageId: String(metadata?.packageId || "")
  };
  try {
    await writeSamsungCertificateConfigForDuid(duid, persistedConfig);
    await writeSamsungCertificateConfig(transport.target, persistedConfig);
    emit(event, { type: "success", text: "Saved the working Samsung signing identity for future updates on this TV DUID." });
  } catch (error) {
    emit(event, {
      type: "error",
      text: `The app was installed, but the working Samsung certificate could not be saved for the next update: ${error?.message || String(error)}`
    });
  }
}

function describeSamsungCertificateCandidate(candidate, index, total) {
  const certificateConfig = candidate?.certificateConfig || {};
  if (certificateConfig.profileName) {
    return `Tizen Studio profile "${certificateConfig.profileName}"`;
  }
  const fingerprint = getSamsungCertificateFingerprint(certificateConfig).slice(0, 12);
  return `saved identity ${index + 1}/${total}${fingerprint ? ` (${fingerprint})` : ""}`;
}

async function installSamsungPackage(event, transport, packagePath) {
  const metadata = await parseTizenPackageMetadata(packagePath);
  const installIds = tizenIdentifierCandidates(metadata.packageId, metadata.appId);
  if (installIds.length === 0) {
    throw new Error("Unable to read the application id or package id from the Tizen package.");
  }

  const remotePath = `/home/owner/share/tmp/sdk_tools/nuvio-package.${metadata.extension}`;
  emit(event, { type: "info", text: `Detected package id: ${metadata.packageId}` });
  if (metadata.appId) {
    emit(event, { type: "info", text: `Detected application id: ${metadata.appId}` });
  }

  const shellSetupAvailable = await ensureSamsungTempDirectory(event, transport);
  if (shellSetupAvailable) {
    const cleanupOutput = await runSamsungShell(event, transport, ["0", "rm", "-f", remotePath], { noOutputSuccessMs: 1500 }).catch((error) => {
      if (isSamsungShellClosedError(error)) {
        return "closed";
      }
      return "";
    });
    if (isSamsungShellClosedOutput(cleanupOutput)) {
      emit(event, {
        type: "info",
        text: "Samsung TV closed the cleanup shell command; continuing because push can overwrite the package."
      });
    }
  }
  await pushSamsungFile(event, transport, packagePath, remotePath);
  await verifySamsungRemotePackage(event, transport, packagePath, remotePath);

  let lastError = null;
  for (const installId of installIds) {
    try {
      if (metadata.extension === "tpk") {
        emit(event, { type: "info", text: "Installing on the TV. Native packages can take a few minutes on older TVs." });
      }
      const output = await runSamsungShell(event, transport, ["0", "vd_appinstall", installId, remotePath], {
        completeWhen: samsungPackageCommandCompletePattern,
        timeoutMs: metadata.extension === "tpk" ? 420000 : 180000
      });
      throwIfSamsungOutputFailed(output, `vd_appinstall failed with ${installId}`);
      return metadata;
    } catch (error) {
      if (isSamsungPlatformIncompatibility(error)) {
        throw samsungPlatformIncompatibilityError(metadata.requiredVersion);
      }
      if (isSamsungCertificateRejection(error)) {
        throw error;
      }
      lastError = error;
      emit(event, {
        type: "error",
        text: `vd_appinstall with ${installId} failed: ${error?.stack || error?.message || String(error)}`
      });
      emit(event, { type: "info", text: "Trying the next Samsung identifier if available." });
    }
  }

  if (metadata.extension === "tpk") {
    emit(event, { type: "info", text: "vd_appinstall did not take the TPK; trying the native package manager (pkgcmd)." });
    try {
      const output = await runSamsungShell(event, transport, ["0", "pkgcmd", "-i", "-t", "tpk", "-p", remotePath, "-q"], {
        completeWhen: /key\[end\]\s*val\[(?:ok|fail)\]|install failed|error|spend time/i,
        timeoutMs: 180000
      });
      if (/val\[fail\]/i.test(output)) throw new Error(`pkgcmd install failed: ${output.trim().split(/\r?\n/).slice(-3).join(" ")}`);
      throwIfSamsungOutputFailed(output, "pkgcmd install failed");
      return metadata;
    } catch (error) {
      emit(event, { type: "error", text: `pkgcmd install failed: ${error?.message || String(error)}` });
    }
  }

  throw lastError || new Error("vd_appinstall failed.");
}

async function uninstallSamsungApp(event, transport, identifiers) {
  const candidates = tizenIdentifierCandidates(identifiers);
  const installedApp = await findSamsungInstalledApp(event, transport, candidates).catch(() => null);
  const uninstallIds = tizenIdentifierCandidates(
    installedApp?.app_package_name,
    installedApp?.app_id,
    installedApp?.app_tizen_id,
    installedApp?.app_package_id,
    installedApp?.package_id,
    candidates
  );

  if (transport.type === "adb") {
    throw new Error("Uninstall is not available from the phone. Remove Nuvio from the TV: Apps > Settings (gear) > select Nuvio > Delete.");
  }

  let lastError = null;
  try {
    await runCommand(event, transport.sdb, ["-s", transport.target, "uninstall", uninstallIds[0] || candidates[0] || config.tizen.appId]);
    return;
  } catch (fallbackError) {
    lastError = fallbackError;
    const tizen = await resolveCommand("tizen");
    if (!tizen) {
      throw fallbackError;
    }
    emit(event, { type: "info", text: "sdb uninstall failed, trying fallback with the tizen CLI found on the system." });
  }

  const tizen = await resolveCommand("tizen");
  if (!tizen) {
    throw lastError || new Error("Samsung uninstall failed and the tizen CLI was not found.");
  }

  for (const uninstallId of uninstallIds) {
    try {
      await runCommand(event, tizen, ["uninstall", "-p", uninstallId, "-t", transport.target]);
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("Samsung uninstall failed.");
}

async function launchSamsungApp(event, transport, identifiers) {
  const installedApp = await findSamsungInstalledApp(event, transport, identifiers);
  const launchId = installedApp?.app_id || installedApp?.app_tizen_id || tizenIdentifierCandidates(identifiers)[0];
  if (!launchId) {
    throw new Error("Samsung app was not found. Install Nuvio or check appId in installer.config.json.");
  }
  const output = await runSamsungShell(event, transport, ["0", "was_execute", launchId]);
  throwIfSamsungOutputFailed(output, "Samsung app launch failed");
}

async function buildBasicPackage(event, options) {
  const built = await nuvioBasic.build(options.basicConfig || null, path.join(app.getPath("userData"), "tvsetup", "basic"));
  emit(event, { type: "info", text: `Built Nuvio Basic ${nuvioBasic.VERSION} with ${built.addons} stream addon${built.addons === 1 ? "" : "s"}.` });
  if (!built.addons) emit(event, { type: "info", text: "Nuvio Basic has no stream addons yet, so it will show menus but find no sources. Add your addon links and run setup again." });
  return built.path;
}

// Remote buttons (samsung-buttons.js): find the button's real app, remove it, and hand back the
// stand-in package to install under its ID. "restore" removes our stand-in instead.
async function samsungRemoveApp(event, transport, isTarget, idsToTry) {
  for (const id of idsToTry) {
    const out = await runSamsungShell(event, transport, ["0", "vd_appuninstall", id], {
      completeWhen: samsungPackageCommandCompletePattern, timeoutMs: 120000
    }).catch((error) => String(error?.stdout || error?.message || ""));
    emit(event, { type: "info", text: `Removal with ${id}: ${String(out || "").trim().split(/\r?\n/).pop() || "no answer"}` });
    const still = await listSamsungApps(event, transport).catch(() => []);
    if (!still.some(isTarget)) return true;
  }
  return false;
}

async function prepareSamsungButton(event, transport, options) {
  const button = options.button, to = options.target, b = samsungButtons.BUTTONS[button];
  if (!b) throw new Error("Unknown remote button.");
  const apps = await listSamsungApps(event, transport);
  const found = samsungButtons.inspectButton(apps, button);
  emit(event, { type: "info", text: `${b.label} button: app ID ${found.appId}${found.real ? ` (${b.label} installed)` : ""}${found.stub ? " (Nuvio stand-in installed)" : ""}.` });

  if (to === "restore") {
    if (found.stub) {
      const gone = await samsungRemoveApp(event, transport, (a) => Boolean(samsungButtons.inspectButton([a], button).stub), [found.appId, found.packageId]);
      if (!gone) throw new Error(`Couldn't remove the Nuvio stand-in. On the TV: Home → Apps → Settings (gear), pick "${samsungButtons.STUB_NAME(button)}" and Delete.`);
      emit(event, { type: "info", text: `Removed the stand-in. Press the ${b.label} button on the remote to reinstall ${b.label} from Samsung's store.` });
    } else emit(event, { type: "info", text: `The ${b.label} button already opens ${b.label}.` });
    return { done: true };
  }

  if (found.builtIn) {
    throw new Error(`${b.label} is built into this TV's software (${ids(found.real)}), so its button can't be changed. Try the other button, or use Autorun Last App.`);
  }
  if (found.real) {
    emit(event, { type: "info", text: `Removing ${b.label} so its button can open Nuvio…` });
    const gone = await samsungRemoveApp(event, transport, (a) => Boolean(samsungButtons.inspectButton([a], button).real), [found.appId, found.packageId]);
    if (!gone) {
      throw new Error(`The TV wouldn't let TV Setup remove ${b.label}. On the TV: Home → Apps → Settings (gear) → ${b.label} → Delete, then run setup again. ` +
        `If Delete is greyed out, ${b.label} came built into this TV and its button can't be changed.`);
    }
    emit(event, { type: "info", text: `${b.label} removed. Reinstall it any time from Samsung's store.` });
  }
  const built = await samsungButtons.buildStub(button, to, path.join(app.getPath("userData"), "tvsetup", "buttons"), found.appId);
  emit(event, { type: "info", text: `Built the ${b.label} button stand-in (${built.appId}) that opens ${samsungButtons.TARGETS[to].label}.` });
  return { packagePath: built.path, appId: built.appId, packageId: built.packageId };

  function ids(a) { return [a?.app_tizen_id, a?.app_id].filter(Boolean).join(", "); }
}

// Apps a person installed or that came with the TV from Samsung's store: the ones that can go.
// Firmware parts (org.tizen.*, com.samsung.*) aren't offered.
const STORE_APP_ID = /^[A-Za-z0-9]{10}\.[A-Za-z0-9_-]+$/;
function removableSamsungApps(apps) {
  const seen = new Set();
  return (apps || []).map((a) => {
    const id = [a.app_tizen_id, a.app_id].map((v) => String(v || "").trim()).find((v) => STORE_APP_ID.test(v)) || "";
    const title = String(a.app_title || a.app_name || a.name || "").trim() || id;
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const kind = legacyAppIds.includes(id) ? "legacy" : basicAppIds.includes(id) ? "basic" : /^Nuvio \(/.test(title) ? "button" : "app";
    return { id, title, kind };
  }).filter(Boolean).sort((x, y) => (x.kind === "app") - (y.kind === "app") || x.title.localeCompare(y.title));
}

async function samsungListAppsFor(event, ip) {
  const transport = await connectSamsungTransport(event, ip);
  try { return removableSamsungApps(await listSamsungApps(event, transport)); } finally { closeSamsungTransport(transport); }
}

// Close apps left running in the background (Samsung keeps them in memory), through the TV's own
// local API, the one phone remotes use. Best effort: some TVs only answer paired remotes.
async function samsungCloseApps(event, ip, apps, keep = []) {
  let closed = 0, answered = 0;
  for (const a of apps) {
    if (keep.includes(a.id)) continue;
    const url = `http://${ip}:8001/api/v2/applications/${encodeURIComponent(a.id)}`;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (!r.ok) continue;
      answered++;
      const j = await r.json().catch(() => ({}));
      if (!j.running) continue;
      const d = await fetch(url, { method: "DELETE", signal: AbortSignal.timeout(4000) });
      if (d.ok) { closed++; emit(event, { type: "info", text: `Closed ${a.title}.` }); }
    } catch {}
  }
  return { closed, answered };
}

async function runSamsung(event, action, options) {
  const ip = requireValue(options.ip, "IP Samsung TV");
  const isPlex = options.app === "plex";
  const isLegacy = options.app === "legacy";
  const isBasic = options.app === "basic";
  const configuredIds = isPlex
    ? tizenIdentifierCandidates(plexAppIds)
    : isBasic
      ? tizenIdentifierCandidates(basicAppIds)
    : isLegacy
      ? tizenIdentifierCandidates(legacyAppIds)
      : tizenIdentifierCandidates(config.tizen.appId, config.tizen.packageId, config.tizen.appIds);

  if (action === "remove") {
    // From the phone too: the TV's own uninstall command, checked by reading the app list again.
    const transport = await connectSamsungTransport(event, ip);
    try {
      const wanted = (options.apps || []).filter((a) => a && STORE_APP_ID.test(a.id));
      let removed = 0;
      for (const a of wanted) {
        emit(event, { type: "info", text: `Removing ${a.title}…` });
        const gone = await samsungRemoveApp(event, transport, (x) => [x.app_tizen_id, x.app_id].includes(a.id), [a.id, a.id.split(".")[0]]);
        if (gone) { removed++; emit(event, { type: "info", text: `Removed ${a.title}.` }); }
        else emit(event, { type: "error", text: `Couldn't remove ${a.title}. It may be built into this TV; on the TV try Apps → Settings (gear) → ${a.title} → Delete.` });
      }
      emit(event, { type: "info", text: `Removed ${removed} of ${wanted.length} app${wanted.length === 1 ? "" : "s"}.` });
      if (wanted.length && !removed) throw new Error("The TV didn't let TV Setup remove any of them.");
    } finally { closeSamsungTransport(transport); }
    return;
  }

  if (action === "close") {
    const apps = await samsungListAppsFor(event, ip);
    const keep = [...legacyAppIds, ...basicAppIds];
    const { closed, answered } = await samsungCloseApps(event, ip, apps, keep);
    emit(event, { type: "info", text: answered ? `Closed ${closed} background app${closed === 1 ? "" : "s"}.` : "This TV didn't answer TV Setup's request to close apps; restart it instead (hold Power on the remote until the logo shows)." });
    return;
  }

  if (action === "uninstall") {
    const transport = await connectSamsungSdbTransport(event, ip);
    await uninstallSamsungApp(event, transport, configuredIds);
    return;
  }

  const transport = await connectSamsungTransport(event, ip);
  let legacyResolved = null;

  try {
    if (action === "launch") {
      await launchSamsungApp(event, transport, configuredIds);
      return;
    }

    // Clean install: take the app off first (its data too), so leftovers from an earlier version can't
    // crash the new one, and an older version can go on over a newer one.
    if (options.cleanInstall && (isLegacy || isBasic)) {
      const label = isLegacy ? "Nuvio Legacy" : "Nuvio Basic";
      const listed = await listSamsungApps(event, transport).catch(() => []);
      if (listed.some((a) => configuredIds.some((id) => [a.app_tizen_id, a.app_id, a.app_package_id, a.package_id].includes(id)))) {
        emit(event, { type: "info", text: `Clean install: removing ${label} first…` });
        const gone = await samsungRemoveApp(event, transport, (a) => configuredIds.some((id) => [a.app_tizen_id, a.app_id, a.app_package_id, a.package_id].includes(id)), configuredIds);
        emit(event, { type: "info", text: gone ? `Removed the old ${label}.` : `Couldn't remove the old ${label}; installing over it.` });
      }
    }

    let buttonPlan = null;
    if (options.app === "button") {
      buttonPlan = await prepareSamsungButton(event, transport, options);
      if (buttonPlan.done) return;
    }

    const packagePath = buttonPlan
      ? buttonPlan.packagePath
      : isPlex
      ? bundledPlexPackagePath
      : isBasic
        ? await buildBasicPackage(event, options)
      : isLegacy
        ? (legacyResolved = await resolveLegacyPackage(event, transport, options.legacyVariant, ip, options.legacyVersion || "", options.variantHint || "")).packagePath
        : options.packagePath || await resolveReleaseAsset(event, "tizen", options.releaseId);
    const preparedPackage = await prepareSamsungPackage(event, transport, packagePath, options);
    let installPackagePath = "";
    let activeCertificateConfig = null;
    let installedMetadata = null;
    let directInstallError = null;

    for (let index = 0; index < preparedPackage.candidates.length; index += 1) {
      const candidate = preparedPackage.candidates[index];
      const candidateDescription = describeSamsungCertificateCandidate(candidate, index, preparedPackage.candidates.length);
      emit(event, { type: "info", text: `Signing Samsung package with ${candidateDescription}.` });

      try {
        installPackagePath = await resignTizenPackageWithSamsungCertificate(
          event,
          preparedPackage.packagePath,
          candidate.certificateConfig
        );
      } catch (error) {
        if (index + 1 < preparedPackage.candidates.length) {
          emit(event, {
            type: "info",
            text: `Could not use ${candidateDescription}; trying the next saved identity. ${error?.message || String(error)}`
          });
          continue;
        }
        throw error;
      }

      activeCertificateConfig = candidate.certificateConfig;
      try {
        installedMetadata = await installSamsungPackage(event, transport, installPackagePath);
        await markSamsungCertificateInstallSuccessful(
          event,
          transport,
          preparedPackage.duid,
          activeCertificateConfig,
          installedMetadata
        );
        directInstallError = null;
        break;
      } catch (error) {
        directInstallError = error;
        if (isSamsungCertificateRejection(error) && index + 1 < preparedPackage.candidates.length) {
          emit(event, {
            type: "info",
            text: `Samsung rejected ${candidateDescription}; retrying with the previous signing identity saved for this TV DUID.`
          });
          continue;
        }
        break;
      }
    }

    if (directInstallError) {
      if (isSamsungPlatformIncompatibility(directInstallError)) {
        throw directInstallError;
      }
      if (isSamsungCertificateRejection(directInstallError)) {
        throw new Error(
          `${directInstallError.message}\n\n` +
          `Tried ${preparedPackage.candidates.length} saved signing ${preparedPackage.candidates.length === 1 ? "identity" : "identities"} for this TV. ` +
          "The TV did not accept any available signing identity. Keep the working author certificate for future updates and, if this is a new installation, verify the Samsung certificate/profile and TV DUID."
        );
      }

      emit(event, {
        type: "error",
        text: `Samsung direct package install failed before fallback: ${directInstallError?.stack || directInstallError?.message || String(directInstallError)}`
      });
      let fallbackTransport = transport;
      let fallbackError = directInstallError;

      try {
        if (fallbackTransport.type !== "sdb") {
          emit(event, { type: "info", text: "vd_appinstall failed on direct connection, trying fallback with sdb install." });
          closeSamsungTransport(fallbackTransport);
          fallbackTransport = await connectSamsungSdbTransport(event, ip);
        } else {
          emit(event, { type: "info", text: "vd_appinstall failed, trying fallback with sdb install." });
        }

        await runCommand(event, fallbackTransport.sdb, ["-s", fallbackTransport.target, "install", installPackagePath]);
        installedMetadata = await parseTizenPackageMetadata(installPackagePath);
        await markSamsungCertificateInstallSuccessful(
          event,
          transport,
          preparedPackage.duid,
          activeCertificateConfig,
          installedMetadata
        );
        fallbackError = null;
      } catch (sdbError) {
        fallbackError = sdbError;
      }

      if (fallbackError) {
        const tizen = await resolveCommand("tizen");
        if (!tizen) {
          throw fallbackError || directInstallError;
        }

        const tizenTarget = fallbackTransport?.type === "sdb" ? fallbackTransport.target : ip;
        emit(event, { type: "info", text: "sdb install failed, trying fallback with the tizen CLI found on the system." });
        await runCommand(event, tizen, ["install", "-n", installPackagePath, "-t", tizenTarget]);
        installedMetadata = await parseTizenPackageMetadata(installPackagePath);
        await markSamsungCertificateInstallSuccessful(
          event,
          transport,
          preparedPackage.duid,
          activeCertificateConfig,
          installedMetadata
        );
      }
    }

    if (legacyResolved) {
      await rememberLegacyVariant(ip, legacyResolved.variant).catch(() => {});
    }
    emit(event, {
      type: "info",
      text: "If you want to use debug/autolaunch, set Host PC IP to 127.0.0.1 on the TV after installation."
    });
  } finally {
    closeSamsungTransport(transport);
  }
}

ipcMain.handle("installer:run", async (event, request) => {
  const platform = request.platform;
  const action = request.action;
  emit(event, { type: "info", text: `Starting ${action} on ${platform}.` });

  try {
    if (platform === "lg") {
      await runLg(event, action, request.options || {});
    } else if (platform === "samsung") {
      await runSamsung(event, action, request.options || {});
    } else {
      throw new Error(`Unsupported platform: ${platform}`);
    }

    emit(event, { type: "success", text: "Operation completed." });
    return { ok: true };
  } catch (error) {
    emit(event, { type: "error", text: error.message || String(error) });
    return { ok: false, error: error.message || String(error) };
  }
});

async function readAllSavedSamsungCertificates() {
  const directory = getSamsungCertificateDirectory();
  const configs = [];
  const seen = new Set();
  for (const name of await fsp.readdir(directory).catch(() => [])) {
    if (!name.toLowerCase().endsWith(".json")) continue;
    const certificateConfig = await readSamsungCertificateConfigFile(path.join(directory, name)).catch(() => null);
    if (!isUsableSamsungCertificateConfig(certificateConfig)) continue;
    const fingerprint = getSamsungCertificateFingerprint(certificateConfig);
    if (!fingerprint || seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    configs.push(certificateConfig);
  }
  return configs;
}

// Prepare: download the selected builds and pre-sign them with every saved TV
// certificate, so Install only has to connect, push and install.
ipcMain.handle("installer:prefetch", async (event, request = {}) => {
  const apps = Array.isArray(request.apps) ? request.apps : ["legacy"];
  const ip = String(request.ip || "").trim();
  const summary = { downloaded: [], signed: 0, certificates: 0, errors: [] };
  emit(event, { type: "info", text: "Preparing builds ahead of time." });
  const packages = [];

  if (apps.includes("legacy")) {
    try {
      const { packagePath } = await resolveLegacyPackage(event, null, request.legacyVariant, ip, request.legacyVersion || "", request.variantHint || "");
      packages.push(packagePath);
      summary.downloaded.push(path.basename(packagePath));
    } catch (error) {
      summary.errors.push(`Nuvio Legacy: ${error?.message || error}`);
    }
  }
  if (apps.includes("nuvio")) {
    try {
      const packagePath = await resolveReleaseAsset(event, "tizen", request.releaseId || "");
      summary.downloaded.push(path.basename(packagePath));
    } catch (error) {
      summary.errors.push(`Nuvio: ${error?.message || error}`);
    }
  }
  if (apps.includes("plex")) {
    packages.push(bundledPlexPackagePath);
  }

  const certificates = await readAllSavedSamsungCertificates();
  summary.certificates = certificates.length;
  if (certificates.length === 0) {
    emit(event, { type: "info", text: "No saved TV certificate yet, so packages will be signed during the first install." });
  }
  for (const packagePath of packages) {
    for (const certificateConfig of certificates) {
      try {
        emit(event, { type: "info", text: `Pre-signing ${path.basename(packagePath)} for TV ${String(certificateConfig.duid || "").slice(-6) || "(saved)"}.` });
        await resignTizenPackageWithSamsungCertificate(event, packagePath, certificateConfig);
        summary.signed += 1;
      } catch (error) {
        summary.errors.push(`Signing ${path.basename(packagePath)}: ${error?.message || error}`);
      }
    }
  }

  if (summary.errors.length) {
    summary.errors.forEach((text) => emit(event, { type: "error", text }));
  }
  emit(event, {
    type: summary.errors.length ? "info" : "success",
    text: `Prepared: ${summary.downloaded.join(", ") || "nothing new"}${summary.signed ? `, ${summary.signed} pre-signed` : ""}.`
  });
  return summary;
});

ipcMain.handle("samsung:legacyReleases", async () => listLegacyReleases());
ipcMain.handle("samsung:apps", async (event, request = {}) => samsungListAppsFor({ sender: { send: () => {} } }, String(request.ip || "").trim()));

ipcMain.handle("installer:selectFile", async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [
      { name: 'TV Packages and Certificates', extensions: ['wgt', 'ipk', 'p12', 'pfx'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (canceled) return null;
  return filePaths[0];
});

ipcMain.handle("installer:getConfig", async () => ({
  repo: config.githubRepo,
  webosAppId: config.webos.appId,
  tizenAppId: config.tizen.appId,
  platform: os.platform(),
  localIps: getLocalIPv4Addresses()
}));

ipcMain.handle("installer:getRecentReleases", async (_event, platform) => getRecentReleases(platform));

ipcMain.handle("installer:getLgDevices", async () => listRegisteredLgDevices());

ipcMain.handle("installer:deleteLgDevice", async (event, deviceName) => {
  const normalizedName = requireValue(deviceName, "LG device name");
  const ownerWindow = BrowserWindow.fromWebContents(event.sender);
  const confirmation = await dialog.showMessageBox(ownerWindow, {
    type: "warning",
    buttons: ["Cancel", "Delete Device"],
    defaultId: 0,
    cancelId: 0,
    title: "Delete LG Device",
    message: `Delete the saved LG device "${normalizedName}"?`,
    detail: "This removes the device profile from the webOS CLI. You will need the TV IP and Developer Mode passphrase to add it again."
  });

  if (confirmation.response !== 1) {
    return { ok: false, cancelled: true };
  }

  await deleteLgDevice(event, normalizedName);
  return { ok: true };
});

ipcMain.handle("installer:copyText", async (_event, text) => {
  clipboard.writeText(String(text || ""));
  return true;
});
