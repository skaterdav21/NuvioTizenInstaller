/*
 * Nuvio Basic loader. Samsung doesn't let a sideloaded app reinstall itself, so the app updates its own
 * code instead: each release publishes the whole app (scripts, styles, screen layout) as one file, Basic
 * downloads it in the background, checks it, keeps it, and runs it from the next start. The copy TV Setup
 * installed stays in the package as the fallback: if a downloaded copy fails to start twice, Basic goes
 * back to it. config.js (addons, account, phone remote code) always comes from the package.
 * ES5, runs in <head> before anything else.
 */
/* global CFG */
var Boot = (function () {
  var API = 1;                                  // what this loader knows how to run
  var FILES = ['core.js', 'qrcode.js', 'account.js', 'app.js'];
  var K_BUNDLE = 'nb.bundle', K_STATE = 'nb.boot';
  var cfg = window.CFG || (window.CFG = {});
  var installed = cfg.version || '0.0.0';

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function put(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function drop(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function parse(s) { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } }
  function newer(a, b) {
    var x = String(a || '0').split('.'), y = String(b || '0').split('.');
    for (var i = 0; i < 3; i++) { var p = +x[i] || 0, q = +y[i] || 0; if (p !== q) return p > q; }
    return false;
  }
  /* A bundle is usable when it's complete, made for this loader, and every script at least compiles. */
  function valid(b, deep) {
    if (!b || typeof b !== 'object' || !b.version || !b.files || typeof b.css !== 'string' || typeof b.html !== 'string') return false;
    if ((+b.api || 1) > API) return false;
    for (var i = 0; i < FILES.length; i++) {
      var code = b.files[FILES[i]];
      if (typeof code !== 'string' || code.length < 20) return false;
      if (deep) { try { new Function(code); } catch (e) { return false; } }
    }
    return /id="homeRows"/.test(b.html);
  }

  var state = parse(get(K_STATE)) || {};
  var bundle = parse(get(K_BUNDLE));
  /* Only newer than what TV Setup installed; a reinstall from TV Setup with a newer version wins. */
  if (bundle && (!valid(bundle) || !newer(bundle.version, installed) || state.bad === bundle.version)) {
    if (bundle && !newer(bundle.version, installed)) drop(K_BUNDLE);
    bundle = null;
  }
  /* Crash guard: count starts until the app says it's running. Two failed starts and the copy is skipped. */
  if (bundle) {
    if (state.trying === bundle.version && (state.tries || 0) >= 2 && state.ok !== bundle.version) { state.bad = bundle.version; bundle = null; }
    else { state.tries = state.trying === bundle.version ? (state.tries || 0) + 1 : 1; state.trying = bundle.version; }
    put(K_STATE, JSON.stringify(state));
  }

  var running = bundle ? bundle.version : installed;
  cfg.installedVersion = installed;
  cfg.version = running;

  if (bundle) {
    document.write('<style id="nbcss">' + bundle.css.replace(/<\/style/gi, '<\\/style') + '</style>');
    for (var i = 0; i < FILES.length; i++) document.write('<script>' + bundle.files[FILES[i]].replace(/<\/script/gi, '<\\/script') + '\n//# sourceURL=' + FILES[i] + '\n</' + 'script>');
    /* The screen layout comes with the bundle too, so new screens arrive with the code that uses them. */
    document.addEventListener('DOMContentLoaded', function () { document.body.innerHTML = bundle.html; });
  } else {
    document.write('<link rel="stylesheet" href="style.css">');
    for (var j = 0; j < FILES.length; j++) document.write('<script src="' + FILES[j] + '"></' + 'script>');
  }

  var B = {
    api: API, running: running, installed: installed, fromBundle: !!bundle, ready: '', busy: false,
    url: cfg.updateUrl || 'https://api.github.com/repos/skaterdav21/NuvioTizenInstaller/releases/latest',

    /* Called by the app once it has been up for a while: this copy works. */
    ok: function () {
      var s = parse(get(K_STATE)) || {};
      if (s.ok === running && !s.tries) return;
      s.ok = running; s.tries = 0; s.trying = running;
      put(K_STATE, JSON.stringify(s));
    },

    /* release = GitHub's latest-release answer. Downloads the bundle if it's newer than what's running.
       done(version) when a newer copy is saved and ready for the next start, done('') otherwise. */
    fetch: function (release, done) {
      done = done || function () {};
      var assets = (release && release.assets) || [], url = '', ver = '', i;
      for (i = 0; i < assets.length; i++) {
        var m = /^nuvio-basic-(\d+\.\d+\.\d+)\.json$/.exec(assets[i].name || '');
        if (m) ver = m[1];
        if (assets[i].name === 'nuvio-basic-bundle.json') url = assets[i].browser_download_url;
      }
      if (!url || !ver || !newer(ver, running) || ver === B.ready || ver === state.bad || B.busy) { done(''); return; }
      B.busy = true;
      var x = new XMLHttpRequest(), finished = false;
      var end = function (v) { if (finished) return; finished = true; B.busy = false; done(v); };
      var t = setTimeout(function () { try { x.abort(); } catch (e) {} end(''); }, 120000);
      x.onreadystatechange = function () {
        if (x.readyState !== 4) return;
        clearTimeout(t);
        var b = x.status === 200 ? parse(x.responseText) : null;
        if (!b || b.version !== ver || !valid(b, true)) { end(''); return; }
        /* Make room first: localStorage is small and the old copy is the biggest thing in it. */
        drop(K_BUNDLE);
        if (!put(K_BUNDLE, x.responseText)) { end(''); return; }
        var s = parse(get(K_STATE)) || {}; s.trying = ''; s.tries = 0; put(K_STATE, JSON.stringify(s));
        B.ready = ver;
        end(ver);
      };
      try { x.open('GET', url, true); x.send(null); } catch (e) { clearTimeout(t); end(''); }
    },

    /* Switch to the downloaded copy now (only called when nothing is playing). */
    restart: function () { try { location.reload(); } catch (e) {} },

    /* Back to the copy TV Setup installed (Settings, or if a download misbehaves). */
    reset: function () { drop(K_BUNDLE); var s = parse(get(K_STATE)) || {}; s.bad = running; put(K_STATE, JSON.stringify(s)); B.restart(); }
  };
  return B;
})();
