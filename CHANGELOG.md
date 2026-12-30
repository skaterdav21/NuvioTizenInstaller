## 1.25.0

- **Design your TV home screen, and see it before it lands.** The clean home screen (the CleanYourTV launcher) has always supported a deep set of looks, but there was no way to touch any of it from the phone. Open a saved Android TV, tap **Customize & preview**, and you get a live on-phone preview of the home screen with every option grouped and adjustable: wallpaper and how often it rotates, the focused app's cinematic artwork, accent colour, the glass/rim/halo focus highlight and glow, columns and tile style, dock glass and opacity, the clock, greeting and date, and the Wi-Fi, inputs and app pills. Nothing reaches the TV until you tap Apply, and your tweaks ride on top of whichever look you pick, so they survive a look change.
- **Three new looks**, built from the setups people share on r/AndroidTV:
  - **Monarch**, the new flagship: the focused app's artwork fills the top behind an amber halo, a frosted glass dock floats below, rows fade as you scroll and Earth-from-orbit photos drift past.
  - **Vista**, Projectivy style: full-colour landscape photography on a rotation, even tiles with names always showing, a teal rim-light and a near-invisible glass dock.
  - **Kiosk**: a fast, no-wallpaper grid with reduced motion, made to stay snappy on older boxes.
- **Rooting, on Android TV, Fire TV and Google TV.** A new **Root & full Home takeover** panel reads the TV's root and bootloader state and tells you whether it's rootable and with which community method, with a tappable link (NVIDIA Shield, Walmart onn., Xiaomi Mi Box, Fire TV, generic MediaTek and Amlogic boxes). TV Setup can't unlock a bootloader for you (that needs a PC with fastboot and wipes the TV), so there it is a check and a guide. When a box already has root, TV Setup uses it to make the clean home screen the real default and turn the stock launcher off, which sticks even on Fire TV and Google TV, where the non-root setup can only redirect the Home button. Undoable.

## 1.24.1

- **Nuvio Basic 2.3.1: English audio is really on when it says so.** Samsung ignores an audio switch made before the video is playing, so files that start on another language stayed there while the screen said English. Basic now switches once playback starts, asks the TV which track is on, and tries again if it changed back. If a TV won't switch, the label shows the track that's really playing. Built-in subtitles get the same treatment.
- The "Best source picked" card names the audio track that's playing. It used to say English for any multi-language file.
- TVs that report a track's language as "notSet" (some 2020 models) no longer have those files skipped as foreign.

## 1.24.0

- **Every step is optional, on every TV.**
  - **No home screen** is now the first choice under Home screen on Android TV, Google TV, Fire TV and LG, including rooted LGs. Your TV's own home, Home button and power-on behaviour stay exactly as they are, and the app remembers the choice for that TV.
  - Samsung: **Don't install Nuvio**, for when you only want the clean-up or the remote buttons. It replaces "Skip reinstalling Nuvio this time".
  - One switch turns off all the ad and bloat removal. LG's Developer Mode renewal and opening the app at the end can be turned off too.
  - With everything off, setup says so instead of running.
- **Samsung: the right Nuvio Legacy build, worked out by the TV.** Setup asks the TV which Tizen version it runs, every time, and installs the build made for it. Before, a guess from the model number, or an answer remembered for that address, could override the TV. The finished step says what was found. You can still pick the generation by hand.
- **English only by default.**
  - **Nuvio Basic 2.3** never starts a foreign-language release by itself, even when it's the only one: it says no English source was found, and Choose source still lists the others. It also checks the audio once a file is open and moves on if every track is another language. The subtitle list only offers English. Settings can still switch it to Any.
  - Titles no longer count as languages, so The Chi, The Italian Job and Dan in Real Life keep their sources.
  - Nuvio Lite (2010-2014 Samsungs) hides foreign releases behind "Show N in other languages".
  - The recommended Nuvio Legacy settings now **Require** English instead of preferring it, with a better pattern that reads every line and the country flags. Official Nuvio gets the same tips.
- Fixed: stream addon links typed into the Nuvio Basic panel were lost if another option was changed before starting.

## 1.23.0

- **Samsung: pick the Nuvio Legacy version.** Under Nuvio Legacy, **Version** lists every release (newest first, test builds marked). If an update crashes, pick the one that worked. Picking an older one turns on a clean install, since an older version can't go on over a newer one.
- **Samsung: Clean up and speed up.**
  - **Clean install Nuvio**: removes it first, with its saved data, then installs fresh. This is the usual fix when an app crashes after an update. You sign in to Nuvio again afterwards.
  - **Remove apps** from the phone: lists the TV's apps (built-in parts of the TV aren't shown) and removes the ones you tick. Each removal is checked against the TV's app list. If the TV won't let one go, setup says so and shows where to delete it with the remote.
  - **Close apps running in the background**, so Nuvio has more memory on older TVs. Uses the TV's local API; TVs that don't answer get a tip to restart instead.
  - **Skip reinstalling Nuvio this time** for a quick clean-up or button change.
  - Tips: a full restart (hold Power until the logo shows), and Device Care on 2020+ TVs.

## 1.22.0

- **Samsung: Netflix and Prime Video buttons can open Nuvio.** In the Samsung plan, under **Remote buttons**, pick Nuvio Basic or Nuvio Classic for either button. Samsung has no setting for these buttons: each opens whatever app is installed under that service's ID. So TV Setup removes the real app and installs a tiny stand-in under the same ID that opens Nuvio (falling back to the other Nuvio if that one's missing). **Give it back** removes the stand-in, and pressing the button then offers to reinstall the real app from Samsung's store. If the TV won't let the app be removed, setup says how to delete it with the remote. If it came built into the TV, setup says the button can't be changed. **Only change the buttons this time** skips reinstalling Nuvio.
- Samsung tips: **Autorun Last App** stays on (it brings Nuvio back at power-on), and Nuvio Legacy's **Quality** setting at 1080p stops it picking 4K files.

## 1.21.0

- **Nuvio Basic 2.2: subtitles done the way Nuvio does them.** It installs itself on the TV within a few hours; no TV Setup run needed.
  - **Subtitles for the exact file.** Basic now asks OpenSubtitles using the file's name, size and hash, like Nuvio does, so subtitles made for that copy come first. Each source gets its own lookup, so switching to another source gets matching subtitles too.
  - **On time to within a tenth of a second.** Samsung only reports the play time every half second or so, and subtitles used to wait for that report, so they showed up late and uneven. They now run on their own smooth clock.
  - **AutoSync.** When the file has its own subtitle track in any language, Basic uses its timing to line up the downloaded English subtitles. It fixes a constant offset and the 25 vs 23.976 fps drift. If a downloaded file doesn't match at all, it tries the other candidates and switches to one that fits.
  - **Fix the timing yourself.** Press Down during playback, then Left or Right moves subtitles by a quarter second. The setting is kept for that episode. The phone remote has "Subs earlier", "Subs later" and CC buttons.
  - Built-in subtitles now clear on time on TVs that never sent the "clear".
  - Sources that come with their own English subtitles (streaming-service WEB-DLs, "ESub" releases) get a small boost, since those are always in sync.
- **Nuvio-style pause screen.** The picture dims from the left, with "You're watching", the title (its logo when there is one), episode, time left and description. It replaces the "II".
- **Type on your phone in Search.** Search shows a QR code. Scan it with the phone camera and what you type shows up on the TV.

## 1.20.0

- **Nuvio Basic 2.1 updates itself.** Every release now publishes the app as one file. Basic checks for it in the background (30 seconds after opening, then every 6 hours), downloads and checks it, and switches over the next time it opens or comes back to the front with nothing playing. No TV Setup run needed. If a downloaded version fails to start twice, it goes back to the one TV Setup installed, and Settings has a "go back" option too. This is the last update that needs TV Setup; addon or account changes still do.
- **Faster on older Samsungs.**
  - Lite mode (no animations) is now on by default for 2020 and older TVs. Before, only 2017 TVs got it, so 2018 to 2020 TVs were running every animation.
  - Smaller posters on those TVs (a quarter of the pixels to decode), and a medium-size backdrop everywhere.
  - Syncing Continue Watching no longer rebuilds every row on the home screen. Only the Continue Watching row changes, and it waits until you stop pressing buttons.
  - The backdrop, its shading and the top bar each get their own layer, so a new backdrop doesn't repaint the gradients.
  - Account sync starts a couple of seconds after the home rows load, not alongside them.

## 1.19.0

- **Nuvio Basic 2.0 for Samsung.**
  - **Shares Continue Watching with your Nuvio account.** Sign in on the TV with a QR code (Settings → Nuvio account), or here on the phone under Nuvio Basic. What you watch in Nuvio Classic shows up in Basic and the other way round, with a profile picker if the account has several.
  - **Always the next episode of the show you're watching.** Basic takes only the "where she is" from the account. The next episode always comes from that show's own episode list, so it can't jump to something else from Continue Watching. An episode finished on another device shows up as **Next: S1 E4**.
  - **Phone remote.** A page for her iPhone (save it to the Home Screen): play a show or a specific episode, **Continue where I left off**, pause, skip 30 seconds, next episode, stop, and her Continue Watching. The link is in TV Setup under Nuvio Basic, and as a QR code on the TV under Settings → Phone remote. Works while Nuvio Basic is open on the TV.
  - **Siri.** The same remote takes spoken requests ("continue", "pause", "The Office", "Severance season 2 episode 3") through a Shortcut. Setup steps are on the phone page.
  - **2017 Samsung TVs (Tizen 3) supported**, and older TVs get a lighter mode with no animations (Settings → Animations).
  - **Picks normal-size files.** Still a 1080p English source first, and now 25 GB+ files and remuxes go down the list, so it starts faster on Wi-Fi.
  - **Nuvio look:** the Nuvio logo and its blue-to-purple accent, and a softer fade between backdrops.
- The phone remote runs on a small Cloudflare Worker (`remote/` in the repo). Backups leave out the Nuvio session.

## 1.18.0

- **Horizon Home works with Nuvio ReSeq.** Horizon used to know only the official Nuvio. Now it uses the Nuvio you pick in setup: **Continue watching** comes from ReSeq and resumes in ReSeq, titles on the streaming pages open there, and it goes first among your apps. Switch any time on the TV: Horizon settings → **Nuvio app**.
- **Your IPTV in Horizon's TV guide.** Put your playlist link (M3U or Xtream) in **Settings → Horizon Home**, the same one you use in ReSeq, then run setup on the TV. The guide opens on **My IPTV** with your channels, groups, logos and listings. The kit's free channels are still there under the country menu.
- With two Nuvios on one TV, Continue watching no longer shows every title twice.
- Nuvio TV Launcher and Nuvio Legacy don't share their Continue watching with other apps, so pick ReSeq or official Nuvio for that row.

## 1.17.0

- **Nuvio with a Sports Hub.** Two more choices under **Nuvio** for Android TV, Google TV, Shield, onn and Fire TV:
  - **Nuvio TV Launcher** (Br0ck25): Sports Hub, Live TV guide, YouTube and Music.
  - **Nuvio ReSeq** (abbaskip): Sports Hub, Live TV guide, recording and multiview.
- Both install next to the official Nuvio, always from their latest stable release, in the 32-bit or 64-bit build the TV needs. Run setup again to update them.
- The one you pick goes first in the dock, and **Open Nuvio**, remote buttons and **Open Nuvio when the TV turns on** use it.
- Nuvio TV Launcher can also be a home screen. Installing it doesn't change yours: if Android drops your current Home, TV Setup puts it back.

## 1.16.0

- **The CleanYourTV home screen, the way CleanYourTV sets it up.** Android TV, Google TV, Shield and onn boxes now get CleanYourTV's own look by default: pitch black, the Apple TV-style dock, the focused app's name over a glow in its colour, the greeting and the clock. TV Setup used to dress it up with its Nuvio Cinema look instead.
- **Latest CleanYourTV launcher** (December 17 build, up from November 22), plus 50 more tested debloat lists (581 TVs).
- **Installed the same way as CleanYourTV's installer:** after installing, the old copy is stopped, the launcher gets location for the greeting's weather and is compiled ahead of time so Home opens fast.
- **Every CleanYourTV theme** is in the Look gallery now (33 looks, up from 12): Ambient Glass, Aurora, Blocky, Dock Glass, Glass Gallery, Minimal, PrismUI, Retro, Scenes, Six Columns, Storm, Twilight and more. Their pictures download from CleanYourTV the first time you pick one.
- Already set up? On the TV's page, **Look → CleanYourTV** switches it in about a minute. TVs that had **Plain** get it too.

## 1.15.0

Two lines of work came together. 1.12 to 1.14 had been released twice under the same numbers, once with Nuvio Basic and once with the LG, iPad and self-update work; 1.15 has all of it.

- **Everything in one app:** Nuvio Basic 1.2 for Samsung (best-source card, English audio and subtitles, next episode by itself), LG TV Home **only when you press Home**, the iPad/iPhone app, and self-update.
- **One updater.** The update banner downloads the new version inside TV Setup and opens Android's installer (no Chrome step). Saved TVs and the Samsung certificate stay. On iPad, AltStore/SideStore pick up new versions from TV Setup's source.
- From 1.15 on, every release goes up by one number from main, so the update check always sees it.

## 1.13.0 (LG, iPad, self-update)

- **TV Setup updates itself from GitHub.** When a new version is out, a banner on the home screen says so (checked when the app opens, at most every 6 hours). Tap it, then **Download and install**: the APK downloads with progress and Android's installer opens. The first time, Android asks you to allow TV Setup to install apps; allow it and tap **Install** again. Your saved TVs and settings stay. **Settings → Check for updates** checks right away.
- **iPad and iPhone:** sideloaded apps can't replace themselves, so the same banner offers **Add to AltStore** or **Add to SideStore**. Add TV Setup's source once and the store app shows each new version and keeps it signed. Source link: https://github.com/skaterdav21/NuvioTizenInstaller/releases/latest/download/altstore-source.json
- Updates need this version installed by hand once; after that they come through the app.

## 1.12.0 (LG, iPad, self-update)

- **LG TV Home: only when you press Home.** New switch, on by default: TV Home no longer opens about 20 seconds after power-on (which also covered whatever was on the HDMI input, like a streaming box), and it closes itself once an app or input takes over, so backing out of an app or turning the TV on never lands on it. It comes back only when you press Home (or open its app tile). The TV just stays on whatever was last on screen.
- Already set up? On the LG's page, **When TV Home opens → Only when I press Home** applies it in about 20 seconds without re-running setup. It removes the power-on script and leaves your Home button mapping alone. **Keep it in the background** brings back the old behaviour.
- Works on rooted LG TVs and on Developer Mode LG TVs.
- **TV Setup for iPad and iPhone.** Each release now also has **TVSetup.ipa**: the same app (same engine, same screens) for iPadOS/iOS 14 and newer, to sideload with Sideloadly, AltStore or SideStore. Allow Local Network on first launch so it can find your TVs. Samsung sign-in opens in an in-app Safari view; backups save to Files → On My iPad → TV Setup. Keep the app on screen while a setup runs, since iOS pauses apps in the background.

## 1.14.0 (Nuvio Basic)

- **TV Setup checks for its own updates.** When a newer version is out, a card at the top of the home screen says what's new with a **Download update** button. Chrome downloads it; tap **Open**, then **Update**. Saved TVs and the Samsung certificate stay. You can also check any time under Settings, **Updates**.
- **Nuvio Basic 1.2:**
  - **"Best source picked" card** when playback starts: quality, file size, English audio and subtitles, the scraper, and how many sources it chose from. If the first source fails it says it switched to the next best one, and if you chose one yourself it says so.
  - **English subtitles on by default.** It uses the file's own English subtitles, or finds English ones online when the file has none. **Green** on the remote switches them off and on, and the choice is remembered. There's a toggle for this in Samsung setup and in the TV's Settings.
  - **English audio by default**, as before: multi-language files switch to the English track.
  - **Update notice on the TV.** Nuvio Basic checks for a newer version and tells you once, with a line in its Settings on how to install it from the phone.
  - Subtitles move up when the player controls are showing, so they're never hidden.

## 1.13.0 (Nuvio Basic)

Nuvio Basic 1.1, from Maggie's first week with it:

- **Next episode plays by itself.** A countdown card shows for the last 20 seconds, then the next episode starts. It also works when the TV never reports that the file ended (common on Samsung), and if the best source for the next episode can't be picked, it plays the next one with a link instead of giving up.
- **Simpler source picking.** It just takes a 1080p English source that's ready to play. Files that might be another episode, multi-season packs and other edge cases now only move down the list instead of being thrown out. 4K is a setting if you want it.
- **File sizes everywhere:** in the source list, while starting, and on the player.
- **More scrapers.** TorrentsDB and Comet are added automatically from the debrid key in your Torrentio link (toggles under Nuvio Basic in Samsung setup).
- **No waiting on a slow scraper.** Once one scraper answers, the others get 5 more seconds, then playback starts with what's there.
- Fixed "Buffering…" staying on screen after buffering finished.

## 1.12.0 (Nuvio Basic)

- **Nuvio Basic for Samsung TVs (2018 and newer).** A second, simpler Nuvio you can install instead of Nuvio Legacy, or next to it. On the Samsung setup screen, **Which Nuvio** offers Nuvio Legacy, Nuvio Basic or Both. Nuvio Basic is built for "it just plays the right thing":
  - **Always the episode you picked.** Every lookup uses the exact episode, and any source whose file names a different episode is thrown out, so autoplay can't jump to the wrong show or episode.
  - **English first.** Foreign-only releases (by tag or flag) go to the bottom, and multi-language files switch to the English audio track by themselves.
  - **Skips files Samsung TVs can't play right:** Dolby Vision-only (purple/green picture), DTS and TrueHD audio (no sound), AV1, cams, and debrid files that aren't downloaded yet.
  - **Moves on by itself.** If a source fails or won't start within 35 seconds, the next good one plays. If one drops mid-episode, another picks up at the same spot.
  - **Next episode from the same release** (same quality and group as the one you were watching), with a 10 second countdown at the end, or **OK** on the card during the credits.
  - Netflix-style home rows with Continue Watching, seasons and episodes with watched progress, search with an on-screen keyboard, a source list with the reason for each pick, and Settings for 4K/1080p, language and autoplay. Remote: arrows skip (presses add up into one seek), **Yellow** audio, **Green** subtitles, **Blue** another source, **Red** next episode.
  - No Nuvio account: it uses your addon links (filled in from the Older Samsung list if you set one there) and keeps Continue Watching on the TV. Nuvio Legacy is still the one to pick for account sync.
- Samsung's "one press away" guide now names the app you chose.

## 1.11.0

- **Rename a TV (Android TV, Google TV, Shield, onn, Fire TV).** On a saved TV's page, **Rename** sets the name that Cast, Google Home, Bluetooth and your router show. Type a name or tap a room to fill in something like "Bedroom onn". By default TV Setup restarts the TV afterward so Cast and Bluetooth switch to the new name right away (about a minute). Turn that off and they switch at the next restart.
- **Swap names.** Moved two boxes between rooms? On either one's Rename page, **Swap names with…** renames both in one go. Both get renamed before either restarts.
- Saved TVs now show their own name (like "Bedroom Shield") first, with the model underneath.

## 1.10.0

- **Rooted LG TVs: full Home takeover.** New **LG TV (rooted)** option for TVs with Homebrew Channel (root status ok, SSH on). TV Setup signs in as root (Homebrew Channel's default password once, then a key it leaves on the TV), installs TV Home, Nuvio Legacy and LG Input Hook, makes the **Home button open TV Home** instead of LG's home bar, opens TV Home at power-on, and can point the Netflix, Prime Video and Disney+ buttons at Nuvio. On the TV's page: **Learn a button** for other remotes, and **Give Home back to LG** to undo. Your own Input Hook bindings are left alone.
- **LG root check.** Setting up an LG through Developer Mode now reads its webOS and firmware version and says whether it's likely rootable (DejaVuln, faultmanager, the 2026 webOS 10 kernel exploit), with a reminder to hold off LG updates. TV Setup doesn't root TVs itself.
- Backups no longer include LG Developer Mode keys or passphrases.

## 1.9.0

- **Good-looking home screens (Android TV, Google TV, Fire TV).** The clean home screen now comes with a look. Pick one from a gallery with previews while setting up, or change it later from the TV's page: **Nuvio Cinema** (new, made for OLED: true black, the focused app's artwork across the top, a glass dock, Earth-from-orbit photos), Aerial, Cinematic, Midnight Glass, Orba, Ridgelines, Christmas, Nature Calm, Glass, Red Rain, Onyx or Plain. Wallpapers, effects and the dock style go to the TV in about a minute; low-memory boxes get a lighter version automatically.
- **Remote buttons.** On the TV's page, **Remote buttons → Add a button**, then press any spare button on the remote (YouTube, Netflix, the mic, a colour key). Choose what a press or a hold does: open Nuvio or any app, the Inputs menu, mute, standby and more. Arrows, OK, Back, Home, power and volume can't be changed.
- **Open Nuvio when the TV turns on.** A switch in setup, and a **When the TV turns on** page to pick any app (it waits for the internet first; optionally also when the screen wakes).
- **Samsung:** a "Make Nuvio one press away" guide (Autorun Last App, first in the app bar). **Samsung, LG and Nuvio Legacy on Android:** a recommended-settings card that fixes the wrong-episode autoplay and foreign-language picks, with a Copy button for the English-first filter.
- **Settings:** pure-black (OLED) look for this app, and a backup of your saved TVs and settings to restore on a new phone.
- Built-in launcher patch: a theme can name the power-on app, so TV Setup can set it from the phone.

## 1.8.2

- **Nuvio Lite: shows why there are no streams.** Instead of a bare "No playable streams found", the TV now lists what each addon answered (an HTTP error, results without debrid links, or an empty list) and whether it went through the phone or Cloudflare. The Older Samsung screen shows the last stream lookup (addon, HTTP status, playable count).
- When an addon refuses the phone's request (403, 429 or 503), the phone retries once as a plain app client, which gets past bot rules that block fake browsers.
- Stream lists are never cached, so a bad answer doesn't stick for 15 minutes.
- Nuvio Lite 1.0.2: run **Start sync** and the TV's User App Sync once.

## 1.8.1

- **Nuvio Lite: streams with the Cloudflare relay.** Torrentio (and most public scrapers) refuse requests from Cloudflare, so with the Orsay Relay every title showed "No playable streams found". Nuvio Lite now looks up streams and resolves the chosen link through this phone first (your home internet), and uses the Worker for everything else. Menus and posters work with the phone away; to find streams, have TV Setup open on the Older Samsung screen with the sync running. If the phone can't be reached, Nuvio Lite says so instead of showing an empty list. Run **Start sync** once so the TV gets the new Nuvio Lite (1.0.1).
- Orsay Relay Worker refuses requests until its key is set, and logs only the upstream host and status (never addon paths, which can carry a debrid key).

## 1.8.0

- **2011 to 2014 Samsung (Orsay): apps on the TV itself.** The Older Samsung screen now has "Nuvio Lite + Plex" for these sets. **Start sync** builds **Nuvio Lite**, a light Nuvio-style app made for Orsay (Netflix-style rows from Cinemeta, seasons and episodes, search with an on-screen keyboard, streams from your debrid addons, played by the TV's own player with 1080p x264 sources sorted first), adds the community **Plex for Samsung** widget if you give it the zip, and serves both to the TV's User App Sync. Progress shows as the TV connects and installs each app, and the TV steps fill in the phone's IP.
- The TV only syncs from port 80. The phone listens there when Android allows it (Android 13 and newer after Google's 2026 Play System Update) and says so if not; **Orsay Bridge** (`orsay/orsay_bridge.py`, Windows GUI) does the one-time sync from a PC instead.
- **TV relay.** 2014 TVs can't open modern HTTPS, so Nuvio Lite's addon, poster and video requests go through a relay: this phone (keep the screen open; it stays on), or **Orsay Relay**, a Cloudflare Worker (`orsay/relay-worker.js`) that keeps working with the phone away. Video can go through the relay, or straight to debrid with the relay only resolving the link. Relay requests need a per-phone key.
- New test: widget build, sync list, Plex zip check, relay key, proxy, ranged video through redirects, and link resolving.

## 1.7.0

- **Fire TV: full setup.** Fire TV Sticks, Cubes and Fire TV sets (Fire OS 7 and 8) now get the clean home screen too: Fire OS won't hand Home to another app, so the clean screen answers the Home button and covers Amazon's home whenever it shows (Amazon's stays installed underneath; it can flash for a moment). Nuvio Legacy (lite) is picked for 2 GB sticks, in the 32-bit build Fire OS uses. The debloat uses CleanYourTV's tested Fire TV lists and never touches Amazon's home, Alexa's voice UI, remote pairing, the keyboard or Settings. Undo removes it all. Fire OS 6 gets Nuvio and the clean-up but not the home screen.
- **Older Samsung (2011 to 2017).** New "Older Samsung" choice, and the Wi-Fi scan now spots these sets. Enter the model number (or pick the year) and the app tells you what the TV is (Orsay, or Tizen 2.3 to 3.0) and why Nuvio can't run on it, then walks you through the fix: a streaming stick on its HDMI port, which picks to buy and which to avoid (Vega OS sticks), and the Samsung settings that make its remote drive the stick. Developer access for those TVs (the "develop" login and User App Sync on 2011 to 2014 sets) is included for other apps.
- **Developer mode guide.** "How to turn on developer mode" (on the Set up screen and in Settings) covers every TV and box with step-by-step menus, other models' paths, and fixes for when it won't turn on. The connect screen shows the same help for the TV you picked, plus where to find its IP.
- Samsung model years are now read for every year from 2010 (43 model formats tested).

## 1.6.1

- Fixed: Samsung upload stalling with "TV stopped acknowledging the upload (no reply in 30s)" and then "TV did not open the upload channel". The app now sends the package in 4 KB packets, one record each, which is the size it tells the TV to expect (1.6.0 sent up to 256 KB at a time and older Tizen builds lock up on that).
- Uploads keep a few packets in flight and carry on if a TV doesn't confirm each one, then check the file size on the TV before installing.
- If an upload attempt does fail, the app opens a fresh connection to the TV before retrying, since a stalled connection stays stuck.
- New test with three simulated Samsung TVs (strict 4 KB, no confirmations, normal) runs on every build.

## 1.6.0

- **Horizon Home** (from [Horizon Home Kit](https://github.com/jyotiprakash101/horizon-home-kit), MIT) is now a home screen choice for Android TV and Google TV, next to the minimal CleanYourTV one. Artwork backdrop, Nuvio's Continue Watching row, streaming-service pages powered by Nuvio, a Live TV guide, and memory/weather in the top bar. Recommended on boxes with enough memory.
  - Installed with its permissions (TV guide, memory panel), Home set to Horizon, and its Home-button service turned on. On Android TV the stock home can be turned off; on Google TV it stays so casting keeps working.
  - Your greeting name, TMDB key, Live TV link and NextDNS profile (Settings > Horizon Home) are handed to Horizon during setup.
- **Network-wide ad blocking via NextDNS** (Horizon Kit's ad-block script, ported): sets the TV's private DNS to your NextDNS profile. Undo restores the previous DNS.
- Undo also removes Horizon and its Home-button service.

## 1.5.1

- Fixed: LG "Set up the clean home screen" failed with `EACCES ... /tmp/tvhome-*.ipk`. Android apps can't write to /tmp; TV Home is now built in the app's own temp folder.

## 1.5.0

- **LG: clean home screen.** Setup now installs **TV Home**, a home screen built on the phone from the apps actually installed on that LG TV: Nuvio as the big first tile, then your streaming apps, then Live TV, HDMI inputs and Settings. Remote D-pad and Magic Remote pointer both work. It opens at the end of setup.
- On a rooted LG (Homebrew Channel), TV Home can open by itself when the TV turns on. Without root, LG keeps the Home button for its own screen, so the plan screen shows how to put TV Home first in the app list and on a Quick Access number key.
- LG setup detects root and an existing TV Home install.

## 1.4.0: TV Setup

The app is now **TV Setup**: one phone app to set up Samsung, LG, NVIDIA Shield, onn, Sony, other Android/Google TV and Fire TV.

- **New interface.** Your TVs, Wi-Fi scan that finds TVs and says whether developer mode is on, per-device enable steps with a live "ready" check, a plan screen, and a step-by-step progress screen.
- **Android TV, Google TV, Fire TV** (new ADB engine with RSA auth and flow control):
  - Nuvio: official app or Nuvio Legacy lite (recommended on low-RAM boxes), or your own APK. 32/64-bit picked automatically.
  - Clean home screen (CleanYourTV launcher) with Nuvio first in the dock. Full replacement on Android TV; Home-button redirect on Google TV so casting keeps working.
  - Ads, tracking and bloat removal from CleanYourTV's 531 tested device lists, matched to your exact model, reviewable, with safety guards (home screen, HDMI/tuner inputs, Settings, Wi-Fi owner). Turned off, never uninstalled.
  - Speed tweaks: faster animations, apps pre-compiled.
  - Optional SmartTube.
  - Undo restores everything.
- **LG webOS** (new): Nuvio Legacy IPK straight from the phone via Developer Mode (key server + SSH), and the Developer Mode session is extended every time the app opens.
- **Samsung**: same proven installer, now in the step UI with model-based Tizen version detection.
- Prepare ahead covers every saved TV; optional "keep every build" for setting up TVs with no internet.

Signed with the same key as 1.3.x and the same package id, so it installs over 1.3.3 and keeps the Samsung certificate.

## 1.3.3

- Fixed: large uploads to the TV (the 35 MB Nuvio Legacy TPK) were sent without ADB flow control, so the TV could end up with a partial file and `vd_appinstall` hung. Uploads now send one packet at a time, wait for the TV's acknowledgement, and wait for the TV to confirm the file was written.
- Upload progress every 10% with speed, and up to 3 attempts if the TV drops the upload.
- The uploaded file size is now checked on the TV (sync STAT) before installing, instead of `ls`, which never answered on the direct connection.
- TPK installs get 7 minutes instead of 3.

## 1.3.2

- Samsung sign-in now opens in Chrome by default ("Sign in with Chrome"). The in-app WebView sign-in failed with ERR_CONNECTION_CLOSED on account.samsung.com. Chrome returns the login to the app through the same localhost:4794 callback. In-app sign-in and Copy link stay as fallbacks.

## 1.3.1

- New: **Prepare ahead** card. Downloads the selected builds and pre-signs them with every saved TV certificate, so Install at the TV only connects, uploads and installs. Runs automatically when the app opens (toggle in the card).
- Signed packages are cached by package content and certificate; repeat installs skip signing.
- Nuvio Legacy remembers the build detected for each TV IP, skipping the slow version check next time.
- If GitHub is unreachable, Install uses the newest downloaded Nuvio Legacy build.
- Downloads show progress every 10% and are written to a temp file first, so a cut-off download is never used.

## 1.3.0

- New: **Nuvio Legacy (native, fast)** install option. Pulls the latest release from iqui27/nuvio-native-legacy, picks the TPK for the TV's Tizen version (auto-detect or pick the TV year), signs it with the TV's saved Samsung certificate, and installs it next to the web Nuvio.
- New: Launch Legacy button.
- Nuvio (web) and Plex are now unchecked by default.
- TPK installs fall back to `pkgcmd` if `vd_appinstall` refuses the package.
- Local package picker accepts `.tpk` files.

Signed with a new key: uninstall 1.2.3 before installing this one. Back up the Samsung certificate first if you want to keep it.
