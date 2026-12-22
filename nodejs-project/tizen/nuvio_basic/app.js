/*
 * Nuvio Basic for Samsung Tizen (2017 and newer). Built by TV Setup, which writes config.js (CFG).
 * Plain and predictable on purpose: Cinemeta for menus, your Stremio-style stream addons for
 * sources, Samsung's own AVPlay player, and (optionally) the Nuvio account for Continue Watching.
 * ES5 only (Tizen 3 = Chromium 47).
 */
/* global CFG, Core, tizen, webapis, Account, Remote, SignIn, Meta */
var CFG = window.CFG || {};
CFG.streamAddons = CFG.streamAddons || [];
CFG.metaAddon = CFG.metaAddon || 'https://v3-cinemeta.strem.io';
CFG.subsAddon = CFG.subsAddon === undefined ? 'https://opensubtitles-v3.strem.io' : CFG.subsAddon;
CFG.updateUrl = CFG.updateUrl || 'https://api.github.com/repos/skaterdav21/NuvioTizenInstaller/releases/latest';
CFG.catalogs = CFG.catalogs || [
  { name: 'Popular Movies', addon: CFG.metaAddon, type: 'movie', id: 'top' },
  { name: 'Popular Series', addon: CFG.metaAddon, type: 'series', id: 'top' }
];

var KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 10009, ESC: 27, BKSP: 8, EXIT: 10182,
  PLAYPAUSE: 10252, PLAY: 415, PAUSE: 19, STOP: 413, FF: 417, RW: 412, RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406,
  CHUP: 427, CHDOWN: 428 };

function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function trimAddon(u) { return String(u).replace(/\/manifest\.json(\?.*)?$/, '').replace(/\/+$/, ''); }
function now() { return new Date().getTime(); }
function pad(n) { return (n < 10 ? '0' : '') + n; }
function fmt(ms) {
  var s = Math.max(0, Math.floor((ms || 0) / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return (h ? h + ':' + pad(m) : m) + ':' + pad(s % 60);
}
function hostOf(u) { return (String(u).match(/^https?:\/\/([^\/]+)/) || [])[1] || 'addon'; }
function epLabel(season, episode) { return 'S' + season + ' E' + episode; }
/* Cinemeta's images come from metahub in several sizes. Cards are 200 px wide, so older TVs get the small
   poster (a quarter of the pixels to decode) and a medium backdrop. */
function posterUrl(u) { return App.lite ? String(u || '').replace(/(images\.metahub\.space\/poster\/)(medium|large)\//, '$1small/') : u; }
function backdropUrl(u) { return String(u || '').replace(/(images\.metahub\.space\/background\/)large\//, '$1medium/'); }

/* ---------------------------------------------------------------- storage */
var Store = {
  /* Continue Watching and title info are read on every redraw: parse them once, keep them in memory. */
  hot: { cw: 1, mc: 1, ls: 1, hidden: 1 }, cache: {},
  get: function (k, d) {
    if (Store.hot[k] && Store.cache.hasOwnProperty(k)) return Store.cache[k];
    try { var v = localStorage.getItem('nb.' + k); v = v == null ? d : JSON.parse(v); if (Store.hot[k] && v !== d) Store.cache[k] = v; return v; } catch (e) { return d; }
  },
  set: function (k, v) { if (Store.hot[k]) Store.cache[k] = v; try { localStorage.setItem('nb.' + k, JSON.stringify(v)); } catch (e) {} },
  prefs: function () {
    var p = Store.get('prefs', {});
    return { maxRes: p.maxRes || CFG.maxRes || 1080, lang: p.lang || CFG.lang || 'en', autoNext: p.autoNext !== undefined ? p.autoNext : CFG.autoNext !== false };
  },
  setPref: function (k, v) { var p = Store.get('prefs', {}); p[k] = v; Store.set('prefs', p); },
  cw: function () { return Store.get('cw', []); },
  /* One entry per title. Series entries move on to the next episode when one is finished. */
  saveCw: function (e) {
    var list = Store.cw(), out = [e], i;
    for (i = 0; i < list.length; i++) if (list[i].id !== e.id) out.push(list[i]);
    Store.set('cw', out.slice(0, 30));
  },
  dropCw: function (id) {
    var list = Store.cw(), out = [], i;
    for (i = 0; i < list.length; i++) if (list[i].id !== id) out.push(list[i]);
    Store.set('cw', out);
  },
  cwFor: function (id) { var l = Store.cw(); for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; },
  /* Per-episode progress, so the episode list can show what's been watched. Parsed once and kept in
     memory: the episode list asks for it once per row, and JSON.parse is slow on older TVs. */
  memo: null,
  allProgress: function () { if (!Store.memo) Store.memo = Store.get('p', {}); return Store.memo; },
  progress: function (videoId) { return Store.allProgress()[videoId] || null; },
  setProgress: function (videoId, pos, dur, t, later) {
    var all = Store.allProgress(), keys = [], k;
    all[videoId] = { pos: pos, dur: dur, t: t || now() };
    if (later) return;
    for (k in all) if (all.hasOwnProperty(k)) keys.push(k);
    if (keys.length > 600) { keys.sort(function (a, b) { return all[a].t - all[b].t; }); for (var i = 0; i < keys.length - 600; i++) delete all[keys[i]]; }
    Store.set('p', all);
  },
  flushProgress: function () { Store.set('p', Store.allProgress()); },
  lastStream: function (metaId) { return Store.get('ls', {})[metaId] || null; },
  setLastStream: function (metaId, s) {
    var all = Store.get('ls', {});
    all[metaId] = { name: s.name || '', title: s.title || s.description || '', behaviorHints: { bingeGroup: (s.behaviorHints && s.behaviorHints.bingeGroup) || '', filename: (s.behaviorHints && s.behaviorHints.filename) || '' } };
    Store.set('ls', all);
  }
};

/* ---------------------------------------------------------------- network */
var Net = {
  xhr: function (url, ms, ok, fail) {
    var x = new XMLHttpRequest(), done = false;
    var t = setTimeout(function () { if (done) return; done = true; try { x.abort(); } catch (e) {} fail('timed out', -1); }, ms);
    x.onreadystatechange = function () {
      if (x.readyState !== 4 || done) return;
      done = true; clearTimeout(t);
      if (x.status >= 200 && x.status < 300) {
        var j; try { j = JSON.parse(x.responseText); } catch (e) { fail('bad answer', x.status); return; }
        ok(j);
      } else fail(x.status ? 'HTTP ' + x.status : 'no connection', x.status);
    };
    try { x.open('GET', url, true); x.send(null); } catch (e) { done = true; clearTimeout(t); fail('blocked', 0); }
  },
  text: function (url, ok, fail, ms) {
    var x = new XMLHttpRequest(), done = false;
    var t = setTimeout(function () { if (done) return; done = true; try { x.abort(); } catch (e) {} fail('timed out'); }, ms || 15000);
    x.onreadystatechange = function () {
      if (x.readyState !== 4 || done) return;
      done = true; clearTimeout(t);
      if (x.status >= 200 && x.status < 300) ok(x.responseText); else fail('HTTP ' + x.status);
    };
    try { x.open('GET', url, true); x.send(null); } catch (e) { done = true; clearTimeout(t); fail('blocked'); }
  },
  /* JSON POST (Nuvio account, phone remote). fail(err, status). */
  post: function (url, body, headers, ms, ok, fail) {
    var x = new XMLHttpRequest(), done = false, k;
    var t = setTimeout(function () { if (done) return; done = true; try { x.abort(); } catch (e) {} fail('timed out', -1); }, ms || 15000);
    x.onreadystatechange = function () {
      if (x.readyState !== 4 || done) return;
      done = true; clearTimeout(t);
      var j = null; try { j = x.responseText ? JSON.parse(x.responseText) : {}; } catch (e) { j = null; }
      if (x.status >= 200 && x.status < 300) ok(j || {});
      else fail((j && (j.msg || j.message || j.error_description || j.error)) || (x.status ? 'HTTP ' + x.status : 'no connection'), x.status);
    };
    try {
      x.open('POST', url, true);
      x.setRequestHeader('Content-Type', 'application/json');
      for (k in headers) if (headers.hasOwnProperty(k)) x.setRequestHeader(k, headers[k]);
      x.send(JSON.stringify(body || {}));
    } catch (e) { done = true; clearTimeout(t); fail('blocked', 0); }
  },
  /* Direct first. If the TV can't reach a host at all (old certificate store, blocked DNS), go through
     the optional relay TV Setup configured (the Orsay Relay Worker speaks the same /proxy route). */
  json: function (url, ok, fail, ms) {
    Net.xhr(url, ms || 15000, ok, function (err, status) {
      if (status === 0 && CFG.relay) {
        Net.xhr(CFG.relay.replace(/\/+$/, '') + '/proxy?u=' + encodeURIComponent(url) + (CFG.relayKey ? '&k=' + encodeURIComponent(CFG.relayKey) : ''), ms || 15000, ok,
          function (e2) { fail(err + ', relay: ' + e2); });
      } else fail(err);
    });
  }
};

/* ---------------------------------------------------------------- ui helpers */
var UI = {
  screens: ['home', 'detail', 'search', 'sources', 'settings', 'signin'],
  t: null,
  show: function (id) {
    for (var i = 0; i < UI.screens.length; i++) $(UI.screens[i]).className = 'screen' + (UI.screens[i] === id ? '' : ' hidden');
    $('topbar').className = (id === 'home' || id === 'search' || id === 'settings') ? '' : 'hidden';
    Top.mark(id);
  },
  toast: function (msg, ms) {
    var el = $('toast'); el.innerHTML = esc(msg); el.className = '';
    clearTimeout(UI.t); UI.t = setTimeout(function () { el.className = 'hidden'; }, ms || 3500);
  },
  loading: function (text) {
    if (text === false) { $('loading').className = 'hidden'; return; }
    $('loadingText').innerHTML = esc(text || 'Loading'); $('loading').className = '';
  },
  clock: function () {
    var d = new Date(), h = d.getHours(), s = ((h % 12) || 12) + ':' + pad(d.getMinutes()) + (h < 12 ? ' AM' : ' PM');
    $('clock').innerHTML = s; $('osdClock').innerHTML = s;
  },
  metaLine: function (m) {
    var bits = [];
    if (m.imdbRating) bits.push('<span class="m">IMDb ' + esc(m.imdbRating) + '</span>');
    if (m.releaseInfo || m.year) bits.push(esc(m.releaseInfo || m.year));
    if (m.runtime) bits.push(esc(m.runtime));
    if (m.genres && m.genres.length) bits.push(esc(m.genres.slice(0, 3).join(', ')));
    return bits.join('<span class="sep">|</span>');
  },
  logo: function (m) {
    var t = '<div class="t"' + (m.logo ? ' style="display:none"' : '') + '>' + esc(m.name) + '</div>';
    return m.logo ? '<img src="' + esc(m.logo) + '" onerror="this.style.display=\'none\';this.nextSibling.style.display=\'block\'">' + t : t;
  }
};

/* ---------------------------------------------------------------- rows (home + search) */
function Rows(wrapId, onFocus) {
  this.wrap = $(wrapId); this.inner = this.wrap.firstChild; while (this.inner && this.inner.nodeType !== 1) this.inner = this.inner.nextSibling;
  this.pfx = wrapId; this.rows = []; this.r = 0; this.c = []; this.onFocus = onFocus; this.last = null;
}
Rows.prototype.CW = 220; Rows.prototype.RH = 410;
Rows.prototype.set = function (rows, keepPos) {
  var out = [], c = [], i, old = {}, oldTitle = this.rows[this.r] && this.rows[this.r].title;
  for (i = 0; i < this.rows.length; i++) old[this.rows[i].title] = this.c[i];
  for (i = 0; i < rows.length; i++) if (rows[i] && rows[i].items && rows[i].items.length) { out.push(rows[i]); c.push(0); }
  this.rows = out; this.c = c; this.r = 0;
  /* Keep the same row and position even when a row (like Continue Watching) appears above it. */
  if (keepPos) for (i = 0; i < out.length; i++) {
    if (old[out[i].title] !== undefined) c[i] = Math.min(old[out[i].title], out[i].items.length - 1);
    if (out[i].title === oldTitle) this.r = i;
  }
  if (this.r < 0) this.r = 0;
  this.render();
};
/* What a row looks like, as a string: rows whose key didn't change keep their DOM and their loaded
   posters. Redrawing Continue Watching after a sync used to rebuild (and re-decode) every row. */
Rows.prototype.keyOf = function (row) {
  var s = row.title, k;
  for (k = 0; k < row.items.length; k++) {
    var it = row.items[k], cw = it._cw;
    s += '|' + it.id + (cw ? ':' + it.name + ':' + cw.season + ':' + cw.episode + ':' + (cw.upNext ? 1 : 0) + ':' + (cw.dur ? Math.round(cw.pos / cw.dur * 100) : 0) + ':' + it.poster : '');
  }
  return s;
};
Rows.prototype.build = function (row, r) {
  var h = '<div class="row" id="' + this.pfx + 'r' + r + '"><div class="rt">' + esc(row.title) + '</div><div class="track" id="' + this.pfx + 't' + r + '">', k;
  for (k = 0; k < row.items.length; k++) {
    var it = row.items[k], extra = '';
    if (it._cw) {
      var cw = it._cw;
      if (cw.season != null) extra += '<div class="badge' + (cw.upNext ? ' nx' : '') + '">' + (cw.upNext ? 'Next: ' : '') + esc(epLabel(cw.season, cw.episode)) + '</div>';
      if (cw.dur && cw.pos) extra += '<div class="pb"><i style="width:' + Math.min(100, Math.round(cw.pos / cw.dur * 100)) + '%"></i></div>';
    }
    h += '<div class="card" id="' + this.pfx + 'c' + r + '_' + k + '" style="left:' + (k * this.CW) + 'px"><div class="ct">' + esc(it.name) + '</div>' + extra + '</div>';
  }
  var tmp = document.createElement('div'); tmp.innerHTML = h + '</div></div>';
  return tmp.firstChild;
};
Rows.prototype.renumber = function (el, r) {
  el.id = this.pfx + 'r' + r;
  var track = el.lastChild, cards = track.childNodes;
  track.id = this.pfx + 't' + r;
  for (var k = 0; k < cards.length; k++) { cards[k].id = this.pfx + 'c' + r + '_' + k; if (cards[k].className !== 'card') cards[k].className = 'card'; }
};
Rows.prototype.render = function () {
  var old = this.byKey || {}, next = {}, used = [], r, key, el;
  for (r = 0; r < this.rows.length; r++) {
    key = this.keyOf(this.rows[r]); el = old[key];
    if (el && el.parentNode === this.inner && !next[key]) { delete old[key]; this.renumber(el, r); }
    else el = this.build(this.rows[r], r);
    el.style.top = (r * this.RH) + 'px';
    if (next[key]) key += '#' + r;
    next[key] = el; used.push(el);
  }
  /* Drop rows that went away (and the "Loading…" text), then put the rest in order. */
  var kids = this.inner.childNodes;
  for (var i = kids.length - 1; i >= 0; i--) if (used.indexOf(kids[i]) < 0) this.inner.removeChild(kids[i]);
  for (r = 0; r < used.length; r++) if (this.inner.childNodes[r] !== used[r]) this.inner.insertBefore(used[r], this.inner.childNodes[r] || null);
  this.byKey = next; this.dims = []; this.last = null;
  this.paint();
};
Rows.prototype.cur = function () { var row = this.rows[this.r]; return row ? row.items[this.c[this.r]] : null; };
Rows.prototype.lazy = function (r) {
  var row = this.rows[r]; if (!row) return;
  var from = Math.max(0, this.c[r] - 1), to = Math.min(row.items.length - 1, this.c[r] + 8);
  for (var k = from; k <= to; k++) {
    var it = row.items[k], el = $(this.pfx + 'c' + r + '_' + k);
    if (el && !el.getAttribute('data-l') && it.poster) {
      el.setAttribute('data-l', '1');
      var img = document.createElement('img');
      img.onerror = function () { this.parentNode && this.parentNode.removeChild(this); };
      img.src = posterUrl(it.poster); el.insertBefore(img, el.firstChild);
    }
  }
};
Rows.prototype.paint = function (focused) {
  if (!this.rows.length) return;
  this.inner.style.transform = 'translate3d(0,' + (-this.r * this.RH) + 'px,0)';
  /* Only touch what changed: on older TVs every class or style write costs a style pass. */
  if (!this.dims) this.dims = [];
  for (var r = 0; r < this.rows.length; r++) {
    var dim = r !== this.r;
    if (this.dims[r] !== dim) { $(this.pfx + 'r' + r).className = 'row' + (dim ? ' dim' : ''); this.dims[r] = dim; }
    /* The row above and the two below: posters are ready before she scrolls to them. */
    if (r >= this.r - 1 && r <= this.r + 2) {
      var x = -Math.max(0, this.c[r] - 1) * this.CW, t = $(this.pfx + 't' + r);
      if (t.getAttribute('data-x') !== String(x)) { t.style.transform = 'translate3d(' + x + 'px,0,0)'; t.setAttribute('data-x', x); }
      this.lazy(r);
    }
  }
  if (this.last) { var old = $(this.last); if (old) old.className = 'card'; }
  this.last = null;
  if (focused !== false) {
    this.last = this.pfx + 'c' + this.r + '_' + this.c[this.r];
    var fc = $(this.last); if (!fc) { this.last = null; return; }
    fc.className = 'card focus';
    if (this.onFocus) this.onFocus(this.cur());
  }
};
Rows.prototype.blur = function () { if (this.last) { var el = $(this.last); if (el) el.className = 'card'; this.last = null; } };
/* returns 'up' when moving up out of the first row, 'enter' on OK, true when handled */
Rows.prototype.key = function (k) {
  if (!this.rows.length) return k === KEY.UP ? 'up' : false;
  var n = this.rows[this.r].items.length;
  if (k === KEY.LEFT) { if (this.c[this.r] > 0) this.c[this.r]--; else return true; }
  else if (k === KEY.RIGHT) { if (this.c[this.r] < n - 1) this.c[this.r]++; else return true; }
  else if (k === KEY.UP) { if (this.r === 0) return 'up'; this.r--; }
  else if (k === KEY.DOWN) { if (this.r < this.rows.length - 1) this.r++; else return true; }
  else if (k === KEY.ENTER) return 'enter';
  else return false;
  this.paint(); return true;
};

/* ---------------------------------------------------------------- top bar */
var Top = {
  items: ['home', 'search', 'settings'], f: -1, back: null,
  mark: function (screen) {
    var els = document.querySelectorAll('.nav');
    for (var i = 0; i < els.length; i++) els[i].className = 'nav' + (els[i].getAttribute('data-go') === screen ? ' on' : '') + (i === Top.f ? ' focus' : '');
  },
  enter: function (from) { Top.back = from; Top.f = Top.items.indexOf(from); if (Top.f < 0) Top.f = 0; Top.mark(App.top()); },
  leave: function () { Top.f = -1; Top.mark(App.top()); },
  key: function (k) {
    if (k === KEY.LEFT && Top.f > 0) Top.f--;
    else if (k === KEY.RIGHT && Top.f < Top.items.length - 1) Top.f++;
    else if (k === KEY.DOWN) { var b = Top.back; Top.leave(); App.focusScreen(b); return; }
    else if (k === KEY.ENTER) { var go = Top.items[Top.f]; Top.leave(); App.goTab(go); return; }
    Top.mark(App.top());
  }
};

/* ---------------------------------------------------------------- home */
var Home = {
  rows: null, heroTimer: null, loaded: false,
  init: function () { Home.rows = new Rows('homeRows', Home.hero); },
  load: function () {
    var cats = CFG.catalogs, pending = cats.length, results = [];
    Home.draw([]);
    if (!pending) return;
    for (var i = 0; i < cats.length; i++) (function (i) {
      var c = cats[i];
      Net.json(trimAddon(c.addon) + '/catalog/' + c.type + '/' + c.id + '.json', function (j) {
        var items = (j.metas || []).slice(0, 30);
        for (var k = 0; k < items.length; k++) if (!items[k].type) items[k].type = c.type;
        results[i] = { title: c.name, items: items };
        if (--pending === 0) { Home.loaded = true; Home.draw(results); }
      }, function () {
        results[i] = null;
        if (--pending === 0) { Home.loaded = true; Home.draw(results); }
      });
    })(i);
  },
  cats: [],
  cwRow: function () {
    var list = Store.cw(), items = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      items.push({ id: e.id, type: e.type, name: e.name || ' ', poster: e.poster, background: e.background, logo: e.logo, description: e.season != null ? (epLabel(e.season, e.episode) + (e.epName ? '  ' + e.epName : '')) : e.description, _cw: e });
    }
    return { title: 'Continue Watching', items: items };
  },
  draw: function (cats, keep) {
    if (cats) Home.cats = cats;
    Home.rows.set([Home.cwRow()].concat(Home.cats), keep);
    if (!Home.rows.rows.length) {
      Home.rows.inner.innerHTML = '<div class="empty">' + (Home.loaded ? 'Nothing loaded. Check the TV\'s internet connection, then press OK to try again.' : 'Loading…') + '</div>';
    }
    if (App.top() === 'home' && Top.f < 0) Home.rows.paint(); else Home.rows.paint(false);
  },
  refreshCw: function () {
    clearTimeout(Home.cwT);
    /* Several updates in a row (sync, title info) redraw once, and not while the remote is being pressed. */
    Home.cwT = setTimeout(function () {
      if (now() - App.lastKey < 700) { Home.refreshCw(); return; }
      Home.draw(null, true); if (window.Remote) Remote.publish();
    }, 250);
  },
  hero: function (m) {
    clearTimeout(Home.heroTimer);
    Home.heroTimer = setTimeout(function () {
      if (!m) return;
      var img = $('heroImg'), bg = m.background ? backdropUrl(m.background) : (m.poster || '');
      if (bg !== Home.heroBg) {
        if (!App.lite) { img.className = 'bg fade'; setTimeout(function () { img.className = 'bg'; }, 30); }
        img.style.backgroundImage = bg ? 'url("' + bg + '")' : 'none';
        Home.heroBg = bg;
      }
      $('heroLogo').innerHTML = UI.logo(m);
      $('heroMeta').innerHTML = UI.metaLine(m);
      $('heroDesc').innerHTML = esc(m.description || '');
    }, App.lite ? 450 : 160);
  },
  key: function (k) {
    if (k === KEY.PLAY || k === KEY.PLAYPAUSE) { var c = Home.rows.cur(); if (c && c._cw) { Detail.open(c, { auto: 'play' }); return; } }
    if (!Home.rows.rows.length) { if (k === KEY.ENTER) Home.load(); if (k === KEY.UP) { Top.enter('home'); } return; }
    var r = Home.rows.key(k);
    if (r === 'up') { Home.rows.blur(); Top.enter('home'); }
    else if (r === 'enter') { var it = Home.rows.cur(); if (it) Detail.open(it); }
  }
};

/* ---------------------------------------------------------------- detail */
var Detail = {
  meta: null, eps: [], seasons: [], sIdx: 0, zone: 'btn', b: 0, e: 0, btns: [], seq: 0,
  /* opt.auto: 'play' presses Play once the episodes are in; {season, episode} plays that one. */
  open: function (item, opt) {
    var seq = ++Detail.seq, auto = opt && opt.auto;
    App.push('detail');
    Detail.meta = item; Detail.eps = []; Detail.seasons = []; Detail.zone = 'btn'; Detail.b = 0; Detail.e = 0;
    Detail.paintHead(item); Detail.buildButtons(); Detail.paint();
    Net.json(trimAddon(CFG.metaAddon) + '/meta/' + item.type + '/' + item.id + '.json', function (j) {
      if (seq !== Detail.seq) return;
      var m = j.meta || item;
      if (!m.type) m.type = item.type;
      if (!m.poster) m.poster = item.poster;
      Detail.meta = m;
      Detail.eps = m.type === 'series' ? Core.episodes(m) : [];
      var seen = {}, out = [];
      for (var i = 0; i < Detail.eps.length; i++) if (!seen[Detail.eps[i].season]) { seen[Detail.eps[i].season] = 1; out.push(Detail.eps[i].season); }
      Detail.seasons = out;
      var up = Detail.upNext();
      Detail.sIdx = Math.max(0, out.indexOf(up ? up.season : out[0]));
      Detail.paintHead(m); Detail.buildButtons(); Detail.paint();
      if (auto) Detail.autoPlay(auto);
    }, function (err) {
      if (seq !== Detail.seq) return;
      if (item.type === 'series') UI.toast('Couldn\'t load episodes (' + err + ')');
      else if (auto) Detail.autoPlay(auto);
    });
  },
  autoPlay: function (auto) {
    if (typeof auto === 'object') {
      for (var i = 0; i < Detail.eps.length; i++) if (Detail.eps[i].season === auto.season && Detail.eps[i].episode === auto.episode) { Play.start(Detail.meta, Detail.eps[i], { auto: true }); return; }
      UI.toast('Couldn\'t find ' + epLabel(auto.season, auto.episode) + ' of ' + Detail.meta.name);
      return;
    }
    if (Detail.btns[0] && Detail.btns[0].id === 'play') Detail.press(Detail.btns[0]);
  },
  paintHead: function (m) {
    $('dBg').style.backgroundImage = m.background ? 'url("' + backdropUrl(m.background) + '")' : 'none';
    $('dLogo').innerHTML = UI.logo(m);
    $('dMeta').innerHTML = UI.metaLine(m);
    $('dDesc').innerHTML = esc(m.description || '');
  },
  /* What "Play" means: the episode in Continue Watching, else the first episode of season 1. */
  upNext: function () {
    var m = Detail.meta, cw = Store.cwFor(m.id), i;
    if (m.type !== 'series') return null;
    if (cw && cw.videoId) for (i = 0; i < Detail.eps.length; i++) if (Detail.eps[i].id === cw.videoId) {
      /* Finished (here or on another device): the next episode of this show, from its own list. */
      var p = Store.progress(cw.videoId);
      if ((cw.finished || Core.finished(p)) && !cw.upNext) { var n = Core.nextEpisode(m, Detail.eps[i].season, Detail.eps[i].episode); if (n) return n; }
      return Detail.eps[i];
    }
    for (i = 0; i < Detail.eps.length; i++) if (Detail.eps[i].season > 0 && !Core.finished(Store.progress(Detail.eps[i].id))) return Detail.eps[i];
    for (i = 0; i < Detail.eps.length; i++) if (Detail.eps[i].season > 0) return Detail.eps[i];
    return Detail.eps[0] || null;
  },
  buildButtons: function () {
    var m = Detail.meta, b = [], cw = Store.cwFor(m.id);
    if (m.type === 'series') {
      var up = Detail.upNext();
      if (up) {
        var p = Store.progress(up.id), resume = p && p.pos > 30000 && p.dur && p.pos < p.dur * 0.92;
        b.push({ id: 'play', ep: up, resume: resume, label: (resume ? 'Resume ' : 'Play ') + epLabel(up.season, up.episode), small: resume ? fmt(p.dur - p.pos) + ' left' : '' });
        b.push({ id: 'pick', ep: up, label: 'Choose source' });
      } else b.push({ id: 'wait', label: Detail.eps.length ? 'No episodes out yet' : 'Loading episodes…' });
    } else {
      var pm = Store.progress(m.id), r2 = pm && pm.pos > 30000 && pm.dur && pm.pos < pm.dur * 0.92;
      b.push({ id: 'play', resume: r2, label: r2 ? 'Resume' : 'Play', small: r2 ? fmt(pm.dur - pm.pos) + ' left' : '' });
      if (r2) b.push({ id: 'restart', label: 'Start over' });
      b.push({ id: 'pick', label: 'Choose source' });
    }
    if (cw) b.push({ id: 'forget', label: 'Remove from Continue Watching' });
    Detail.btns = b; if (Detail.b >= b.length) Detail.b = 0;
  },
  paint: function () {
    var h = '', i;
    for (i = 0; i < Detail.btns.length; i++) {
      var x = Detail.btns[i];
      h += '<span class="btn' + (i === 0 ? ' primary' : '') + (Detail.zone === 'btn' && i === Detail.b ? ' focus' : '') + '">' + (x.id === 'play' ? '&#9654;&nbsp; ' : '') + esc(x.label) + (x.small ? '<small>' + esc(x.small) + '</small>' : '') + '</span>';
    }
    $('dBtns').innerHTML = h;
    if (Detail.meta.type !== 'series' || !Detail.seasons.length) { $('dSeasons').innerHTML = ''; $('dEps').innerHTML = ''; $('dBody').style.transform = 'none'; return; }
    h = '';
    for (i = 0; i < Detail.seasons.length; i++) {
      var s = Detail.seasons[i];
      h += '<span class="sea' + (i === Detail.sIdx ? ' on' : '') + (Detail.zone === 'season' && i === Detail.sIdx ? ' focus' : '') + '">' + (s === 0 ? 'Specials' : 'Season ' + s) + '</span>';
    }
    $('dSeasons').innerHTML = h;
    var list = Detail.seasonEps(), first = Math.max(0, Detail.e - 1);
    h = '';
    for (i = first; i < list.length && i < first + 6; i++) {
      var e = list[i], p = Store.progress(e.id), out = e.released && Date.parse(e.released) > now() + 86400000;
      h += '<div class="ep' + (Detail.zone === 'ep' && i === Detail.e ? ' focus' : '') + (out ? ' dim' : '') + '"><div class="th" style="background-image:url(\'' + esc(e.thumb) + '\')">' +
        (p && p.dur ? '<div class="pb"><i style="width:' + Math.min(100, Math.round(p.pos / p.dur * 100)) + '%"></i></div>' : '') + '</div>' +
        '<div class="tx"><div class="tn">' + e.episode + '. ' + esc(e.name) + (out ? '<span>' + esc(String(e.released).slice(0, 10)) + '</span>' : '') + '</div><div class="to">' + esc(e.overview) + '</div></div></div>';
    }
    $('dEps').innerHTML = h;
    $('dBody').style.transform = Detail.zone === 'ep' ? 'translate3d(0,-470px,0)' : 'none';
  },
  seasonEps: function () {
    var s = Detail.seasons[Detail.sIdx], out = [];
    for (var i = 0; i < Detail.eps.length; i++) if (Detail.eps[i].season === s) out.push(Detail.eps[i]);
    return out;
  },
  key: function (k) {
    var z = Detail.zone;
    if (z === 'btn') {
      if (k === KEY.LEFT && Detail.b > 0) Detail.b--;
      else if (k === KEY.RIGHT && Detail.b < Detail.btns.length - 1) Detail.b++;
      else if (k === KEY.DOWN && Detail.seasons.length) Detail.zone = 'season';
      else if (k === KEY.ENTER) { Detail.press(Detail.btns[Detail.b]); return; }
      else if (k === KEY.PLAY || k === KEY.PLAYPAUSE) { Detail.press(Detail.btns[0]); return; }
    } else if (z === 'season') {
      if (k === KEY.LEFT && Detail.sIdx > 0) { Detail.sIdx--; Detail.e = 0; }
      else if (k === KEY.RIGHT && Detail.sIdx < Detail.seasons.length - 1) { Detail.sIdx++; Detail.e = 0; }
      else if (k === KEY.UP) Detail.zone = 'btn';
      else if (k === KEY.DOWN || k === KEY.ENTER) { Detail.zone = 'ep'; Detail.e = Detail.focusEp(); }
    } else if (z === 'ep') {
      var n = Detail.seasonEps().length;
      if (k === KEY.UP) { if (Detail.e > 0) Detail.e--; else Detail.zone = 'season'; }
      else if (k === KEY.DOWN && Detail.e < n - 1) Detail.e++;
      else if (k === KEY.ENTER || k === KEY.PLAY || k === KEY.PLAYPAUSE) { Play.start(Detail.meta, Detail.seasonEps()[Detail.e], { auto: true }); return; }
      else if (k === KEY.BLUE) { Sources.open(Detail.meta, Detail.seasonEps()[Detail.e]); return; }
    }
    Detail.paint();
  },
  focusEp: function () {
    var up = Detail.upNext(), list = Detail.seasonEps();
    for (var i = 0; up && i < list.length; i++) if (list[i].id === up.id) return i;
    return 0;
  },
  press: function (b) {
    if (!b) return;
    if (b.id === 'play') Play.start(Detail.meta, b.ep || null, { auto: true });
    else if (b.id === 'restart') { Store.setProgress(Detail.meta.id, 0, 0); Play.start(Detail.meta, null, { auto: true }); }
    else if (b.id === 'pick') Sources.open(Detail.meta, b.ep || null);
    else if (b.id === 'forget') { Store.dropCw(Detail.meta.id); Account.forget(Detail.meta.id); Detail.buildButtons(); Detail.paint(); Home.refreshCw(); UI.toast('Removed from Continue Watching'); }
  },
  back: function () { if (Detail.zone !== 'btn') { Detail.zone = 'btn'; Detail.paint(); return true; } return false; },
  refresh: function () { if (Detail.meta) { Detail.buildButtons(); Detail.paint(); } }
};

/* ---------------------------------------------------------------- streams */
var Streams = {
  cache: {},
  /* cb(ranked, info) with info = { errors: [], raw, total } */
  fetch: function (meta, video, cb, opt) {
    var type = meta.type === 'series' ? 'series' : 'movie', id = video ? video.id : meta.id, key = type + '/' + id;
    var hit = Streams.cache[key];
    if (hit && now() - hit.t < 10 * 60000) { cb(Streams.rank(hit.list, video, opt, meta), hit.info); return; }
    var addons = CFG.streamAddons, pending = addons.length, all = [], info = { errors: [], raw: 0, total: 0 }, finished = false, grace = null;
    /* Don't let one slow or down scraper hold everything up: once any results are in, wait 5 more
       seconds for the rest, then go with what's there. */
    var finish = function () { if (finished) return; finished = true; clearTimeout(grace); Streams.done(key, all, info, video, cb, opt, meta); };
    if (!pending) { cb([], { errors: ['No stream addons. Add your addon links in TV Setup on your phone, then run setup again.'], raw: 0, total: 0 }); return; }
    for (var i = 0; i < addons.length; i++) (function (idx, base) {
      Net.json(trimAddon(base) + '/stream/' + type + '/' + id + '.json', function (j) {
        var s = j.streams || [];
        info.raw += s.length;
        for (var k = 0; k < s.length; k++) { s[k]._addon = idx; s[k]._host = hostOf(base); all.push(s[k]); }
        if (--pending === 0) finish();
        else if (s.length && !grace) grace = setTimeout(finish, 5000);
      }, function (err) {
        info.errors.push(hostOf(base) + ': ' + err);
        if (--pending === 0) finish();
      }, 20000);
    })(i, addons[i]);
  },
  done: function (key, all, info, video, cb, opt, meta) {
    info.total = all.length;
    if (all.length) Streams.cache[key] = { t: now(), list: all, info: info };
    cb(Streams.rank(all, video, opt, meta), info);
  },
  rank: function (list, video, opt, meta) {
    var p = Store.prefs();
    return Core.rank(list, { maxRes: p.maxRes, lang: p.lang, names: [meta && meta.name, video && video.name], season: video ? video.season : null, episode: video ? video.episode : null, prev: opt && opt.prev });
  },
  label: function (s) {
    var name = String(s.name || '').replace(/\s*\n\s*/g, ' '), title = String(s.title || s.description || '').split('\n');
    return { name: name, file: (s.behaviorHints && s.behaviorHints.filename) || title[0] || '' };
  },
  quality: function (r) { return r.res === 2160 ? '4K' : r.res ? r.res + 'p' : '—'; },
  size: function (r) { return r.gb ? (r.gb >= 10 ? Math.round(r.gb) : Math.round(r.gb * 10) / 10) + ' GB' : ''; },
  /* "1080p · 2.1 GB · Torrentio" */
  summary: function (x) {
    var bits = [Streams.quality(x.r)], sz = Streams.size(x.r), n = String(x.s.name || '').split('\n')[0].replace(/\[[^\]]*\]\s*/g, '');
    if (sz) bits.push(sz);
    if (n) bits.push(n);
    return bits.join('  ·  ');
  }
};

/* ---------------------------------------------------------------- source picker */
var Sources = {
  list: [], f: 0, meta: null, video: null,
  open: function (meta, video) {
    Sources.meta = meta; Sources.video = video; Sources.list = []; Sources.f = 0;
    App.push('sources');
    $('srcHead').innerHTML = esc(meta.name) + (video ? ' &nbsp;' + esc(epLabel(video.season, video.episode)) : '') + '<span>Finding sources…</span>';
    $('srcList').innerHTML = '';
    Streams.fetch(meta, video, function (ranked, info) {
      if (App.top() !== 'sources') return;
      Sources.list = ranked;
      var playable = 0; for (var i = 0; i < ranked.length; i++) if (!ranked[i].r.reject) playable++;
      $('srcHead').innerHTML = esc(meta.name) + (video ? ' &nbsp;' + esc(epLabel(video.season, video.episode)) : '') +
        '<span>' + (ranked.length ? playable + ' playable, best match first' : 'No sources found') + (info.errors.length ? '  ·  ' + esc(info.errors.join(', ')) : '') + '</span>';
      Sources.paint();
    }, { prev: video ? Store.lastStream(meta.id) : null });
  },
  paint: function () {
    var h = '', first = Math.max(0, Sources.f - 3), i;
    for (i = first; i < Sources.list.length && i < first + 8; i++) {
      var x = Sources.list[i], l = Streams.label(x.s);
      h += '<div class="src' + (i === Sources.f ? ' focus' : '') + (i === 0 && !x.r.reject ? ' best' : '') + (x.r.reject ? ' bad' : '') + '"><div class="q">' + Streams.quality(x.r) + '<small>' + Streams.size(x.r) + '</small></div>' +
        '<div class="n">' + esc(l.name) + '</div><div class="f">' + esc(l.file) + '</div><div class="w">' + esc(x.r.reject || Sources.why(x.r)) + '</div></div>';
    }
    $('srcList').innerHTML = h;
  },
  why: function (r) {
    var out = [];
    for (var i = 0; i < r.reasons.length; i++) if (!/^(\d+p|4K|[\d.]+ GB)$/.test(r.reasons[i])) out.push(r.reasons[i]);
    if (r.cache === 'cached') out.unshift('ready');
    return out.join(' · ');
  },
  key: function (k) {
    if (k === KEY.UP && Sources.f > 0) Sources.f--;
    else if (k === KEY.DOWN && Sources.f < Sources.list.length - 1) Sources.f++;
    else if (k === KEY.ENTER) {
      var x = Sources.list[Sources.f]; if (!x) return;
      if (x.r.reject && !x.s.url) { UI.toast(x.r.reject); return; }
      /* Fall back to the next good ones after the picked source if it fails. */
      var chain = [x];
      for (var i = Sources.f + 1; i < Sources.list.length && chain.length < 3; i++) if (!Sources.list[i].r.reject) chain.push(Sources.list[i]);
      App.pop();
      Play.begin(Sources.meta, Sources.video, chain, { resume: true, manual: true, found: Play.countPlayable(Sources.list) });
      return;
    }
    Sources.paint();
  }
};

/* ---------------------------------------------------------------- player backends */
var AV = {
  has: function () { try { return !!(window.webapis && webapis.avplay && webapis.avplay.open); } catch (e) { return false; } },
  p: function () { return webapis.avplay; },
  open: function (url, h) {
    var p = AV.p();
    try { if (p.getState() !== 'NONE') p.close(); } catch (e) {}
    p.open(url);
    p.setDisplayRect(0, 0, 1920, 1080);
    try { p.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX'); } catch (e) {}
    p.setListener({
      onbufferingstart: function () { h.buffering(true); },
      onbufferingcomplete: function () { h.buffering(false); },
      oncurrentplaytime: function (ms) { h.time(ms); },
      onstreamcompleted: function () { h.ended(); },
      onerror: function (e) { h.error(String(e)); },
      onevent: function () {},
      onsubtitlechange: function (dur, text) { h.subtitle(text, dur); }
    });
    try { p.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', 6); } catch (e) {}
    p.prepareAsync(function () { h.ready(); }, function (e) { h.error('prepare: ' + e); });
  },
  play: function () { AV.p().play(); },
  pause: function () { AV.p().pause(); },
  duration: function () { try { return AV.p().getDuration(); } catch (e) { return 0; } },
  seek: function (ms, done) { try { AV.p().seekTo(Math.max(0, Math.floor(ms)), done || function () {}, done || function () {}); } catch (e) { if (done) done(); } },
  tracks: function () { try { return AV.p().getTotalTrackInfo() || []; } catch (e) { return []; } },
  /* Samsung only honours this while playing (or paused); any earlier it's quietly ignored. */
  selectTrack: function (type, idx) {
    try { var st = AV.p().getState(); if (st !== 'PLAYING' && st !== 'PAUSED') return false; AV.p().setSelectTrack(type, idx); return true; } catch (e) { return false; }
  },
  /* The track the TV says it's really playing, or -1 when it won't say. */
  current: function (type) {
    try { var l = AV.p().getCurrentStreamInfo() || []; for (var i = 0; i < l.length; i++) if (l[i].type === type && l[i].index != null && !isNaN(+l[i].index)) return +l[i].index; } catch (e) {}
    return -1;
  },
  subsOff: function (off) { try { AV.p().setSilentSubtitle(!!off); } catch (e) {} },
  stop: function () { try { AV.p().stop(); } catch (e) {} try { AV.p().close(); } catch (e) {} },
  suspend: function () { try { AV.p().suspend(); } catch (e) {} },
  restore: function () { try { AV.p().restore(); } catch (e) {} }
};

/* Browser fallback (for testing on a computer). Same interface. */
var H5 = {
  v: null, h: null,
  open: function (url, h) {
    var v = H5.v = $('h5video'); H5.h = h;
    v.onwaiting = function () { h.buffering(true); };
    v.onplaying = function () { h.buffering(false); };
    v.ontimeupdate = function () { h.time(v.currentTime * 1000); };
    v.onended = function () { h.ended(); };
    v.onerror = function () { h.error('media error ' + (v.error && v.error.code)); };
    v.oncanplay = function () { v.oncanplay = null; h.ready(); };
    v.src = url; v.load();
  },
  play: function () { var r = H5.v.play(); if (r && r.catch) r.catch(function () {}); },
  pause: function () { H5.v.pause(); },
  duration: function () { return (H5.v.duration || 0) * 1000; },
  seek: function (ms, done) { try { H5.v.currentTime = ms / 1000; } catch (e) {} if (done) setTimeout(done, 0); },
  tracks: function () { return []; },
  selectTrack: function () { return false; },
  current: function () { return -1; },
  subsOff: function () {},
  stop: function () { if (H5.v) { H5.v.pause(); H5.v.removeAttribute('src'); try { H5.v.load(); } catch (e) {} } },
  suspend: function () { if (H5.v) H5.v.pause(); },
  restore: function () {}
};

/* ---------------------------------------------------------------- online subtitles */
/* English subtitles from the OpenSubtitles addon when the file has none built in, done the way Nuvio's
   own TV app does them:
   - asked for by the exact file (hash, size, file name), so subtitles made for this release come first;
   - drawn by us on a smooth clock (Samsung only reports the play time every half second or so);
   - AutoSync: if the file has a subtitle track of its own in any language, its timing is the reference.
     The downloaded subtitles get shifted (and stretched, for 25 vs 23.976 fps) to line up with it, and if
     they don't fit at all, the next candidate that does is used instead;
   - her own timing tweak (Down during playback) is kept per episode, on top of AutoSync. */
var Subs = {
  cues: [], on: false, seq: 0, last: '', off: 0, scale: 1, delay: 0, ref: [], refAt: 0, refT: 0, evalN: 0, synced: false, tried: {}, timer: null, src: null,
  find: function (meta, video, stream, cb) {
    if (!CFG.subsAddon) { cb([]); return; }
    var type = meta.type === 'series' ? 'series' : 'movie', id = video ? video.id : meta.id, extra = Core.subsExtra(stream), base = trimAddon(CFG.subsAddon) + '/subtitles/' + type + '/' + id;
    var take = function (j) {
      var out = [], l = (j && j.subtitles) || [], seen = {};
      for (var i = 0; i < l.length && out.length < 6; i++) if (l[i].url && Core.isEnglish(l[i].lang) && !seen[l[i].url]) { seen[l[i].url] = 1; out.push(l[i]); }
      return out;
    };
    Net.json(base + (extra ? '/' + extra : '') + '.json', function (j) {
      var out = take(j);
      if (out.length || !extra) { cb(out); return; }
      Net.json(base + '.json', function (j2) { cb(take(j2)); }, function () { cb([]); }, 12000);
    }, function () {
      if (!extra) { cb([]); return; }
      Net.json(base + '.json', function (j2) { cb(take(j2)); }, function () { cb([]); }, 12000);
    }, 12000);
  },
  load: function (url, ok, fail) {
    var seq = ++Subs.seq;
    Subs.cues = []; Subs.on = true; Subs.off = 0; Subs.scale = 1; Subs.synced = false; Subs.evalN = 0; Subs.src = url;
    Net.text(url, function (txt) {
      if (seq !== Subs.seq) return;
      Subs.cues = Core.parseSubs(txt);
      if (Subs.cues.length) { Subs.start(); Subs.evaluate(); ok(); } else fail('empty');
    }, function (e) { if (seq === Subs.seq) fail(e); }, 15000);
  },
  clear: function () { Subs.seq++; Subs.cues = []; Subs.on = false; Subs.stop(); Subs.last = ''; },
  /* Ten times a second while showing: on time to within ~100 ms instead of up to a second late. */
  start: function () { Subs.stop(); Subs.timer = setInterval(function () { if (Play.active && Subs.on) Subs.show(Play.clock()); }, 100); },
  stop: function () { clearInterval(Subs.timer); Subs.timer = null; },
  show: function (ms) {
    if (!Subs.on) return;
    var t = Subs.cues.length ? Core.cueAtSynced(Subs.cues, ms, Subs.off, Subs.scale, Subs.delay) : '';
    if (t !== Subs.last) { Subs.last = t; $('subs').innerHTML = esc(t); }
  },
  /* ---- AutoSync reference: the start of every cue of the file's own track, on the video clock. */
  resetRef: function () { Subs.ref = []; Subs.evalN = 0; Subs.tried = {}; },
  addRef: function (text, dur) {
    var t = String(text || '').replace(/<[^>]+>/g, '').replace(/^\s+|\s+$/g, '');
    if (!t || (dur && dur < 300) || /^[\[(♪#*].*[\])♪#*]$/.test(t)) return;   /* sound cues ([music]) aren't dialogue */
    /* Only while the clock is trustworthy: not mid-seek, not right after one, not while buffering. */
    if (Play.seekTarget >= 0 || Play.buffering || !Play.anchor || now() - Play.anchor.t > 1500 || now() - (Play.seekedAt || 0) < 2500) return;
    var at = Play.clock();
    if (Subs.ref.length && Math.abs(at - Subs.ref[Subs.ref.length - 1]) < 200) return;
    Subs.ref.push(at);
    if (Subs.ref.length - Subs.evalN >= 4) Subs.evaluate();
  },
  evaluate: function () {
    if (!Subs.cues.length || Subs.ref.length < 8) return;
    Subs.evalN = Subs.ref.length;
    var fit = Core.syncFit(Subs.ref, Subs.cues);
    if (fit && !fit.none) {
      var moved = Math.abs(fit.offset - Subs.off) > 150 || fit.scale !== Subs.scale;
      Subs.off = fit.offset; Subs.scale = fit.scale;
      if (moved || !Subs.synced) {
        var shown = Math.abs(fit.offset) >= 300 || fit.scale !== 1;
        if (!Subs.synced && shown) UI.toast('Subtitles lined up with this file' + (fit.scale !== 1 ? ' (frame rate fixed)' : ' (' + (fit.offset > 0 ? '+' : '−') + (Math.abs(fit.offset) / 1000).toFixed(1) + ' s)'), 3500);
        Subs.synced = true; Subs.last = null; Play.paintPicked();
      }
      return;
    }
    /* Plenty of reference and these subtitles fit none of it: they're for another cut. Try the others. */
    if ((fit && fit.none) || (!fit && Subs.ref.length >= 40)) Subs.tryOthers();
  },
  tryOthers: function () {
    if (Play.subTouched || !Play.online || Play.sub.k !== 'o' || Subs.trying) return;
    Subs.tried[Play.sub.n] = true;
    var next = -1;
    for (var i = 0; i < Play.online.length; i++) if (!Subs.tried[i]) { next = i; break; }
    if (next < 0) return;
    Subs.trying = true; Subs.tried[next] = true;
    var seq = Subs.seq;
    Net.text(Play.online[next].url, function (txt) {
      Subs.trying = false;
      if (seq !== Subs.seq || Play.sub.k !== 'o') return;
      var cues = Core.parseSubs(txt), fit = Core.syncFit(Subs.ref, cues);
      if (fit && !fit.none) {
        Play.sub = { k: 'o', n: next }; Subs.cues = cues; Subs.src = Play.online[next].url; Subs.off = fit.offset; Subs.scale = fit.scale; Subs.synced = true; Subs.last = null;
        Subs.delay = Subs.savedDelay();
        UI.toast('Switched to subtitles that match this file', 3500);
        Play.paintKeys(); Play.paintPicked();
      } else Subs.tryOthers();
    }, function () { Subs.trying = false; Subs.tryOthers(); }, 15000);
  },
  /* ---- her own tweak, remembered per episode and subtitle file */
  delayKey: function () { return (Play.video ? Play.video.id : (Play.meta && Play.meta.id)) + '|' + (Subs.src || ''); },
  savedDelay: function () { return Store.get('sdel', {})[Subs.delayKey()] || 0; },
  setDelay: function (ms) {
    Subs.delay = Math.max(-30000, Math.min(30000, ms)); Subs.last = null;
    var all = Store.get('sdel', {}), keys = [], k;
    all[Subs.delayKey()] = Subs.delay;
    for (k in all) if (all.hasOwnProperty(k)) keys.push(k);
    if (keys.length > 200) delete all[keys[0]];
    Store.set('sdel', all);
  }
};

/* ---------------------------------------------------------------- update notice */
/* TV Setup's GitHub release carries a nuvio-basic-<version>.json file. When it's newer than this app,
   say so once and keep a line in Settings. Installing is done from the phone (TV apps can't
   reinstall themselves on Samsung). */
var Update = {
  latest: '', ready: '', lastCheck: 0,
  /* Looks for a newer Nuvio Basic. With the loader (boot.js) it downloads and keeps it, and the app
     switches over the next time it opens or comes back to the front with nothing playing. */
  check: function () {
    Update.lastCheck = now();
    Net.xhr(CFG.updateUrl, 15000, function (j) {
      var a = (j && j.assets) || [], ver = '';
      for (var i = 0; i < a.length; i++) { var m = /^nuvio-basic-(\d+\.\d+\.\d+)\.json$/.exec(a[i].name || ''); if (m) ver = m[1]; }
      if (!ver || !Core.newer(ver, CFG.version)) return;
      Update.latest = ver;
      var manual = function () {
        if (Store.get('updSeen', '') !== ver) {
          Store.set('updSeen', ver);
          UI.toast('Nuvio Basic ' + ver + ' is ready. To install it, open TV Setup on the phone and run Samsung setup for this TV.', 12000);
        }
        if (App.top() === 'settings') Settings.open();
      };
      if (!window.Boot || !Boot.fetch) { manual(); return; }
      Boot.fetch(j, function (v) {
        if (!v) { if (!Boot.busy && Update.ready !== ver) manual(); return; }
        Update.ready = v;
        if (App.top() === 'settings') Settings.open();
      });
    }, function () {});
  },
  /* Coming back to the app with an update waiting: switch now, unless something is playing. */
  resume: function (hiddenFor) {
    if (Update.ready && !Play.active && hiddenFor > 60000) { Account.flush(); Boot.restart(); return true; }
    if (now() - Update.lastCheck > 6 * 3600000) Update.check();
    return false;
  }
};

/* ---------------------------------------------------------------- playback */
var Play = {
  B: null, active: false, sub: { k: 'off' }, online: null, found: 0, manual: false, meta: null, video: null, chain: [], ci: 0, pos: 0, dur: 0, startedAt: 0, firstTime: false,
  paused: false, resumeAt: 0, osdT: null, saveT: 0, watchdog: null, bufT: null, seekTarget: -1, seekT: null, seekStep: 0,
  audio: [], text: [], aIdx: -1, tIdx: -1, upNext: null, upHidden: false, reseeked: false, upCount: 0, upTimer: null, prefetched: false, ending: false,

  /* Find sources, then play the best one (with up to two fallbacks). */
  start: function (meta, video, opt) {
    var label = meta.name + (video ? '\n' + epLabel(video.season, video.episode) + (video.name ? '  ' + video.name : '') : '');
    UI.loading('Finding the best source\n' + label);
    var seq = Play.seq = (Play.seq || 0) + 1;
    Streams.fetch(meta, video, function (ranked, info) {
      if (seq !== Play.seq) return;
      var chain = Play.pickAny(ranked);
      if (!chain.length) {
        UI.loading(false);
        UI.toast(Play.whyNone(ranked, info), 7000);
        return;
      }
      Play.begin(meta, video, chain, { resume: opt && opt.resume !== false, found: Play.countPlayable(ranked) });
    }, { prev: video ? Store.lastStream(meta.id) : null });
  },
  countPlayable: function (ranked) { var n = 0; for (var i = 0; i < ranked.length; i++) if (!ranked[i].r.reject) n++; return n; },
  /* The best few that are allowed to play by themselves. Extra ones cover files that turn out not to be
     in English once they're open. */
  pickAny: function (ranked) { return Core.autoPick(ranked, Store.prefs().lang === 'any' ? 3 : 5); },
  /* Why nothing can start: foreign-only is worth its own words. */
  whyNone: function (ranked, info) {
    var f = 0;
    for (var i = 0; i < ranked.length; i++) if (ranked[i].r.reject === 'not English') f++;
    if (f) return 'No English source found (' + f + ' in other languages). "Choose source" lists them.';
    return 'No source to play. ' + (info.errors.length ? info.errors.join('\n') : ranked.length ? ranked.length + ' sources, none playable here (' + (ranked[0].r.reject || 'filtered') + ')' : 'The addons found nothing for this one.');
  },
  begin: function (meta, video, chain, opt) {
    Play.meta = meta; Play.video = video; Play.chain = chain; Play.ci = 0;
    Play.found = (opt && opt.found) || 0; Play.manual = !!(opt && opt.manual);
    Play.online = null; Subs.clear();
    var p = Store.progress(video ? video.id : meta.id);
    Play.resumeAt = opt && opt.resume !== false && p && p.pos > 30000 && p.dur && p.pos < p.dur * 0.92 ? p.pos : 0;
    Play.active = true;
    document.body.className = 'playing' + (AV.has() ? '' : ' h5');
    $('osdTitle').innerHTML = esc(meta.name);
    $('osdSub').innerHTML = video ? esc(epLabel(video.season, video.episode) + '  ' + (video.name || '')) : '';
    Play.hideUpNext(); Play.prefetched = false; Play.upHidden = false; Play.subTouched = false; Play.sentDone = false;
    Play.openCurrent();
  },
  openCurrent: function () {
    var x = Play.chain[Play.ci];
    Play.B = AV.has() ? AV : H5;
    Play.pos = Play.resumeAt; Play.dur = 0; Play.firstTime = false; Play.paused = false; Play.ending = false; Play.seekTarget = -1; Play.reseeked = false;
    Play.audio = []; Play.text = []; Play.aIdx = -1; Play.tIdx = -1; $('subs').innerHTML = ''; Subs.last = '';
    Play.sub = { k: 'off' }; Play.tracksReady = false; Subs.clear(); Subs.resetRef(); Subs.delay = 0; $('picked').className = 'hidden';
    Play.anchor = { ms: Play.resumeAt, t: now() };
    /* Subtitles for this exact file: each source is a different release, so each gets its own lookup. */
    Play.online = null;
    var sseq = Play.subSeq = (Play.subSeq || 0) + 1;
    Subs.find(Play.meta, Play.video, x.s, function (list) {
      if (sseq !== Play.subSeq) return;
      Play.online = list;
      if (Play.tracksReady) Play.autoSubs();
    });
    $('paused').className = 'hidden';
    $('osdSrc').innerHTML = esc(Streams.summary(x) + (Play.chain.length > 1 ? '  ·  source ' + (Play.ci + 1) + ' of ' + Play.chain.length : ''));
    UI.loading((Play.resumeAt ? 'Resuming at ' + fmt(Play.resumeAt) : 'Starting') + '\n' + Streams.summary(x));
    Play.startedAt = now();
    clearTimeout(Play.watchdog); clearTimeout(Play.trackT);
    /* Nothing playing after 35 seconds: treat it as a failure and move on. */
    Play.watchdog = setTimeout(function () { if (!Play.firstTime) Play.fail('took too long to start'); }, 35000);
    var handlers = {
      ready: function () {
        Play.dur = Play.B.duration();
        Play.pickTracks();
        /* English only: a file whose audio turns out to be all foreign is skipped, unless it was picked by hand. */
        if (Store.prefs().lang !== 'any' && !(Play.manual && Play.ci === 0) && Core.foreignAudio(Play.audio)) { Play.fail('not in English'); return; }
        if (Play.resumeAt && Play.resumeAt < Play.dur - 60000) Play.B.seek(Play.resumeAt, function () { Play.B.play(); });
        else Play.B.play();
      },
      time: function (ms) { Play.onTime(ms); },
      buffering: function (on) { Play.onBuffering(on); },
      ended: function () { Play.onEnded(); },
      error: function (e) { Play.fail(e); },
      /* Built-in subtitles: Samsung sends each line with how long it stays. Some TVs never send the
         "clear", so it's cleared on time here. While online subtitles show, the file's own track is the
         AutoSync reference instead. */
      subtitle: function (text, dur) {
        if (Play.sub.k === 'o') { Subs.addRef(text, +dur || 0); return; }
        if (Play.sub.k !== 't') return;
        clearTimeout(Play.tSubT);
        $('subs').innerHTML = esc(String(text || '').replace(/<[^>]+>/g, ''));
        if (+dur > 0) Play.tSubT = setTimeout(function () { $('subs').innerHTML = ''; }, Math.min(+dur, 15000));
      }
    };
    try { Play.B.open(x.s.url, handlers); } catch (e) { Play.fail('open: ' + e); }
  },
  /* The video clock between Samsung's play-time reports (which come every half second or so). */
  clock: function () {
    var a = Play.anchor || { ms: Play.pos, t: now() };
    if (Play.paused || Play.buffering || !Play.firstTime || Play.seekTarget >= 0) return a.ms;
    return a.ms + Math.min(2000, now() - a.t);
  },
  pickTracks: function () {
    var tracks = Play.B.tracks(), i;
    for (i = 0; i < tracks.length; i++) {
      if (tracks[i].type === 'AUDIO') Play.audio.push(tracks[i]);
      else if (tracks[i].type === 'TEXT') Play.text.push(tracks[i]);
    }
    var want = Core.pickAudioTrack(tracks, Store.prefs().lang);
    /* Only chosen here: applyTracks switches to it once the video is playing. */
    for (i = 0; i < Play.audio.length; i++) if (Play.audio[i].index === want) Play.aIdx = i;
    Play.B.subsOff(true);
    Play.tracksReady = true;
    Play.autoSubs();
  },
  /* Switches the TV to the chosen audio and subtitle tracks. Called when playback really starts and when the
     app comes back to the front; the audio is then checked twice, since a resume or a slow start can undo it. */
  applyTracks: function () {
    var a = Play.audio[Play.aIdx];
    if (Play.audio.length > 1 && a) Play.B.selectTrack('AUDIO', a.index);
    if (Play.sub.k === 't' && Play.text[Play.sub.i]) Play.B.selectTrack('TEXT', Play.text[Play.sub.i].index);
    else if (Play.sub.k === 'o') { var ref = Play.refTrack(); if (ref >= 0) Play.B.selectTrack('TEXT', Play.text[ref].index); }
    clearTimeout(Play.trackT);
    if (Play.audio.length > 1 && a) Play.trackT = setTimeout(function () { Play.checkAudio(2); }, 1500);
  },
  checkAudio: function (left) {
    if (!Play.active || !Play.firstTime) return;
    var a = Play.audio[Play.aIdx], cur = Play.B.current('AUDIO'), i;
    if (!a || cur < 0) return;
    if (cur !== +a.index) {
      if (left > 0) Play.B.selectTrack('AUDIO', a.index);
      /* The TV won't switch: show what's really playing instead of what was asked for. */
      else for (i = 0; i < Play.audio.length; i++) if (+Play.audio[i].index === cur) { Play.aIdx = i; Play.paintKeys(); Play.paintPicked(); }
    }
    if (left > 0) Play.trackT = setTimeout(function () { Play.checkAudio(left - 1); }, 2500);
  },
  /* English subtitles on by default: the file's own English track first, else online English. */
  autoSubs: function () {
    if (!Play.active || Store.get('subs', CFG.subs === 'off' ? 'off' : 'eng') === 'off' || Play.sub.k !== 'off' || Play.subTouched) return;
    for (var i = 0; i < Play.text.length; i++) if (Core.isEnglish(Core.trackLanguage(Play.text[i]))) { Play.setSub({ k: 't', i: i }); return; }
    if (Play.online && Play.online.length) Play.setSub({ k: 'o', n: 0 });
  },
  /* The file's own track to time online subtitles against: English if there is one, else any that isn't
     forced-only or commentary. -1 when the file has none. */
  refTrack: function () {
    var best = -1, bs = -1;
    for (var i = 0; i < Play.text.length; i++) {
      var info = JSON.stringify(Play.text[i].extra_info || Play.text[i]).toLowerCase(), sc = 1;
      if (/forced|commentary|signs/.test(info)) continue;
      if (Core.isEnglish(Core.trackLanguage(Play.text[i]))) sc += 2;
      if (sc > bs) { bs = sc; best = i; }
    }
    return best;
  },
  subOptions: function () {
    var out = [{ k: 'off' }], i;
    /* English only: leave out tracks labelled as another language. */
    var strict = Store.prefs().lang !== 'any';
    for (i = 0; i < Play.text.length; i++) { var l = Core.trackLanguage(Play.text[i]); if (!strict || !l || l === 'und' || Core.isEnglish(l)) out.push({ k: 't', i: i }); }
    for (i = 0; Play.online && i < Play.online.length; i++) out.push({ k: 'o', n: i });
    return out;
  },
  subLabel: function (o) {
    if (!o || o.k === 'off') return 'Off';
    if (o.k === 't') { var l = Core.trackLanguage(Play.text[o.i]); return Core.isEnglish(l) ? 'English' : (l || 'Track ' + (o.i + 1)).toUpperCase(); }
    return 'English (online' + (Play.online.length > 1 ? ' ' + (o.n + 1) : '') + (Subs.synced ? ', synced' : '') + ')';
  },
  setSub: function (o) {
    Play.sub = o; Subs.clear(); $('subs').innerHTML = ''; Subs.last = '';
    clearTimeout(Play.tSubT);
    if (o.k === 't') { Play.B.selectTrack('TEXT', Play.text[o.i].index); Play.B.subsOff(false); }
    else {
      var ref = o.k === 'o' ? Play.refTrack() : -1;
      if (ref >= 0) { Play.B.selectTrack('TEXT', Play.text[ref].index); Play.B.subsOff(false); } else Play.B.subsOff(true);
      Subs.resetRef();
      if (o.k === 'o') Subs.load(Play.online[o.n].url, function () { Subs.delay = Subs.savedDelay(); Play.paintKeys(); Play.paintPicked(); }, function () {
        if (Play.sub === o) { UI.toast('Couldn\'t load those subtitles'); var n = o.n + 1; if (Play.online[n]) Play.setSub({ k: 'o', n: n }); else Play.sub = { k: 'off' }; }
      });
    }
    Play.paintKeys(); Play.paintPicked();
  },
  onTime: function (ms) {
    if (!Play.active) return;
    if (!Play.firstTime && ms > 0) {
      Play.firstTime = true; clearTimeout(Play.watchdog); UI.loading(false); Play.applyTracks(); Play.osd();
      Play.showPicked(); Remote.publish();
      var x = Play.chain[Play.ci];
      if (Play.meta) Store.setLastStream(Play.meta.id, x.s);
    }
    /* Some firmware ignores a seek made before play(): do it again once playback runs. */
    if (Play.resumeAt && !Play.reseeked && Play.firstTime) {
      Play.reseeked = true;
      if (ms < Play.resumeAt - 10000) { Play.B.seek(Play.resumeAt); return; }
    }
    Play.pos = ms;
    Play.anchor = { ms: ms, t: now() };
    Subs.show(ms);
    if (!Play.dur) Play.dur = Play.B.duration();
    if (now() - Play.saveT > 15000) Play.save();
    Play.paintBar();
    var left = Play.dur - ms;
    if (Play.video && Play.dur > 300000 && left < 120000 && !Play.prefetched) Play.prefetchNext();
    Play.lastTick = now();
    /* Card with a countdown for the last 20 seconds, then straight into the next episode. */
    if (Play.video && Play.dur > 120000 && left < 20000 && left > 0 && !Play.upHidden && Store.prefs().autoNext && Core.nextEpisode(Play.meta, Play.video.season, Play.video.episode)) {
      if (!Play.upNext) Play.showUpNext(false);
      var c = Math.max(1, Math.ceil(left / 1000));
      if (c !== Play.upCount) { Play.upCount = c; Play.paintUpNext(); }
    }
  },
  /* Some files never send "ended" on Samsung: if time stops moving right at the end, call it ended. */
  endCheck: function () {
    if (!Play.active || !Play.firstTime || Play.paused || Play.ending || !Play.dur || Play.seekTarget >= 0) return;
    if (Play.pos >= Play.dur - 4000 && now() - (Play.lastTick || 0) > 3000) Play.onEnded();
  },
  onBuffering: function (on) {
    clearTimeout(Play.bufT);
    Play.buffering = !!on; Play.anchor = { ms: Play.pos, t: now() };
    if (!on && Play.chain[Play.ci]) $('osdSrc').innerHTML = esc(Streams.summary(Play.chain[Play.ci]) + (Play.chain.length > 1 ? '  ·  source ' + (Play.ci + 1) + ' of ' + Play.chain.length : ''));
    if (on && Play.firstTime) {
      $('osdSrc').innerHTML = esc('Buffering…');
      Play.bufT = setTimeout(function () { UI.toast('Still buffering. Press Blue to try another source.', 6000); }, 25000);
    }
  },
  /* Failed before it really got going: try the next source. Later: keep the place and say so. */
  fail: function (why) {
    if (!Play.active) return;
    clearTimeout(Play.watchdog);
    var early = !Play.firstTime || Play.pos - Play.resumeAt < 20000;
    if (Play.firstTime && Play.pos > 30000) Play.resumeAt = Play.pos;
    Play.B.stop();
    if (early && Play.ci < Play.chain.length - 1) {
      Play.ci++;
      UI.toast('That source didn\'t play (' + why + '). Trying the next one.', 4000);
      setTimeout(Play.openCurrent, 300);
      return;
    }
    if (!early && Play.ci < Play.chain.length - 1) {
      Play.ci++;
      UI.toast('Playback stopped (' + why + '). Picking up on another source.', 4000);
      setTimeout(Play.openCurrent, 300);
      return;
    }
    Play.close();
    UI.toast('Couldn\'t play this (' + why + '). Try "Choose source" for another one.', 7000);
  },
  onEnded: function () {
    if (!Play.active || Play.ending) return;
    Play.ending = true;
    Play.pos = Play.dur || Play.pos;
    Play.save(true);
    if (Play.video && Store.prefs().autoNext && !Play.upHidden && Core.nextEpisode(Play.meta, Play.video.season, Play.video.episode)) {
      if (Play.upNext) { Play.playNext(); return; }
      Play.showUpNext(true); return;
    }
    Play.close();
  },
  /* Saves progress for the episode and Continue Watching. Finished episodes advance the entry. */
  save: function (finished) {
    if (!Play.meta || !Play.firstTime && !finished) return;
    Play.saveT = now();
    var m = Play.meta, v = Play.video, vid = v ? v.id : m.id, dur = Play.dur || 0, pos = Play.pos || 0;
    var done = finished || (dur && pos > dur * 0.92);
    Store.setProgress(vid, done ? dur : pos, dur);
    Account.queue(m, v, pos, dur, done && !Play.sentDone);
    if (done) Play.sentDone = true;
    var hidden = Store.get('hidden', {}); if (hidden[m.id]) { delete hidden[m.id]; Store.set('hidden', hidden); }
    var base = { id: m.id, type: m.type, name: m.name, poster: m.poster, background: m.background, logo: m.logo, description: m.description, t: now() };
    if (!v) {
      if (done) Store.dropCw(m.id);
      else { base.pos = pos; base.dur = dur; Store.saveCw(base); }
      return;
    }
    if (done) {
      var n = Core.nextEpisode(m, v.season, v.episode);
      if (!n) { Store.dropCw(m.id); return; }
      base.videoId = n.id; base.season = n.season; base.episode = n.episode; base.epName = n.name; base.pos = 0; base.dur = 0;
    } else { base.videoId = v.id; base.season = v.season; base.episode = v.episode; base.epName = v.name; base.pos = pos; base.dur = dur; }
    Store.saveCw(base);
  },
  prefetchNext: function () {
    Play.prefetched = true;
    var n = Core.nextEpisode(Play.meta, Play.video.season, Play.video.episode);
    if (n) Streams.fetch(Play.meta, n, function () {}, { prev: Play.chain[Play.ci].s });
  },
  showUpNext: function (atEnd) {
    var n = Core.nextEpisode(Play.meta, Play.video.season, Play.video.episode);
    if (!n) return;
    Play.upNext = n; Play.upCount = atEnd ? 5 : Math.max(1, Math.ceil((Play.dur - Play.pos) / 1000));
    Play.paintUpNext();
    clearInterval(Play.upTimer);
    if (atEnd) Play.upTimer = setInterval(function () {
      Play.upCount--; Play.paintUpNext();
      if (Play.upCount <= 0) { clearInterval(Play.upTimer); Play.playNext(); }
    }, 1000);
  },
  paintUpNext: function () {
    var n = Play.upNext;
    $('upnext').innerHTML = (Play.upCount > 0 ? '<span class="cd">' + Play.upCount + '</span>' : '') + 'Next episode<b>' + esc(epLabel(n.season, n.episode) + '  ' + n.name) + '</b><span class="go">OK  Play now</span>&nbsp;&nbsp; Back  Hide';
    $('upnext').className = '';
  },
  hideUpNext: function () { clearInterval(Play.upTimer); Play.upNext = null; $('upnext').className = 'hidden'; },
  playNext: function () {
    var n = Play.upNext || Core.nextEpisode(Play.meta, Play.video.season, Play.video.episode);
    if (!n) { Play.close(); return; }
    if (!Play.ending) { Play.pos = Play.dur || Play.pos; Play.save(true); }
    var meta = Play.meta, prev = Play.chain[Play.ci].s;
    Play.hideUpNext(); Play.B.stop(); Play.active = false;
    UI.loading('Next episode\n' + epLabel(n.season, n.episode) + '  ' + n.name);
    var seq = Play.seq = (Play.seq || 0) + 1;
    Streams.fetch(meta, n, function (ranked, info) {
      if (seq !== Play.seq) return;
      var chain = Play.pickAny(ranked);
      if (!chain.length) { Play.close(); UI.toast(epLabel(n.season, n.episode) + ': ' + Play.whyNone(ranked, info), 7000); return; }
      Play.begin(meta, n, chain, { resume: false, found: Play.countPlayable(ranked) });
    }, { prev: prev });
  },
  close: function () {
    if (Play.firstTime && !Play.ending) Play.save();
    clearTimeout(Play.watchdog); clearTimeout(Play.bufT); clearTimeout(Play.osdT); clearTimeout(Play.seekT);
    Play.hideUpNext();
    if (Play.B) Play.B.stop();
    Play.active = false; Play.seq = (Play.seq || 0) + 1;
    document.body.className = ''; $('osd').className = 'hidden'; $('subs').style.bottom = ''; $('paused').className = 'hidden'; $('subs').innerHTML = '';
    Subs.clear(); Play.subSeq = (Play.subSeq || 0) + 1; Play.pickedOn = false; $('picked').className = 'hidden';
    UI.loading(false);
    Account.flush();
    Home.refreshCw(); Detail.refresh();
    Remote.publish();
  },
  osd: function (stay) {
    $('osd').className = ''; $('subs').style.bottom = '380px'; clearTimeout(Play.osdT);
    Play.paintKeys(); Play.paintBar();
    if (!stay && !Play.paused) Play.osdT = setTimeout(function () { if (!Play.paused && Play.seekTarget < 0) { $('osd').className = 'hidden'; $('subs').style.bottom = ''; } }, 4500);
  },
  paintBar: function () {
    if ($('osd').className) return;
    var d = Play.dur || 1, p = Play.seekTarget >= 0 ? Play.seekTarget : Play.pos;
    $('osdFill').style.width = Math.min(100, Play.pos / d * 100) + '%';
    var sk = $('osdSeek'); if (Play.seekTarget >= 0) { sk.style.display = 'block'; sk.style.left = Math.min(100, p / d * 100) + '%'; } else sk.style.display = 'none';
    $('osdPos').innerHTML = fmt(p) + (Play.seekTarget >= 0 ? '  (' + (Play.seekTarget >= Play.pos ? '+' : '-') + fmt(Math.abs(Play.seekTarget - Play.pos)) + ')' : '');
    $('osdLeft').innerHTML = Play.dur ? '-' + fmt(Play.dur - p) : '';
  },
  /* "Best source picked: 1080p · 2.1 GB · English audio" so it's clear what's playing and why. */
  showPicked: function () {
    clearTimeout(Play.pickedT);
    Play.pickedOn = true; Play.paintPicked();
    Play.pickedT = setTimeout(function () { Play.pickedOn = false; $('picked').className = 'hidden'; }, 8000);
  },
  paintPicked: function () {
    if (!Play.pickedOn || !Play.chain[Play.ci]) return;
    var x = Play.chain[Play.ci], r = x.r, line = [Streams.quality(r)], sz = Streams.size(r);
    if (sz) line.push(sz);
    var at = Play.aIdx >= 0 && Play.audio[Play.aIdx] ? Core.trackLanguage(Play.audio[Play.aIdx]) : '';
    /* Go by the track that's playing; the file's name only counts when the TV doesn't name a language. */
    if (Core.isEnglish(at) || (!at && r.lang === 'en')) line.push('English audio');
    else if (at) line.push(at.toUpperCase() + ' audio');
    if (Play.sub.k !== 'off') line.push(Play.subLabel(Play.sub) + ' subtitles');
    var name = String(x.s.name || '').split('\n')[0].replace(/\[[^\]]*\]\s*/g, '') || x.s._host || '';
    var small = [name];
    if (r.cache === 'cached') small.push('ready to play');
    if (Play.found > 1) small.push('picked from ' + Play.found + ' sources');
    var title = Play.manual && Play.ci === 0 ? 'Playing your pick' : Play.ci > 0 ? 'Switched to the next best source' : 'Best source picked';
    $('picked').innerHTML = '<b>&#10003;&nbsp; ' + title + '</b><div class="l1">' + esc(line.join('  ·  ')) + '</div><div class="l2">' + esc(small.join('  ·  ')) + '</div>';
    $('picked').className = '';
  },
  paintKeys: function () {
    var a = Play.aIdx >= 0 && Play.audio[Play.aIdx] ? (Core.trackLanguage(Play.audio[Play.aIdx]) || 'track ' + (Play.aIdx + 1)).toUpperCase() : 'Default';
    var t = Play.subLabel(Play.sub);
    $('osdKeys').innerHTML = '&#9664; &#9654; skip 10s &nbsp; OK pause' +
      (Play.audio.length > 1 ? '<span class="key y"></span>Audio: ' + esc(a) : '') +
      (Play.subOptions().length > 1 ? '<span class="key g"></span>Subtitles: ' + esc(t) + (Play.sub.k === 'o' ? ' &nbsp;&#9660; timing' : '') : '') +
      '<span class="key b"></span>Other source' + (Play.video ? '<span class="key r"></span>Next episode' : '');
  },
  /* Nuvio's pause screen: "You're watching", the title (logo when there is one), episode, description. */
  paintPaused: function () {
    var m = Play.meta || {}, v = Play.video, h = '<div class="pz-tag"><span class="pz-icon"><i></i><i></i></span>Paused  ·  You\'re watching</div>';
    h += '<div class="pz-title" id="pzTitle">' + esc(m.name || '') + '</div>';
    var meta = [];
    if (m.releaseInfo || m.year) meta.push(String(m.releaseInfo || m.year).slice(0, 4));
    if (v) meta.push(epLabel(v.season, v.episode));
    if (Play.dur) meta.push(fmt(Math.max(0, Play.dur - Play.pos)) + ' left');
    h += '<div class="pz-meta">' + esc(meta.join('  ·  ')) + '</div>';
    if (v && v.name) h += '<div class="pz-ep">' + esc(v.name) + '</div>';
    var d = (v && (v.overview || v.description)) || m.description || '';
    if (d) h += '<div class="pz-desc">' + esc(d) + '</div>';
    $('pzInfo').innerHTML = h;
    /* The title's logo when it loads, the name in text until then (or if it doesn't). */
    if (m.logo) { var img = new Image(); img.className = 'pz-logo'; img.onload = function () { var t = $('pzTitle'); if (t && Play.paused) t.parentNode.replaceChild(img, t); }; img.src = m.logo; }
    /* The "best source picked" card and the timing panel make way; the player's own clock stays. */
    Play.pickedOn = false; Play.timingOn = false; $('picked').className = 'hidden';
    $('paused').className = '';
    clearTimeout(Play.pzT);
    Play.pzT = setTimeout(function () { if (Play.paused) $('paused').className = 'info'; }, App.lite ? 0 : 60);
  },
  togglePause: function () {
    Play.anchor = { ms: Play.clock(), t: now() };
    if (Play.paused) { Play.B.play(); Play.paused = false; clearTimeout(Play.pzT); $('paused').className = 'hidden'; Play.osd(); }
    else { Play.B.pause(); Play.paused = true; Play.paintPaused(); Play.osd(true); Play.save(); Account.flush(); }
    Remote.publish();
  },
  /* Presses add up, and one seek runs after a short pause: fewer seeks, less stutter. */
  nudge: function (dir) {
    if (!Play.firstTime) return;
    var base = Play.seekTarget >= 0 ? Play.seekTarget : Play.pos;
    Play.seekStep = Play.seekTarget >= 0 ? Math.min(Play.seekStep + 1, 12) : 1;
    var step = Play.seekStep > 6 ? 60000 : Play.seekStep > 3 ? 30000 : 10000;
    Play.seekTarget = Math.max(0, Math.min((Play.dur || 1e12) - 5000, base + dir * step));
    Play.osd(true);
    clearTimeout(Play.seekT);
    Play.seekT = setTimeout(function () {
      var target = Play.seekTarget; Play.seekTarget = -1; Play.pos = target;
      Play.seekedAt = now(); Play.anchor = { ms: target, t: now() };
      Play.B.seek(target); Play.osd();
    }, 800);
  },
  cycleAudio: function () {
    if (Play.audio.length < 2) { UI.toast('This file has one audio track'); return; }
    Play.aIdx = (Play.aIdx + 1) % Play.audio.length;
    if (Play.firstTime) Play.applyTracks();
    Play.osd();
  },
  cycleSubs: function () {
    var opts = Play.subOptions(), cur = 0, i;
    if (opts.length < 2) { UI.toast(Play.online === null ? 'Still looking for subtitles' : 'No subtitles found for this one'); return; }
    for (i = 0; i < opts.length; i++) if (opts[i].k === Play.sub.k && opts[i].i === Play.sub.i && opts[i].n === Play.sub.n) cur = i;
    var next = opts[(cur + 1) % opts.length];
    Play.subTouched = true;
    Play.setSub(next);
    Store.set('subs', next.k === 'off' ? 'off' : 'eng');
    UI.toast('Subtitles: ' + Play.subLabel(next), 2500);
    Play.osd();
  },
  otherSource: function () {
    var meta = Play.meta, video = Play.video;
    Play.close();
    Sources.open(meta, video);
  },
  key: function (k) {
    if (Play.upNext) {
      if (k === KEY.ENTER) { Play.playNext(); return; }
      if (k === KEY.BACK || k === KEY.ESC || k === KEY.BKSP) { if (Play.ending) { Play.close(); App.focusScreen(App.top()); } else { Play.hideUpNext(); Play.upHidden = true; } return; }
    }
    if (Play.timingOn) {
      if (k === KEY.LEFT) { Play.timing(-250); return; }
      if (k === KEY.RIGHT) { Play.timing(250); return; }
      if (k === KEY.ENTER || k === KEY.BACK || k === KEY.ESC || k === KEY.BKSP || k === KEY.UP || k === KEY.DOWN) { Play.timingDone(); return; }
    }
    if (k === KEY.BACK || k === KEY.ESC || k === KEY.BKSP || k === KEY.STOP) { Play.close(); App.focusScreen(App.top()); return; }
    if (!Play.firstTime) return;
    if (k === KEY.ENTER || k === KEY.PLAYPAUSE) Play.togglePause();
    else if (k === KEY.PLAY) { if (Play.paused) Play.togglePause(); }
    else if (k === KEY.PAUSE) { if (!Play.paused) Play.togglePause(); }
    else if (k === KEY.LEFT || k === KEY.RW) Play.nudge(-1);
    else if (k === KEY.RIGHT || k === KEY.FF) Play.nudge(1);
    else if (k === KEY.YELLOW) Play.cycleAudio();
    else if (k === KEY.GREEN) Play.cycleSubs();
    else if (k === KEY.BLUE) Play.otherSource();
    else if (k === KEY.RED || k === KEY.CHUP) { if (Play.video && Core.nextEpisode(Play.meta, Play.video.season, Play.video.episode)) { Play.upNext = null; Play.playNext(); } }
    else if (k === KEY.DOWN && Play.sub.k !== 'off') Play.timing(0);
    else Play.osd();
  },
  /* Subtitle timing: Down opens it, Left/Right move the subtitles 0.25 s, OK or Back closes. */
  timing: function (by) {
    if (Play.sub.k === 't') { UI.toast('These subtitles are part of the file, so they\'re already timed to it', 3500); return; }
    if (by) Subs.setDelay(Subs.delay + by);
    Play.timingOn = true; clearTimeout(Play.timingT);
    var d = Subs.delay, auto = Subs.synced ? 'AutoSync ' + (Subs.off >= 0 ? '+' : '−') + (Math.abs(Subs.off) / 1000).toFixed(1) + ' s' + (Subs.scale !== 1 ? ', frame rate fixed' : '') + '  ·  ' : '';
    $('picked').innerHTML = '<b>Subtitle timing: ' + (d === 0 ? 'as is' : (d > 0 ? 'later ' : 'earlier ') + (Math.abs(d) / 1000).toFixed(2) + ' s') + '</b><br>' + esc(auto) + '&#9664; earlier &nbsp; &#9654; later &nbsp; OK done';
    $('picked').className = 'timing';
    Play.timingT = setTimeout(Play.timingDone, 7000);
  },
  timingDone: function () { Play.timingOn = false; clearTimeout(Play.timingT); $('picked').className = 'hidden'; },
};

/* ---------------------------------------------------------------- search */
var Search = {
  keys: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890'.split('').concat(['SPACE', 'DELETE', 'CLEAR']), f: 0, q: '', COLS: 12, zone: 'keys', rows: null, timer: null, seq: 0,
  init: function () { Search.rows = new Rows('sRows', null); },
  open: function () { Search.zone = 'keys'; Search.paint(); Search.rows.paint(false); Search.phoneQr(); },
  /* Scan with the phone camera and type there: the letters show up here as she types. */
  phoneQr: function () {
    if (!Remote.on()) { $('sPhone').innerHTML = ''; return; }
    if (Search.qrDone) return;
    Search.qrDone = true;
    $('sPhone').innerHTML = SignIn.qr(Remote.link() + '&type=1', 5) + '<b>Type on your phone</b><br>Scan this with the phone camera, then type. It shows up here.';
  },
  /* From the phone remote: the whole text so far. */
  fromPhone: function (q) {
    if (App.top() !== 'search') { if (Play.active) return; App.goTab('search'); }
    Search.q = String(q || '').toUpperCase().slice(0, 60);
    $('sPhone').className = 'live';
    Search.paint(); Search.type();
  },
  paint: function () {
    $('sQuery').innerHTML = esc(Search.q);
    var h = '';
    for (var i = 0; i < Search.keys.length; i++) {
      var key = Search.keys[i];
      h += '<span class="k' + (key.length > 1 ? ' w' : '') + (Search.zone === 'keys' && Top.f < 0 && i === Search.f ? ' focus' : '') + '">' + (key === 'SPACE' ? 'Space' : key === 'DELETE' ? 'Delete' : key === 'CLEAR' ? 'Clear' : key) + '</span>' + ((i + 1) % Search.COLS === 0 ? '<br>' : '');
    }
    $('sKeys').innerHTML = h;
    $('sHint').innerHTML = Search.q.length < 2 ? 'Type a title. Results show up below as you type.' : 'Down to the results.';
  },
  type: function () {
    clearTimeout(Search.timer);
    if (Search.q.length < 2) { Search.rows.set([]); return; }
    Search.timer = setTimeout(Search.run, 650);
  },
  run: function () {
    var q = Search.q, seq = ++Search.seq, got = { movie: null, series: null }, left = 2;
    var finish = function () { if (--left || seq !== Search.seq) return; Search.rows.set([{ title: 'Movies', items: got.movie || [] }, { title: 'Series', items: got.series || [] }]); Search.rows.paint(Search.zone === 'rows'); if (!Search.rows.rows.length) $('sHint').innerHTML = 'Nothing found for "' + esc(q) + '".'; };
    var types = ['movie', 'series'];
    for (var i = 0; i < 2; i++) (function (t) {
      Net.json(trimAddon(CFG.metaAddon) + '/catalog/' + t + '/top/search=' + encodeURIComponent(q) + '.json', function (j) {
        var m = (j.metas || []).slice(0, 25); for (var k = 0; k < m.length; k++) if (!m[k].type) m[k].type = t; got[t] = m; finish();
      }, function () { finish(); });
    })(types[i]);
  },
  key: function (k) {
    if (Search.zone === 'rows') {
      var r = Search.rows.key(k);
      if (r === 'up') { Search.rows.blur(); Search.zone = 'keys'; Search.paint(); }
      else if (r === 'enter') { var it = Search.rows.cur(); if (it) Detail.open(it); }
      return;
    }
    var n = Search.keys.length, C = Search.COLS;
    if (k === KEY.LEFT) { if (Search.f % C > 0) Search.f--; }
    else if (k === KEY.RIGHT) { if (Search.f < n - 1 && (Search.f + 1) % C) Search.f++; }
    else if (k === KEY.UP) { if (Search.f >= C) Search.f -= C; else { Top.enter('search'); Search.paint(); return; } }
    else if (k === KEY.DOWN) {
      if (Search.f + C < n) Search.f += C;
      else if (Search.rows.rows.length) { Search.zone = 'rows'; Search.paint(); Search.rows.paint(); return; }
      else if (Math.floor(Search.f / C) < Math.floor((n - 1) / C)) Search.f = n - 1;
    }
    else if (k === KEY.ENTER) {
      var key = Search.keys[Search.f];
      if (key === 'SPACE') Search.q += ' '; else if (key === 'DELETE') Search.q = Search.q.slice(0, -1); else if (key === 'CLEAR') Search.q = ''; else Search.q += key.toLowerCase();
      Search.type();
    }
    else if (k === KEY.RED) { Search.q = Search.q.slice(0, -1); Search.type(); }
    else if (k >= 48 && k <= 57) { Search.q += String.fromCharCode(k); Search.type(); }
    else if (k >= 65 && k <= 90) { Search.q += String.fromCharCode(k).toLowerCase(); Search.type(); }
    Search.paint();
  }
};

/* ---------------------------------------------------------------- settings */
var Settings = {
  f: 0, items: [],
  build: function () {
    var p = Store.prefs();
    Settings.items = [];
    if (Account.on()) {
      Settings.items.push({ id: 'acct', label: 'Nuvio account', value: (Account.s.email || 'Signed in') + '  ·  Sign out' });
      Settings.items.push({ id: 'prof', label: 'Profile', value: Account.profileName() });
      Settings.items.push({ id: 'sync', label: 'Sync Continue Watching now', value: Account.lastPull ? 'Last: ' + Settings.ago(Account.lastPull) : '' });
    } else Settings.items.push({ id: 'signin', label: 'Nuvio account', value: 'Sign in to share Continue Watching with Nuvio' });
    if (Remote.base()) Settings.items.push({ id: 'remote', label: 'Phone remote', value: Remote.on() ? 'Show the code for your phone' : 'Off' });
    Settings.items = Settings.items.concat([
      { id: 'res', label: 'Best quality to pick', value: p.maxRes >= 2160 ? '4K' : '1080p' },
      { id: 'lang', label: 'Audio language', value: p.lang === 'any' ? 'Any' : 'English only' },
      { id: 'next', label: 'Play the next episode automatically', value: p.autoNext ? 'On' : 'Off' },
      { id: 'subs', label: 'English subtitles', value: Store.get('subs', CFG.subs === 'off' ? 'off' : 'eng') === 'off' ? 'Off' : 'On' },
      { id: 'clear', label: 'Clear Continue Watching', value: Store.cw().length + (Store.cw().length === 1 ? ' title' : ' titles') },
      { id: 'anim', label: 'Animations', value: App.lite ? 'Off (faster on older TVs)' : 'On' },
      { id: 'reload', label: 'Reload home rows', value: '' }
    ]);
    if (window.Boot && Boot.fromBundle) Settings.items.push({ id: 'version', label: 'Version ' + CFG.version + ' (updated itself)', value: 'Problems? Press OK to go back to ' + CFG.installedVersion });
    if (Update.ready) Settings.items.unshift({ id: 'restart', label: 'Nuvio Basic ' + Update.ready + ' is downloaded', value: 'Press OK to switch to it now' });
    else if (Update.latest) Settings.items.unshift({ id: 'update', label: 'Update ready: Nuvio Basic ' + Update.latest, value: window.Boot && Boot.busy ? 'Downloading…' : 'How to install' });
  },
  open: function () { Settings.build(); if (Settings.f >= Settings.items.length) Settings.f = 0; Settings.paint(); },
  ago: function (t) { var m = Math.round((now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; },
  /* The phone remote's link as a QR code, plus the link itself for typing. */
  showRemote: function () {
    var link = Remote.link();
    $('setInfo').innerHTML = '<div class="rq">' + SignIn.qr(link, 6) + '<div><b>Phone remote</b><br>Scan this with the iPhone camera, then tap <i>Share → Add to Home Screen</i>.<br>' +
      'From the phone: play a show, continue where you left off, pause, skip or stop.<br><span class="lnk">' + esc(link) + '</span></div></div>';
  },
  paint: function (focused) {
    var h = '';
    for (var i = 0; i < Settings.items.length; i++) {
      var x = Settings.items[i];
      h += '<div class="set' + (focused !== false && Top.f < 0 && i === Settings.f ? ' focus' : '') + '">' + esc(x.label) + '<b>' + esc(x.value) + '</b></div>';
    }
    $('setList').innerHTML = h;
    $('setList').style.transform = 'translate3d(0,' + (-Math.max(0, Settings.f - 5) * 98) + 'px,0)';
    var hosts = []; for (var a = 0; a < CFG.streamAddons.length; a++) hosts.push(hostOf(CFG.streamAddons[a]));
    $('setInfo').innerHTML = '';
    $('setList').innerHTML = h + '<div class="setfoot">' + (Account.on() ? 'Continue Watching is shared with Nuvio on your other devices (' + esc(Account.profileName()) + '). What plays next is always picked here, from the show\'s own episode list.<br>' : '') + 'Sources: ' + esc(hosts.join(', ') || 'none set') + '<br>Set up by TV Setup' + (CFG.builtAt ? ' on ' + esc(CFG.builtAt) : '') + '. To change addons, edit them in TV Setup on your phone and run Samsung setup again.<br>Nuvio Basic ' + esc(CFG.version || '') + '</div>';
  },
  key: function (k) {
    if (k === KEY.UP) { if (Settings.f > 0) Settings.f--; else { Top.enter('settings'); Settings.paint(false); return; } }
    else if (k === KEY.DOWN && Settings.f < Settings.items.length - 1) Settings.f++;
    else if (k === KEY.ENTER) {
      var id = Settings.items[Settings.f].id, p = Store.prefs();
      if (id === 'signin') { SignIn.open(); return; }
      if (id === 'acct') { Account.signOut(); UI.toast('Signed out of Nuvio on this TV'); }
      else if (id === 'prof') Account.nextProfile();
      else if (id === 'sync') { UI.toast('Syncing…', 2000); Account.flush(); Account.pull(function (ok, e) { UI.toast(ok ? 'Continue Watching is up to date' : 'Couldn\'t sync (' + e + ')'); if (App.top() === 'settings') Settings.open(); }); }
      else if (id === 'remote') { Settings.paint(); Settings.showRemote(); return; }
      else if (id === 'anim') { App.lite = !App.lite; Store.set('lite', App.lite); Store.set('liteSet', true); App.applyLite(); Home.rows.byKey = null; Home.draw(null, true); }
      else if (id === 'res') Store.setPref('maxRes', p.maxRes >= 2160 ? 1080 : 2160);
      else if (id === 'lang') Store.setPref('lang', p.lang === 'any' ? 'en' : 'any');
      else if (id === 'next') Store.setPref('autoNext', !p.autoNext);
      else if (id === 'subs') Store.set('subs', Store.get('subs', CFG.subs === 'off' ? 'off' : 'eng') === 'off' ? 'eng' : 'off');
      else if (id === 'restart') { Account.flush(); Boot.restart(); return; }
      else if (id === 'version') { UI.toast('Going back to Nuvio Basic ' + CFG.installedVersion + '…'); setTimeout(Boot.reset, 800); return; }
      else if (id === 'update') UI.toast('On the phone: open TV Setup, tap this TV, then run Samsung setup. Continue Watching stays.', 10000);
      else if (id === 'clear') { Store.set('cw', []); Home.refreshCw(); UI.toast('Continue Watching cleared'); }
      else if (id === 'reload') { Streams.cache = {}; Home.load(); UI.toast('Reloading'); }
      Streams.cache = {};
      Settings.build();
    }
    Settings.paint();
  }
};

/* ---------------------------------------------------------------- app shell */
var App = {
  stack: ['home'], exitArmed: 0, lite: false,
  /* Older TVs (2017-2018) get no animations: transitions cost more there than they're worth. */
  applyLite: function () { document.documentElement.className = App.lite ? 'lite' : ''; },
  /* 2020 and older Samsungs (Tizen 5.5 and below, Chromium 69 or older) get lite mode by default. */
  oldTv: function () { var ua = navigator.userAgent, m = /Chrome\/(\d+)/.exec(ua), t = /Tizen (\d+)\.(\d+)/.exec(ua); return !!(m && +m[1] < 76) || !!(t && (+t[1] < 6)); },
  lastKey: 0,
  top: function () { return App.stack[App.stack.length - 1]; },
  push: function (id) { App.stack.push(id); UI.show(id); },
  pop: function () {
    if (App.stack.length <= 1) return false;
    App.stack.pop(); UI.show(App.top()); App.focusScreen(App.top());
    return true;
  },
  goTab: function (id) {
    App.stack = [id]; UI.show(id);
    App.focusScreen(id);
  },
  focusScreen: function (id) {
    if (id === 'home') Home.rows.rows.length ? Home.rows.paint() : null;
    else if (id === 'search') Search.open();
    else if (id === 'settings') Settings.open();
    else if (id === 'detail') Detail.paint();
    else if (id === 'sources') Sources.paint();
    else if (id === 'signin') SignIn.paint();
  },
  exit: function () {
    try { tizen.application.getCurrentApplication().exit(); } catch (e) { UI.toast('Bye'); }
  },
  keys: function () {
    try {
      var names = ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaFastForward', 'MediaRewind',
        'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue', 'ChannelUp', 'ChannelDown',
        '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
      if (tizen.tvinputdevice.registerKeyBatch) tizen.tvinputdevice.registerKeyBatch(names);
      else for (var i = 0; i < names.length; i++) try { tizen.tvinputdevice.registerKey(names[i]); } catch (e) {}
    } catch (e) {}
  },
  onKey: function (ev) {
    var k = ev.keyCode;
    App.lastKey = now();
    if (k === KEY.LEFT || k === KEY.RIGHT || k === KEY.UP || k === KEY.DOWN || k === KEY.BKSP) ev.preventDefault();
    if (k === KEY.EXIT) { if (Play.active) Play.close(); return; }
    if (Play.active) { Play.key(k); return; }
    if ($('loading').className === '' ) { if (k === KEY.BACK || k === KEY.ESC) { Play.seq++; UI.loading(false); } return; }
    if (Top.f >= 0) {
      if (k === KEY.BACK || k === KEY.ESC) { var b = Top.back; Top.leave(); App.focusScreen(b); return; }
      Top.key(k); return;
    }
    var top = App.top();
    if (top === 'signin' && (k === KEY.BACK || k === KEY.ESC || k === KEY.BKSP)) { Account.stopLogin(); App.pop(); return; }
    if (k === KEY.BACK || k === KEY.ESC || (k === KEY.BKSP && top !== 'search')) {
      if (top === 'detail' && Detail.back()) return;
      if (App.pop()) return;
      if (top !== 'home') { App.goTab('home'); return; }
      if (now() - App.exitArmed < 2500) { App.exit(); return; }
      App.exitArmed = now(); UI.toast('Press Back again to exit');
      return;
    }
    if (k === KEY.BLUE && top === 'home') { App.goTab('search'); return; }
    if (top === 'home') Home.key(k);
    else if (top === 'detail') Detail.key(k);
    else if (top === 'search') { if (k === KEY.BKSP) { Search.q = Search.q.slice(0, -1); Search.type(); Search.paint(); } else Search.key(k); }
    else if (top === 'sources') Sources.key(k);
    else if (top === 'settings') Settings.key(k);
    else if (top === 'signin') SignIn.key(k);
  },
  init: function () {
    /* "liteSet" = she chose it in Settings; otherwise go by the TV (older builds saved no choice). */
    App.lite = Store.get('liteSet', false) ? Store.get('lite', false) : App.oldTv(); App.applyLite();
    App.keys();
    Home.init(); Search.init();
    document.addEventListener('keydown', App.onKey);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { App.hiddenAt = now(); Account.flush(); }
      else if (Update.resume(now() - (App.hiddenAt || now()))) return;
      else if (Account.on() && now() - Account.lastPull > 60000 && !Play.active) Account.pull();
      if (!Play.active) return;
      if (document.hidden) { Play.save(); Play.B.suspend(); }
      else { Play.B.restore(); if (Play.firstTime) setTimeout(function () { if (Play.active) Play.applyTracks(); }, 1000); }
    });
    UI.clock(); setInterval(UI.clock, 15000);
    setTimeout(Update.check, 30000); setInterval(function () { if (!Play.active) Update.check(); }, 6 * 3600000);
    /* This copy started fine: tell the loader, so it won't fall back to the installed one. */
    if (window.Boot) setTimeout(Boot.ok, 20000);
    if (window.Boot && Boot.fromBundle && Store.get('ranVer', '') !== CFG.version) setTimeout(function () { UI.toast('Nuvio Basic updated to ' + CFG.version, 5000); }, 2500);
    Store.set('ranVer', CFG.version);
    setInterval(Play.endCheck, 1000);
    UI.show('home');
    Home.load();
    Account.init();
    Remote.start();
  }
};

window.onload = App.init;
