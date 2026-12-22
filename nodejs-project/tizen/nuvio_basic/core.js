/*
 * Nuvio Basic core: source ranking, episode matching and "what plays next".
 * No DOM here, so tests can load it in Node. ES5 only (Tizen 4 runs Chromium 56).
 *
 * The two problems this exists to fix in Nuvio Legacy on Samsung:
 *  - wrong show/episode on autoplay: every lookup uses the exact "tt…:season:episode" id from the
 *    meta, and a source whose file name names a different episode is thrown out.
 *  - wrong language: foreign-only releases rank below anything English, and multi-audio files
 *    still play (the player switches to the English track).
 */
var Core = (function () {
  var FOREIGN = /\b(ITA|ITALIAN|FRENCH|TRUEFRENCH|VFF|VFQ|VF2|VOSTFR|GERMAN|DEU|ESP|SPANISH|LATINO|CASTELLANO|RUS|RUSSIAN|HINDI|TAMIL|TELUGU|MALAYALAM|KANNADA|BENGALI|KOREAN|JPN|JAPANESE|PORTUGUESE|PT-?BR|DUBLADO|POLISH|TURKISH|ARABIC|CHINESE|MANDARIN|UKR|UKRAINIAN|CZE|CZECH|HUNGARIAN|DUTCH|SWE|SWEDISH|GREEK|HEBREW|THAI|VIETNAMESE|INDONESIAN)\b/i;
  /* Short codes that are also ordinary words or names ("Dan", "Fin", "Chi"): only in capitals. */
  var FOREIGN_CAPS = /\b(FRE|GER|SPA|LAT|HIN|TAM|TEL|MAL|KAN|KOR|POR|POL|PL|TUR|ARA|CHI|HUN|NL|NOR|DAN|FIN|HEB|VIE|IND)\b/;
  /* "ENG SUBS", "Korean subtitles": says nothing about the audio. */
  var SUBS_NOTE = /\b[a-z]{2,12}[ ._-]?(subs?|subbed|subtitles?)\b/ig;
  var ENGLISH = /\b(ENG|ENGLISH)\b|🇬🇧|🇺🇸/i;
  var MULTI = /\b(MULTI|MULTi|DUAL|DUAL[- ]?AUDIO|MULTI[- ]?AUDIO)\b/i;
  var FLAG = /\uD83C([\uDDE6-\uDDFF])\uD83C([\uDDE6-\uDDFF])/g;

  function text(s) {
    return String((s.name || '') + ' ' + (s.title || '') + ' ' + (s.description || '') + ' ' +
      ((s.behaviorHints && s.behaviorHints.filename) || ''));
  }

  /* Regional-indicator flags (Torrentio marks languages with them). GB and US count as English. */
  function flags(t) {
    var out = [], m;
    FLAG.lastIndex = 0;
    while ((m = FLAG.exec(t))) {
      out.push(String.fromCharCode(m[1].charCodeAt(0) - 0xDDE6 + 65) + String.fromCharCode(m[2].charCodeAt(0) - 0xDDE6 + 65));
    }
    return out;
  }

  /* Takes the show, movie and episode names out of a release name, so "The Italian Job" or "The Chi"
     isn't mistaken for an Italian or Chinese release. */
  function withoutNames(t, names) {
    for (var i = 0; names && i < names.length; i++) {
      var words = String(names[i] || '').replace(/['\u2019]/g, '').split(/[^A-Za-z0-9\u00C0-\u024F]+/), keep = [];
      for (var w = 0; w < words.length; w++) if (words[w]) keep.push(words[w]);
      if (!keep.length || keep.join('').length < 3) continue;
      var sep = "[^A-Za-z0-9\\u00C0-\\u024F\\n]{1,3}";
      try { t = t.replace(new RegExp('(^|[^A-Za-z0-9])' + keep.join(sep) + '(?![A-Za-z0-9])', 'ig'), '$1 '); } catch (e) {}
    }
    return t;
  }

  /* 'en' | 'foreign' | 'multi' | 'unknown'. names: titles to ignore while looking (see withoutNames). */
  function language(t, names) {
    t = withoutNames(String(t).replace(/['\u2019]/g, ''), names).replace(SUBS_NOTE, ' ');
    var f = flags(t), foreignFlag = false, i;
    for (i = 0; i < f.length; i++) if (f[i] !== 'GB' && f[i] !== 'US') foreignFlag = true;
    var foreign = FOREIGN.test(t) || FOREIGN_CAPS.test(t) || foreignFlag;
    var multi = MULTI.test(t) || /multi ?audio/i.test(t);
    var eng = ENGLISH.test(t);
    if (multi && (eng || !foreign)) return 'multi';
    if (foreign && eng) return 'multi';
    if (foreign) return 'foreign';
    if (eng) return 'en';
    return 'unknown';
  }

  function resolution(t) {
    if (/\b(2160p|4k|uhd)\b/i.test(t)) return 2160;
    if (/\b1080p?\b/i.test(t)) return 1080;
    if (/\b720p?\b/i.test(t)) return 720;
    if (/\b(480p|576p|sd|dvdrip|xvid)\b/i.test(t)) return 480;
    return 0;
  }

  function sizeGb(t) {
    var m = /(\d+(?:[.,]\d+)?)\s*(GB|GiB|MB|MiB)\b/i.exec(t);
    if (!m) return 0;
    var n = parseFloat(m[1].replace(',', '.'));
    return /^M/i.test(m[2]) ? n / 1024 : n;
  }

  /* Every SxxEyy / 1x02 tag in the text. Season packs ("S02" alone) give {s, e:null}. */
  function episodeTags(t) {
    var out = [], m, re = /\bS(\d{1,2})[ ._-]?E(\d{1,3})(?:-?E(\d{1,3})|-(\d{1,3}))?\b|\b(\d{1,2})x(\d{2,3})\b/gi;
    while ((m = re.exec(t))) {
      if (m[1]) { var to = m[3] || m[4]; out.push({ s: +m[1], e: +m[2], to: to && +to > +m[2] ? +to : +m[2] }); }
      else out.push({ s: +m[5], e: +m[6], to: +m[6] });
    }
    if (!out.length) {
      var r = /\bS(?:eason)?[ ._]?(\d{1,2})[ ._]*(?:-|to)[ ._]*S?(?:eason)?[ ._]?(\d{1,2})\b/i.exec(t);
      if (r) out.push({ s: +r[1], sTo: +r[2], e: null, to: null });
      else {
        var p = /\bS(\d{1,2})\b(?![ ._-]?E\d)|\bSeason[ ._]?(\d{1,2})\b/i.exec(t);
        if (p) out.push({ s: +(p[1] || p[2]), e: null, to: null });
      }
    }
    return out;
  }

  /* true = names this episode (or its season pack), false = names another one, null = no tag */
  function matchesEpisode(t, season, episode) {
    if (season == null) return null;
    var tags = episodeTags(t), anyOther = false, i;
    if (!tags.length) return null;
    for (i = 0; i < tags.length; i++) {
      var g = tags[i];
      if (g.sTo) { if (season >= g.s && season <= g.sTo) return true; anyOther = true; continue; }
      if (g.s !== season) { anyOther = true; continue; }
      if (g.e === null) return true;
      if (episode >= g.e && episode <= g.to) return true;
      anyOther = true;
    }
    return anyOther ? false : null;
  }

  function cacheState(s) {
    var n = String(s.name || '') + ' ' + String(s.title || '');
    if (/\[(RD|AD|PM|DL|TB|ED|OC|PKP|EN)\s*(download|⬇|⏬)/i.test(n) || /uncached/i.test(n)) return 'uncached';
    if (/\[(RD|AD|PM|DL|TB|ED|OC|PKP|EN)\+\]|⚡|cached/i.test(n)) return 'cached';
    return 'unknown';
  }

  function releaseGroup(t) {
    var lines = String(t).split(/\n/);
    for (var i = lines.length - 1; i >= 0; i--) {
      var words = lines[i].split(/\s+/);
      for (var w = words.length - 1; w >= 0; w--) {
        if (words[w].indexOf('.') < 0) continue;
        var m = /-([A-Za-z0-9]{2,15})(?:\.(?:mkv|mp4|avi|m4v))?$/.exec(words[w]);
        if (m && !/^(dl|rip|hd|x264|x265|h264|h265|audio)$/i.test(m[1])) return m[1].toLowerCase();
      }
    }
    return '';
  }

  function sizeOf(s) {
    var b = s.behaviorHints && s.behaviorHints.videoSize;
    if (b && b > 0) return b / 1073741824;
    return sizeGb(text(s));
  }

  /*
   * Kept simple on purpose: a 1080p (or the chosen quality), English, ready-to-play source.
   * opts: { maxRes: 1080|2160, lang: 'en'|'any', names, season, episode, prev, addonIndex }.
   * A missing link rejects a source, and so does a foreign language unless lang is 'any'. Files that
   * don't name a language are nearly always English; the player checks their audio tracks to be sure.
   */
  function rate(s, opts) {
    opts = opts || {};
    var t = text(s), sc = 0, why = [], reject = null;
    var res = resolution(t), lang = language(t, opts.names), cache = cacheState(s), gb = sizeOf(s);
    var target = opts.maxRes >= 2160 ? 2160 : 1080;

    if (!s.url) reject = 'no direct link (needs debrid)';

    if (res === target) sc += 100;
    else if (res === 1080) sc += 80;
    else if (res === 720) sc += 60;
    else if (res === 0) sc += 40;
    else if (res === 2160) sc += 30;
    else sc += 20;
    if (res) why.push(res === 2160 ? '4K' : res + 'p');
    if (gb) why.push(gb >= 10 ? Math.round(gb) + ' GB' : (Math.round(gb * 10) / 10) + ' GB');

    if (opts.season != null && matchesEpisode(t, opts.season, opts.episode) === false) { sc -= 200; why.push('may be another episode'); }

    if (opts.lang !== 'any') {
      if (lang === 'foreign') { sc -= 300; reject = reject || 'not English'; }
      else if (lang === 'en') sc += 10;
    }
    /* Files with their own English subtitles never drift: streaming-service WEB-DLs nearly always carry
       them, and some names say so. A small nudge, not enough to beat a better resolution or language. */
    if (/\b(e-?subs?|eng[ .-]?subs?|msubs?|multi[ .-]?subs?)\b/i.test(t)) { sc += 8; why.push('has subtitles'); }
    else if (/\b(AMZN|NF|DSNP|ATVP|HMAX|MAX|HULU|PCOK|PMTP|iT)\b[ .-]*WEB[ .-]?(DL|Rip)?\b/i.test(t) || /\bWEB[ .-]?DL\b/i.test(t)) sc += 5;
    if (/\b(DV|DoVi|Dolby[ .]?Vision)\b/i.test(t) && !/\bHDR(10\+?)?\b/i.test(t)) sc -= 60;
    if (/\b(cam|camrip|hdcam|telesync|hdts)\b/i.test(t)) { sc -= 300; why.push('cam'); }
    /* Older TVs on Wi-Fi start big files slowly: a normal-size 1080p beats a 30 GB remux. */
    if (/\bREMUX\b/i.test(t)) sc -= 25;
    if (gb > 25) { sc -= 40; why.push('very large file'); } else if (gb > 12 && res <= 1080) sc -= 10;

    if (cache === 'cached') sc += 20;
    else if (cache === 'uncached') { sc -= 150; why.push('not downloaded yet'); }

    if (opts.prev) {
      var bg = s.behaviorHints && s.behaviorHints.bingeGroup;
      var pbg = opts.prev.behaviorHints && opts.prev.behaviorHints.bingeGroup;
      if (bg && pbg && bg === pbg) { sc += 50; why.push('same release as last episode'); }
      else {
        var g1 = releaseGroup(t), g2 = releaseGroup(text(opts.prev));
        if (g1 && g1 === g2) sc += 20;
      }
    }
    sc -= (opts.addonIndex || 0) * 2;
    return { score: sc, reasons: why, reject: reject, res: res, lang: lang, cache: cache, gb: gb };
  }

  /* Ranked, playable sources first. Rejected ones are kept (at the end) so the list can explain. */
  function rank(streams, opts) {
    var out = [], i;
    for (i = 0; i < streams.length; i++) {
      var s = streams[i], r = rate(s, { maxRes: opts.maxRes, lang: opts.lang, names: opts.names, season: opts.season, episode: opts.episode, prev: opts.prev, addonIndex: s._addon || 0 });
      out.push({ s: s, r: r, i: i });
    }
    out.sort(function (a, b) {
      if (!!a.r.reject !== !!b.r.reject) return a.r.reject ? 1 : -1;
      return (b.r.score - a.r.score) || (a.i - b.i);
    });
    return out;
  }

  /* Auto-play candidates: never a rejected one (no link, or not English). */
  function autoPick(ranked, count) {
    var ok = [], i;
    for (i = 0; i < ranked.length && ok.length < (count || 3); i++) {
      var x = ranked[i];
      if (x.r.reject) break;
      if (x.r.cache === 'uncached' && ok.length) continue;
      ok.push(x);
    }
    return ok;
  }

  /* Episodes in watch order (specials last and never auto-played into). */
  function episodes(meta) {
    var v = (meta && meta.videos) || [], out = [], i;
    for (i = 0; i < v.length; i++) {
      var e = v[i], season = e.season, ep = e.episode != null ? e.episode : e.number;
      if (season == null || ep == null) continue;
      out.push({ id: e.id || (meta.id + ':' + season + ':' + ep), season: +season, episode: +ep, name: e.name || e.title || ('Episode ' + ep),
        overview: e.overview || e.description || '', thumb: e.thumbnail || '', released: e.released || e.firstAired || '' });
    }
    out.sort(function (a, b) {
      var sa = a.season === 0 ? 9999 : a.season, sb = b.season === 0 ? 9999 : b.season;
      return (sa - sb) || (a.episode - b.episode);
    });
    return out;
  }

  function released(e, now) {
    if (!e.released) return true;
    var t = Date.parse(e.released);
    return isNaN(t) || t <= (now || new Date().getTime()) + 86400000;
  }

  function nextEpisode(meta, season, episode, now) {
    var list = episodes(meta), i;
    for (i = 0; i < list.length; i++) {
      if (list[i].season === season && list[i].episode === episode) {
        var n = list[i + 1];
        if (n && n.season !== 0 && released(n, now)) return n;
        return null;
      }
    }
    return null;
  }

  function parseVideoId(id) {
    var m = /^(.*):(\d+):(\d+)$/.exec(String(id || ''));
    return m ? { base: m[1], season: +m[2], episode: +m[3] } : { base: String(id || ''), season: null, episode: null };
  }

  /* Pick the audio track for the wanted language from AVPlay's getTotalTrackInfo() output. */
  function pickAudioTrack(tracks, lang) {
    var want = lang === 'any' ? null : ['eng', 'en', 'english'];
    var first = -1, i;
    for (i = 0; i < (tracks || []).length; i++) {
      var tr = tracks[i];
      if (tr.type !== 'AUDIO') continue;
      if (first < 0) first = tr.index;
      if (!want) return tr.index;
      var info = {};
      try { info = typeof tr.extra_info === 'string' ? JSON.parse(tr.extra_info) : (tr.extra_info || {}); } catch (e) {}
      var l = String(info.language || info.lang || '').toLowerCase();
      if (isEnglish(l)) return tr.index;
    }
    return first;
  }

  /* True when every audio track names a language and none of them is English: the file is foreign even
     though its name didn't say so. A track without a language could be English, so it doesn't count. */
  function foreignAudio(tracks) {
    var seen = 0;
    for (var i = 0; i < (tracks || []).length; i++) {
      if (tracks[i].type !== 'AUDIO') continue;
      var l = trackLanguage(tracks[i]);
      if (!l || isEnglish(l) || !/^[a-z]{2,3}([-_]|$)|^[a-z]{4,}$/.test(l)) return false;
      seen++;
    }
    return seen > 0;
  }

  function trackLanguage(tr) {
    var info = {};
    try { info = typeof tr.extra_info === 'string' ? JSON.parse(tr.extra_info) : (tr.extra_info || {}); } catch (e) {}
    var l = String(info.language || info.lang || '').toLowerCase().replace(/^\s+|\s+$/g, '');
    /* Ways TVs say "no language given" ("notSet" on some 2020 sets). */
    return /^(un|und|unk|unknown|undefined|undetermined|not[ _-]?set|mis|mul|zxx|qaa|null|none|n\/a|0)$/.test(l) ? '' : l;
  }

  /* SRT or WebVTT text to [{s: ms, e: ms, t: text}], sorted. */
  function parseSubs(raw) {
    var src = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), blocks = src.split(/\n{2,}/), out = [], i;
    var re = /(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/;
    function ms(h, m, sec, f) { return ((+(h || 0) * 60 + +m) * 60 + +sec) * 1000 + +(f + '00').slice(0, 3); }
    for (i = 0; i < blocks.length; i++) {
      var lines = blocks[i].split('\n'), k;
      for (k = 0; k < lines.length; k++) {
        var m = re.exec(lines[k]);
        if (!m) continue;
        var t = lines.slice(k + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/^\s+|\s+$/g, '');
        if (t) out.push({ s: ms(m[1], m[2], m[3], m[4]), e: ms(m[5], m[6], m[7], m[8]), t: t });
        break;
      }
    }
    out.sort(function (a, b) { return a.s - b.s; });
    return out;
  }

  /* Text showing at ms (binary search). */
  function cueAt(cues, ms) {
    var lo = 0, hi = cues.length - 1, hit = '';
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (cues[mid].s <= ms) { lo = mid + 1; } else hi = mid - 1;
    }
    for (var i = hi; i >= 0 && i > hi - 4; i--) if (cues[i].s <= ms && ms < cues[i].e) { hit = cues[i].t + (hit ? '\n' + hit : ''); }
    return hit;
  }

  /* ------------------------------------------------------------ subtitles like Nuvio does them
   * 1. Ask the subtitles addon for the exact file (hash, size, file name), so OpenSubtitles returns
   *    subtitles made for this release first.
   * 2. AutoSync: when the file has its own subtitle track (any language), its cue times are a reference.
   *    Find the shift (and the 25 vs 23.976 fps stretch) that lines the downloaded subtitles up with it. */
  function subsExtra(s) {
    var b = (s && s.behaviorHints) || {}, out = [];
    if (b.videoHash) out.push('videoHash=' + encodeURIComponent(b.videoHash));
    if (b.videoSize) out.push('videoSize=' + encodeURIComponent(b.videoSize));
    if (b.filename) out.push('filename=' + encodeURIComponent(b.filename));
    return out.join('&');
  }

  /* Frame-rate mixups are the usual cause of subtitles drifting: same cues, stretched. */
  var SCALES = [1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25];

  /* Best shift for one stretch: every reference start votes for every cue start near it (100 ms bins,
     smoothed), then the winner is refined to the median of the votes close to it. */
  function bestShift(ref, starts, maxShift) {
    var bins = {}, i, lo = 0, k, key;
    for (i = 0; i < ref.length; i++) {
      while (lo < starts.length && starts[lo] < ref[i] - maxShift) lo++;
      for (k = lo; k < starts.length && starts[k] <= ref[i] + maxShift; k++) {
        key = Math.round((ref[i] - starts[k]) / 100);
        bins[key] = (bins[key] || 0) + 1;
      }
    }
    var best = null, bv = -1, second = -1, sk;
    for (sk in bins) if (bins.hasOwnProperty(sk)) {
      var b = +sk, v = (bins[b - 2] || 0) * 0.5 + (bins[b - 1] || 0) + bins[b] * 1.5 + (bins[b + 1] || 0) + (bins[b + 2] || 0) * 0.5;
      if (v > bv) { if (best !== null && Math.abs(best - b) > 15) second = Math.max(second, bv); bv = v; best = b; }
      else if (Math.abs(best - b) > 15 && v > second) second = v;
    }
    if (best === null) return null;
    var near = [];
    lo = 0;
    for (i = 0; i < ref.length; i++) {
      while (lo < starts.length && starts[lo] < ref[i] - maxShift) lo++;
      for (k = lo; k < starts.length && starts[k] <= ref[i] + maxShift; k++) { var d = ref[i] - starts[k]; if (Math.abs(d - best * 100) <= 300) near.push(d); }
    }
    near.sort(function (a, b) { return a - b; });
    return { shift: near.length ? near[near.length >> 1] : best * 100, votes: bv, second: second };
  }

  /* How many reference starts have a cue start within 400 ms once shifted. */
  function countFits(ref, starts, shift) {
    var n = 0, k = 0;
    for (var i = 0; i < ref.length; i++) {
      var want = ref[i] - shift;
      while (k < starts.length && starts[k] < want - 400) k++;
      if (k < starts.length && Math.abs(starts[k] - want) <= 400) n++;
    }
    return n;
  }

  /* ref: start times (ms, video clock) of the file's own subtitle cues seen so far. cues: the downloaded
     subtitles. Returns {offset, scale, fits, of} (video time = cue time * scale + offset), or
     {none: true} when there's enough reference and nothing fits, or null when it can't tell yet. */
  function syncFit(ref, cues, opts) {
    opts = opts || {};
    var maxShift = opts.maxShift || 20000, minRef = opts.minRef || 8, i, s;
    if (!ref || ref.length < minRef || !cues || !cues.length) return null;
    var r = ref.slice().sort(function (a, b) { return a - b; });
    var top = null;
    for (s = 0; s < SCALES.length; s++) {
      /* Stretches only show over a long stretch of the film. */
      if (SCALES[s] !== 1 && r[r.length - 1] - r[0] < 600000) continue;
      var starts = [];
      for (i = 0; i < cues.length; i++) starts.push(cues[i].s * SCALES[s]);
      var b = bestShift(r, starts, maxShift);
      if (!b) continue;
      var fits = countFits(r, starts, b.shift);
      /* A different stretch has to clearly win over the plain one. */
      if (!top || fits > top.fits * (SCALES[s] === 1 ? 1 : 1.15)) top = { offset: Math.round(b.shift), scale: SCALES[s], fits: fits, of: r.length, votes: b.votes, second: b.second };
    }
    if (!top) return null;
    var ratio = top.fits / top.of;
    if (ratio >= 0.45 && top.fits >= Math.min(minRef, 6) && top.votes >= top.second * 1.5) return top;
    if (r.length >= 25 && ratio < 0.25) return { none: true, fits: top.fits, of: top.of };
    return null;
  }

  /* Text showing at video time ms with a shift, stretch and the viewer's own delay applied. */
  function cueAtSynced(cues, ms, offset, scale, delay) {
    return cueAt(cues, (ms - (offset || 0) - (delay || 0)) / (scale || 1));
  }

  function isEnglish(l) { l = String(l || '').toLowerCase(); return l === 'eng' || l === 'en' || l === 'english' || /^en[-_]/.test(l); }

  /* true when version a is newer than b ("1.2.0" vs "1.1.0") */
  function newer(a, b) {
    var x = String(a || '').replace(/^v/, '').split('.'), y = String(b || '').replace(/^v/, '').split('.');
    for (var i = 0; i < 3; i++) { var d = (+x[i] || 0) - (+y[i] || 0); if (d) return d > 0; }
    return false;
  }

  /* ------------------------------------------------------------ Nuvio account sync
   * Same contract as Nuvio's own clients: sync_pull_watch_progress / sync_push_watch_progress, one row per
   * title (movie) or episode, keyed "tt123" or "tt123_s2e5". Positions are milliseconds. */
  var WATCHED = 0.9;

  function progressKey(contentId, season, episode) {
    var id = String(contentId || '').split(':')[0];
    return season != null && episode > 0 ? id + '_s' + season + 'e' + episode : id;
  }

  function msOf(v) {
    if (v == null || v === '') return 0;
    if (typeof v === 'string' && /[-T]/.test(v)) { var d = Date.parse(v); return isNaN(d) ? 0 : d; }
    var n = +v;
    if (!isFinite(n) || n <= 0) return 0;
    return n > 1e12 ? n : n * 1000;
  }

  /* Rows from sync_pull_watch_progress to [{contentId, type, season, episode, videoId, pos, dur, t, key}]. */
  function parseProgressRows(rows) {
    var out = [], i;
    for (i = 0; i < (rows || []).length; i++) {
      var r = rows[i] || {}, raw = String(r.content_id || '');
      if (!raw) continue;
      var parts = raw.split(':'), id = parts[0];
      var pos = r.position_ms != null ? +r.position_ms : +r.position, dur = r.duration_ms != null ? +r.duration_ms : +r.duration;
      if (!isFinite(pos) || !isFinite(dur) || dur < 60000) continue;
      var s = r.season != null ? +r.season : null, e = r.episode != null ? +r.episode : null;
      if (!(e > 0) && parts.length === 3) { s = +parts[1]; e = +parts[2]; }
      if (!(e > 0)) { s = null; e = null; }
      var t = msOf(r.updated_at) || msOf(r.last_watched) || msOf(r.last_watched_at);
      out.push({ contentId: id, type: e ? 'series' : (r.content_type === 'series' ? 'series' : 'movie'), season: s, episode: e,
        videoId: e ? id + ':' + s + ':' + e : id, pos: Math.max(0, pos), dur: dur, t: t, key: progressKey(id, s, e) });
    }
    return out;
  }

  function finished(p) { return !!(p && p.dur && p.pos >= p.dur * WATCHED); }

  /* Newest row per title, newest first: what Continue Watching shows. hidden = {contentId: removedAt}. */
  function cwFromProgress(list, hidden) {
    var best = {}, order = [], i;
    for (i = 0; i < list.length; i++) {
      var p = list[i];
      if (hidden && hidden[p.contentId] && hidden[p.contentId] >= p.t) continue;
      if (!best[p.contentId]) { best[p.contentId] = p; order.push(p.contentId); }
      else if (p.t > best[p.contentId].t) best[p.contentId] = p;
    }
    var out = [];
    for (i = 0; i < order.length; i++) {
      var b = best[order[i]];
      if (b.type === 'movie' && finished(b)) continue;
      if (!b.pos && !finished(b)) continue;
      out.push(b);
    }
    out.sort(function (a, b) { return b.t - a.t; });
    return out;
  }

  /* One entry for sync_push_watch_progress. */
  function pushRow(contentId, type, season, episode, pos, dur, t) {
    var ep = season != null && episode > 0;
    return { content_id: contentId, content_type: ep ? 'series' : (type || 'movie'), video_id: ep ? contentId + ':' + season + ':' + episode : contentId,
      season: ep ? season : null, episode: ep ? episode : null, position: Math.round(pos), duration: Math.round(dur),
      last_watched: t, progress_key: progressKey(contentId, season, episode) };
  }

  /* What a phone or Siri asks for ("continue", "pause", "the office") as a command. */
  function sayCommand(q) {
    var s = String(q || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s|\s$/g, '');
    s = s.replace(/^(please|hey|ok|okay) /, '').replace(/ (on|to) (the )?tv$/, '').replace(/ please$/, '');
    if (/^(play|unpause|resume playback|keep going)$/.test(s)) return { t: 'resume' };
    s = s.replace(/^(play|watch|put on|start|turn on) /, 'play ');
    if (/^(play )?(continue|resume|keep watching|my show|continue watching|where i left off|what i was watching)$/.test(s)) return { t: 'continue' };
    if (/^(pause|hold on|wait)( it)?$/.test(s)) return { t: 'pause' };
    if (/^(stop|quit|close|exit)( it| watching| the tv)?$/.test(s)) return { t: 'stop' };
    if (/^(next|next episode|skip episode|play the next episode|play next episode)$/.test(s)) return { t: 'next' };
    var m = /^(?:skip |go )?(back|rewind|forward|ahead|skip ahead|fast forward)(?: by)? ?(\d+)? ?(seconds?|secs?|minutes?|mins?)?$/.exec(s);
    if (m) { var n = +(m[2] || (/min/.test(m[3] || '') ? 1 : 30)); if (/min/.test(m[3] || '')) n *= 60; return { t: 'seek', by: (/back|rewind/.test(m[1]) ? -1 : 1) * n * 1000 }; }
    var title = s.replace(/^play /, '');
    var ep = /^(.*?)(?: season (\d+))?(?: episode (\d+))?$/.exec(title);
    var se = /^(.*?) s(\d{1,2}) ?e(\d{1,3})$/.exec(title);
    if (se) return { t: 'search', q: se[1], season: +se[2], episode: +se[3] };
    if (ep && ep[3]) return { t: 'search', q: ep[1], season: ep[2] ? +ep[2] : 1, episode: +ep[3] };
    if (!title) return { t: 'continue' };
    return { t: 'search', q: title.replace(/ (the )?(show|series|movie|film)$/, '') };
  }

  /* Pick the search result that matches a spoken title best. Titles already in progress win ties. */
  function bestMatch(results, q, inProgress) {
    var want = String(q || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/^\s|\s$/g, ''), best = null, bs = -1e9, i;
    for (i = 0; i < (results || []).length; i++) {
      var r = results[i], name = String(r.name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/^\s|\s$/g, ''), sc = 0;
      if (name === want) sc += 100; else if (name.replace(/^the /, '') === want.replace(/^the /, '')) sc += 90;
      else if (name.indexOf(want) === 0) sc += 50; else if (name.indexOf(want) >= 0) sc += 25;
      if (inProgress && inProgress[r.id]) sc += 60;
      sc -= i * 3;
      if (sc > bs) { bs = sc; best = r; }
    }
    return best;
  }

  return {
    progressKey: progressKey, parseProgressRows: parseProgressRows, cwFromProgress: cwFromProgress, pushRow: pushRow, finished: finished,
    sayCommand: sayCommand, bestMatch: bestMatch, msOf: msOf,
    parseSubs: parseSubs, cueAt: cueAt, isEnglish: isEnglish, newer: newer, subsExtra: subsExtra, syncFit: syncFit, cueAtSynced: cueAtSynced,
    text: text, language: language, resolution: resolution, sizeGb: sizeGb, sizeOf: sizeOf, episodeTags: episodeTags,
    matchesEpisode: matchesEpisode, cacheState: cacheState, releaseGroup: releaseGroup, rate: rate, rank: rank,
    autoPick: autoPick, episodes: episodes, nextEpisode: nextEpisode, parseVideoId: parseVideoId,
    pickAudioTrack: pickAudioTrack, foreignAudio: foreignAudio, trackLanguage: trackLanguage, flags: flags
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Core;
