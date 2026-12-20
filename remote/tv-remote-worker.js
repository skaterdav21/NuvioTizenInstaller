// Nuvio Basic phone remote: a Cloudflare Worker with one Durable Object per TV.
//
//   GET  /?tv=<room>                 the phone page (save it to the iPhone home screen)
//   GET  /say?tv=<room>&q=<words>    for Siri Shortcuts: "continue", "pause", "the office", "severance season 2 episode 3"
//   POST /api/send?tv=<room>         {cmd} from the phone page
//   GET  /api/wait?tv=<room>&after=n the TV's long poll (answers when a newer command arrives, or after 20 s)
//   POST /api/state?tv=<room>        the TV's now playing + Continue Watching, for the phone page
//   GET  /api/state?tv=<room>        what the phone page reads
//
// The room is a random 12-character code TV Setup (or the TV itself) makes; knowing it is what lets a phone
// control that TV, nothing else. No accounts, no debrid keys or links pass through here.
// Deploy: wrangler deploy (see wrangler.toml next to this file). Free plan is plenty.

const ROOM = /^[a-z0-9]{8,40}$/;
const CINEMETA = "https://v3-cinemeta.strem.io";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS } });
}

// Same rules as Core.sayCommand in the TV app (kept in step by tests/test-nuvio-basic.js).
function sayCommand(q) {
  let s = String(q || "").toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/^(please|hey|ok|okay) /, "").replace(/ (on|to) (the )?tv$/, "").replace(/ please$/, "");
  if (/^(play|unpause|resume playback|keep going)$/.test(s)) return { t: "resume" };
  s = s.replace(/^(play|watch|put on|start|turn on) /, "play ");
  if (/^(play )?(continue|resume|keep watching|my show|continue watching|where i left off|what i was watching)$/.test(s)) return { t: "continue" };
  if (/^(pause|hold on|wait)( it)?$/.test(s)) return { t: "pause" };
  if (/^(stop|quit|close|exit)( it| watching| the tv)?$/.test(s)) return { t: "stop" };
  if (/^(next|next episode|skip episode|play the next episode|play next episode)$/.test(s)) return { t: "next" };
  const m = /^(?:skip |go )?(back|rewind|forward|ahead|skip ahead|fast forward)(?: by)? ?(\d+)? ?(seconds?|secs?|minutes?|mins?)?$/.exec(s);
  if (m) { let n = +(m[2] || (/min/.test(m[3] || "") ? 1 : 30)); if (/min/.test(m[3] || "")) n *= 60; return { t: "seek", by: (/back|rewind/.test(m[1]) ? -1 : 1) * n * 1000 }; }
  const title = s.replace(/^play /, "");
  const se = /^(.*?) s(\d{1,2}) ?e(\d{1,3})$/.exec(title);
  if (se) return { t: "search", q: se[1], season: +se[2], episode: +se[3] };
  const ep = /^(.*?)(?: season (\d+))?(?: episode (\d+))?$/.exec(title);
  if (ep && ep[3]) return { t: "search", q: ep[1], season: ep[2] ? +ep[2] : 1, episode: +ep[3] };
  if (!title) return { t: "continue" };
  return { t: "search", q: title.replace(/ (the )?(show|series|movie|film)$/, "") };
}

function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }

function bestMatch(results, q, inProgress) {
  const want = norm(q);
  let best = null, bs = -1e9;
  results.forEach((r, i) => {
    const name = norm(r.name);
    let sc = 0;
    if (name === want) sc += 100; else if (name.replace(/^the /, "") === want.replace(/^the /, "")) sc += 90;
    else if (name.startsWith(want)) sc += 50; else if (name.includes(want)) sc += 25;
    if (inProgress && inProgress[r.id]) sc += 60;
    sc -= i * 3;
    if (sc > bs) { bs = sc; best = r; }
  });
  return best;
}

async function search(q) {
  const get = async (type) => {
    try {
      const r = await fetch(`${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(q)}.json`, { cf: { cacheTtl: 3600 } });
      const j = await r.json();
      return (j.metas || []).slice(0, 8).map((m) => ({ id: m.id, type, name: m.name, poster: m.poster, year: m.releaseInfo || "" }));
    } catch { return []; }
  };
  const [series, movies] = await Promise.all([get("series"), get("movie")]);
  // Interleave so the best of each comes first; bestMatch decides.
  const out = [];
  for (let i = 0; i < 8; i++) { if (series[i]) out.push(series[i]); if (movies[i]) out.push(movies[i]); }
  return out;
}

// Turns spoken words into a command for the TV. Titles in her Continue Watching win close calls.
async function resolveSay(q, state) {
  const c = sayCommand(q);
  if (c.t !== "search") return { cmd: c, text: { continue: "Continuing on the TV", pause: "Paused", resume: "Playing", stop: "Stopped", next: "Next episode", seek: c.by < 0 ? "Going back" : "Skipping ahead" }[c.t] };
  const inProgress = {};
  for (const e of (state && state.cw) || []) inProgress[e.id] = e;
  // Exact-ish match in Continue Watching first: no search needed.
  for (const e of (state && state.cw) || []) {
    const n = norm(e.name), w = norm(c.q);
    if (n === w || n.replace(/^the /, "") === w.replace(/^the /, "")) {
      return { cmd: { t: "play", id: e.id, type: e.type, name: e.name, season: c.season, episode: c.episode }, text: `Playing ${e.name} on the TV` };
    }
  }
  const pick = bestMatch(await search(c.q), c.q, inProgress);
  if (!pick) return { cmd: null, text: `Couldn't find "${c.q}"` };
  return { cmd: { t: "play", id: pick.id, type: pick.type, name: pick.name, season: c.season, episode: c.episode }, text: `Playing ${pick.name}${c.episode ? ` season ${c.season} episode ${c.episode}` : ""} on the TV` };
}

export class TvRoom {
  constructor(state) {
    this.state = state;
    this.waiters = [];
    this.cmd = null;
    this.tv = null;
    this.seen = 0;
    this.ready = state.blockConcurrencyWhile(async () => {
      this.cmd = (await state.storage.get("cmd")) || { n: 0 };
      this.tv = (await state.storage.get("tv")) || null;
    });
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/wait") {
      this.seen = Date.now();
      const after = +url.searchParams.get("after") || 0;
      if (this.cmd.n > after) return json(this.reply());
      const answer = await new Promise((resolve) => {
        const w = { resolve };
        this.waiters.push(w);
        w.timer = setTimeout(() => { this.waiters = this.waiters.filter((x) => x !== w); resolve({ n: this.cmd.n }); }, 20000);
      });
      return json(answer);
    }

    if (path === "/api/send" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      if (body.say) {
        const r = await resolveSay(body.say, this.tv);
        if (r.cmd) await this.send(r.cmd);
        return json({ ok: !!r.cmd, text: r.text, online: this.online() });
      }
      if (!body.cmd || typeof body.cmd.t !== "string") return json({ error: "no command" }, 400);
      await this.send(body.cmd);
      return json({ ok: true, n: this.cmd.n, online: this.online() });
    }

    if (path === "/api/state") {
      if (request.method === "POST") {
        const body = await request.json().catch(() => null);
        if (body) { this.tv = { ...body, at: Date.now() }; await this.state.storage.put("tv", this.tv); }
        return json({ ok: true });
      }
      return json({ tv: this.tv, online: this.online() });
    }

    if (path === "/say") {
      const q = url.searchParams.get("q") || "continue";
      const r = await resolveSay(q, this.tv);
      if (r.cmd) await this.send(r.cmd);
      const text = r.cmd && !this.online() ? `${r.text}. The TV doesn't seem to have Nuvio Basic open, so open it and it'll start.` : r.text;
      return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8", ...CORS } });
    }
    return json({ error: "not found" }, 404);
  }

  online() { return Date.now() - this.seen < 45000; }

  reply() { return { n: this.cmd.n, cmd: this.cmd.cmd, age: Date.now() - (this.cmd.at || 0) }; }

  async send(cmd) {
    this.cmd = { n: this.cmd.n + 1, cmd, at: Date.now() };
    await this.state.storage.put("cmd", this.cmd);
    const list = this.waiters; this.waiters = [];
    for (const w of list) { clearTimeout(w.timer); w.resolve(this.reply()); }
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    const room = (url.searchParams.get("tv") || "").toLowerCase();
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
    }
    if (url.pathname === "/manifest.json") {
      return json({ name: "Nuvio Remote", short_name: "Nuvio", start_url: `/?tv=${ROOM.test(room) ? room : ""}`, display: "standalone", background_color: "#0b0b10", theme_color: "#0b0b10",
        icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }] });
    }
    if (url.pathname === "/icon.svg" || url.pathname === "/apple-touch-icon.png") {
      return new Response(ICON, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" } });
    }
    if (url.pathname === "/status") return json({ app: "Nuvio Basic remote", ok: true });
    if (!["/api/wait", "/api/send", "/api/state", "/say"].includes(url.pathname)) return json({ error: "not found" }, 404);
    if (!ROOM.test(room)) return json({ error: "missing or bad tv code" }, 400);
    const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
    return stub.fetch(request);
  }
};

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22d3ee"/><stop offset=".5" stop-color="#3b82f6"/><stop offset="1" stop-color="#a855f7"/></linearGradient></defs><rect width="180" height="180" rx="40" fill="#0b0b10"/><path d="M58 40c0-8 9-13 16-9l66 50c6 4 6 14 0 18l-66 50c-7 4-16-1-16-9z" fill="url(#g)"/><path d="M78 72v36l26-18z" fill="#fff"/></svg>`;

const PAGE = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Nuvio">
<meta name="theme-color" content="#0b0b10">
<link rel="apple-touch-icon" href="/icon.svg">
<title>Nuvio Remote</title>
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:#0b0b10;color:#fff;font:16px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text",Roboto,sans-serif;padding:env(safe-area-inset-top) 16px calc(24px + env(safe-area-inset-bottom))}
header{display:flex;align-items:center;gap:10px;padding:14px 0 6px}
header b{font-size:22px;background:linear-gradient(90deg,#22d3ee,#3b82f6,#a855f7);-webkit-background-clip:text;color:transparent}
#dot{width:10px;height:10px;border-radius:50%;background:#555;margin-left:auto}#dot.on{background:#34d399}
#st{font-size:13px;color:#999}
.card{background:#16161f;border-radius:18px;padding:16px;margin-top:14px}
.np b{display:block;font-size:19px}.np span{color:#aaa;font-size:14px}
.bar{height:4px;background:#2a2a36;border-radius:2px;margin:12px 0 4px;overflow:hidden}.bar i{display:block;height:100%;background:linear-gradient(90deg,#3b82f6,#a855f7)}
.ctl{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-top:12px}.ctl3{grid-template-columns:1fr 70px 1fr}.ctl3 button{font-size:14px}
#typing{border:2px solid #7c3aed}#typing b{display:block;margin-bottom:8px}
button{appearance:none;border:0;border-radius:14px;background:#23232f;color:#fff;font:600 15px -apple-system,sans-serif;padding:14px 6px}
button:active{transform:scale(.96);background:#30303f}
.big{width:100%;margin-top:14px;padding:18px;font-size:18px;background:linear-gradient(90deg,#2563eb,#9333ea)}
input{width:100%;border:0;border-radius:14px;background:#23232f;color:#fff;font-size:17px;padding:14px 16px;outline:none}
h3{font-size:15px;color:#aaa;margin:20px 0 4px;font-weight:600}
.row{display:flex;gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid #222}
.row:last-child{border-bottom:0}
.row img{width:52px;height:78px;object-fit:cover;border-radius:8px;background:#222;flex:none}
.row div{flex:1;min-width:0}.row b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.row span{font-size:13px;color:#aaa}
.row button{padding:10px 14px;flex:none}
.eps{display:flex;gap:6px;overflow-x:auto;padding:8px 0}.eps button{flex:none;padding:8px 12px;font-size:13px}
.ep{display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid #222}.ep span{color:#aaa;font-size:13px;margin-right:8px}
#toast{position:fixed;left:50%;bottom:calc(30px + env(safe-area-inset-bottom));transform:translateX(-50%);background:#2a2a38;padding:12px 18px;border-radius:12px;opacity:0;transition:opacity .2s;pointer-events:none;max-width:90%;text-align:center}
#toast.on{opacity:1}
.muted{color:#888;font-size:13px}
code{background:#23232f;border-radius:6px;padding:2px 6px;font-size:12px;word-break:break-all}
details summary{cursor:pointer;color:#aaa;font-weight:600}
</style></head><body>
<header><b>Nuvio</b><span id="st">connecting…</span><i id="dot"></i></header>
<div id="nocode" class="card" hidden>This page needs the TV's code. Open the link from Nuvio Basic (Settings → Phone remote) or from TV Setup.</div>
<div id="app" hidden>
  <div class="card np" id="np"><b id="npT">Nothing playing</b><span id="npS">Pick something below</span><div class="bar"><i id="npB" style="width:0"></i></div>
    <div class="ctl"><button data-c="back">−30s</button><button data-c="toggle">⏯</button><button data-c="fwd">+30s</button><button data-c="next">Next ⏭</button><button data-c="stop">Stop</button></div>
    <div class="ctl ctl3"><button data-c="subE">Subs earlier</button><button data-c="subs">CC</button><button data-c="subL">Subs later</button></div>
    <button class="big" data-c="continue">Continue where I left off</button>
  </div>
  <div class="card" id="typing" hidden><b>Typing on the TV</b><span class="muted">What you type here shows up in Search on the TV. Pick a result there with the remote, or tap ▶ below.</span></div>
  <h3>Find something</h3>
  <input id="q" type="search" placeholder="Show or movie" autocomplete="off" enterkeyhint="search">
  <div id="results"></div>
  <div id="show"></div>
  <h3>Continue Watching</h3>
  <div class="card" id="cw"><span class="muted">Shows up once the TV has Nuvio Basic open.</span></div>
  <div class="card">
    <details><summary>Use it with Siri</summary>
    <p class="muted">In the Shortcuts app: <b>+</b> → add <b>Dictate Text</b> → add <b>Get Contents of URL</b> and set the URL to the link below with <b>Dictated Text</b> at the end → add <b>Speak Text</b>. Name it something like "TV". Then: "Hey Siri, TV", and say "continue", "pause", or a show like "The Office".</p>
    <p><code id="siri"></code></p>
    <p class="muted">Tip: a second Shortcut with just <b>Get Contents of URL</b> and <code>…&amp;q=continue</code> at the end makes "Hey Siri, keep watching" a single step.</p>
    </details>
  </div>
  <p class="muted" style="text-align:center;margin-top:18px">Nuvio Basic needs to be open on the TV. Add this page to your Home Screen: Share → Add to Home Screen.</p>
</div>
<div id="toast"></div>
<script>
var tv = (new URLSearchParams(location.search).get('tv') || localStorage.getItem('tv') || '').toLowerCase();
var $ = function (id) { return document.getElementById(id); };
var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
function toast(t) { var e = $('toast'); e.textContent = t; e.className = 'on'; clearTimeout(e._t); e._t = setTimeout(function () { e.className = ''; }, 2600); }
function fmt(ms) { var s = Math.floor((ms || 0) / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' + (m < 10 ? '0' : '') + m : m) + ':' + (s % 60 < 10 ? '0' : '') + s % 60; }
async function send(cmd, label) {
  try {
    var r = await fetch('/api/send?tv=' + tv, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd: cmd }) });
    var j = await r.json();
    toast(j.online === false ? 'Sent. Open Nuvio Basic on the TV and it will start.' : (label || 'Sent to the TV'));
    setTimeout(state, 2500);
  } catch (e) { toast('Couldn\\'t reach the remote server'); }
}
var CMDS = { subE: { t: 'subdelay', by: -250 }, subL: { t: 'subdelay', by: 250 }, subs: { t: 'subs' }, back: { t: 'seek', by: -30000 }, fwd: { t: 'seek', by: 30000 }, toggle: { t: 'toggle' }, next: { t: 'next' }, stop: { t: 'stop' }, 'continue': { t: 'continue' } };
document.addEventListener('click', function (ev) {
  var b = ev.target.closest('button'); if (!b) return;
  if (b.dataset.c) send(CMDS[b.dataset.c], b.dataset.c === 'continue' ? 'Continuing on the TV' : /^sub/.test(b.dataset.c) ? 'Subtitle timing changed' : null);
  if (b.dataset.play) { var d = JSON.parse(b.dataset.play); send({ t: 'play', id: d.id, type: d.type, name: d.name, season: d.season, episode: d.episode }, 'Playing ' + d.name + (d.season != null ? ' S' + d.season + ' E' + d.episode : '')); }
  if (b.dataset.cont) send({ t: 'continue', id: b.dataset.cont }, 'Continuing on the TV');
  if (b.dataset.open) openShow(JSON.parse(b.dataset.open));
  if (b.dataset.season) paintSeason(+b.dataset.season);
});
async function state() {
  try {
    var j = await (await fetch('/api/state?tv=' + tv)).json(), s = j.tv || {};
    $('dot').className = j.online ? 'on' : ''; $('st').textContent = j.online ? 'TV is ready' : 'TV not connected (open Nuvio Basic)';
    var p = s.playing && j.online ? s.playing : null;
    $('npT').textContent = p ? p.name : 'Nothing playing';
    $('npS').textContent = p ? (p.ep ? p.ep + '  ·  ' : '') + (p.paused ? 'Paused at ' : '') + fmt(p.pos) + ' / ' + fmt(p.dur) : 'Pick something below';
    $('npB').style.width = p && p.dur ? Math.min(100, p.pos / p.dur * 100) + '%' : '0';
    var cw = s.cw || [];
    $('cw').innerHTML = cw.length ? cw.map(function (e) {
      return '<div class="row"><img src="' + esc(e.poster) + '" loading="lazy"><div><b>' + esc(e.name) + '</b><span>' + esc(e.label || '') + (e.pct ? ' · ' + e.pct + '%' : '') + '</span></div><button data-cont="' + esc(e.id) + '">▶</button></div>';
    }).join('') : '<span class="muted">Shows up once the TV has Nuvio Basic open.</span>';
  } catch (e) { $('st').textContent = 'offline'; }
}
var qt;
var typeMode = new URLSearchParams(location.search).get('type') === '1', tt;
$('q').addEventListener('input', function () {
  clearTimeout(qt); qt = setTimeout(find, 400);
  /* Opened from the TV's Search QR code: mirror the text onto the TV as it's typed. */
  if (typeMode) { clearTimeout(tt); var v = this.value; tt = setTimeout(function () { fetch('/api/send?tv=' + tv, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd: { t: 'type', q: v } }) }).catch(function () {}); }, 250); }
});
$('q').addEventListener('keydown', function (e) { if (e.key === 'Enter') { clearTimeout(qt); find(); this.blur(); } });
async function find() {
  var q = $('q').value.trim(); $('show').innerHTML = '';
  if (q.length < 2) { $('results').innerHTML = ''; return; }
  var get = function (type) { return fetch('${CINEMETA}/catalog/' + type + '/top/search=' + encodeURIComponent(q) + '.json').then(function (r) { return r.json(); }).then(function (j) { return (j.metas || []).slice(0, 6).map(function (m) { m.type = type; return m; }); }).catch(function () { return []; }); };
  var all = await Promise.all([get('series'), get('movie')]), list = [];
  for (var i = 0; i < 6; i++) { if (all[0][i]) list.push(all[0][i]); if (all[1][i]) list.push(all[1][i]); }
  $('results').innerHTML = '<div class="card">' + (list.map(function (m) {
    var d = esc(JSON.stringify({ id: m.id, type: m.type, name: m.name }));
    return '<div class="row"><img src="' + esc(m.poster) + '" loading="lazy"><div><b>' + esc(m.name) + '</b><span>' + (m.type === 'series' ? 'Series' : 'Movie') + (m.releaseInfo ? ' · ' + esc(m.releaseInfo) : '') + '</span></div>' +
      (m.type === 'series' ? '<button data-open="' + d + '">Episodes</button>' : '') + '<button data-play="' + d + '">▶</button></div>';
  }).join('') || '<span class="muted">Nothing found</span>') + '</div>';
}
var cur = null;
async function openShow(s) {
  $('show').innerHTML = '<div class="card muted">Loading episodes…</div>';
  try {
    var m = (await (await fetch('${CINEMETA}/meta/series/' + s.id + '.json')).json()).meta;
    cur = { id: s.id, name: m.name, eps: (m.videos || []).filter(function (v) { return v.season > 0; }) };
    var seasons = []; cur.eps.forEach(function (v) { if (seasons.indexOf(v.season) < 0) seasons.push(v.season); }); seasons.sort(function (a, b) { return a - b; });
    cur.seasons = seasons; paintSeason(seasons[0]);
    $('show').scrollIntoView({ behavior: 'smooth' });
  } catch (e) { $('show').innerHTML = '<div class="card muted">Couldn\\'t load episodes</div>'; }
}
function paintSeason(n) {
  var eps = cur.eps.filter(function (v) { return v.season === n; }).sort(function (a, b) { return (a.episode || a.number) - (b.episode || b.number); });
  $('show').innerHTML = '<div class="card"><b>' + esc(cur.name) + '</b><div class="eps">' + cur.seasons.map(function (s) { return '<button data-season="' + s + '"' + (s === n ? ' style="background:#3b3b55"' : '') + '>Season ' + s + '</button>'; }).join('') + '</div>' +
    eps.map(function (v) { var e = v.episode || v.number; return '<div class="ep"><div><span>' + e + '</span>' + esc(v.name || v.title || 'Episode ' + e) + '</div><button data-play="' + esc(JSON.stringify({ id: cur.id, type: 'series', name: cur.name, season: n, episode: e })) + '">▶</button></div>'; }).join('') + '</div>';
}
if (!/^[a-z0-9]{8,40}$/.test(tv)) { $('nocode').hidden = false; $('st').textContent = ''; }
else {
  localStorage.setItem('tv', tv);
  if (!new URLSearchParams(location.search).get('tv')) history.replaceState(null, '', '/?tv=' + tv);
  if (typeMode) { $('typing').hidden = false; setTimeout(function () { $('q').focus(); }, 300); }
  document.querySelector('link[rel=apple-touch-icon]').href = '/icon.svg';
  $('app').hidden = false; $('siri').textContent = location.origin + '/say?tv=' + tv + '&q=';
  state(); setInterval(function () { if (!document.hidden) state(); }, 5000);
}
</script></body></html>`;
