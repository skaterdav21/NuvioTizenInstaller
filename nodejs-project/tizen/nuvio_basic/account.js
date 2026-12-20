/*
 * Nuvio Basic: Nuvio account sync, title info cache, and the phone remote.
 * Loaded before app.js; everything here runs after app.js has defined Store, Net, UI, Home, Detail, Play.
 * ES5 only (2017 Samsung TVs run Chromium 47).
 *
 * Account: the same Nuvio account Nuvio Classic signs into. Basic reads her watch progress from it (so
 * Continue Watching matches) and writes its own progress back, but every decision about what plays
 * (next episode, which source) is made here from the show's own episode list.
 */
/* global CFG, Core, Store, Net, UI, Home, Detail, Play, App, Settings, Search, Subs, esc, now, epLabel, trimAddon, qrcode, KEY */

var NUVIO = {
  url: 'https://api.nuvio.tv',
  anon: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzgxNTIxMzQ2LCJleHAiOjE5MzkyMDEzNDZ9.tmQaj682pwzehpqlgCDMnySOqiUvpgRbrE43T4VJpDI',
  loginBase: 'https://nuvio.tv/tv-login'
};

function uuid() {
  var d = now(), s = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
  return s.replace(/[xy]/g, function (c) {
    var r = (d + Math.random() * 16) % 16 | 0; d = Math.floor(d / 16);
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

function jwtPayload(t) {
  try {
    var p = String(t).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    while (p.length % 4) p += '=';
    return JSON.parse(decodeURIComponent(escape(atob(p))));
  } catch (e) { return {}; }
}

/* ---------------------------------------------------------------- title info cache */
/* Name, poster and episode list for titles that come from the account (watched on another device).
   Cinemeta answers are big for long shows, so one fetch at a time and the result is kept small. */
var Meta = {
  mem: {}, wait: {}, queue: [], busy: false,
  img: function (kind, id) {
    var size = kind === 'poster' ? 'small' : 'medium';
    return /^tt\d+$/.test(id) ? 'https://images.metahub.space/' + kind + '/' + size + '/' + id + '/img' : '';
  },
  cached: function (id) {
    if (Meta.mem[id]) return Meta.mem[id];
    var all = Store.get('mc', {});
    return all[id] || null;
  },
  remember: function (m) {
    var all = Store.get('mc', {}), keys = [], k;
    all[m.id] = { id: m.id, type: m.type, name: m.name, poster: m.poster || Meta.img('poster', m.id), background: m.background || Meta.img('background', m.id),
      logo: m.logo || '', description: String(m.description || '').slice(0, 400), t: now() };
    for (k in all) if (all.hasOwnProperty(k)) keys.push(k);
    if (keys.length > 150) { keys.sort(function (a, b) { return all[a].t - all[b].t; }); for (var i = 0; i < keys.length - 150; i++) delete all[keys[i]]; }
    Store.set('mc', all);
  },
  /* cb(meta with videos) or cb(null). Full metas stay in memory for this session only. */
  get: function (type, id, cb) {
    if (Meta.mem[id] && Meta.mem[id].videos) { cb(Meta.mem[id]); return; }
    if (Meta.wait[id]) { Meta.wait[id].push(cb); return; }
    Meta.wait[id] = [cb];
    Meta.queue.push({ type: type, id: id });
    Meta.next();
  },
  next: function () {
    if (Meta.busy || !Meta.queue.length) return;
    var job = Meta.queue.shift();
    Meta.busy = true;
    var done = function (m) {
      Meta.busy = false;
      var list = Meta.wait[job.id] || []; delete Meta.wait[job.id];
      if (m) { if (!m.type) m.type = job.type; Meta.mem[job.id] = m; Meta.remember(m); }
      for (var i = 0; i < list.length; i++) try { list[i](m || null); } catch (e) {}
      setTimeout(Meta.next, 30);
    };
    Net.json(trimAddon(CFG.metaAddon) + '/meta/' + job.type + '/' + job.id + '.json', function (j) { done(j && j.meta); }, function () { done(null); }, 20000);
  }
};

/* ---------------------------------------------------------------- account */
var Account = {
  s: null, refreshing: null, pending: {}, pushT: null, pullT: null, lastPull: 0, profiles: [], login: null,

  cfg: function () { var n = CFG.nuvio || {}; return { url: n.url || NUVIO.url, anon: n.anon || NUVIO.anon, loginBase: n.loginBase || NUVIO.loginBase }; },
  on: function () { return !!(Account.s && Account.s.r); },
  profile: function () { return Store.get('profile', (CFG.nuvio && CFG.nuvio.profile) || 1); },
  profileName: function () {
    for (var i = 0; i < Account.profiles.length; i++) if (Account.profiles[i].i === Account.profile()) return Account.profiles[i].name;
    return Account.profile() === 1 ? 'Main profile' : 'Profile ' + Account.profile();
  },
  clientId: function () { var c = Store.get('cid', ''); if (!c) { c = uuid(); Store.set('cid', c); } return c; },

  init: function () {
    Account.s = Store.get('sess', null);
    /* TV Setup can sign in on the phone and hand over a session. Used once; after that the TV keeps its own. */
    var seed = CFG.nuvio && CFG.nuvio.refresh;
    if (seed && Store.get('seedUsed', '') !== seed) {
      Store.set('seedUsed', seed);
      Account.s = { a: '', r: seed, exp: 0, email: CFG.nuvio.email || '' };
      Store.set('sess', Account.s);
    }
    Account.profiles = Store.get('profiles', []);
    /* Let the home rows load and settle first; on an older TV the first seconds are the busiest. */
    if (Account.on()) { setTimeout(function () { Account.pull(); }, 2500); setTimeout(Account.loadProfiles, 9000); }
    setInterval(function () { if (Account.on() && !document.hidden && !Play.active) Account.pull(); }, 5 * 60000);
  },

  save: function (resp) {
    var a = resp.access_token || (resp.session && resp.session.access_token), r = resp.refresh_token || (resp.session && resp.session.refresh_token);
    if (!a || !r) return false;
    var p = jwtPayload(a);
    Account.s = { a: a, r: r, exp: (p.exp ? p.exp * 1000 : now() + 3000000), email: p.email || (resp.user && resp.user.email) || (Account.s && Account.s.email) || '', user: p.sub || '' };
    Store.set('sess', Account.s);
    return true;
  },
  signOut: function () {
    Account.s = null; Store.set('sess', null); Store.set('profiles', []); Account.profiles = [];
    Store.set('cw', Store.cw().filter(function (e) { return !e.remote; }));
    Home.refreshCw();
  },

  /* POST to Nuvio's backend. token: '' = anon key, a JWT = that session. */
  post: function (path, body, token, ok, fail) {
    var c = Account.cfg();
    Net.post(c.url + path, body, { apikey: c.anon, Authorization: 'Bearer ' + (token || c.anon) }, 20000, ok, fail);
  },

  token: function (cb) {
    if (!Account.on()) { cb(null, 'not signed in'); return; }
    if (Account.s.a && Account.s.exp > now() + 60000) { cb(Account.s.a); return; }
    Account.renew(cb);
  },
  /* One refresh at a time: a refresh token works once, so two at once would sign the TV out. */
  renew: function (cb) {
    if (Account.refreshing) { Account.refreshing.push(cb); return; }
    Account.refreshing = [cb];
    var r = Account.s.r;
    Account.post('/auth/v1/token?grant_type=refresh_token', { refresh_token: r }, '', function (j) {
      var list = Account.refreshing; Account.refreshing = null;
      if (Account.s && Account.s.r === r && Account.save(j)) { for (var i = 0; i < list.length; i++) list[i](Account.s.a); }
      else for (var k = 0; k < list.length; k++) list[k](null, 'refresh failed');
    }, function (err, status) {
      var list = Account.refreshing; Account.refreshing = null;
      /* 400/401 means the session is over (signed out elsewhere, password changed). Network trouble isn't. */
      if (status === 400 || status === 401 || status === 403) { UI.toast('Nuvio account signed out on this TV. Sign in again in Settings.', 8000); Account.signOut(); }
      for (var i = 0; i < list.length; i++) list[i](null, err);
    });
  },

  rpc: function (name, body, ok, fail) {
    fail = fail || function () {};
    Account.token(function (tok, err) {
      if (!tok) { fail(err); return; }
      Account.post('/rest/v1/rpc/' + name, body, tok, ok, function (e, status) {
        if (status !== 401) { fail(e, status); return; }
        Account.s.exp = 0;
        Account.token(function (t2, e2) { if (!t2) { fail(e2); return; } Account.post('/rest/v1/rpc/' + name, body, t2, ok, fail); });
      });
    });
  },

  loadProfiles: function () {
    Account.rpc('sync_pull_profiles', {}, function (rows) {
      var out = [];
      for (var i = 0; i < (rows || []).length; i++) {
        var p = rows[i], idx = +(p.profile_index || p.id || 0);
        if (idx > 0) out.push({ i: idx, name: p.name || ('Profile ' + idx), primary: !!(p.is_primary || p.primary) });
      }
      out.sort(function (a, b) { return a.i - b.i; });
      Account.profiles = out; Store.set('profiles', out);
      if (App.top() === 'settings') Settings.open();
    });
  },
  nextProfile: function () {
    if (Account.profiles.length < 2) { UI.toast('This account has one profile'); return; }
    var cur = Account.profile(), i;
    for (i = 0; i < Account.profiles.length; i++) if (Account.profiles[i].i === cur) break;
    var n = Account.profiles[(i + 1) % Account.profiles.length];
    Store.set('profile', n.i);
    Store.set('cw', []); Store.set('p', {}); Store.memo = null;
    Home.refreshCw();
    UI.toast('Profile: ' + n.name);
    Account.pull();
  },

  /* ---- pull: her progress from every device becomes Continue Watching here. */
  pull: function (cb) {
    if (!Account.on()) { if (cb) cb(false); return; }
    var started = now();
    Account.rpc('sync_pull_watch_progress', { p_profile_id: Account.profile() }, function (rows) {
      Account.lastPull = now();
      Account.apply(Core.parseProgressRows(rows || []), started);
      if (cb) cb(true);
    }, function (e) { if (cb) cb(false, e); });
  },
  apply: function (list, started) {
    var i, changed = false;
    /* Per-episode progress: the newer side wins. */
    for (i = 0; i < list.length; i++) {
      var r = list[i], local = Store.progress(r.videoId);
      if (!local || (r.t && r.t > (local.t || 0) + 1000)) { Store.setProgress(r.videoId, r.pos, r.dur, r.t || now(), true); changed = true; }
    }
    Store.flushProgress();
    /* Continue Watching: one card per title from the account, plus anything newer played here. */
    var hidden = Store.get('hidden', {}), remote = Core.cwFromProgress(list, hidden), old = Store.cw(), byId = {}, out = [];
    for (i = 0; i < old.length; i++) byId[old[i].id] = old[i];
    for (i = 0; i < remote.length; i++) {
      var p = remote[i], cur = byId[p.contentId];
      if (cur && (cur.t || 0) >= p.t) { out.push(cur); delete byId[p.contentId]; continue; }
      var m = (cur && cur.name ? cur : null) || Meta.cached(p.contentId) || {};
      out.push({ id: p.contentId, type: p.type, name: m.name || '', poster: m.poster || Meta.img('poster', p.contentId), background: m.background || Meta.img('background', p.contentId),
        logo: m.logo || '', description: m.description || '', videoId: p.videoId, season: p.season, episode: p.episode, pos: p.pos, dur: p.dur, t: p.t, remote: true,
        finished: Core.finished(p), epName: cur && cur.videoId === p.videoId ? cur.epName : '' });
      delete byId[p.contentId];
      changed = true;
    }
    /* Played here after the pull started, or not synced yet: keep. Gone from the account: drop. */
    for (var id in byId) if (byId.hasOwnProperty(id)) {
      var e = byId[id];
      if ((e.t || 0) >= started - 600000 || Account.pending[id]) out.push(e); else changed = true;
    }
    out.sort(function (a, b) { return (b.t || 0) - (a.t || 0); });
    Store.set('cw', out.slice(0, 30));
    if (changed) Home.refreshCw();
    setTimeout(Account.enrich, 1500);
  },
  /* Fill in names, and for finished episodes the next one, from the show's own episode list. */
  enrich: function () {
    var list = Store.cw(), i, n = 0;
    for (i = 0; i < list.length; i++) (function (e) {
      if (e.name && !e.finished) return;
      if (++n > 12) return;
      Meta.get(e.type, e.id, function (m) {
        if (!m) return;
        var all = Store.cw(), k, hit = null;
        for (k = 0; k < all.length; k++) if (all[k].id === e.id) hit = all[k];
        if (!hit) return;
        hit.name = m.name; hit.poster = m.poster || hit.poster; hit.background = m.background || hit.background; hit.logo = m.logo || hit.logo; hit.description = m.description || '';
        if (hit.finished && hit.season != null) {
          var n = Core.nextEpisode(m, hit.season, hit.episode);
          if (n) { hit.videoId = n.id; hit.season = n.season; hit.episode = n.episode; hit.epName = n.name; hit.pos = 0; hit.dur = 0; hit.finished = false; hit.upNext = true; }
          else { Store.dropCw(hit.id); Home.refreshCw(); return; }
        } else if (hit.season != null) {
          var eps = Core.episodes(m);
          for (k = 0; k < eps.length; k++) if (eps[k].id === hit.videoId) hit.epName = eps[k].name;
        }
        Store.set('cw', all);
        Home.refreshCw();
      });
    })(list[i]);
  },

  /* ---- push: what plays here goes back to the account (batched, at most every 20 seconds). */
  queue: function (meta, video, pos, dur, finishedNow) {
    if (!Account.on() || !meta || !/^tt\d+$/.test(meta.id) || dur < 60000) return;
    /* A few seconds of something isn't "watching" it: don't put it in her Continue Watching everywhere. */
    if (!finishedNow && pos < 30000) return;
    var row = Core.pushRow(meta.id, meta.type, video ? video.season : null, video ? video.episode : null, finishedNow ? dur : pos, dur, now());
    Account.pending[meta.id] = true;
    var q = Store.get('outbox', {}); q[row.progress_key] = row; Store.set('outbox', q);
    if (finishedNow) {
      var w = Store.get('watchedOut', []);
      w.push({ content_id: meta.id, content_type: meta.type === 'series' ? 'series' : 'movie', title: meta.name || '', season: video ? video.season : null, episode: video ? video.episode : null, watched_at: now() });
      Store.set('watchedOut', w.slice(-50));
    }
    if (finishedNow) { clearTimeout(Account.pushT); Account.pushT = setTimeout(Account.flush, 500); }
    else if (!Account.pushT) Account.pushT = setTimeout(Account.flush, 20000);
  },
  flush: function () {
    clearTimeout(Account.pushT); Account.pushT = null;
    if (!Account.on()) return;
    var q = Store.get('outbox', {}), rows = [], k;
    for (k in q) if (q.hasOwnProperty(k)) rows.push(q[k]);
    if (rows.length) {
      Account.rpc('sync_push_watch_progress', { p_profile_id: Account.profile(), p_origin_client_id: Account.clientId(), p_entries: rows }, function () {
        var cur = Store.get('outbox', {});
        for (var i = 0; i < rows.length; i++) if (cur[rows[i].progress_key] && cur[rows[i].progress_key].last_watched === rows[i].last_watched) delete cur[rows[i].progress_key];
        Store.set('outbox', cur);
        for (var j = 0; j < rows.length; j++) delete Account.pending[rows[j].content_id];
      }, function () { Account.pushT = setTimeout(Account.flush, 60000); });
    }
    var w = Store.get('watchedOut', []);
    if (w.length) {
      Account.rpc('sync_push_watched_items', { p_profile_id: Account.profile(), p_origin_client_id: Account.clientId(), p_items: w }, function () {
        var cur = Store.get('watchedOut', []); Store.set('watchedOut', cur.slice(w.length));
      });
    }
  },
  /* Remove from Continue Watching everywhere: every saved episode of the title. */
  forget: function (contentId) {
    var hidden = Store.get('hidden', {}); hidden[contentId] = now(); Store.set('hidden', hidden);
    if (!Account.on()) return;
    var keys = [contentId], all = Store.allProgress(), k;
    for (k in all) if (all.hasOwnProperty(k) && k.indexOf(contentId + ':') === 0) { var v = Core.parseVideoId(k); keys.push(Core.progressKey(contentId, v.season, v.episode)); }
    Account.rpc('sync_delete_watch_progress', { p_profile_id: Account.profile(), p_keys: keys });
  },

  /* ---- sign in with a QR code: scan with the phone, sign in at nuvio.tv, the TV picks it up. */
  startLogin: function () {
    var L = Account.login = { state: 'start', nonce: uuid(), seq: (Account.login ? Account.login.seq : 0) + 1 };
    SignIn.paint();
    var go = function (anonTok) {
      var body = { p_device_nonce: L.nonce, p_redirect_base_url: Account.cfg().loginBase, p_device_name: 'Samsung TV (Nuvio Basic)' };
      Account.post('/rest/v1/rpc/start_tv_login_session', body, anonTok, function (j) {
        if (Account.login !== L) return;
        j = (j && j.length !== undefined) ? j[0] : j;
        if (!j || !j.code) { L.state = 'error'; L.err = 'The Nuvio server didn\'t give a code. Try again in a minute.'; SignIn.paint(); return; }
        L.code = j.code; L.url = j.web_url || (Account.cfg().loginBase + '?code=' + j.code);
        L.every = Math.max(2000, Math.min(15000, (+j.poll_interval_seconds || 3) * 1000));
        L.until = now() + Math.max(120000, (+j.expires_in_seconds || 600) * 1000);
        L.state = 'wait'; SignIn.paint();
        L.timer = setTimeout(function () { Account.pollLogin(L); }, L.every);
      }, function (e) { if (Account.login !== L) return; L.state = 'error'; L.err = 'Couldn\'t reach Nuvio (' + e + ').'; SignIn.paint(); });
    };
    /* The login code is requested by a throwaway anonymous session, like Nuvio's own TV apps do. */
    Account.post('/auth/v1/signup', { data: { tv_client: 'tizen' } }, '', function (j) {
      L.anon = j.access_token || (j.session && j.session.access_token) || '';
      go(L.anon);
    }, function () {
      Account.post('/auth/v1/token?grant_type=anonymous', {}, '', function (j) { L.anon = j.access_token || ''; go(L.anon); }, function () { go(''); });
    });
  },
  pollLogin: function (L) {
    if (Account.login !== L || L.state !== 'wait') return;
    if (now() > L.until) { L.state = 'error'; L.err = 'The code expired. Press OK for a new one.'; SignIn.paint(); return; }
    Account.post('/rest/v1/rpc/poll_tv_login_session', { p_code: L.code, p_device_nonce: L.nonce }, L.anon, function (j) {
      if (Account.login !== L) return;
      j = (j && j.length !== undefined) ? j[0] : j;
      var st = String((j && j.status) || 'pending');
      if (st === 'expired' || st === 'cancelled') { L.state = 'error'; L.err = 'The code expired. Press OK for a new one.'; SignIn.paint(); return; }
      if (st === 'pending') { L.timer = setTimeout(function () { Account.pollLogin(L); }, L.every); return; }
      L.state = 'exchange'; SignIn.paint();
      Account.post('/functions/v1/tv-logins-exchange', { code: L.code, device_nonce: L.nonce }, L.anon, function (t) {
        if (Account.login !== L) return;
        if (!Account.save(t)) { L.state = 'error'; L.err = 'Signed in, but Nuvio sent no session. Try again.'; SignIn.paint(); return; }
        Account.login = null;
        Store.set('hidden', {});
        UI.toast('Signed in to Nuvio' + (Account.s.email ? ' as ' + Account.s.email : '') + '. Loading your Continue Watching.', 6000);
        Account.loadProfiles();
        Account.pull();
        App.pop();
      }, function () { L.state = 'wait'; L.timer = setTimeout(function () { Account.pollLogin(L); }, L.every); });
    }, function () { L.timer = setTimeout(function () { Account.pollLogin(L); }, L.every * 2); });
  },
  stopLogin: function () { if (Account.login) clearTimeout(Account.login.timer); Account.login = null; }
};

/* ---------------------------------------------------------------- sign-in screen */
var SignIn = {
  open: function () { App.push('signin'); Account.startLogin(); },
  qr: function (text, cell) {
    try { var q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createImgTag(cell || 8, 16, 'QR code'); } catch (e) { return ''; }
  },
  paint: function () {
    var L = Account.login, h = '';
    if (!L || L.state === 'start') h = '<div class="si-msg">Getting a sign-in code…</div>';
    else if (L.state === 'wait' || L.state === 'exchange') {
      h = '<div class="si-qr">' + SignIn.qr(L.url, 12) + '</div><div class="si-txt"><h2>Sign in to Nuvio</h2>' +
        '<p>Scan the code with your phone\'s camera, then sign in with your Nuvio account.</p>' +
        '<p class="si-or">Or open <b>' + esc(Account.cfg().loginBase.replace(/^https?:\/\//, '')) + '</b> and enter</p><div class="si-code">' + esc(L.code) + '</div>' +
        '<p class="si-wait">' + (L.state === 'exchange' ? 'Signing in…' : 'Waiting for you to sign in on the phone…') + '</p></div>';
    } else h = '<div class="si-msg">' + esc(L.err || 'Something went wrong.') + '<br><br><span class="btn primary focus">Try again</span></div>';
    $('signinBody').innerHTML = h;
  },
  key: function (k) { if (k === KEY.ENTER && (!Account.login || Account.login.state === 'error')) Account.startLogin(); }
};

/* ---------------------------------------------------------------- phone remote */
/* A tiny Cloudflare Worker is the mailbox: the phone page (or a Siri Shortcut) drops a command in, the TV
   asks for new ones with a long poll, so a command shows up within a second. Only while Basic is open. */
var Remote = {
  n: 0, errors: 0, timer: null, x: null, lastState: '', stateT: null,
  base: function () { return String((CFG.remote && CFG.remote.url) || '').replace(/\/+$/, ''); },
  room: function () {
    var r = (CFG.remote && CFG.remote.room) || Store.get('room', '');
    if (!r) { r = ''; for (var i = 0; i < 12; i++) r += 'abcdefghjkmnpqrstuvwxyz23456789'.charAt(Math.floor(Math.random() * 31)); Store.set('room', r); }
    return r;
  },
  link: function () { return Remote.base() ? Remote.base() + '/?tv=' + Remote.room() : ''; },
  on: function () { return !!Remote.base() && Store.get('remoteOn', true); },
  start: function () {
    if (!Remote.on()) return;
    Remote.n = Store.get('remoteN', 0);
    Remote.poll();
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { Remote.errors = 0; Remote.poll(); } });
    setInterval(function () { if (Play.active) Remote.publish(); }, 30000);
  },
  poll: function () {
    clearTimeout(Remote.timer);
    if (!Remote.on() || document.hidden) return;
    if (Remote.x) { try { Remote.x.abort(); } catch (e) {} }
    var x = Remote.x = new XMLHttpRequest(), done = false;
    var again = function (ms) { if (Remote.x === x) { Remote.x = null; Remote.timer = setTimeout(Remote.poll, ms); } };
    var t = setTimeout(function () { if (done) return; done = true; try { x.abort(); } catch (e) {} again(500); }, 30000);
    x.onreadystatechange = function () {
      if (x.readyState !== 4 || done) return;
      done = true; clearTimeout(t);
      if (x.status === 200) {
        Remote.errors = 0;
        var j = null; try { j = JSON.parse(x.responseText); } catch (e) {}
        if (j && j.n > Remote.n) {
          var first = !Store.get('remoteN', 0);
          Remote.n = j.n; Store.set('remoteN', j.n);
          /* A command left over from before the app opened is old news; only fresh ones act. */
          if (j.cmd && !(first && j.age > 60000) && j.age < 120000) try { Remote.run(j.cmd); } catch (e) { UI.toast('Phone remote: ' + e.message); }
        }
        again(150);
      } else { Remote.errors++; again(Math.min(60000, 3000 * Remote.errors)); }
    };
    try { x.open('GET', Remote.base() + '/api/wait?tv=' + Remote.room() + '&after=' + Remote.n + '&state=' + (Play.active ? 'play' : 'idle'), true); x.send(null); }
    catch (e) { done = true; clearTimeout(t); again(10000); }
  },
  run: function (c) {
    var t = c.t;
    if (t === 'pause') { if (Play.active && !Play.paused) Play.togglePause(); }
    else if (t === 'resume') { if (Play.active && Play.paused) Play.togglePause(); }
    else if (t === 'toggle') { if (Play.active) Play.togglePause(); }
    else if (t === 'stop') { if (Play.active) { Play.close(); App.focusScreen(App.top()); } }
    else if (t === 'next') { if (Play.active && Play.video && Core.nextEpisode(Play.meta, Play.video.season, Play.video.episode)) { Play.upNext = null; Play.playNext(); } }
    else if (t === 'seek') { if (Play.active && Play.firstTime) { Play.pos = Math.max(0, Math.min((Play.dur || 1e12) - 5000, Play.pos + (+c.by || 0))); Play.seekedAt = now(); Play.anchor = { ms: Play.pos, t: now() }; Play.B.seek(Play.pos); Play.osd(); } }
    else if (t === 'subdelay') { if (Play.active && Play.sub.k === 'o') { Subs.setDelay(Subs.delay + (+c.by || 0)); Play.timing(0); } else if (Play.active) UI.toast(Play.sub.k === 't' ? 'Built-in subtitles are already timed to the file' : 'Subtitles are off', 3000); }
    else if (t === 'subs') { if (Play.active) Play.cycleSubs(); }
    else if (t === 'type') { Search.fromPhone(c.q); return; }
    else if (t === 'continue') Remote.continueLatest(c.id);
    else if (t === 'play' && c.id) Remote.playTitle({ id: c.id, type: c.type === 'series' ? 'series' : 'movie', name: c.name || '' }, c.season, c.episode);
    else return;
    if (c.from) UI.toast(c.from, 3000);
  },
  continueLatest: function (id) {
    var cw = Store.cw(), e = null, i;
    for (i = 0; i < cw.length; i++) if (!id || cw[i].id === id) { e = cw[i]; break; }
    if (!e) { UI.toast('Nothing in Continue Watching yet'); return; }
    Remote.playTitle(e, null, null);
  },
  /* Opens the title's page (so Back lands somewhere sensible) and plays: the given episode, else the
     same "Play" the page would offer (next unwatched episode of that show). */
  playTitle: function (item, season, episode) {
    if (Play.active) Play.close();
    UI.loading(false);
    App.stack = ['home']; UI.show('home');
    Detail.open(item, { auto: season != null && episode != null ? { season: +season, episode: +episode } : 'play' });
  },
  /* What the phone page shows: now playing and Continue Watching. Only sent when it changed. */
  publish: function () {
    if (!Remote.on()) return;
    clearTimeout(Remote.stateT);
    Remote.stateT = setTimeout(function () {
      var cw = Store.cw().slice(0, 12), list = [], i;
      for (i = 0; i < cw.length; i++) if (cw[i].name) list.push({ id: cw[i].id, type: cw[i].type, name: cw[i].name, poster: cw[i].poster, label: cw[i].season != null ? (cw[i].upNext ? 'Next: ' : '') + epLabel(cw[i].season, cw[i].episode) + (cw[i].epName ? '  ' + cw[i].epName : '') : '', pct: cw[i].dur ? Math.round(cw[i].pos / cw[i].dur * 100) : 0 });
      var st = { cw: list, playing: Play.active && Play.meta ? { name: Play.meta.name, id: Play.meta.id, ep: Play.video ? epLabel(Play.video.season, Play.video.episode) + '  ' + (Play.video.name || '') : '', pos: Play.pos, dur: Play.dur, paused: Play.paused } : null };
      var s = JSON.stringify(st);
      if (s === Remote.lastState && !Play.active) return;
      Remote.lastState = s;
      Net.post(Remote.base() + '/api/state?tv=' + Remote.room(), st, {}, 15000, function () {}, function () {});
    }, 1200);
  }
};
