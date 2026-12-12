'use strict';
// Ponder in a browser, over Tailscale.
//
// A small web server that listens only on this computer's Tailscale
// addresses, so it is reached from the tailnet and from nowhere else. Who is
// asking is not typed in: Tailscale already knows which person each
// connection belongs to, and says so (`tailscale whois`). The sign-in page
// shows that person and lets them in if they are the owner of this computer
// or one of the logins allowed in Settings → Web.
//
// A password can be set as well (Settings → Web). The server then listens on
// all of the computer's addresses, so it is also reached from the local
// network, and whoever Tailscale does not vouch for signs in with the
// password instead. Only a salted scrypt hash of it is kept.
//
// The page served is the window's own (app/renderer). In place of Electron's
// preload it gets renderer/web-bridge.js, which sends each call here
// (/api/invoke) to the same handlers the window uses, and listens for the
// backend's events (/api/events).

const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const RENDERER = path.join(__dirname, 'renderer');
// Ponder's logo, for the browser tab (and a phone's home screen).
const ICON = path.join(__dirname, 'icon.png');
const ICON_LINKS = '<link rel="icon" type="image/png" href="/favicon.png"><link rel="apple-touch-icon" href="/favicon.png">';
const COOKIE = 'ponder_session';
const SESSION_DAYS = 30;
const DEFAULT_PORT = 8372;
const PASSWORD_MIN = 8;
// Wrong passwords: an address is shut out for a while after a few, and so
// is everyone after many (guesses spread over many addresses).
const TRIES = 5, TRIES_ALL = 30, LOCKOUT = 15 * 60 * 1000;
const NO_TAILNET = { ips: [], dnsName: '', hostName: '', owner: '' };

const scrypt = (password, salt) => new Promise((resolve, reject) => {
  crypto.scrypt(String(password).normalize('NFKC'), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
});

// Calls that open a dialog or a window on the computer itself, or change who
// may sign in here. From a browser they are refused; web-bridge.js has its
// own way for those that have one (a download, an upload).
const HOST_ONLY = new Set([
  'engines:add', 'engines:addPath', 'engines:reveal', 'engines:choosePath', 'music:chooseFolder', 'music:list',
  'pgn:save', 'pgn:open', 'pgn:exportPath', 'binpack:savePath', 'epd:open',
  'tournament:choosePgn', 'tournament:chooseOpenings', 'tournament:report',
  'tournament:openReport', 'tournament:showFile', 'tournament:saveReport',
  'report:save', 'report:pdf', 'report:show', 'database:choose', 'puzzles:chooseFile',
  'open-external', 'clipboard:read', 'clipboard:write', 'power:keepAwake',
  'voice:install', 'voice:model', 'voice:micAccess',
  'lichess:signIn', 'lichess:signInCancel',
  'web:settings', 'web:save',
]);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.mid': 'audio/midi', '.wasm': 'application/wasm', '.md': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};

// ---------------------------------------------------------------------------
// Tailscale's command-line program. Started from the Finder or the Start
// menu, the app's PATH is short, so the usual places are tried too.
// ---------------------------------------------------------------------------
function tailscaleCandidates() {
  const list = ['tailscale'];
  if (process.platform === 'darwin') {
    list.push('/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale');
  } else if (process.platform === 'win32') {
    list.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'));
  } else {
    list.push('/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale');
  }
  return list;
}

let tailscaleBin = null;
function run(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 8000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); reject(err); } else resolve(stdout);
    });
  });
}
async function tailscale(args) {
  const tries = tailscaleBin ? [tailscaleBin] : tailscaleCandidates();
  let last = null;
  for (const bin of tries) {
    try {
      const out = await run(bin, args);
      tailscaleBin = bin;
      return out;
    } catch (err) {
      last = err;
      if (err.code !== 'ENOENT') { tailscaleBin = bin; break; }
    }
  }
  if (last?.code === 'ENOENT') throw new Error('Tailscale is not installed on this computer (its command-line program was not found).');
  throw new Error((last?.stderr || last?.message || 'Tailscale did not answer').trim().split('\n')[0]);
}

// This computer on the tailnet: its addresses, its name, and its owner.
async function tailnetSelf() {
  let st;
  try { st = JSON.parse(await tailscale(['status', '--json'])); } catch (err) {
    if (err instanceof SyntaxError) throw new Error('Tailscale gave an answer that could not be read.');
    throw err;
  }
  if (st.BackendState !== 'Running') throw new Error(`Tailscale is not connected (${st.BackendState || 'stopped'}): connect it, then turn this on again.`);
  const ips = (st.TailscaleIPs ?? st.Self?.TailscaleIPs ?? []).filter((ip) => typeof ip === 'string');
  if (!ips.length) throw new Error('Tailscale has given this computer no address yet.');
  const owner = st.User?.[st.Self?.UserID]?.LoginName ?? '';
  return {
    ips,
    dnsName: String(st.Self?.DNSName ?? '').replace(/\.$/, ''),
    hostName: String(st.Self?.HostName ?? ''),
    owner: String(owner).toLowerCase(),
  };
}

// Who a connection belongs to. Tagged devices and shared-in devices without
// a person behind them have no login, and are not let in.
const whoCache = new Map(); // address → { at, who }
async function whois(address) {
  const hit = whoCache.get(address);
  if (hit && Date.now() - hit.at < 30000) return hit.who;
  let who = null;
  try {
    const data = JSON.parse(await tailscale(['whois', '--json', address]));
    const login = String(data.UserProfile?.LoginName ?? '').toLowerCase();
    const tagged = (data.Node?.Tags ?? []).length > 0;
    if (login && !tagged && login !== 'tagged-devices') {
      who = {
        login,
        name: String(data.UserProfile?.DisplayName || login),
        device: String(data.Node?.ComputedName || data.Node?.Hostinfo?.Hostname || data.Node?.Name || '').replace(/\.$/, ''),
      };
    }
  } catch { /* not a tailnet address, or Tailscale stopped: nobody */ }
  whoCache.set(address, { at: Date.now(), who });
  if (whoCache.size > 500) for (const [k, v] of whoCache) if (Date.now() - v.at > 30000) whoCache.delete(k);
  return who;
}

// ---------------------------------------------------------------------------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function loginPage({ who, allowed, owner, password, error }) {
  // With a password set, anyone may use it: the form is always there.
  const form = !password ? '' : `
         <form method="post" action="/login/password">
           <input type="password" name="password" placeholder="Password" aria-label="Password" autocomplete="current-password" required${allowed ? '' : ' autofocus'}>
           <button type="submit"${allowed ? ' class="quiet"' : ''}>Sign in</button>
         </form>${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}`;
  const body = allowed
    ? `<h1>Ponder</h1><p class="muted">Sign in with Tailscale</p>
         <p><b>${esc(who.name)}</b><br><span class="muted">${esc(who.login)}${who.device ? ` · ${esc(who.device)}` : ''}</span></p>
         <form method="post" action="/login"><button type="submit"${error ? '' : ' autofocus'}>Continue as ${esc(who.name)}</button></form>
         ${password ? `<p class="or muted small">or with the password</p>${form}` : '<p class="muted small">Tailscale tells Ponder who you are; there is no password.</p>'}`
    : password
      ? `<h1>Ponder</h1><p class="muted">Sign in with the password</p>${form}
         ${who ? `<p class="muted small">${esc(who.login)} is not one of the Tailscale accounts let in without it.</p>` : ''}`
      : !who
        ? `<h1>Ponder</h1><p>Tailscale does not know who you are on this connection, so there is nobody to sign in.</p>
       <p class="muted">Open this page from a device signed in to the tailnet as a person (not a tagged device).</p>`
        : `<h1>Not allowed</h1><p><b>${esc(who.name)}</b><br><span class="muted">${esc(who.login)}</span></p>
         <p>This Ponder does not let that Tailscale account in.</p>
         <p class="muted">${owner ? `Ask ${esc(owner)} to add the login` : 'The login can be added'} under Settings → Web, in Ponder on the computer.</p>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to Ponder</title>${ICON_LINKS}
<style>
  body { font: 16px/1.5 -apple-system, system-ui, sans-serif; background: #f5f5f7; color: #1d1d1f; margin: 0; min-height: 100vh; display: grid; place-items: center; }
  main { background: #fff; border-radius: 14px; box-shadow: 0 6px 30px rgb(0 0 0 / .1); padding: 2.2rem 2.6rem; max-width: 24rem; text-align: center; }
  h1 { margin: 0 0 .4rem; font-size: 1.5rem; }
  .muted { color: #6e6e73; } .small { font-size: .8rem; }
  button { font: inherit; font-weight: 600; color: #fff; background: #1d1d1f; border: 0; border-radius: 9px; padding: .65rem 1.3rem; cursor: pointer; }
  button:hover { background: #3a3a3c; }
  form { display: flex; gap: .5rem; justify-content: center; }
  input { font: inherit; min-width: 0; flex: 1; padding: .6rem .75rem; border: 1px solid #c7c7cc; border-radius: 9px; background: #fff; color: inherit; }
  button.quiet { background: none; color: inherit; box-shadow: inset 0 0 0 1px #c7c7cc; } button.quiet:hover { background: rgb(128 128 128 / .15); }
  .or { margin: 1.3rem 0 .6rem; } .error { color: #c4281c; font-size: .9rem; }
  @media (prefers-color-scheme: dark) { body { background: #1c1c1e; color: #f5f5f7; } main { background: #2c2c2e; } .muted { color: #a1a1a6; } button { background: #f5f5f7; color: #1d1d1f; } button:hover { background: #d1d1d6; } input { background: #1c1c1e; border-color: #48484a; } button.quiet { background: none; color: inherit; box-shadow: inset 0 0 0 1px #636366; } .error { color: #ff6961; } }
</style><main>${body}</main></html>`;
}

// Results are sent as JSON; sound (the commentary's voice) is bytes, which
// go as base64 and are turned back by web-bridge.js.
function encode(value, depth = 0) {
  if (value instanceof Uint8Array) return { __bytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
  if (value instanceof ArrayBuffer) return { __bytes: Buffer.from(value).toString('base64') };
  if (depth < 3 && value && typeof value === 'object') {
    if (Array.isArray(value)) return value.some((v) => v instanceof Uint8Array) ? value.map((v) => encode(v, depth + 1)) : value;
    let out = null;
    for (const [k, v] of Object.entries(value)) {
      const e = encode(v, depth + 1);
      if (e !== v) (out ??= { ...value })[k] = e;
    }
    return out ?? value;
  }
  return value;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// create({ handlers, userData, load, save }): the server and its settings.
//   handlers  channel → the function given to ipcMain.handle
//   userData  the app's data folder (uploads are kept in it)
//   storage   the window's own settings and history (its localStorage):
//             read() → { key: text }, or null; write({ set, remove })
// ---------------------------------------------------------------------------
function create({ handlers, userData, storage }) {
  const settingsFile = path.join(userData, 'web.json');
  const uploadDir = path.join(userData, 'web-uploads');
  const sessions = new Map(); // token → { login, name, expires }; login '' is a password sign-in
  const fails = new Map(); // address → { n, until }: wrong passwords
  let failsAll = [], shutUntil = 0;
  let tailnetError = ''; // why Tailscale is not there, when the password carries on without it
  let refresh = null;
  const streams = new Set(); // open /api/events responses
  let servers = [];
  let self = null; // tailnetSelf() of the running server
  let error = '';
  let retry = null;

  function load() {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { /* first run */ }
    const port = Number(saved.port);
    return {
      enabled: saved.enabled === true,
      port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_PORT,
      allow: Array.isArray(saved.allow) ? saved.allow.map((s) => String(s).trim().toLowerCase()).filter(Boolean) : [],
      // { salt, hash } in base64, or null: no password, Tailscale only.
      password: typeof saved.password?.salt === 'string' && typeof saved.password?.hash === 'string' ? { salt: saved.password.salt, hash: saved.password.hash } : null,
    };
  }
  let settings = load();

  const allowed = (login) => Boolean(login) && (login === self?.owner || settings.allow.includes(login));
  // A session still stands: its Tailscale login is allowed, or the password it used is the one set.
  const stands = (s) => (s.login ? allowed(s.login) : Boolean(settings.password) && s.hash === settings.password.hash);

  async function rightPassword(given) {
    if (!settings.password || typeof given !== 'string' || !given) return false;
    const want = Buffer.from(settings.password.hash, 'base64');
    const got = await scrypt(given, Buffer.from(settings.password.salt, 'base64'));
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  function shutOut(address) {
    const now = Date.now();
    return Math.max(shutUntil, fails.get(address)?.until ?? 0) > now;
  }
  function wrongPassword(address) {
    const now = Date.now();
    const f = fails.get(address) ?? { n: 0, until: 0 };
    if (++f.n >= TRIES) { f.n = 0; f.until = now + LOCKOUT; }
    fails.set(address, f);
    failsAll = failsAll.filter((t) => now - t < LOCKOUT);
    failsAll.push(now);
    if (failsAll.length >= TRIES_ALL) { failsAll = []; shutUntil = now + LOCKOUT; }
    if (fails.size > 2000) for (const [k, v] of fails) if (v.until < now) fails.delete(k);
  }

  // The computer's addresses on the local network (not Tailscale's).
  function lanAddresses() {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list ?? []) {
        if (a.internal || a.family !== 'IPv4' || self?.ips.includes(a.address)) continue;
        const [x, y] = a.address.split('.').map(Number);
        if (x === 100 && y >= 64 && y < 128) continue; // Tailscale's range
        if (x === 169 && y === 254) continue; // no network
        out.push(a.address);
      }
    }
    return out;
  }

  function status() {
    const host = (h) => `http://${h.includes(':') ? `[${h}]` : h}:${settings.port}/`;
    return {
      enabled: settings.enabled, port: settings.port, allow: settings.allow,
      password: Boolean(settings.password), // never the password or its hash
      running: servers.length > 0,
      error,
      tailnetError: servers.length ? tailnetError : '',
      owner: self?.owner ?? '',
      urls: servers.length ? [...(self.dnsName ? [host(self.dnsName)] : []), ...self.ips.filter((ip) => !ip.includes(':')).map(host)] : [],
      lanUrls: servers.length && settings.password ? lanAddresses().map(host) : [],
    };
  }

  function sessionOf(req) {
    const m = String(req.headers.cookie ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,})`));
    const s = m && sessions.get(m[1]);
    if (!s) return null;
    if (s.expires < Date.now()) { sessions.delete(m[1]); return null; }
    return { token: m[1], ...s };
  }

  // The names this server answers to. A request for any other (a page
  // elsewhere pointing its own name at this address) is refused.
  function knownHost(req) {
    const mine = [self.dnsName, self.hostName, ...self.ips];
    if (settings.password) {
      // On the local network too: by the computer's name there, or any of its addresses.
      const name = os.hostname();
      mine.push(name, name.replace(/\.local$/i, '') + '.local', 'localhost');
      for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) mine.push(a.address.replace(/%.*$/, ''));
    }
    const names = new Set(mine.filter(Boolean).map((n) => `${n.includes(':') ? `[${n}]` : n}:${settings.port}`.toLowerCase()));
    return names.has(String(req.headers.host ?? '').toLowerCase());
  }
  // Anything that changes something must come from this server's own pages.
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return req.headers['sec-fetch-site'] ? req.headers['sec-fetch-site'] === 'same-origin' : true;
    try { return new URL(origin).host.toLowerCase() === String(req.headers.host).toLowerCase(); } catch { return false; }
  }

  const send = (res, code, type, body, headers = {}) => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', ...headers });
    res.end(body);
  };
  const json = (res, code, value) => send(res, code, 'application/json', JSON.stringify(value));
  const redirect = (res, to, headers = {}) => { res.writeHead(303, { Location: to, 'Cache-Control': 'no-store', ...headers }); res.end(); };

  function serveFile(res, file) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return send(res, 404, 'text/plain', 'Not found');
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': st.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(file).pipe(res);
    });
  }

  // The window's page, with the bridge in place of Electron's preload.
  function servePage(res) {
    let html;
    try { html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8'); } catch { return send(res, 500, 'text/plain', 'The page is missing'); }
    // web-storage.js (made here, below) comes first: the bridge needs it.
    html = html
      .replace('<script src="load-guard.js"></script>', '<script src="load-guard.js"></script>\n  <script src="web-storage.js"></script>\n  <script src="web-bridge.js"></script>')
      .replace('<title>Ponder</title>', `<title>Ponder</title>\n  ${ICON_LINKS}`)
      .replace('<body class="', '<body class="in-browser ');
    send(res, 200, TYPES['.html'], html, { 'X-Frame-Options': 'DENY' });
  }

  async function invoke(req, res, user) {
    let call;
    try { call = JSON.parse((await readBody(req, 64 * 1024 * 1024)).toString('utf8')); } catch { return json(res, 400, { ok: false, error: 'Bad request' }); }
    const channel = String(call?.channel ?? '');
    const fn = handlers.get(channel);
    if (!fn || HOST_ONLY.has(channel)) return json(res, 200, { ok: false, error: 'That is done in Ponder on the computer itself, not from a browser.' });
    try {
      // What a handler is given as its event: no window stands behind it.
      const event = { web: true, user, sender: { id: -1, isDestroyed: () => true, send() {} } };
      const data = await fn(event, ...(Array.isArray(call.args) ? call.args : []));
      json(res, 200, { ok: true, data: encode(data ?? null) });
    } catch (err) {
      json(res, 200, { ok: false, error: String(err?.message ?? err) });
    }
  }

  // What the page keeps – appearance, layout, match history, puzzle
  // results, every setting – is in the window's localStorage, and a browser
  // has its own, empty. So the page in a browser starts from the window's
  // (web-storage.js, a script holding it all), and what it then saves is
  // sent back (/api/storage) and kept in the window's too.
  async function storageScript(res) {
    let kept = null;
    try { kept = await storage.read(); } catch { /* the page keeps its own */ }
    send(res, 200, TYPES['.js'], `window.__ponderStorage = ${JSON.stringify(kept ?? null)};\n`);
  }
  async function storageSave(req, res) {
    let patch;
    try { patch = JSON.parse((await readBody(req, 32 * 1024 * 1024)).toString('utf8')); } catch { return json(res, 400, { ok: false, error: 'Bad request' }); }
    const set = {};
    for (const [k, v] of Object.entries(patch?.set && typeof patch.set === 'object' ? patch.set : {})) set[String(k)] = String(v);
    const remove = (Array.isArray(patch?.remove) ? patch.remove : []).map(String);
    try {
      await storage.write({ set, remove });
      json(res, 200, { ok: true, data: null });
    } catch (err) {
      json(res, 200, { ok: false, error: String(err?.message ?? err) });
    }
  }

  // A file chosen in the browser (a PGN, an openings file, the puzzle
  // file) is put where the backend can read it; the answer is its path.
  function upload(req, res, url) {
    const name = path.basename(String(url.searchParams.get('name') || 'file')).replace(/[^\w .()+,-]+/g, '_').slice(-80) || 'file';
    if (!/\.(pgn|epd|fen|txt|csv)$/i.test(name)) return json(res, 200, { ok: false, error: 'Only PGN, EPD, text and CSV files can be sent.' });
    fs.mkdirSync(uploadDir, { recursive: true });
    const file = path.join(uploadDir, `${crypto.randomBytes(6).toString('hex')}-${name}`);
    const out = fs.createWriteStream(file, { flags: 'wx' });
    const fail = (msg) => { out.destroy(); fs.rm(file, { force: true }, () => {}); if (!res.headersSent) json(res, 200, { ok: false, error: msg }); req.destroy(); };
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 4 * 1024 ** 3) fail('That file is too large (over 4 GB).'); });
    req.on('error', () => fail('The file did not arrive whole.'));
    req.on('aborted', () => fail('The file did not arrive whole.'));
    out.on('error', () => fail('The file could not be kept on the computer.'));
    out.on('finish', () => json(res, 200, { ok: true, data: { name, path: file } }));
    req.pipe(out);
  }

  function events(req, res, session) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': ponder\n\n');
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    res.session = session;
    streams.add(res);
    req.on('close', () => { clearInterval(ping); streams.delete(res); });
  }

  async function handle(req, res) {
    if (!self || !knownHost(req)) return send(res, 421, 'text/plain', 'Open Ponder by its Tailscale name or address.');
    const url = new URL(req.url, 'http://ponder');
    // The latency overlay's ping: answered at once, before any sign-in work
    // (it tells nothing).
    if (url.pathname === '/api/ping' && req.method === 'GET') return send(res, 200, 'text/plain', '');
    const address = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    const who = await whois(address);
    const ok = Boolean(who && allowed(who.login));
    const session = sessionOf(req);
    // A Tailscale session is one person's: it ends if Tailscale says the
    // connection is someone else's now, or the login is no longer allowed.
    // A password session lasts while that password is the one set.
    const user = !session ? null
      : session.login ? (ok && session.login === who.login ? { ...who, method: 'tailscale' } : null)
        : stands(session) ? { login: '', name: 'Signed in with the password', device: '', method: 'password' } : null;
    const page = (code, error = '') => send(res, code, TYPES['.html'], loginPage({ who, allowed: ok, owner: self.owner, password: Boolean(settings.password), error }));
    const signIn = (s) => {
      const token = crypto.randomBytes(32).toString('base64url');
      sessions.set(token, { ...s, expires: Date.now() + SESSION_DAYS * 86400e3 });
      redirect(res, '/', { 'Set-Cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}` });
    };
    const post = req.method === 'POST';
    if (post && !sameOrigin(req)) return send(res, 403, 'text/plain', 'Refused');
    if (!post && req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');

    // The logo is shown on the sign-in page too, so it needs no sign-in.
    if (!post && ['/favicon.png', '/favicon.ico', '/apple-touch-icon.png'].includes(url.pathname)) return serveFile(res, ICON);
    if (url.pathname === '/login') {
      if (!post) return user ? redirect(res, '/') : page(ok || settings.password ? 200 : 403);
      if (!ok) return redirect(res, '/login');
      return signIn({ login: who.login, name: who.name });
    }
    if (url.pathname === '/login/password') {
      if (!post || !settings.password) return redirect(res, '/login');
      if (shutOut(address)) return page(429, 'Too many wrong passwords. Try again in a quarter of an hour.');
      let given = '';
      try { given = new URLSearchParams((await readBody(req, 4096)).toString('utf8')).get('password') ?? ''; } catch { /* too long to be it */ }
      if (await rightPassword(given)) {
        fails.delete(address);
        return signIn({ login: '', name: '', hash: settings.password.hash });
      }
      wrongPassword(address);
      await new Promise((r) => setTimeout(r, 400));
      return page(401, shutOut(address) ? 'Too many wrong passwords. Try again in a quarter of an hour.' : 'That is not the password.');
    }
    if (url.pathname === '/logout' && post) {
      if (session) sessions.delete(session.token);
      return redirect(res, '/login', { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
    }
    if (!user) {
      if (url.pathname.startsWith('/api/')) return json(res, 401, { ok: false, error: 'Signed out' });
      return url.pathname === '/' || url.pathname === '/index.html' ? redirect(res, '/login') : send(res, 401, 'text/plain', 'Sign in first');
    }

    if (url.pathname === '/api/invoke' && post) return invoke(req, res, user);
    if (url.pathname === '/api/upload' && post) return upload(req, res, url);
    if (url.pathname === '/api/storage' && post) return storageSave(req, res);
    if (url.pathname === '/api/events' && !post) return events(req, res, session);
    if (url.pathname === '/api/me' && !post) return json(res, 200, { ok: true, data: user });
    if (post) return send(res, 404, 'text/plain', 'Not found');
    if (url.pathname === '/' || url.pathname === '/index.html') return servePage(res);
    if (url.pathname === '/web-storage.js') return storageScript(res);
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'text/plain', 'Bad request'); }
    const file = path.join(RENDERER, path.normalize(rel));
    if (!file.startsWith(RENDERER + path.sep) || rel.includes('\0')) return send(res, 404, 'text/plain', 'Not found');
    serveFile(res, file);
  }

  function stop() {
    clearTimeout(retry);
    retry = null;
    clearInterval(refresh);
    refresh = null;
    for (const s of streams) s.end();
    streams.clear();
    for (const s of servers) { s.close(); s.closeAllConnections?.(); }
    servers = [];
    self = null;
    sessions.clear();
    whoCache.clear();
  }

  // Tailscale may not be up yet when the app starts (or may be turned off
  // and on): while this is on and not running, it is tried again.
  function later() {
    clearTimeout(retry);
    retry = setTimeout(() => { if (settings.enabled && !servers.length) start(); }, 30000);
    retry.unref?.();
  }

  let starting = null;
  function start() {
    starting = (starting ?? Promise.resolve()).then(async () => {
      stop();
      error = '';
      if (!settings.enabled) return;
      tailnetError = '';
      try {
        // With a password the server does not need Tailscale to be there,
        // and listens on every address; without one, on Tailscale's only.
        let me;
        try { me = await tailnetSelf(); } catch (err) {
          if (!settings.password) throw err;
          me = NO_TAILNET;
          tailnetError = String(err?.message ?? err);
        }
        const made = [];
        try {
          for (const ip of settings.password ? ['0.0.0.0', '::'] : me.ips) {
            const server = http.createServer((req, res) => {
              handle(req, res).catch(() => { if (!res.headersSent) send(res, 500, 'text/plain', 'Something went wrong'); else res.end(); });
            });
            try {
              await new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen({ port: settings.port, host: ip, ipv6Only: ip === '::' }, () => { server.off('error', reject); server.on('error', () => {}); resolve(); });
              });
              made.push(server);
            } catch (err) {
              if (ip !== '::' || err.code === 'EADDRINUSE') throw err; // a computer without IPv6 does without
            }
          }
        } catch (err) {
          for (const s of made) s.close();
          if (err.code === 'EADDRINUSE') throw new Error(`Port ${settings.port} is taken by another program: choose another port.`);
          if (err.code === 'EADDRNOTAVAIL') throw new Error('This computer\'s Tailscale address is not there: is Tailscale connected?');
          throw err;
        }
        self = me;
        servers = made;
        // Tailscale may connect, or change hands, while this runs.
        if (settings.password) {
          refresh = setInterval(() => {
            tailnetSelf().then((now) => { self = now; tailnetError = ''; }, (err) => { self = NO_TAILNET; tailnetError = String(err?.message ?? err); });
          }, 60000);
          refresh.unref?.();
        }
      } catch (err) {
        error = String(err?.message ?? err);
        later();
      }
    });
    return starting.then(status);
  }

  async function save(patch) {
    const next = { ...settings };
    // password: a new one (a string), or null to take it away.
    if (patch?.password === null) next.password = null;
    else if (patch?.password !== undefined) {
      const given = String(patch.password);
      if (given.normalize('NFKC').length < PASSWORD_MIN) throw new Error(`The password needs ${PASSWORD_MIN} characters or more.`);
      const salt = crypto.randomBytes(16);
      next.password = { salt: salt.toString('base64'), hash: (await scrypt(given, salt)).toString('base64') };
    }
    if (typeof patch?.enabled === 'boolean') next.enabled = patch.enabled;
    if (patch?.port != null) {
      const port = Number(patch.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('The port is a number from 1024 to 65535.');
      next.port = port;
    }
    if (Array.isArray(patch?.allow)) {
      next.allow = [...new Set(patch.allow.map((s) => String(s).trim().toLowerCase()).filter(Boolean))];
      const bad = next.allow.find((s) => !/^[^\s@]+@[^\s@]+$/.test(s));
      if (bad) throw new Error(`"${bad}" is not a Tailscale login: they look like name@example.com or name@github.`);
    }
    // Where it listens follows whether there is a password.
    const restart = next.enabled !== settings.enabled || next.port !== settings.port || Boolean(next.password) !== Boolean(settings.password);
    settings = next;
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 });
    try { fs.chmodSync(settingsFile, 0o600); } catch { /* Windows */ }
    // Someone taken off the list is signed out where they are, and so is
    // whoever came in with a password that has been changed or taken away.
    for (const [token, s] of sessions) if (!stands(s)) sessions.delete(token);
    for (const s of streams) if (!stands(s.session)) s.end();
    return restart ? start() : status();
  }

  // To every browser signed in: what the window gets through webContents.send.
  function broadcast(channel, args) {
    if (!streams.size) return;
    let line;
    try { line = `data: ${JSON.stringify({ channel, args })}\n\n`; } catch { return; }
    for (const s of streams) {
      // A browser that has stopped reading (asleep, off the network) is let
      // go rather than kept for in memory; it comes back by itself.
      if (s.writableLength > 8 * 1024 * 1024) { streams.delete(s); s.destroy(); } else s.write(line);
    }
  }

  // Files sent from browsers are for the session they were sent in.
  fs.rm(uploadDir, { recursive: true, force: true }, () => {});

  return { start, stop, save, status, broadcast };
}

module.exports = { create, HOST_ONLY, DEFAULT_PORT };
