/*! Minilytics session replay — add after script.js:
    <script defer data-website-id="SITE_ID" src="https://YOUR-HOST/js/replay.js"></script>
    Nothing is recorded until replay is on in the site's settings. After your consent banner: minilyticsReplay.start() / .stop() */
(function () {
  'use strict';
  var w = window, d = document, loc = w.location, nav = w.navigator;
  var script = d.currentScript;
  if (!script || w.minilyticsReplay) return;
  var siteId = script.getAttribute('data-website-id');
  var host = new URL(script.src).origin;
  var endpoint = script.getAttribute('data-api') || host + '/api/replay';

  var cfg = null, agreed = false, stopped = false, sid = null, stopRecord = null;
  var pageStart = Date.now(), seq = 0, tries = 0, sending = false, plain = false;
  var buffer = [], size = 0, retry = null, lastAction = Date.now(), timer = 0;
  var FLUSH = 5000, IDLE = 5 * 60000, BEACON = 60000, MAX_BUFFER = 8 * 1024 * 1024;

  w.minilyticsReplay = {
    start: function () { agreed = true; stopped = false; begin(); },
    stop: function () { agreed = false; end(); buffer = []; size = 0; retry = null; }
  };

  // Visitors who asked not to be tracked, the site owner (?ml_ignore=true) and automated browsers are never recorded.
  var ignored = false;
  try { ignored = localStorage.getItem('ml_ignore') === '1'; } catch (e) {}
  if (!siteId || ignored || nav.webdriver || nav.doNotTrack === '1' || w.doNotTrack === '1' || nav.globalPrivacyControl) {
    stopped = true;
    w.minilyticsReplay.start = function () {};
    return;
  }

  fetch(endpoint + '/config?w=' + encodeURIComponent(siteId), { credentials: 'omit' })
    .then(function (r) { return r.json(); })
    .then(function (c) { if (c && c.on) { cfg = c; begin(); } })
    .catch(function () {});

  // ---- who and where
  // The same share of visits is picked on every page, without storing anything: the visit's id decides.
  function picked(id) {
    var h = 2166136261;
    for (var i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    return (h >>> 0) % 100 < cfg.sample;
  }
  function skipped() {
    var path = loc.pathname;
    return cfg.exclude.some(function (rule) {
      return rule.slice(-1) === '*' ? path.indexOf(rule.slice(0, -1)) === 0 : path.replace(/(.)\/$/, '$1') === rule.replace(/(.)\/$/, '$1');
    });
  }

  function begin(waited) {
    if (!cfg || stopped || timer || (cfg.wait && !agreed)) return;
    var ml = w.minilytics;
    var id = ml && ml.attribution ? ml.attribution().ml_session_id : null;
    if (!id) { // cookieless mode learns its id from the first answer
      if ((waited || 0) < 20) setTimeout(function () { begin((waited || 0) + 1); }, 500);
      return;
    }
    if (!picked(id)) return;
    sid = id;
    timer = setInterval(tick, FLUSH);
    load(function () { if (!stopped && timer) { resume(); setTimeout(flush, 1500); } });
  }
  function load(done) {
    if (w.rrwebRecord) return done();
    var s = d.createElement('script');
    s.src = host + '/js/rrweb-record.min.js';
    s.onload = done;
    s.onerror = end;
    d.head.appendChild(s);
  }
  function tick() {
    if (Date.now() - pageStart > cfg.maxMs || Date.now() - lastAction > IDLE) { flush(); return end(); }
    if (stopRecord ? skipped() : w.rrwebRecord && !skipped()) { if (stopRecord) pause(); else resume(); }
    flush();
  }
  function resume() {
    if (stopRecord || skipped()) return;
    stopRecord = w.rrwebRecord.record({
      emit: emit,
      maskAllInputs: true,
      maskTextSelector: cfg.maskText ? '*' : '.ml-mask, [data-private]',
      blockSelector: '.ml-block, [data-ml-block]',
      sampling: { mousemove: 100, scroll: 200, media: 800, input: 'last' },
      slimDOMOptions: 'all',
      recordCanvas: false,
      collectFonts: false
    });
  }
  function pause() {
    if (stopRecord) stopRecord();
    stopRecord = null;
  }
  function end() {
    stopped = true;
    clearInterval(timer);
    timer = 0;
    pause();
  }

  // ---- what leaves the browser
  var PRIVATE_PARAM = /^(e-?mail|name|phone|password|pass|token|access_token|id_token|auth|code|secret|key|api_key|license_key|license)$/i;
  function cleanUrl(v) {
    if (/^(mailto|tel|sms):/i.test(v)) return '#';
    if (v.indexOf('?') < 0) return v;
    try {
      var u = new URL(v, loc.href), drop = [];
      u.searchParams.forEach(function (_, k) { if (PRIVATE_PARAM.test(k)) drop.push(k); });
      if (!drop.length) return v;
      drop.forEach(function (k) { u.searchParams.delete(k); });
      return u.toString();
    } catch (e) { return v; }
  }
  // Text also hides in attributes, which the text mask doesn't cover.
  var TEXT_ATTR = { title: 1, alt: 1, placeholder: 1, 'aria-label': 1, 'aria-description': 1, content: 1, label: 1, srcdoc: 1 };
  function clean(key, v) {
    if (typeof v !== 'string') return v;
    if (/^on[a-z]+$/.test(key)) return ''; // the page's own code (onclick="…"): never needed to play it back
    if (key === 'href' || key === 'action') return cleanUrl(v);
    if (cfg.maskText && (TEXT_ATTR[key] || (key.indexOf('data-') === 0))) return v.replace(/\S/g, '*');
    return v;
  }
  function emit(ev) {
    if (stopped) return;
    if (skipped()) return void setTimeout(pause, 0); // a private page opened without a page load
    if (ev.type === 3 && ev.data.source > 0 && ev.data.source < 8) lastAction = Date.now();
    var json = JSON.stringify(ev, clean);
    buffer.push(json);
    size += json.length;
    if (size > MAX_BUFFER) end();
  }
  function take() {
    if (!buffer.length) return null;
    var out = { n: seq++, json: '[' + buffer.join(',') + ']' };
    buffer = [];
    size = 0;
    return out;
  }
  function address(n) {
    return endpoint + '?w=' + encodeURIComponent(siteId) + '&s=' + encodeURIComponent(sid) + '&p=' + pageStart + '&n=' + n;
  }
  function pack(json) {
    if (plain || !w.CompressionStream) return Promise.resolve(new Blob([json], { type: 'text/plain' }));
    return new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
      .then(function (b) { return new Blob([b], { type: 'text/plain' }); }); // text/plain: no extra preflight request
  }
  function flush() {
    if (sending || !sid) return;
    var piece = retry || take();
    if (!piece) return;
    sending = true;
    var again = false;
    retry = piece; // kept until it has arrived: a recording with a hole can't be played
    pack(piece.json)
      .then(function (blob) {
        return fetch(address(piece.n), { method: 'POST', body: blob, credentials: 'omit', keepalive: blob.size < BEACON });
      })
      .then(function (r) {
        if (r.ok) { retry = null; tries = 0; }
        else if (r.status === 422 && !plain) plain = again = true; // something here damages gzip: use JSON from now on
        else if (r.status !== 409 && r.status < 500) end();
        else if (++tries > 3) end();
      })
      .catch(function () { if (++tries > 3) end(); })
      .then(function () { sending = false; if (again) flush(); });
  }
  // The page is going away: no time to compress, so send the tail as it is when it fits.
  function last() {
    if (stopped || !sid || d.visibilityState === 'visible' && !this) return;
    var pieces = [];
    if (retry && !sending) pieces.push(retry);
    var tail = take();
    if (tail) pieces.push(tail);
    pieces.forEach(function (p) {
      var ok = p.json.length < BEACON && nav.sendBeacon && nav.sendBeacon(address(p.n), new Blob([p.json], { type: 'text/plain' }));
      if (ok) { if (p === retry) retry = null; return; }
      pack(p.json).then(function (blob) {
        fetch(address(p.n), { method: 'POST', body: blob, credentials: 'omit', keepalive: blob.size < BEACON }).catch(function () {});
      });
      if (p === retry) retry = null;
    });
  }
  d.addEventListener('visibilitychange', function () { if (d.visibilityState === 'hidden') last.call(true); });
  w.addEventListener('pagehide', function () { last.call(true); });
})();
