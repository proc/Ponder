'use strict';
// Ponder opened in a browser over Tailscale (app/web.js). In the window,
// Electron's preload.js gives the page window.board; here this file does,
// with the same names. Each call goes to the server, which hands it to the
// handler the window would have reached. What needs the computer's own
// dialogs is done the browser's way where there is one (a download, a file
// sent up), and otherwise says it is done on the computer.
(() => {
  if (window.board) return; // in the window: preload.js has done this

  // What the page keeps (settings, layout, match history) is in
  // localStorage, and the window's is the one that counts: this browser's
  // is made the same before any other script reads it (the server sent it
  // as web-storage.js), and what is saved here from now on is sent back.
  const kept = window.__ponderStorage;
  delete window.__ponderStorage;
  if (kept && typeof kept === 'object') {
    const setItem = Storage.prototype.setItem, removeItem = Storage.prototype.removeItem;
    try {
      localStorage.clear();
      for (const [k, v] of Object.entries(kept)) setItem.call(localStorage, k, v);
    } catch { /* storage is full or off: the page goes on with what it has */ }
    let set = {}, remove = new Set(), timer = null;
    const flush = () => {
      clearTimeout(timer);
      timer = null;
      if (!Object.keys(set).length && !remove.size) return;
      const body = JSON.stringify({ set, remove: [...remove] });
      set = {};
      remove = new Set();
      // keepalive: it still goes when the tab is being closed (up to 64 KB).
      fetch('/api/storage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: body.length < 60000 }).catch(() => {});
    };
    const soon = () => { timer ??= setTimeout(flush, 400); };
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage) { set[String(k)] = String(v); remove.delete(String(k)); soon(); }
    };
    Storage.prototype.removeItem = function (k) {
      removeItem.call(this, k);
      if (this === localStorage) { delete set[String(k)]; remove.add(String(k)); soon(); }
    };
    addEventListener('pagehide', flush);
  }

  function decode(v, depth = 0) {
    if (!v || typeof v !== 'object' || depth > 3) return v;
    if (typeof v.__bytes === 'string') return Uint8Array.from(atob(v.__bytes), (c) => c.charCodeAt(0));
    if (Array.isArray(v)) return v.map((x) => decode(x, depth + 1));
    for (const k of Object.keys(v)) v[k] = decode(v[k], depth + 1);
    return v;
  }

  async function answer(res) {
    if (res.status === 401) { location.href = '/login'; throw new Error('Signed out'); }
    let body = null;
    try { body = await res.json(); } catch { /* not ours */ }
    if (!body) throw new Error(`Ponder on the computer did not answer (${res.status}).`);
    if (!body.ok) throw new Error(body.error || 'Something went wrong');
    return decode(body.data);
  }
  const invoke = async (channel, ...args) => {
    let res;
    try {
      res = await fetch('/api/invoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, args }) });
    } catch { throw new Error('Ponder on the computer cannot be reached.'); }
    return answer(res);
  };

  // Events from the backend, as the window gets them.
  const listeners = new Map(); // channel → set of handlers
  const on = (channel, handler) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(handler);
    return () => listeners.get(channel).delete(handler);
  };
  const stream = new EventSource('/api/events');
  stream.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    for (const h of listeners.get(msg.channel) ?? []) h(...(msg.args ?? []));
  };
  // The stream ends when the session does (signed out, or no longer allowed).
  stream.onerror = () => {
    if (stream.readyState !== EventSource.CLOSED) return;
    fetch('/api/me').then((r) => { if (r.status === 401) location.href = '/login'; }).catch(() => {});
  };

  // A short note at the foot of the page.
  let noteTimer = null;
  function note(text) {
    let box = document.getElementById('web-note');
    if (!box) {
      box = document.createElement('div');
      box.id = 'web-note';
      box.setAttribute('role', 'status');
      Object.assign(box.style, {
        position: 'fixed', left: '50%', bottom: '1.2rem', transform: 'translateX(-50%)', zIndex: '2147483000',
        maxWidth: '34rem', padding: '0.55rem 0.9rem', borderRadius: '9px', background: '#1d1d1f', color: '#fff',
        font: '13px/1.4 -apple-system, system-ui, sans-serif', boxShadow: '0 4px 18px rgb(0 0 0 / .3)',
      });
      // In an open dialog, so it shows over it.
      (document.querySelector('dialog[open]') ?? document.body).append(box);
    } else {
      (document.querySelector('dialog[open]') ?? document.body).append(box);
    }
    box.textContent = text;
    box.hidden = false;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { box.hidden = true; }, 5000);
  }
  // For what only the computer can do: says so, and answers as a cancelled dialog does.
  const onComputer = (what) => async () => { note(`${what} is done in Ponder on the computer itself, not from a browser.`); return null; };

  // Choose a file here and send it to the computer: { name, path } there.
  function pickFile(accept) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.onchange = () => resolve(input.files[0] ?? null);
      input.oncancel = () => resolve(null);
      input.click();
    });
  }
  async function sendFile(file) {
    note(`Sending ${file.name} to the computer…`);
    let res;
    try {
      res = await fetch(`/api/upload?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    } catch { throw new Error('The file could not be sent to the computer.'); }
    const sent = await answer(res);
    note(`${file.name} sent.`);
    return sent;
  }
  async function chooseAndSend(accept) {
    const file = await pickFile(accept);
    return file ? sendFile(file) : null;
  }

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // Browsers keep the clipboard for https pages; a tailnet address is plain
  // http, so copying falls back to the old way and pasting has none.
  async function copyText(text) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(String(text));
    const box = document.createElement('textarea');
    box.value = String(text);
    Object.assign(box.style, { position: 'fixed', opacity: '0' });
    (document.querySelector('dialog[open]') ?? document.body).append(box);
    box.select();
    const ok = document.execCommand('copy');
    box.remove();
    if (!ok) throw new Error('The browser did not let the page copy.');
  }
  async function readClipboard() {
    if (navigator.clipboard?.readText) return navigator.clipboard.readText();
    const text = prompt('This browser does not let the page read the clipboard. Paste the game (PGN) or position (FEN) here:');
    return text ?? '';
  }

  window.board = {
    inBrowser: true, // opened in a browser: the network latency overlay times the way here
    backend: (cmd, args) => invoke('backend', cmd, args),
    onEvent: (handler) => { on('backend-event', handler); },
    onMenu: () => {}, // the application menu is the window's
    readClipboard,
    engines: {
      list: () => invoke('engines:list'),
      add: onComputer('Adding an engine'),
      remove: (id) => invoke('engines:remove', id),
      clone: (id, name) => invoke('engines:clone', id, name),
      addPath: onComputer('Adding an engine'),
      pathForFile: () => '',
      fileInfo: (id) => invoke('engines:fileInfo', id),
      reveal: onComputer('Showing the engine in its folder'),
      bench: (id, opts) => invoke('engines:bench', id, opts),
      restore: (engine, index) => invoke('engines:restore', engine, index),
      update: (id, patch) => invoke('engines:update', id, patch),
      probe: (id) => invoke('engines:probe', id),
      choosePath: onComputer('Choosing a file or folder for an engine'),
    },
    cpuLoad: () => invoke('system:cpu'),
    keepAwake: async () => false,
    ai: {
      settings: () => invoke('ai:settings'),
      save: (patch) => invoke('ai:save', patch),
      models: () => invoke('ai:models'),
      annotate: (game) => invoke('ai:annotate', game),
      cancel: () => invoke('ai:cancel'),
      contextWindow: (model) => invoke('ai:contextWindow', model),
      chat: (id, messages, channel, options) => invoke('ai:chat', id, messages, channel, options),
      chatCancel: (channel) => invoke('ai:chatCancel', channel),
    },
    tts: {
      settings: () => invoke('tts:settings'),
      save: (patch) => invoke('tts:save', patch),
      speak: (text, opts) => invoke('tts:speak', text, opts),
      models: () => invoke('tts:models'),
      voices: (model) => invoke('tts:voices', model),
    },
    // Voice commands need the microphone, which browsers give to https pages only.
    voice: {
      status: () => invoke('voice:status'),
      install: async () => { throw new Error('Voice commands work in Ponder on the computer, not from a browser.'); },
      model: async () => { throw new Error('Voice commands work in Ponder on the computer, not from a browser.'); },
      micAccess: async () => false,
      onProgress: (handler) => on('voice:progress', handler),
    },
    loadThemes: () => invoke('themes:load'),
    music: {
      chooseFolder: onComputer('Choosing a folder of music'),
      list: async () => [],
      resolve: (url) => invoke('music:resolve', url),
    },
    openPgn: () => chooseAndSend('.pgn,.txt'),
    openEpd: async () => {
      const file = await pickFile('.epd,.fen,.txt');
      if (!file) return null;
      if (file.size > 20 * 1024 * 1024) throw new Error('That file is too large for a set of test positions (over 20 MB).');
      return { ...(await sendFile(file)), text: await file.text() };
    },
    savePgn: async (pgn) => {
      pgn = String(pgn);
      const tag = (name) => pgn.match(new RegExp(`^\\[${name} "((?:[^"\\\\]|\\\\.)*)"\\]`, 'm'))?.[1].replace(/\\(.)/g, '$1') ?? '';
      const name = `${tag('White') || 'White'} vs ${tag('Black') || 'Black'}`.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) + '.pgn';
      download(name, pgn.endsWith('\n') ? pgn : pgn + '\n', 'application/x-chess-pgn');
      return name;
    },
    exportPgnPath: onComputer('Exporting games to a file'),
    binpackPath: onComputer('Choosing where the binpack is saved'),
    copyText,
    openExternal: async (url) => {
      const u = new URL(String(url));
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only web links can be opened');
      window.open(u.toString(), '_blank', 'noopener');
    },
    tournament: {
      defaultPgn: (a, b) => invoke('tournament:defaultPgn', a, b),
      choosePgn: onComputer('Choosing where tournament games are saved'),
      chooseOpenings: async () => (await chooseAndSend('.epd,.pgn'))?.path ?? null,
      report: async () => { throw new Error('The match report opens in Ponder on the computer, not in a browser.'); },
      openReport: async () => { throw new Error('The match report opens in Ponder on the computer, not in a browser.'); },
      showFile: onComputer('Showing a file in its folder'),
      saveReport: onComputer('Saving the report'),
    },
    database: {
      settings: () => invoke('database:settings'),
      save: (patch) => invoke('database:save', patch),
      choose: onComputer('Choosing the database file'),
    },
    lichess: {
      explorer: (db, fen, opts) => invoke('lichess:explorer', db, fen, opts),
      gamePgn: (db, id) => invoke('lichess:gamePgn', db, id),
      players: (users, perf) => invoke('lichess:players', users, perf),
      puzzle: (kind, opts) => invoke('lichess:puzzle', kind, opts),
      choosePuzzleFile: async () => (await chooseAndSend('.csv'))?.path ?? null,
      settings: () => invoke('lichess:settings'),
      save: (patch) => invoke('lichess:save', patch),
      connect: () => invoke('lichess:connect'),
      reloadEngine: (id) => invoke('lichess:reloadEngine', id),
      configure: () => invoke('lichess:configure'),
      signIn: async () => { throw new Error('Sign in to Lichess in Ponder on the computer: its browser has to come back to that computer.'); },
      signInCancel: async () => {},
      signOut: () => invoke('lichess:signOut'),
      accountConnect: () => invoke('lichess:accountConnect'),
    },
    // In a browser: who is signed in, and signing out. (The window has
    // settings and save here instead: see preload.js.)
    web: {
      browser: true,
      me: () => fetch('/api/me').then(answer),
      signOut: () => {
        const form = document.createElement('form');
        form.method = 'post';
        form.action = '/logout';
        document.body.append(form);
        form.submit();
      },
    },
  };
})();
