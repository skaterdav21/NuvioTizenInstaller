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
  var FOREIGN = /\b(ITA|ITALIAN|FRE|FRENCH|TRUEFRENCH|VFF|VFQ|VF2|VOSTFR|GER|GERMAN|DEU|SPA|ESP|SPANISH|LATINO|LAT|CASTELLANO|RUS|RUSSIAN|HIN|HINDI|TAM|TAMIL|TEL|TELUGU|MAL|MALAYALAM|KAN|KANNADA|BENGALI|KOR|KOREAN|JPN|JAPANESE|POR|PORTUGUESE|PT-?BR|DUBLADO|POL|POLISH|PL|TUR|TURKISH|ARA|ARABIC|CHI|CHINESE|MANDARIN|UKR|UKRAINIAN|CZE|CZECH|HUN|HUNGARIAN|NL|DUTCH|SWE|SWEDISH|NOR|DAN|FIN|GREEK|HEB|HEBREW|THAI|VIE|VIETNAMESE|IND|INDONESIAN)\b/i;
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

  /* 'en' | 'foreign' | 'multi' | 'unknown' */
  function language(t) {
    var f = flags(t), foreignFlag = false, i;
    for (i = 0; i < f.length; i++) if (f[i] !== 'GB' && f[i] !== 'US') foreignFlag = true;
    var foreign = FOREIGN.test(t) || foreignFlag;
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
      var p = /\bS(\d{1,2})\b(?![ ._-]?E\d)|\bSeason[ ._]?(\d{1,2})\b/i.exec(t);
      if (p) out.push({ s: +(p[1] || p[2]), e: null, to: null });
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

  /*
   * opts: { maxRes: 2160|1080, lang: 'en'|'any', season, episode, prev: stream played last (for next
   * episode), addonIndex }. Returns { score, reasons[], reject: string|null, res, lang, cache }.
   */
  function rate(s, opts) {
    opts = opts || {};
    var t = text(s), sc = 0, why = [], reject = null;
    var res = resolution(t), lang = language(t), cache = cacheState(s), gb = sizeGb(t);
    var maxRes = opts.maxRes || 1080;

    if (!s.url) reject = 'no direct link (set up debrid in the addon)';
    if (opts.season != null) {
      var ep = matchesEpisode(t, opts.season, opts.episode);
      if (ep === false) reject = 'file is a different episode';
      else if (ep === true) { sc += 15; }
    }

    if (res === 2160) { if (maxRes >= 2160) { sc += 60; why.push('4K'); } else { sc -= 120; why.push('4K (too much for this TV)'); } }
    else if (res === 1080) { sc += 50; why.push('1080p'); }
    else if (res === 720) { sc += 25; why.push('720p'); }
    else if (res === 480) { sc -= 20; why.push('SD'); }

    if (opts.lang !== 'any') {
      if (lang === 'foreign') { sc -= 400; why.push('not English'); }
      else if (lang === 'multi') { sc += 5; why.push('multi-audio, English track picked'); }
      else if (lang === 'en') { sc += 20; why.push('English'); }
    }

    /* Samsung can't show Dolby Vision; DV-only files come out purple and green. */
    var dv = /\b(DV|DoVi|Dolby[ .]?Vision)\b/i.test(t), hdr = /\bHDR(10\+?)?\b/i.test(t);
    if (dv && !hdr) { sc -= 160; why.push('Dolby Vision only'); }
    else if (dv) { sc -= 15; }
    if (hdr && maxRes < 2160) sc -= 40;
    /* Samsung TVs since 2018 have no DTS decoder, and TrueHD isn't passed through by apps. */
    if (/\bTrueHD\b/i.test(t)) { sc -= 70; why.push('TrueHD audio'); }
    else if (/\bDTS(-?HD|-?X|-?MA|-?ES)?\b/i.test(t)) { sc -= 70; why.push('DTS audio'); }
    if (/\bremux\b/i.test(t)) { sc -= 35; why.push('remux (huge)'); }
    if (/\b(cam|camrip|hdcam|ts|telesync|hdts|tc)\b/i.test(t) && !/\bdts\b/i.test(t)) { sc -= 300; why.push('cam'); }
    if (/\b(AV1)\b/i.test(t)) { sc -= 80; why.push('AV1'); }
    if (/\b(web-?dl|webrip|amzn|nf|dsnp|hmax|atvp)\b/i.test(t)) sc += 8;

    if (cache === 'cached') { sc += 40; why.push('ready'); }
    else if (cache === 'uncached') { sc -= 250; why.push('not downloaded yet'); }

    if (gb) {
      if (gb > (res === 2160 ? 45 : 18)) sc -= 30;
      if (opts.season == null && gb < 0.35) sc -= 25;
    }

    if (opts.prev) {
      var bg = s.behaviorHints && s.behaviorHints.bingeGroup;
      var pbg = opts.prev.behaviorHints && opts.prev.behaviorHints.bingeGroup;
      if (bg && pbg && bg === pbg) { sc += 120; why.push('same release as last episode'); }
      else {
        var pt = text(opts.prev);
        var g1 = releaseGroup(t), g2 = releaseGroup(pt);
        if (g1 && g1 === g2) sc += 30;
        if (res && res === resolution(pt)) sc += 15;
      }
    }
    sc -= (opts.addonIndex || 0) * 2;
    return { score: sc, reasons: why, reject: reject, res: res, lang: lang, cache: cache, gb: gb };
  }

  /* Ranked, playable sources first. Rejected ones are kept (at the end) so the list can explain. */
  function rank(streams, opts) {
    var out = [], i;
    for (i = 0; i < streams.length; i++) {
      var s = streams[i], r = rate(s, { maxRes: opts.maxRes, lang: opts.lang, season: opts.season, episode: opts.episode, prev: opts.prev, addonIndex: s._addon || 0 });
      out.push({ s: s, r: r, i: i });
    }
    out.sort(function (a, b) {
      if (!!a.r.reject !== !!b.r.reject) return a.r.reject ? 1 : -1;
      return (b.r.score - a.r.score) || (a.i - b.i);
    });
    return out;
  }

  /* Auto-play candidates: no rejects and nothing foreign-only unless that's all there is. */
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
      for (var k = 0; k < want.length; k++) if (l === want[k]) return tr.index;
    }
    return first;
  }

  function trackLanguage(tr) {
    var info = {};
    try { info = typeof tr.extra_info === 'string' ? JSON.parse(tr.extra_info) : (tr.extra_info || {}); } catch (e) {}
    return String(info.language || info.lang || '').toLowerCase();
  }

  return {
    text: text, language: language, resolution: resolution, sizeGb: sizeGb, episodeTags: episodeTags,
    matchesEpisode: matchesEpisode, cacheState: cacheState, releaseGroup: releaseGroup, rate: rate, rank: rank,
    autoPick: autoPick, episodes: episodes, nextEpisode: nextEpisode, parseVideoId: parseVideoId,
    pickAudioTrack: pickAudioTrack, trackLanguage: trackLanguage, flags: flags
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Core;
