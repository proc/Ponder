'use strict';
// The network latency overlay: a small plate in a corner of the board while
// the game on it goes over the network.
//
// - A live Lichess game (your engine's, your own, or one watched): the
//   backend pings Lichess's own server (a small request on an open
//   connection, every few seconds; not Cloudflare's edge in front of it) and
//   times each move sent there; it sends the "netLatency" event.
// - Ponder opened in a browser (Settings → Web): the way between this
//   browser and Ponder on the computer, timed here, for any game going on.
//
// Settings → Appearance → Board: on or off, the corner, compact or detailed,
// and how often to ping. Kept in localStorage ('netLatency').
(() => {
  const KEY = 'netLatency';
  const DEFAULTS = { on: true, corner: 'top-left', detail: 'full', interval: 5 };
  const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const NETWORK_KINDS = new Set(['bot', 'play', 'spectate']);
  const WEB = window.board?.inBrowser === true; // set by web-bridge.js only (board.web is the Web settings)
  const WINDOW = 30; // pings kept, as the backend keeps them

  let prefs = load();
  let reading = null; // the backend's last "netLatency" reading
  const link = { samples: [], timer: null, busy: false }; // browser ↔ Ponder

  function load() {
    try {
      const p = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
      if (!CORNERS.includes(p.corner)) p.corner = DEFAULTS.corner;
      if (p.detail !== 'compact') p.detail = 'full';
      p.interval = Math.min(60, Math.max(1, Number(p.interval) || DEFAULTS.interval));
      p.on = p.on !== false;
      return p;
    } catch { return { ...DEFAULTS }; }
  }

  function save(patch) {
    prefs = { ...prefs, ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
    configureBackend();
    sync();
  }

  let baseUrl = '';
  async function configureBackend() {
    try { await api.backend('netLatencyConfig', { on: prefs.on, interval: prefs.interval, baseUrl }); } catch { /* an older backend */ }
  }
  (async () => {
    try { baseUrl = (await api.lichess.settings())?.baseUrl ?? ''; } catch { /* the default Lichess */ }
    configureBackend();
  })();

  // The Lichess game on the board, if it is live.
  const lichessGame = () => {
    const ext = typeof state !== 'undefined' ? state?.external : null;
    return ext?.live && NETWORK_KINDS.has(ext.kind) ? ext.id : '';
  };
  // Any game going on, for the browser's link to Ponder.
  const gameOn = () => typeof state !== 'undefined' && Boolean(state && (state.active || state.external?.live));

  // Good, fair or poor, for the colour: by round trip in ms.
  const grade = (msv, lost) => (lost || msv < 0 ? 'poor' : msv < 100 ? 'good' : msv < 250 ? 'fair' : 'poor');
  const fmt = (msv) => (msv < 0 ? 'lost' : msv < 10 ? `${msv.toFixed(1)} ms` : `${Math.round(msv)} ms`);

  // The last pings, oldest on the left; a lost one is a red tick.
  function sparkline(samples) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'nl-spark');
    svg.setAttribute('viewBox', '0 0 60 16');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const top = Math.max(50, ...samples.filter((x) => x >= 0)) * 1.1;
    const step = 60 / (WINDOW - 1);
    const x0 = 60 - step * (samples.length - 1);
    let d = '', pen = false;
    samples.forEach((v, i) => {
      const x = (x0 + i * step).toFixed(1);
      if (v < 0) {
        const tick = document.createElementNS(ns, 'line');
        for (const [k, val] of [['class', 'nl-lost'], ['x1', x], ['x2', x], ['y1', 0], ['y2', 16]]) tick.setAttribute(k, val);
        svg.append(tick);
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${x},${(15 - (v / top) * 14).toFixed(1)}`;
      pen = true;
    });
    if (d) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.prepend(path);
    }
    return svg;
  }

  function stats(samples) {
    const ok = samples.filter((x) => x >= 0);
    const avg = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : 0;
    let jitter = 0;
    for (let i = 1; i < ok.length; i++) jitter += Math.abs(ok[i] - ok[i - 1]);
    if (ok.length > 1) jitter /= ok.length - 1;
    const loss = samples.length ? (100 * (samples.length - ok.length)) / samples.length : 0;
    return { last: samples.length ? samples[samples.length - 1] : -1, avg, jitter, loss };
  }

  function row(label, msv, extra, title) {
    return el('div', { className: `nl-row ${grade(msv)}`, title }, [
      el('i', { className: 'nl-dot' }),
      el('span', { className: 'nl-label', textContent: label }),
      el('b', { textContent: fmt(msv) }),
      ...(extra ? [el('span', { className: 'nl-extra', textContent: extra })] : []),
    ]);
  }

  function render() {
    const box = document.getElementById('net-latency');
    if (!box) return;
    const game = lichessGame();
    const lichess = Boolean(game);
    const web = WEB && gameOn();
    box.hidden = !prefs.on || !(lichess || web);
    if (box.hidden) return;
    const under = box.classList.contains('nl-under');
    box.className = `nl-${prefs.corner} nl-${prefs.detail}${under ? ' nl-under' : ''}`;
    const parts = [];
    const r = reading && reading.game === game ? reading : null;
    if (lichess) {
      const host = r?.host?.replace(/:443$/, '') || 'Lichess';
      if (!r) {
        parts.push(el('div', { className: 'nl-row nl-wait', textContent: 'Lichess · measuring…' }));
      } else if (prefs.detail === 'compact') {
        parts.push(row('Lichess', r.ping, '', `Round trip to ${host}: ${fmt(r.ping)} (mean ${fmt(r.avg)}, ±${Math.round(r.jitter)} ms, ${Math.round(r.loss)}% lost)` + (r.moves ? `. Last move sent: ${fmt(r.move)}` : '')));
      } else {
        parts.push(row('Lichess', r.ping, `±${Math.round(r.jitter)}${r.loss ? ` · ${Math.round(r.loss)}% lost` : ''}`,
          `A request answered by Lichess's own server every ${prefs.interval} s: the round trip a move makes, from here through Cloudflare to Lichess and back. ±: how much it varies from one ping to the next. Mean ${fmt(r.avg)} over the last ${r.samples.length}.`));
        if (r.moves) parts.push(row('Move', r.move, `avg ${fmt(r.moveAvg)}`, `The last move sent to Lichess, from the request going out to Lichess's answer (the network both ways and Lichess's handling). Mean over ${r.moves} move${r.moves === 1 ? '' : 's'} of this game.`));
        parts.push(sparkline(r.samples));
      }
    }
    if (web) {
      const s = stats(link.samples);
      if (!link.samples.length) parts.push(el('div', { className: 'nl-row nl-wait', textContent: 'Ponder · measuring…' }));
      else if (prefs.detail === 'compact') parts.push(row('Ponder', s.last, '', `This browser to Ponder on the computer: ${fmt(s.last)} (mean ${fmt(s.avg)})`));
      else {
        parts.push(row('Ponder', s.last, `±${Math.round(s.jitter)}${s.loss ? ` · ${Math.round(s.loss)}% lost` : ''}`, `This browser to Ponder on the computer, one request every ${prefs.interval} s. Mean ${fmt(s.avg)} over the last ${link.samples.length}.`));
        if (!lichess) parts.push(sparkline(link.samples));
      }
    }
    box.replaceChildren(...parts);
  }

  // The browser's way to Ponder: a small request, timed.
  async function pingLink() {
    if (link.busy) return;
    link.busy = true;
    const start = performance.now();
    let msv = -1;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 3000);
      const res = await fetch('/api/ping', { cache: 'no-store', signal: ctl.signal });
      clearTimeout(t);
      // Any answer is a round trip, even an error from an older Ponder
      // without /api/ping; only no answer at all is lost.
      if (res.status > 0) msv = performance.now() - start;
    } catch { /* no answer: lost */ }
    link.busy = false;
    link.samples.push(msv);
    if (link.samples.length > WINDOW) link.samples.shift();
    render();
  }

  function syncLink() {
    const want = WEB && prefs.on && gameOn();
    if (want && !link.timer) {
      pingLink();
      link.timer = setInterval(pingLink, prefs.interval * 1000);
    } else if (!want && link.timer) {
      clearInterval(link.timer);
      link.timer = null;
      link.samples = [];
    }
  }

  let lastGame = '';
  function sync() {
    const game = lichessGame();
    // A new Lichess game: measure at once rather than at the next tick.
    if (game && game !== lastGame && prefs.on) api.backend('netLatencyConfig', { on: true, interval: prefs.interval, baseUrl }).catch(() => {});
    lastGame = game;
    if (link.timer && link.every !== prefs.interval) { clearInterval(link.timer); link.timer = null; }
    syncLink();
    link.every = prefs.interval;
    render();
  }

  api.onEvent((event, data) => {
    if (event !== 'netLatency') return;
    reading = data;
    render();
  });

  // Settings → Appearance → Board.
  function fillSettings() {
    $('#net-latency-on').checked = prefs.on;
    $('#net-latency-corner').value = prefs.corner;
    $('#net-latency-detail').value = prefs.detail;
    $('#net-latency-interval').value = String(prefs.interval);
    for (const id of ['#net-latency-corner', '#net-latency-detail', '#net-latency-interval']) $(id).disabled = !prefs.on;
  }
  $('#net-latency-on').onchange = (e) => { save({ on: e.target.checked }); fillSettings(); };
  $('#net-latency-corner').onchange = (e) => save({ corner: e.target.value });
  $('#net-latency-detail').onchange = (e) => save({ detail: e.target.value });
  $('#net-latency-interval').onchange = (e) => save({ interval: Number(e.target.value) });
  // The plate lets clicks through; it fades while the pointer is over it.
  const wrap = document.querySelector('.board-wrap');
  const fade = (e) => {
    const box = document.getElementById('net-latency');
    if (box.hidden) return;
    const r = box.getBoundingClientRect();
    const near = e.type !== 'pointerleave' && e.clientX >= r.left - 6 && e.clientX <= r.right + 6 && e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6;
    box.classList.toggle('nl-under', near);
  };
  wrap?.addEventListener('pointermove', fade, { passive: true });
  wrap?.addEventListener('pointerleave', fade, { passive: true });

  window.syncNetLatency = sync;
  window.fillNetLatencySettings = fillSettings;
  sync();
})();
