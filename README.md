# TV Setup

Phone app that sets up TVs and streaming boxes from Android: installs the best Nuvio build for the device, swaps in a clean home screen, and removes ads and tracking without breaking anything.

| Device | Nuvio | Home screen | Ads & tracking |
|---|---|---|---|
| Samsung (Tizen 4+) | Nuvio Legacy native TPK and/or Nuvio Basic WGT, signed for the TV | n/a | Settings checklist |
| LG (webOS, Developer Mode) | Nuvio Legacy IPK | TV Home (generated per TV) | Settings checklist, Dev Mode kept alive |
| NVIDIA Shield, Sony, onn, other Android/Google TV | Official, Nuvio TV Launcher, Nuvio ReSeq or Legacy lite | Horizon Home or CleanYourTV launcher | Tested per-model lists + guards, optional NextDNS |
| Fire TV | Official, Nuvio TV Launcher, Nuvio ReSeq or Legacy lite | Locked by Amazon | Tested per-model lists + guards |
| Older Samsung (Orsay, 2011-2014) | Nuvio Lite widget + community Plex, via User App Sync | n/a | n/a |

## Layout

- `nodejs-project/` the app's Node side (runs in nodejs-mobile on the phone) and its UI.
  - `src/core/` ADB client (auth, flow control), Wi-Fi scan, downloads, jobs, storage.
  - `src/platforms/` Android TV, LG, Samsung engines; `debloat.js` list matching and guards.
  - `src/main.js` the original Samsung Tizen installer logic.
  - `src/data/lists.json` generated from CleanYourTV by `scripts/gen_lists.py`.
  - `ui/index.html` the interface.
- `base/` the Android shell APK (WebView + nodejs-mobile). CI renames it, swaps in `nodejs-project/` and signs it.
- `nodejs-project/orsay/nuvio_lite/` Nuvio Lite, the ES5 Orsay widget. `src/platforms/orsay.js` builds it, serves User App Sync and relays HTTPS for the TV.
- `nodejs-project/tizen/nuvio_basic/` Nuvio Basic, the ES5 Tizen web app (AVPlay). `core.js` ranks sources and picks the next episode; `src/platforms/nuvio-basic.js` builds the WGT with the user's addons. `tests/run-nuvio-basic-ui.js` drives it in headless Chrome against a mock addon (local only: needs Playwright and test videos).
- `orsay/` Orsay Relay (Cloudflare Worker, always-on relay) and Orsay Bridge (PC fallback for the port-80 sync).
- `ios/` the iPad/iPhone shell (Swift, WKWebView + nodejs-mobile for iOS), generated with XcodeGen from `ios/project.yml`. CI builds it on macOS as an unsigned IPA with the same `nodejs-project/`.
- `launcher/patches/` and `launcher/horizon-patches/` our changes to the CleanYourTV launcher and Horizon Home, applied by CI. Horizon's add Nuvio ReSeq support and an IPTV playlist (M3U + XMLTV, `Iptv.java`) to its TV guide.
- `tests/` mock Android TV (real ADB framing and RSA auth), mock LG TV (SSH/SFTP), end-to-end tests.

## Releasing

Bump `VERSION`, add a `CHANGELOG.md` entry, push. CI tests, builds the launcher from CleanYourTV, builds and signs the app, and publishes:

https://github.com/skaterdav21/NuvioTizenInstaller/releases/latest/download/NuvioTizenInstaller.apk

https://github.com/skaterdav21/NuvioTizenInstaller/releases/latest/download/TVSetup.ipa (iPad/iPhone, unsigned)

The app checks `releases/latest` itself: Android downloads `NuvioTizenInstaller.apk` and installs it through `tv.setup.UpdateActivity` (`android/updater/`, compiled into the shell as a second dex by CI); iPad/iPhone point AltStore/SideStore at `altstore-source.json` on the release.

A manual run (Actions → Build APK → Run workflow) on another branch builds both and keeps them as run artifacts without publishing a release.

### Sideloading the IPA

The IPA is unsigned; the sideloading tool signs it with your Apple ID. Sideloadly (PC/Mac) or AltStore/SideStore work. With a free Apple ID the app has to be re-signed every 7 days (AltStore/SideStore can refresh it over Wi-Fi), and one ID can have 3 sideloaded apps active per device. On first launch allow **Local Network** so the iPad can find the TVs. Keep TV Setup on screen while a setup runs: iOS pauses apps in the background.

## Credits

Horizon home screen: [Horizon Home Kit](https://github.com/jyotiprakash101/horizon-home-kit) (MIT). Debloat lists and minimal home screen: [CleanYourTV](https://github.com/Gathin23/cleanyourtv) (MIT). Nuvio Legacy: [iqui27/nuvio-native-legacy](https://github.com/iqui27/nuvio-native-legacy). Nuvio with a Sports Hub: [Nuvio TV Launcher](https://github.com/Br0ck25/NuvioTVLauncher), [Nuvio ReSeq](https://github.com/abbaskip/Nuvio-ReSeq). Nuvio: [NuvioMedia](https://github.com/NuvioMedia). Font: Archivo (OFL).
