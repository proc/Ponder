'use strict';
(() => {
// ---------------------------------------------------------------------------
// The engine manager (Settings → Engines).
//
// Engines sit in groups you name, each with its colour. The left side lists
// them (rows or cards), with a search, filters, sorting, a selection for
// acting on several at once, and room to drop program files to add them.
// The right side is the chosen engine: who it is, whether it works, what it
// supports, its UCI options (edited in place), its command line, a
// benchmark on this computer, and notes. A variant is a clone of an engine
// with its own name, options and command line, listed under it.
//
// Shared with the rest of the page (renderer.js): engines, engineSel, the
// group helpers (engineGroupOf, engineMeta, engineTree, …), engineUses,
// engineChanged, engineError, splitArgs, joinArgs, openOptions and
// applyEngineOptionsLive.
// ---------------------------------------------------------------------------

const em = {
  checked: new Set(), // engines ticked for acting on together
  anchor: null, // the last one ticked, for Shift-click ranges
  chip: 'all',
  tab: 'overview',
  newGroup: false,
  drag: null,
  checking: new Set(), // engines being started to check them
  checkAll: null, // { done, total } while Check all runs
  bench: null, // { id, startedAt, movetime, n } while a benchmark runs
  fileInfo: new Map(),
  optQuery: '',
  optChanged: false,
  undo: null,
  undoTimer: null,
};

// What a check of an engine found (its identity and options), kept between
// visits; it counts only while the program and command line are the same.
const EM_HEALTH_KEY = 'engineHealth';
const EM_BENCH_KEY = 'engineBench';
const emLoad = (key) => { try { return JSON.parse(localStorage.getItem(key)) ?? {}; } catch { return {}; } };
const emSave = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* full */ } };
const emSig = (e) => JSON.stringify([e.path ?? e.base ?? e.id, e.args ?? []]);
function healthOf(e) {
  const h = emLoad(EM_HEALTH_KEY)[e.id];
  return h && h.sig === emSig(e) ? h : null;
}
function setHealth(e, h) {
  const all = emLoad(EM_HEALTH_KEY);
  all[e.id] = { ...h, sig: emSig(e), at: Date.now() };
  emSave(EM_HEALTH_KEY, all);
}
const statusOf = (e) => (em.checking.has(e.id) ? 'checking' : healthOf(e)?.ok ? 'ok' : healthOf(e) ? 'fail' : 'unknown');
const benchesOf = (e) => emLoad(EM_BENCH_KEY)[e.id] ?? [];
const lastBench = (e) => benchesOf(e)[0] ?? null;

// ---- small helpers ---------------------------------------------------------
const EM_PALETTE = ['#0a84ff', '#30b158', '#ff9f0a', '#ff375f', '#bf5af2', '#40c8e0', '#d4a20b', '#ac8e68', '#5e5ce6', '#ff6b35'];
function groupColor(g) {
  const set = engineMeta().colors[g];
  if (set) return set;
  if (g === GROUP_BUILTIN) return '#8e8e93';
  if (g === GROUP_NONE) return '#98989d';
  let h = 0;
  for (const ch of g) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return EM_PALETTE[h % EM_PALETTE.length];
}
function monogram(name) {
  const words = name.replace(/\(.*?\)/g, '').trim().split(/[\s_\-.]+/).filter(Boolean);
  const a = words[0] ?? '?';
  const b = words[1] && /^[a-z]/i.test(words[1]) ? words[1][0].toUpperCase() : (a[1] ?? '').toLowerCase();
  return (a[0] ?? '?').toUpperCase() + b;
}
function avatar(engine, size = '') {
  const node = el('span', { className: `em-avatar ${size}`, textContent: monogram(engine.name), ariaHidden: 'true' });
  node.style.setProperty('--c', groupColor(engineGroupOf(engine)));
  return node;
}
const fmtCount = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}G` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(Math.round(n)));
const fmtNps = (n) => `${fmtCount(n)} n/s`;
const fmtBytes = (n) => (n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function fmtAgo(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}
const fmtScore = (p) => (p.isMate ? `#${p.mate}` : `${p.cp > 0 ? '+' : ''}${(p.cp / 100).toFixed(2)}`);
const isStarred = (e) => engineMeta().starred.includes(e.id);
const shortPath = (p) => (p ? p.replace(/^\/Users\/[^/]+/, '~') : '');
function icon(paths) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('em-ico');
  svg.innerHTML = `<g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`;
  return svg;
}
const ICONS = {
  check: '<path d="M20 6L9 17l-5-5"/>',
  pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  clone: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  terminal: '<path d="M4 17l6-5-6-5M12 19h8"/>',
  note: '<path d="M5 4h10l4 4v12H5z"/><path d="M9 12h6M9 16h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
};
const iconBtn = (name, text, title, cls = 'small') => el('button', { type: 'button', className: `${cls} em-btn`, title: title ?? text }, [icon(ICONS[name]), ...(text ? [el('span', { textContent: text })] : [])]);

// ---- which engines show ----------------------------------------------------
const CHIPS = [
  { id: 'all', text: 'All', test: () => true },
  { id: 'starred', text: 'Starred', test: (e) => isStarred(e) },
  { id: 'inuse', text: 'In use', test: (e) => engineUses(e).length > 0 },
  { id: 'variants', text: 'Variants', test: (e) => !!e.parent },
  { id: 'ok', text: 'Working', test: (e) => statusOf(e) === 'ok', dot: 'ok' },
  { id: 'fail', text: 'Failing', test: (e) => statusOf(e) === 'fail', dot: 'fail' },
  { id: 'unknown', text: 'Unchecked', test: (e) => statusOf(e) === 'unknown', dot: 'unknown' },
];
const engineQuery = () => $('#engine-filter').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
function engineMatches(e, words = engineQuery()) {
  const chip = CHIPS.find((c) => c.id === em.chip) ?? CHIPS[0];
  return chip.test(e) && textMatches(e, words);
}
function textMatches(e, words) {
  const h = healthOf(e);
  const text = `${e.name} ${e.path ?? ''} ${(e.args ?? []).join(' ')} ${engineGroupOf(e)} ${e.notes ?? ''} ${h?.author ?? ''} ${h?.name ?? ''}`.toLowerCase();
  return words.every((w) => text.includes(w));
}
const filtering = () => engineQuery().length > 0 || em.chip !== 'all';

// One group's engines in the chosen order: by name with each variant under
// the one it came from, or flat by when added, speed or status.
function orderGroup(list) {
  const sort = engineMeta().sort;
  const starFirst = (a, b) => isStarred(b) - isStarred(a);
  if (sort === 'name') {
    const tree = engineTree(list);
    const starred = tree.filter((x) => !x.depth && isStarred(x.engine));
    if (!starred.length) return tree;
    // Starred engines first, each still with its variants under it.
    const blocks = [];
    for (const x of tree) { if (!x.depth) blocks.push([]); blocks.at(-1).push(x); }
    return blocks.sort((a, b) => starFirst(a[0].engine, b[0].engine)).flat();
  }
  const at = new Map(engines.map((e, i) => [e.id, i]));
  const rank = { fail: 0, unknown: 1, checking: 1, ok: 2 };
  const by = {
    recent: (a, b) => at.get(b.id) - at.get(a.id),
    speed: (a, b) => (lastBench(b)?.nps ?? -1) - (lastBench(a)?.nps ?? -1) || nameSort(a.name, b.name),
    status: (a, b) => rank[statusOf(a)] - rank[statusOf(b)] || nameSort(a.name, b.name),
  }[sort] ?? engineSort;
  return [...list].sort((a, b) => starFirst(a, b) || by(a, b)).map((engine) => ({ engine, depth: 0 }));
}

// The engines as the list shows them, in order: what the arrow keys walk.
function engineShown() {
  const words = engineQuery();
  const { collapsed } = engineMeta();
  const out = [];
  for (const g of engineGroupNames()) {
    if (!filtering() && collapsed[g]) continue;
    out.push(...orderGroup(engines.filter((e) => engineGroupOf(e) === g && engineMatches(e, words))).map((x) => x.engine));
  }
  return out;
}

// ---- rendering -------------------------------------------------------------
function renderEngineList() {
  if (!engines.some((e) => e.id === engineSel)) engineSel = (engines.find((e) => e.id === analysisSettings().engineId) ?? [...engines].sort(engineSort)[0])?.id ?? null;
  for (const id of [...em.checked]) if (!engines.some((e) => e.id === id)) em.checked.delete(id);
  renderEngineStats();
  renderEngineToolbar();
  renderEngineItems();
  renderEngineDetail();
  // A first look: check the chosen engine if it never has been.
  const sel = engines.find((e) => e.id === engineSel);
  if (sel && statusOf(sel) === 'unknown') checkEngine(sel, { quiet: true });
}

function renderEngineStats() {
  const groups = engineGroupNames().filter((g) => g !== GROUP_NONE && g !== GROUP_BUILTIN);
  const n = { ok: 0, fail: 0, unknown: 0 };
  for (const e of engines) n[statusOf(e) === 'checking' ? 'unknown' : statusOf(e)]++;
  const fastest = engines.filter((e) => lastBench(e)).sort((a, b) => lastBench(b).nps - lastBench(a).nps)[0];
  const tile = (label, value, sub, cls = '', onclick) => {
    const t = el(onclick ? 'button' : 'div', { className: `em-stat ${cls}`, ...(onclick ? { type: 'button' } : {}) }, [
      el('span', { className: 'em-stat-label', textContent: label }),
      el('span', { className: 'em-stat-value', textContent: value }),
      el('span', { className: 'em-stat-sub', textContent: sub }),
    ]);
    if (onclick) t.onclick = onclick;
    return t;
  };
  const chip = (id) => () => { em.chip = em.chip === id ? 'all' : id; renderEngineToolbar(); renderEngineItems(); };
  const variants = engines.filter((e) => e.parent).length;
  const health = el('div', { className: 'em-health-bar', title: `${n.ok} working · ${n.fail} failing · ${n.unknown} not checked` }, [
    ...['ok', 'fail', 'unknown'].map((k) => { const s = el('i', { className: k }); s.style.flexGrow = n[k]; return s; }),
  ]);
  const healthTile = tile('Health', engines.length ? `${n.ok}/${engines.length}` : '—', n.fail ? `${n.fail} failing · ${n.unknown} unchecked` : n.unknown ? `${n.unknown} not checked yet` : 'every engine works', n.fail ? 'warn' : '', chip(n.fail ? 'fail' : 'unknown'));
  healthTile.append(health);
  $('#em-stats').replaceChildren(
    tile('Engines', String(engines.length), `${engines.filter((e) => !e.builtin).length} yours · ${engines.filter((e) => e.builtin).length} built in`, '', chip('all')),
    tile('Groups', String(groups.length), groups.length ? groups.slice(0, 3).join(' · ') + (groups.length > 3 ? ' …' : '') : 'make one with New group'),
    tile('Variants', String(variants), variants ? `of ${new Set(engines.filter((e) => e.parent).map((e) => e.parent)).size} engine${variants === 1 ? '' : 's'}` : 'clone an engine to make one', '', variants ? chip('variants') : null),
    healthTile,
    tile('Fastest', fastest ? fmtNps(lastBench(fastest).nps) : '—', fastest ? fastest.name : 'run a benchmark to compare', '', fastest ? () => selectEngine(fastest.id) : null),
  );
}

function renderEngineToolbar() {
  const words = engineQuery();
  const meta = engineMeta();
  $('#em-chips').replaceChildren(...CHIPS.map((c) => {
    const count = engines.filter((e) => c.test(e) && textMatches(e, words)).length;
    const b = el('button', { type: 'button', role: 'radio', className: `em-chip${em.chip === c.id ? ' on' : ''}`, ariaChecked: String(em.chip === c.id) }, [
      ...(c.dot ? [el('i', { className: `em-dot ${c.dot}` })] : []),
      el('span', { textContent: c.text }),
      el('span', { className: 'em-chip-n', textContent: String(count) }),
    ]);
    b.hidden = c.id !== 'all' && c.id !== em.chip && !count;
    b.onclick = () => { em.chip = c.id; renderEngineToolbar(); renderEngineItems(); };
    return b;
  }));
  $('#em-sort').value = meta.sort;
  for (const b of document.querySelectorAll('.em-view button')) {
    b.classList.toggle('on', b.dataset.view === meta.view);
    b.ariaChecked = String(b.dataset.view === meta.view);
  }
  $('#em-main').classList.toggle('cards', meta.view === 'cards');
  const btn = $('#em-check-all');
  btn.disabled = !!em.checkAll;
  btn.textContent = em.checkAll ? `Checking ${em.checkAll.done}/${em.checkAll.total}…` : 'Check all';
}

function renderEngineItems() {
  const words = engineQuery();
  const meta = engineMeta();
  const groups = engineGroupNames();
  const cards = meta.view === 'cards';
  const nodes = [];
  if (em.newGroup) nodes.push(groupNameBox('', (name) => {
    em.newGroup = false;
    if (name && !groups.includes(name)) { const m = engineMeta(); m.extra.push(name); saveEngineMeta(m); }
    renderEngineList();
  }));
  for (const g of groups) {
    const all = engines.filter((e) => engineGroupOf(e) === g);
    const list = all.filter((e) => engineMatches(e, words));
    if (filtering() && !list.length) continue;
    const folded = !filtering() && !!meta.collapsed[g];
    const head = el('div', { className: 'engine-group', title: 'Click to fold · double-click to rename · right-click for colour and more · drop engines here' }, [
      el('span', { className: 'engine-caret', textContent: '›' }),
      el('span', { className: 'em-group-dot' }),
      el('span', { className: 'engine-group-name', textContent: g }),
      el('span', { className: 'engine-group-count', textContent: filtering() ? `${list.length}/${all.length}` : String(all.length) }),
    ]);
    head.style.setProperty('--c', groupColor(g));
    head.dataset.group = g;
    head.setAttribute('aria-expanded', String(!folded));
    head.onclick = () => {
      if (filtering()) return;
      const m = engineMeta();
      if (m.collapsed[g]) delete m.collapsed[g]; else m.collapsed[g] = true;
      saveEngineMeta(m);
      renderEngineItems();
    };
    head.ondblclick = (e) => { e.preventDefault(); head.replaceWith(groupNameBox(g, (name) => renameEngineGroup(g, name))); };
    head.oncontextmenu = (e) => { e.preventDefault(); openEngineGroupMenu(g, e.clientX, e.clientY); };
    dropTarget(head, g);
    const body = el('div', { className: `engine-group-body${cards ? ' em-cards' : ''}`, role: 'group', ariaLabel: g });
    dropTarget(body, g);
    if (!folded) {
      body.append(...orderGroup(list).map(({ engine, depth }) => (cards ? engineCard(engine) : engineRow(engine, depth))));
      if (!all.length) body.append(el('p', { className: 'em-empty-group', textContent: 'Empty — drag engines here, or set an engine’s group.' }));
    }
    nodes.push(el('section', { className: `engine-group-box${folded ? ' folded' : ''}` }, [head, body]));
  }
  if (!nodes.length) {
    nodes.push(el('div', { className: 'em-empty' }, engines.length
      ? [el('b', { textContent: 'No engine matches' }), el('span', { textContent: 'Try other words, or show all engines.' })]
      : [el('b', { textContent: 'No engines yet' }), el('span', { textContent: 'Add one with Add engine…, or drop a program file here.' })]));
  }
  const listBox = $('#engine-list');
  const scroll = listBox.scrollTop;
  listBox.replaceChildren(...nodes);
  listBox.scrollTop = scroll;
  $('#engine-list .engine-group-input')?.focus();
  renderEngineBulk();
}

function statusDot(engine) {
  const s = statusOf(engine);
  const h = healthOf(engine);
  const title = { ok: `Works${h ? ` · checked ${fmtAgo(h.at)}` : ''}`, fail: `Did not start: ${h?.error ?? ''}`, unknown: 'Not checked yet', checking: 'Checking…' }[s];
  return el('i', { className: `em-dot ${s}`, title });
}

function engineSubtitle(engine) {
  const h = healthOf(engine);
  const parent = engine.parent && engines.find((e) => e.id === engine.parent);
  if (parent) return `variant of ${parent.name}`;
  if (h?.author) return `by ${h.author}`;
  if (engine.builtin) return 'bundled with Ponder';
  return shortPath(engine.path).split('/').pop() ?? '';
}

function rowCheck(engine) {
  const box = el('span', { className: `em-check${em.checked.has(engine.id) ? ' on' : ''}`, role: 'checkbox', ariaChecked: String(em.checked.has(engine.id)), title: 'Select (Space) · Shift-click for a range' });
  box.onclick = (e) => { e.stopPropagation(); toggleChecked(engine.id, e.shiftKey); };
  return box;
}

function rowCommon(node, engine) {
  node.dataset.id = engine.id;
  node.tabIndex = engine.id === engineSel ? 0 : -1;
  node.ariaSelected = String(engine.id === engineSel);
  node.draggable = true;
  node.classList.toggle('ticked', em.checked.has(engine.id));
  node.onclick = (e) => {
    if (e.metaKey || e.ctrlKey) { toggleChecked(engine.id); return; }
    if (e.shiftKey) { toggleChecked(engine.id, true); return; }
    selectEngine(engine.id);
  };
  node.ondblclick = () => { const n = $('#engine-detail .em-name'); n?.focus(); n?.select(); };
  node.oncontextmenu = (e) => { e.preventDefault(); if (!em.checked.has(engine.id)) selectEngine(engine.id); openEngineMenuAt(engine, e.clientX, e.clientY); };
  node.ondragstart = (e) => {
    em.drag = em.checked.has(engine.id) ? [...em.checked] : [engine.id];
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', em.drag.map((id) => engines.find((x) => x.id === id)?.name).join(', '));
    node.classList.add('dragging');
  };
  node.ondragend = () => { em.drag = null; node.classList.remove('dragging'); for (const n of document.querySelectorAll('.engine-drop')) n.classList.remove('engine-drop'); };
  return node;
}

function usageChips(engine) {
  return engineUses(engine).map((u) => el('span', { className: 'em-use', textContent: u === 'Analysis' ? 'Analysis' : 'Bot', title: `The ${u === 'Analysis' ? 'analysis' : 'Lichess bot'} engine` }));
}

function engineRow(engine, depth) {
  const row = el('div', { role: 'option', className: 'engine-item em-row' }, [
    rowCheck(engine),
    ...(depth ? [el('span', { className: 'engine-branch' })] : []),
    avatar(engine),
    el('span', { className: 'em-row-text' }, [
      el('span', { className: 'em-row-name' }, [
        el('span', { className: 'engine-item-name', textContent: engine.name }),
        ...(isStarred(engine) ? [el('span', { className: 'em-star on', textContent: '★', title: 'Starred' })] : []),
      ]),
      el('span', { className: 'em-row-sub', textContent: engineSubtitle(engine) }),
    ]),
    el('span', { className: 'em-row-meta' }, [
      ...usageChips(engine),
      ...(lastBench(engine) ? [el('span', { className: 'em-row-nps', textContent: fmtCount(lastBench(engine).nps), title: `Benchmark: ${fmtNps(lastBench(engine).nps)}` })] : []),
      statusDot(engine),
    ]),
  ]);
  row.style.setProperty('--depth', depth);
  return rowCommon(row, engine);
}

function engineCard(engine) {
  const h = healthOf(engine);
  const opts = Object.entries(engine.options ?? {});
  const key = (k) => opts.find(([n]) => n.toLowerCase() === k)?.[1];
  const facts = [
    key('threads') ? `${key('threads')} threads` : '',
    key('hash') ? `${key('hash')} MB hash` : '',
    h?.options ? `${h.options.length} options` : '',
  ].filter(Boolean);
  const b = lastBench(engine);
  const card = el('div', { role: 'option', className: 'engine-item em-card' }, [
    el('div', { className: 'em-card-top' }, [avatar(engine, 'lg'), rowCheck(engine)]),
    el('div', { className: 'em-card-name' }, [
      el('span', { className: 'engine-item-name', textContent: engine.name }),
      ...(isStarred(engine) ? [el('span', { className: 'em-star on', textContent: '★' })] : []),
    ]),
    el('div', { className: 'em-row-sub', textContent: engineSubtitle(engine) }),
    el('div', { className: 'em-card-facts', textContent: facts.join(' · ') || (engine.args?.length ? joinArgs(engine.args) : 'default settings') }),
    el('div', { className: 'em-card-foot' }, [
      statusDot(engine),
      el('span', { className: 'em-card-status', textContent: { ok: 'Works', fail: 'Failing', unknown: 'Unchecked', checking: 'Checking…' }[statusOf(engine)] }),
      el('span', { className: 'em-spacer' }),
      ...usageChips(engine),
      ...(b ? [el('span', { className: 'em-row-nps', textContent: fmtCount(b.nps) })] : []),
    ]),
  ]);
  card.style.setProperty('--c', groupColor(engineGroupOf(engine)));
  return rowCommon(card, engine);
}

// ---- selection -------------------------------------------------------------
function selectEngine(id, { focus = true } = {}) {
  const changed = engineSel !== id;
  engineSel = id;
  const engine = engines.find((e) => e.id === id);
  if (engine) {
    const m = engineMeta();
    const g = engineGroupOf(engine);
    if (m.collapsed[g] && !filtering()) { delete m.collapsed[g]; saveEngineMeta(m); renderEngineItems(); }
  }
  for (const item of $('#engine-list').querySelectorAll('.engine-item')) {
    const on = item.dataset.id === id;
    item.ariaSelected = String(on);
    item.tabIndex = on ? 0 : -1;
    if (on) { item.scrollIntoView({ block: 'nearest' }); if (focus) item.focus({ preventScroll: true }); }
  }
  if (changed) { em.optQuery = ''; }
  renderEngineDetail();
  if (engine && statusOf(engine) === 'unknown') checkEngine(engine, { quiet: true });
}

function toggleChecked(id, range = false) {
  if (range && em.anchor) {
    const order = engineShown().map((e) => e.id);
    const [a, b] = [order.indexOf(em.anchor), order.indexOf(id)].sort((x, y) => x - y);
    if (a >= 0 && b >= 0) { for (const x of order.slice(a, b + 1)) em.checked.add(x); }
  } else if (!em.checked.delete(id)) em.checked.add(id);
  em.anchor = id;
  renderEngineItems();
}

function renderEngineBulk() {
  const bar = $('#em-bulk');
  const n = em.checked.size;
  bar.hidden = !n;
  if (!n) return;
  const chosen = engines.filter((e) => em.checked.has(e.id));
  const move = el('select', { className: 'em-bulk-move', ariaLabel: 'Move the selected engines to a group' }, [
    el('option', { value: '', textContent: 'Move to…' }),
    ...[...new Set([...engineGroupNames(), GROUP_NONE])].filter((g) => g !== GROUP_BUILTIN).map((g) => el('option', { value: g, textContent: g })),
    el('option', { value: '\n', textContent: 'New group…' }),
  ]);
  move.onchange = async () => {
    let g = move.value;
    if (!g) return;
    if (g === '\n') { g = await askName('New group', 'Group name', ''); if (!g) { move.value = ''; return; } }
    await moveEnginesToGroup(chosen.map((e) => e.id), g);
  };
  const check = el('button', { type: 'button', className: 'small', textContent: 'Check' });
  check.onclick = () => checkMany(chosen);
  const bench = el('button', { type: 'button', className: 'small', textContent: 'Star' });
  const allStarred = chosen.every(isStarred);
  bench.textContent = allStarred ? 'Unstar' : 'Star';
  bench.onclick = () => { for (const e of chosen) setStar(e, !allStarred); renderEngineList(); };
  const remove = el('button', { type: 'button', className: 'small danger', textContent: 'Remove' });
  remove.disabled = chosen.every((e) => e.builtin);
  remove.onclick = () => removeEngines(chosen.filter((e) => !e.builtin));
  const clear = el('button', { type: 'button', className: 'small em-bulk-x', title: 'Clear the selection (Esc)' }, [icon(ICONS.x)]);
  clear.onclick = () => { em.checked.clear(); renderEngineItems(); };
  bar.replaceChildren(el('b', { textContent: `${n} selected` }), move, check, bench, remove, el('span', { className: 'em-spacer' }), clear);
}

// ---- actions ---------------------------------------------------------------
async function checkEngine(engine, { quiet = false } = {}) {
  if (em.checking.has(engine.id)) return healthOf(engine);
  em.checking.add(engine.id);
  if (!quiet) engineError(null);
  refreshEngineRow(engine.id);
  let h;
  try {
    const info = await api.engines.probe(engine.id);
    h = { ok: true, name: info?.name ?? '', author: info?.author ?? '', options: info?.options ?? [] };
  } catch (err) {
    h = { ok: false, error: errorText(err) };
  }
  em.checking.delete(engine.id);
  const now = engines.find((e) => e.id === engine.id);
  if (now) setHealth(now, h);
  renderEngineStats();
  renderEngineToolbar();
  refreshEngineRow(engine.id);
  if (engine.id === engineSel) renderEngineDetail();
  return h;
}

async function checkMany(list) {
  em.checkAll = { done: 0, total: list.length };
  renderEngineToolbar();
  for (const e of list) {
    await checkEngine(e, { quiet: true });
    em.checkAll.done++;
    renderEngineToolbar();
  }
  em.checkAll = null;
  renderEngineList();
  const failing = list.filter((e) => statusOf(e) === 'fail');
  flashNote(failing.length ? `${failing.length} of ${list.length} engines did not start: ${failing.map((e) => e.name).join(', ')}` : `All ${list.length} engines work.`);
}

// Redraw one engine's row or card in place (its status changed).
function refreshEngineRow(id) {
  const old = $(`#engine-list .engine-item[data-id="${CSS.escape(id)}"]`);
  const engine = engines.find((e) => e.id === id);
  if (!old || !engine) return;
  const depth = Number(old.style.getPropertyValue('--depth')) || 0;
  old.replaceWith(engineMeta().view === 'cards' ? engineCard(engine) : engineRow(engine, depth));
}

function setStar(engine, on) {
  const m = engineMeta();
  m.starred = m.starred.filter((id) => id !== engine.id);
  if (on) m.starred.push(engine.id);
  saveEngineMeta(m);
}

const storedGroup = (engine, name) => (name === GROUP_NONE || (name === GROUP_BUILTIN && engine.builtin) ? '' : name);

async function moveEnginesToGroup(ids, group) {
  try {
    for (const id of ids) {
      const e = engines.find((x) => x.id === id);
      if (e && engineGroupOf(e) !== group) engines = await api.engines.update(id, { group: storedGroup(e, group) });
    }
  } catch (err) { engineError(err); }
  const m = engineMeta();
  delete m.collapsed[group];
  m.extra = m.extra.filter((g) => g !== group);
  saveEngineMeta(m);
  renderEngineList(); engineChanged();
}

async function renameEngineGroup(from, to) {
  to = (to ?? '').trim();
  if (!to || to === from) { renderEngineItems(); return; }
  try {
    for (const e of engines.filter((x) => engineGroupOf(x) === from)) engines = await api.engines.update(e.id, { group: storedGroup(e, to) });
  } catch (err) { engineError(err); }
  const m = engineMeta();
  if (m.collapsed[from]) { delete m.collapsed[from]; m.collapsed[to] = true; }
  if (m.colors[from]) { m.colors[to] = m.colors[from]; delete m.colors[from]; }
  m.extra = m.extra.map((g) => (g === from ? to : g));
  saveEngineMeta(m);
  renderEngineList(); engineChanged();
}

async function ungroupEngines(group) {
  try {
    for (const e of engines.filter((x) => engineGroupOf(x) === group)) engines = await api.engines.update(e.id, { group: '' });
  } catch (err) { engineError(err); }
  const m = engineMeta();
  m.extra = m.extra.filter((g) => g !== group);
  delete m.collapsed[group];
  delete m.colors[group];
  saveEngineMeta(m);
  renderEngineList(); engineChanged();
}

async function cloneEngine(engine) {
  engineError(null);
  try {
    const { engine: copy, engines: list } = await api.engines.clone(engine.id);
    engines = list;
    $('#engine-filter').value = '';
    em.chip = 'all';
    engineSel = copy.id;
    em.tab = 'overview';
    // The copy works as the original did.
    const h = healthOf(engine);
    if (h) setHealth(copy, h);
    renderEngineList(); engineChanged();
    selectEngine(copy.id, { focus: false });
    const name = $('#engine-detail .em-name');
    if (name) { name.focus(); name.select(); }
  } catch (err) { engineError(err); }
}

// Remove, with a moment to take it back.
async function removeEngines(list) {
  list = list.filter((e) => !e.builtin);
  if (!list.length) return;
  engineError(null);
  const order = engineShown();
  const at = order.findIndex((e) => e.id === engineSel);
  const gone = list.map((e) => ({ engine: e, index: engines.findIndex((x) => x.id === e.id) })).sort((a, b) => a.index - b.index);
  try {
    for (const e of list) engines = await api.engines.remove(e.id);
  } catch (err) { engineError(err); return; }
  for (const e of list) em.checked.delete(e.id);
  if (!engines.some((e) => e.id === engineSel)) {
    const rest = order.filter((e) => engines.some((x) => x.id === e.id));
    engineSel = (rest[Math.min(at, rest.length - 1)] ?? rest[0])?.id ?? null;
  }
  renderEngineList(); engineChanged();
  const bar = $('#engine-undo');
  const undo = el('button', { type: 'button', className: 'small', textContent: 'Undo' });
  undo.onclick = async () => {
    clearTimeout(em.undoTimer);
    bar.hidden = true;
    try {
      for (const { engine, index } of gone) engines = await api.engines.restore(engine, index);
      engineSel = gone[0].engine.id;
      renderEngineList(); engineChanged();
    } catch (err) { engineError(err); }
  };
  bar.replaceChildren(icon(ICONS.trash), el('span', { textContent: list.length === 1 ? `Removed ${list[0].name}` : `Removed ${list.length} engines` }), undo);
  bar.hidden = false;
  clearTimeout(em.undoTimer);
  em.undoTimer = setTimeout(() => { bar.hidden = true; }, 12000);
}

async function addEngineFiles(paths) {
  engineError(null);
  let last = null;
  const failed = [];
  const here = engines.find((e) => e.id === engineSel);
  for (const p of paths) {
    try {
      const added = await api.engines.addPath(p);
      if (!added?.engine) continue;
      last = added.engine;
      if (here?.group) await api.engines.update(added.engine.id, { group: here.group }).catch(() => {});
      if (added.error) failed.push(`${added.engine.name} (${added.error})`);
    } catch (err) { failed.push(`${p.split(/[\\/]/).pop()}: ${errorText(err)}`); }
  }
  engines = await api.engines.list();
  if (last) { engineSel = last.id; $('#engine-filter').value = ''; em.chip = 'all'; }
  renderEngineList(); engineChanged();
  if (failed.length) engineError(`Added, but did not start as a UCI engine: ${failed.join('; ')}. If one needs command-line options, set them under Command line.`);
  else if (last) flashNote(`Added ${paths.length === 1 ? last.name : `${paths.length} engines`}`);
}

// ---- menus -----------------------------------------------------------------
function closeEngineCtx() { $('#engine-ctx')?.remove(); }
function openCtx(x, y, entries) {
  closeEngineCtx();
  const menu = el('div', { id: 'engine-ctx', role: 'menu', className: 'engine-ctx' });
  for (const entry of entries) {
    if (entry === '-') { menu.append(el('hr')); continue; }
    if (entry.label) { menu.append(el('div', { className: 'engine-ctx-label', textContent: entry.label })); continue; }
    if (entry.swatches) { menu.append(entry.swatches); continue; }
    const b = el('button', { type: 'button', role: 'menuitem', className: entry.danger ? 'danger' : '', disabled: !!entry.disabled }, [
      ...(entry.icon ? [icon(ICONS[entry.icon])] : [el('span', { className: 'em-ico' })]),
      el('span', { textContent: entry.text }),
      ...(entry.key ? [el('kbd', { textContent: entry.key })] : []),
    ]);
    if (entry.checked) b.classList.add('checked');
    b.onclick = () => { closeEngineCtx(); entry.run(); };
    menu.append(b);
  }
  // The menu lives in the Settings window (the page behind a modal window
  // cannot be clicked), and the window's frosted glass makes it the frame
  // a fixed menu is placed in: so it is placed in the window's coordinates,
  // and kept inside it, or the window would scroll sideways to show it.
  const dlg = $('#dlg-settings');
  dlg.append(menu);
  const box = dlg.getBoundingClientRect();
  menu.style.maxHeight = `${Math.max(160, box.height - 16)}px`;
  const r = menu.getBoundingClientRect();
  const left = Math.max(box.left + 6, Math.min(x, box.right - r.width - 8, innerWidth - r.width - 8));
  const top = Math.max(box.top + 6, Math.min(y, box.bottom - r.height - 8, innerHeight - r.height - 8));
  // Where a menu placed at (0, 0) actually lands is the frame's own origin.
  menu.style.left = '0px';
  menu.style.top = '0px';
  const origin = menu.getBoundingClientRect();
  menu.style.left = `${left - origin.left}px`;
  menu.style.top = `${top - origin.top}px`;
  menu.querySelector('button:not(:disabled)')?.focus();
  menu.onkeydown = (e) => {
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    const at = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEngineCtx(); $('#engine-list .engine-item[tabindex="0"]')?.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
  };
  setTimeout(() => document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) closeEngineCtx(); }, { once: true, capture: true }));
}

function openEngineMenuAt(engine, x, y) {
  if (em.checked.size > 1 && em.checked.has(engine.id)) {
    const chosen = engines.filter((e) => em.checked.has(e.id));
    openCtx(x, y, [
      { label: `${chosen.length} engines` },
      { text: 'Check them', icon: 'pulse', run: () => checkMany(chosen) },
      { text: 'Star', icon: 'star', run: () => { for (const e of chosen) setStar(e, true); renderEngineList(); } },
      '-',
      { label: 'Move to group' },
      ...[...new Set([...engineGroupNames(), GROUP_NONE])].filter((g) => g !== GROUP_BUILTIN).map((g) => ({ text: g, run: () => moveEnginesToGroup(chosen.map((e) => e.id), g) })),
      '-',
      { text: 'Remove', icon: 'trash', danger: true, run: () => removeEngines(chosen) },
    ]);
    return;
  }
  const here = engineGroupOf(engine);
  const groups = [...new Set([...engineGroupNames(), GROUP_NONE])].filter((g) => g !== GROUP_BUILTIN || engine.builtin);
  openCtx(x, y, [
    { text: 'Clone as a variant', icon: 'clone', key: '⌘D', run: () => cloneEngine(engine) },
    { text: 'Rename', icon: 'note', key: 'F2', disabled: !!engine.builtin, run: () => { const n = $('#engine-detail .em-name'); n?.focus(); n?.select(); } },
    { text: isStarred(engine) ? 'Unstar' : 'Star', icon: 'star', run: () => { setStar(engine, !isStarred(engine)); renderEngineList(); } },
    '-',
    { text: 'Check that it works', icon: 'pulse', run: () => checkEngine(engine) },
    { text: 'Benchmark', icon: 'chart', run: () => { em.tab = 'bench'; selectEngine(engine.id); runBench(engine); } },
    { text: 'Edit options…', icon: 'sliders', run: () => openOptions(engine) },
    { text: 'Use for analysis', icon: 'check', disabled: engine.id === analysisSettings().engineId, run: () => useForAnalysis(engine) },
    '-',
    { label: 'Move to group' },
    ...groups.map((g) => ({ text: g, checked: g === here, disabled: g === here, run: () => moveEnginesToGroup([engine.id], g) })),
    { text: 'New group…', run: async () => { const g = await askName('New group', 'Group name', ''); if (g) moveEnginesToGroup([engine.id], g); } },
    '-',
    { text: 'Show in Finder', icon: 'folder', disabled: !!engine.builtin || !!engine.base, run: () => api.engines.reveal(engine.id) },
    { text: 'Copy command line', icon: 'copy', run: () => copyText(commandLine(engine), 'Command line copied') },
    '-',
    { text: 'Remove', icon: 'trash', key: '⌫', danger: true, disabled: !!engine.builtin, run: () => removeEngines([engine]) },
  ]);
}

function openEngineGroupMenu(group, x, y) {
  const meta = engineMeta();
  const count = engines.filter((e) => engineGroupOf(e) === group).length;
  const swatches = el('div', { className: 'em-swatches', role: 'group', ariaLabel: 'Group colour' });
  for (const c of EM_PALETTE) {
    const s = el('button', { type: 'button', className: `em-swatch${groupColor(group) === c ? ' on' : ''}`, title: c, ariaLabel: `Colour ${c}` });
    s.style.setProperty('--c', c);
    s.onclick = () => { const m = engineMeta(); m.colors[group] = c; saveEngineMeta(m); closeEngineCtx(); renderEngineList(); };
    swatches.append(s);
  }
  openCtx(x, y, [
    { label: 'Colour' },
    { swatches },
    '-',
    { text: 'Rename group', icon: 'note', run: () => {
      const head = [...document.querySelectorAll('#engine-list .engine-group')].find((h) => h.dataset.group === group);
      head?.replaceWith(groupNameBox(group, (name) => renameEngineGroup(group, name)));
      $('#engine-list .engine-group-input')?.focus();
    } },
    { text: meta.collapsed[group] ? 'Unfold' : 'Fold', run: () => { const m = engineMeta(); if (m.collapsed[group]) delete m.collapsed[group]; else m.collapsed[group] = true; saveEngineMeta(m); renderEngineItems(); } },
    { text: 'Fold all others', run: () => { const m = engineMeta(); m.collapsed = Object.fromEntries(engineGroupNames().filter((g) => g !== group).map((g) => [g, true])); saveEngineMeta(m); renderEngineItems(); } },
    { text: 'Select all in group', icon: 'check', disabled: !count, run: () => { for (const e of engines.filter((x) => engineGroupOf(x) === group)) em.checked.add(e.id); renderEngineItems(); } },
    { text: 'Check all in group', icon: 'pulse', disabled: !count, run: () => checkMany(engines.filter((x) => engineGroupOf(x) === group)) },
    '-',
    { text: count ? 'Ungroup' : 'Delete empty group', icon: 'x', disabled: group === GROUP_NONE || group === GROUP_BUILTIN, run: () => ungroupEngines(group) },
  ]);
}

// A box to name a group in place (a new one, or renaming one).
function groupNameBox(value, done) {
  const input = el('input', { type: 'text', className: 'engine-group-input', value, maxLength: 40, spellcheck: false, placeholder: 'Group name', ariaLabel: 'Group name' });
  let finished = false;
  const finish = (name) => { if (finished) return; finished = true; done(name); };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(input.value.trim()); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(value || ''); }
  };
  input.onblur = () => finish(input.value.trim());
  input.onclick = (e) => e.stopPropagation();
  return el('div', { className: 'engine-group editing' }, [el('span', { className: 'engine-caret', textContent: '›' }), input]);
}

// A name asked for in a small popover over the list.
function askName(title, placeholder, value) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'text', value, maxLength: 40, placeholder, spellcheck: false });
    const ok = el('button', { type: 'button', className: 'small primary', textContent: 'OK' });
    const box = el('div', { className: 'em-ask' }, [el('b', { textContent: title }), input, ok]);
    const done = (v) => { box.remove(); resolve(v ? v.trim() : ''); };
    ok.onclick = () => done(input.value);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(input.value); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(''); }
    };
    input.onblur = () => setTimeout(() => { if (box.isConnected && !box.contains(document.activeElement)) done(''); }, 120);
    $('#em-listbox').append(box);
    input.focus();
  });
}

function dropTarget(node, group) {
  const box = () => node.closest('.engine-group-box') ?? node;
  node.addEventListener('dragover', (e) => { if (!em.drag) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; box().classList.add('engine-drop'); });
  node.addEventListener('dragleave', (e) => { if (!box().contains(e.relatedTarget)) box().classList.remove('engine-drop'); });
  node.addEventListener('drop', (e) => {
    if (!em.drag) return;
    e.preventDefault();
    e.stopPropagation();
    box().classList.remove('engine-drop');
    const ids = em.drag;
    em.drag = null;
    moveEnginesToGroup(ids, group);
  });
}

const commandLine = (engine) => [engine.path, ...(engine.args ?? [])].map((a) => (/[\s"'\\]/.test(a) ? `"${a.replace(/(["\\])/g, '\\$1')}"` : a)).join(' ');
async function copyText(text, note) {
  try { await (window.board.copyText ? window.board.copyText(text) : navigator.clipboard.writeText(text)); flashNote(note); }
  catch { try { await navigator.clipboard.writeText(text); flashNote(note); } catch (err) { engineError(err); } }
}
function useForAnalysis(engine) {
  saveAnalysisSettings({ engineId: engine.id });
  fillAnalysisSettings();
  renderEngineList();
  flashNote(`${engine.name} is now the analysis engine`);
}

// ---- the chosen engine -----------------------------------------------------
const DETAIL_TABS = [
  { id: 'overview', text: 'Overview', icon: 'info' },
  { id: 'options', text: 'Options', icon: 'sliders' },
  { id: 'cmd', text: 'Command line', icon: 'terminal' },
  { id: 'bench', text: 'Benchmark', icon: 'chart' },
  { id: 'notes', text: 'Notes', icon: 'note' },
];

function renderEngineDetail() {
  const box = $('#engine-detail');
  const engine = engines.find((e) => e.id === engineSel);
  if (!engine) {
    box.replaceChildren(el('div', { className: 'em-empty' }, [el('b', { textContent: 'No engine chosen' }), el('span', { textContent: 'Add an engine, or pick one in the list.' })]));
    return;
  }
  const scroll = $('.em-tabpane', box)?.scrollTop ?? 0;
  const sameEngine = box.dataset.id === engine.id;
  box.dataset.id = engine.id;
  const h = healthOf(engine);
  const parent = engine.parent && engines.find((e) => e.id === engine.parent);

  // The head: avatar, name, who wrote it, whether it works, what it is for.
  const name = el('input', { type: 'text', className: 'em-name', value: engine.name, maxLength: 60, ariaLabel: 'Name', spellcheck: false, readOnly: !!engine.builtin, title: engine.builtin ? 'A built-in engine keeps its name: clone it to make your own' : 'Rename (F2)' });
  name.onchange = async () => {
    if (!name.value.trim()) { name.value = engine.name; return; }
    engines = await api.engines.update(engine.id, { name: name.value.trim() });
    renderEngineItems(); renderEngineStats(); engineChanged();
  };
  name.onkeydown = (e) => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') { e.stopPropagation(); name.value = engine.name; } name.blur(); } };

  const s = statusOf(engine);
  const pill = el('span', { className: `em-pill ${s}` }, [
    el('i', { className: `em-dot ${s}` }),
    el('span', { textContent: { ok: `Works · checked ${h ? fmtAgo(h.at) : ''}`, fail: 'Does not start', unknown: 'Not checked', checking: 'Checking…' }[s] }),
  ]);
  if (s === 'fail') pill.title = h?.error ?? '';
  const link = (target) => { const a = el('button', { type: 'button', className: 'engine-link', textContent: target.name }); a.onclick = () => selectEngine(target.id); return a; };
  const tags = [
    ...(engine.builtin ? [el('span', { className: 'tag', textContent: 'Built-in' })] : []),
    ...(parent ? [el('span', { className: 'tag variant' }, ['Variant of ', link(parent)])] : engine.parent ? [el('span', { className: 'tag variant', textContent: 'Variant' })] : []),
    ...engineUses(engine).map((u) => el('span', { className: 'tag use', textContent: u === 'Analysis' ? 'Analysis engine' : 'Lichess bot engine' })),
  ];
  const who = [h?.name && h.name !== engine.name ? h.name : '', h?.author ? `by ${h.author}` : ''].filter(Boolean).join(' ');

  const star = iconBtn('star', '', isStarred(engine) ? 'Unstar' : 'Star', `small em-starbtn${isStarred(engine) ? ' on' : ''}`);
  star.onclick = () => { setStar(engine, !isStarred(engine)); renderEngineList(); };
  const checkBtn = iconBtn('pulse', s === 'checking' ? 'Checking…' : 'Check', 'Start the engine and check that it answers as a UCI engine');
  checkBtn.disabled = s === 'checking';
  checkBtn.onclick = () => checkEngine(engine);
  const benchBtn = iconBtn('chart', 'Benchmark', 'Measure its speed and depth on this computer');
  benchBtn.disabled = !!em.bench;
  benchBtn.onclick = () => { em.tab = 'bench'; renderEngineDetail(); runBench(engine); };
  const cloneBtn = iconBtn('clone', 'Clone', 'Make a variant: a copy with its own name, options and command line (⌘D)');
  cloneBtn.onclick = () => cloneEngine(engine);
  const more = iconBtn('more', '', 'More');
  more.onclick = () => { const r = more.getBoundingClientRect(); openEngineMenuAt(engine, r.left, r.bottom + 4); };

  const hero = el('div', { className: 'em-hero' }, [
    avatar(engine, 'xl'),
    el('div', { className: 'em-hero-text' }, [
      el('div', { className: 'em-hero-row' }, [name, star]),
      el('div', { className: 'em-hero-sub' }, [pill, ...(who ? [el('span', { className: 'em-who', textContent: who })] : []), ...tags]),
    ]),
    el('div', { className: 'em-hero-actions' }, [checkBtn, benchBtn, cloneBtn, more]),
  ]);
  hero.style.setProperty('--c', groupColor(engineGroupOf(engine)));

  const tabs = el('div', { className: 'em-tabs', role: 'tablist' }, DETAIL_TABS.map((t) => {
    const count = t.id === 'options' ? Object.keys(engine.options ?? {}).length : t.id === 'bench' ? benchesOf(engine).length : t.id === 'notes' && engine.notes ? '•' : 0;
    const b = el('button', { type: 'button', role: 'tab', className: `em-tab${em.tab === t.id ? ' on' : ''}`, ariaSelected: String(em.tab === t.id) }, [
      icon(ICONS[t.icon]), el('span', { textContent: t.text }), ...(count ? [el('span', { className: 'em-tab-n', textContent: String(count) })] : []),
    ]);
    b.onclick = () => { em.tab = t.id; renderEngineDetail(); };
    return b;
  }));

  const pane = el('div', { className: 'em-tabpane', role: 'tabpanel' }, [({
    overview: () => overviewTab(engine, h, parent),
    options: () => optionsTab(engine, h, parent),
    cmd: () => commandTab(engine),
    bench: () => benchTab(engine),
    notes: () => notesTab(engine),
  }[em.tab] ?? (() => overviewTab(engine, h, parent)))()]);

  // Keep the place and the focus in what was being typed in.
  const focused = document.activeElement;
  const focusKey = box.contains(focused) ? focused.dataset?.key : null;
  box.replaceChildren(hero, tabs, pane);
  if (sameEngine) pane.scrollTop = scroll;
  if (focusKey) {
    const again = box.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
    if (again) { again.focus(); if (again.setSelectionRange && typeof again.value === 'string') { const n = again.value.length; try { again.setSelectionRange(n, n); } catch { /* not text */ } } }
  }
}

const card = (title, children, extra = []) => el('section', { className: 'em-card-box' }, [
  el('header', {}, [el('h4', { textContent: title }), ...extra]),
  ...children,
]);
const kv = (k, v) => el('div', { className: 'em-kv' }, [el('span', { className: 'em-k', textContent: k }), el('span', { className: 'em-v' }, Array.isArray(v) ? v : [v])]);

function overviewTab(engine, h, parent) {
  // General: group, program, file.
  const groupList = el('datalist', { id: 'engine-group-names' });
  groupList.append(...engineGroupNames().filter((g) => g !== GROUP_NONE && g !== GROUP_BUILTIN).map((g) => el('option', { value: g })));
  const group = el('input', { type: 'text', className: 'engine-group-field', value: engine.group ?? '', maxLength: 40, spellcheck: false, placeholder: engine.builtin ? GROUP_BUILTIN : GROUP_NONE, title: 'Pick a group or type a new one' });
  group.dataset.key = 'group';
  group.setAttribute('list', 'engine-group-names');
  group.onkeydown = (e) => { if (e.key === 'Enter') group.blur(); };
  group.onchange = async () => {
    try { engines = await api.engines.update(engine.id, { group: group.value.trim() }); } catch (err) { engineError(err); return; }
    renderEngineList(); engineChanged();
  };
  const dot = el('span', { className: 'em-group-dot' });
  dot.style.setProperty('--c', groupColor(engineGroupOf(engine)));

  const tail = (p) => { const parts = shortPath(p).split('/'); return parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : shortPath(p); };
  const program = [el('code', { className: 'em-path', textContent: engine.builtin || engine.base ? 'Bundled with Ponder' : tail(engine.path), title: engine.path ?? '' })];
  const programBtns = [];
  if (!engine.builtin && !engine.base) {
    const change = el('button', { type: 'button', className: 'small', textContent: 'Change…', title: 'Choose another program file, keeping the name, group, options and command line' });
    change.onclick = async () => {
      try {
        const file = await api.engines.choosePath('file', engine.name);
        if (!file) return;
        engines = await api.engines.update(engine.id, { path: file });
        em.fileInfo.delete(engine.id);
        renderEngineList(); engineChanged();
        checkEngine(engines.find((e) => e.id === engine.id));
      } catch (err) { engineError(err); }
    };
    const reveal = iconBtn('folder', '', 'Show in Finder');
    reveal.onclick = () => api.engines.reveal(engine.id);
    programBtns.push(reveal, change);
  }
  const fileLine = el('span', { className: 'em-file', textContent: '…' });
  const info = em.fileInfo.get(engine.id);
  const showFile = (fi) => {
    if (!fi) { fileLine.textContent = engine.builtin || engine.base ? 'Ships with the app' : '—'; return; }
    if (!fi.exists) { fileLine.textContent = 'The program file is missing'; fileLine.className = 'em-file bad'; return; }
    fileLine.textContent = `${fmtBytes(fi.size)} · changed ${fmtAgo(fi.mtime)}${fi.executable ? '' : ' · not executable'}`;
    fileLine.className = `em-file${fi.executable ? '' : ' bad'}`;
  };
  if (info !== undefined) showFile(info);
  else api.engines.fileInfo?.(engine.id).then((fi) => { em.fileInfo.set(engine.id, fi); if (fileLine.isConnected) showFile(fi); }).catch(() => showFile(null));

  const general = card('General', [
    kv('Group', el('span', { className: 'em-inline' }, [dot, group, groupList])),
    kv('Program', el('span', { className: 'em-inline' }, [...program, ...programBtns])),
    kv('File', fileLine),
    kv('Protocol', `UCI${h?.ok ? ` · ${h.options.length} options` : ''}`),
  ]);

  // Capabilities, read from the options it lists.
  let caps;
  if (h?.ok) {
    const find = (re) => h.options.find((o) => re.test(o.name));
    const mb = (n) => (n >= 1 << 20 ? `${Math.round(n / (1 << 20))} TB` : n >= 1024 ? `${Math.round(n / 1024)} GB` : `${n} MB`);
    const range = (o) => (o && o.max != null ? `up to ${/hash/i.test(o.name) ? mb(o.max) : o.max < 100000 ? o.max : fmtCount(o.max)}` : '');
    const elo = find(/^uci_elo$/i);
    const list = [
      ['Threads', find(/^threads$/i), range(find(/^threads$/i))],
      ['Hash', find(/^hash$/i), range(find(/^hash$/i))],
      ['Multi-PV', find(/^multipv$/i), range(find(/^multipv$/i)) && `${range(find(/^multipv$/i))} lines`],
      ['Win/draw/loss', find(/^uci_showwdl$/i), ''],
      ['Chess960', find(/^uci_chess960$/i), ''],
      ['Pondering', find(/^ponder$/i), ''],
      ['Strength limit', find(/^uci_limitstrength$/i) || elo, elo ? `${elo.min}–${elo.max} Elo` : ''],
      ['Skill level', find(/^skill ?level$/i), find(/^skill ?level$/i) ? `${find(/^skill ?level$/i).min}–${find(/^skill ?level$/i).max}` : ''],
      ['Neural network', find(/evalfile|weightsfile|^network|nnue/i), ''],
      ['Tablebases', find(/syzygy|egtb|tablebase/i), ''],
    ];
    caps = card('Capabilities', [el('div', { className: 'em-caps' }, list.map(([label, has, note]) => el('div', { className: `em-cap${has ? ' yes' : ''}` }, [
      el('span', { className: 'em-cap-mark', textContent: has ? '✓' : '–' }),
      el('span', { className: 'em-cap-label', textContent: label }),
      ...(note && has ? [el('span', { className: 'em-cap-note', textContent: note })] : []),
    ])))]);
  } else {
    const b = iconBtn('pulse', 'Check now');
    b.onclick = () => checkEngine(engine);
    caps = card('Capabilities', [el('div', { className: 'em-placeholder' }, h && !h.ok
      ? [el('b', { textContent: 'The engine did not start' }), el('span', { className: 'em-err', textContent: h.error }), b]
      : [el('span', { textContent: statusOf(engine) === 'checking' ? 'Starting the engine…' : 'Check the engine to see what it supports.' }), ...(statusOf(engine) === 'checking' ? [] : [b])])]);
  }

  // Where it is used.
  const uses = engineUses(engine);
  const anaBtn = el('button', { type: 'button', className: 'small', textContent: 'Use for analysis' });
  anaBtn.onclick = () => useForAnalysis(engine);
  const used = card('In use', [
    kv('Analysis', uses.includes('Analysis') ? el('span', { className: 'em-yes', textContent: 'The analysis engine' }) : el('span', { className: 'em-inline' }, [el('span', { className: 'em-muted', textContent: 'No' }), anaBtn])),
    kv('Lichess bot', uses.includes('Lichess') ? el('span', { className: 'em-yes', textContent: 'Plays your bot’s games' }) : el('span', { className: 'em-muted', textContent: 'No — chosen in the Lichess tab' })),
    kv('Benchmark', lastBench(engine) ? `${fmtNps(lastBench(engine).nps)} · depth ${lastBench(engine).depth.toFixed(1)} · ${fmtAgo(lastBench(engine).at)}` : el('span', { className: 'em-muted', textContent: 'Not run yet' })),
  ]);

  // Family: where it comes from and its variants.
  const chain = [];
  for (let p = parent, n = 0; p && n < 8; p = engines.find((e) => e.id === p.parent), n++) chain.unshift(p);
  const variants = engines.filter((e) => e.parent === engine.id).sort(engineSort);
  const newVariant = iconBtn('clone', 'New variant');
  newVariant.onclick = () => cloneEngine(engine);
  const family = card('Family', [
    ...(chain.length ? [kv('Comes from', el('span', { className: 'em-crumbs' }, chain.flatMap((p, i) => [...(i ? [el('span', { className: 'em-crumb-sep', textContent: '›' })] : []), link(p)])))] : []),
    kv('Variants', variants.length ? el('span', { className: 'em-variants' }, variants.map((v) => { const a = link(v); a.prepend(avatar(v, 'xs')); return a; })) : el('span', { className: 'em-muted', textContent: 'None yet' })),
    el('div', { className: 'em-card-actions' }, [newVariant]),
  ]);

  // The options set, and for a variant how they differ from its parent's.
  const set = Object.entries(engine.options ?? {}).sort(([a], [b]) => nameSort(a, b));
  const differs = (k, v) => parent && String(parent.options?.[k] ?? '') !== String(v);
  const chips = set.length
    ? set.map(([k, v]) => el('span', { className: `engine-opt${differs(k, v) ? ' diff' : ''}`, textContent: `${k} = ${v === 'true' ? 'on' : v === 'false' ? 'off' : v}`, title: differs(k, v) ? `${parent.name}: ${parent.options?.[k] ?? 'default'}` : '' }))
    : [el('span', { className: 'em-muted', textContent: 'Every option at the engine’s default' })];
  if (parent) chips.push(...Object.keys(parent.options ?? {}).filter((k) => !(k in (engine.options ?? {}))).map((k) => el('span', { className: 'engine-opt diff off', textContent: `${k} default`, title: `${parent.name}: ${parent.options[k]}` })));
  const editAll = el('button', { type: 'button', className: 'small engine-link', textContent: 'All options ›' });
  editAll.onclick = () => { em.tab = 'options'; renderEngineDetail(); };
  const optCard = card('Options set', [el('div', { className: 'engine-opts' }, chips)], [editAll]);

  return el('div', { className: 'em-grid' }, [general, caps, used, family, el('div', { className: 'em-span' }, [optCard])]);

  function link(target) { const a = el('button', { type: 'button', className: 'engine-link', textContent: target.name }); a.onclick = () => selectEngine(target.id); return a; }
}

// Every UCI option, edited in place: changes are saved as they are made and
// reach the engine at once where it is running.
function optionsTab(engine, h, parent) {
  if (!h?.ok) {
    const b = iconBtn('pulse', 'Check now');
    b.onclick = () => checkEngine(engine);
    return el('div', { className: 'em-placeholder big' }, [
      el('b', { textContent: h ? 'The engine did not start' : 'Its options are read from the engine' }),
      el('span', { textContent: h ? h.error : 'Check the engine to list its options here.' }),
      ...(statusOf(engine) === 'checking' ? [el('span', { textContent: 'Starting the engine…' })] : [b]),
    ]);
  }
  const values = engine.options ?? {};
  const search = el('input', { type: 'search', className: 'em-opt-search', placeholder: `Filter ${h.options.length} options`, value: em.optQuery, spellcheck: false });
  search.dataset.key = 'optsearch';
  search.oninput = () => { em.optQuery = search.value; renderEngineDetail(); };
  const changedOnly = el('label', { className: 'em-toggle' }, [el('input', { type: 'checkbox', checked: em.optChanged }), el('span', { textContent: 'Changed only' })]);
  changedOnly.firstChild.onchange = (e) => { em.optChanged = e.target.checked; renderEngineDetail(); };
  const dialog = el('button', { type: 'button', className: 'small', textContent: 'Open editor…', title: 'The full options editor, grouped, with help for each option' });
  dialog.onclick = () => openOptions(engine);
  const resetAll = el('button', { type: 'button', className: 'small danger', textContent: 'Reset all' });
  resetAll.disabled = !Object.keys(values).length;
  resetAll.onclick = async () => {
    if (!(await confirmDialog(`Put every option of ${engine.name} back to the engine’s default?`, 'Reset all'))) return;
    await saveOptions(engine, {});
  };

  const q = em.optQuery.trim().toLowerCase();
  const shown = h.options.filter((o) => o.type !== 'button' || !em.optChanged)
    .filter((o) => !q || o.name.toLowerCase().includes(q))
    .filter((o) => !em.optChanged || o.name in values);
  const rows = shown.map((o) => {
    const has = o.name in values;
    const cur = has ? String(values[o.name]) : String(o.default ?? '');
    const pv = parent ? (parent.options?.[o.name] ?? null) : undefined;
    const diff = parent && String(pv ?? o.default ?? '') !== cur;
    const commit = (v) => {
      const next = { ...(engines.find((e) => e.id === engine.id)?.options ?? {}) };
      if (String(v) === String(o.default ?? '')) delete next[o.name]; else next[o.name] = String(v);
      return saveOptions(engine, next);
    };
    let control;
    if (o.type === 'check') {
      control = el('input', { type: 'checkbox', className: 'lx-switch', role: 'switch', checked: cur === 'true' });
      control.onchange = () => commit(control.checked ? 'true' : 'false');
    } else if (o.type === 'spin') {
      control = el('input', { type: 'number', value: cur, step: 1, ...(o.min != null ? { min: o.min } : {}), ...(o.max != null ? { max: o.max } : {}) });
      control.onchange = () => {
        const n = Number(control.value);
        const ok = control.value.trim() !== '' && Number.isInteger(n) && (o.min == null || n >= o.min) && (o.max == null || n <= o.max);
        control.classList.toggle('invalid', !ok);
        if (ok) commit(n);
      };
    } else if (o.type === 'combo') {
      control = el('select', {}, (o.vars ?? []).map((v) => el('option', { value: v, textContent: v })));
      control.value = cur;
      control.onchange = () => commit(control.value);
    } else if (o.type === 'button') {
      control = el('span', { className: 'em-muted', textContent: 'a command' });
    } else {
      control = el('input', { type: 'text', value: cur === '<empty>' ? '' : cur, spellcheck: false, placeholder: o.default === '<empty>' ? 'empty' : '' });
      control.onchange = () => commit(control.value === '' && o.default === '<empty>' ? '<empty>' : control.value);
      control.onkeydown = (e) => { if (e.key === 'Enter') control.blur(); };
    }
    control.dataset.key = `opt:${o.name}`;
    const reset = el('button', { type: 'button', className: 'small em-reset', title: `Back to the default (${o.default || 'empty'})`, textContent: '↺' });
    reset.hidden = !has;
    reset.onclick = () => commit(o.default ?? '');
    const range = o.type === 'spin' && (o.min != null || o.max != null) ? `${o.min ?? '…'} – ${o.max ?? '…'}` : o.type === 'combo' ? `${(o.vars ?? []).length} choices` : o.type;
    return el('tr', { className: `${has ? 'set' : ''}${diff ? ' diff' : ''}` }, [
      el('td', { className: 'em-opt-name' }, [el('span', { textContent: o.name }), ...(OPTION_NOTES[o.name.toLowerCase()] ? [el('span', { className: 'em-opt-help', textContent: 'ⓘ', title: OPTION_NOTES[o.name.toLowerCase()] })] : [])]),
      el('td', { className: 'em-opt-ctl' }, [control]),
      el('td', { className: 'em-opt-def', textContent: o.type === 'button' ? '' : o.default === '<empty>' ? 'empty' : String(o.default ?? '') }),
      el('td', { className: 'em-opt-range', textContent: range }),
      ...(parent ? [el('td', { className: 'em-opt-parent', textContent: pv == null ? '—' : String(pv) })] : []),
      el('td', {}, [reset]),
    ]);
  });
  const table = el('table', { className: 'em-opt-table' }, [
    el('thead', {}, [el('tr', {}, [
      el('th', { textContent: 'Option' }), el('th', { textContent: 'Value' }), el('th', { textContent: 'Default' }), el('th', { textContent: 'Range' }),
      ...(parent ? [el('th', { textContent: parent.name, title: 'The value in the engine this variant came from' })] : []), el('th'),
    ])]),
    el('tbody', {}, rows.length ? rows : [el('tr', {}, [el('td', { colSpan: 6, className: 'em-muted', textContent: 'No option matches.' })])]),
  ]);
  const setCount = Object.keys(values).length;
  return el('div', { className: 'em-opts' }, [
    el('div', { className: 'em-opt-tools' }, [search, changedOnly, el('span', { className: 'em-spacer' }), el('span', { className: 'em-muted', textContent: `${setCount} changed` }), resetAll, dialog]),
    el('p', { className: 'em-hint', textContent: 'Changes are saved at once and reach the engine where it is running (the analysis, a game, the Lichess bot).' }),
    table,
  ]);
}

let emOptSaving = Promise.resolve();
function saveOptions(engine, options) {
  emOptSaving = emOptSaving.then(async () => {
    try {
      engines = await api.engines.update(engine.id, { options });
      const saved = engines.find((e) => e.id === engine.id);
      renderEngineItems();
      renderEngineDetail();
      if (saved) await applyEngineOptionsLive(saved, saved.options ?? {});
    } catch (err) { engineError(err); }
  });
  return emOptSaving;
}

function commandTab(engine) {
  if (engine.builtin) {
    return el('div', { className: 'em-placeholder big' }, [el('b', { textContent: 'A built-in engine starts on its own' }), el('span', { textContent: 'Clone it to give a variant its own command line.' })]);
  }
  const args = el('input', { type: 'text', className: 'engine-args', value: joinArgs(engine.args), spellcheck: false, placeholder: 'None, e.g. --uci or -threads 4', title: 'Passed to the engine when it starts. Spaces separate options; put an option with spaces in quotes.' });
  args.dataset.key = 'args';
  const preview = el('code', { className: 'em-cmd', textContent: `$ ${commandLine(engine)}` });
  const note = el('div', { className: 'engine-args-note' });
  args.oninput = () => {
    try { preview.textContent = `$ ${commandLine({ ...engine, args: splitArgs(args.value) })}`; preview.classList.remove('bad'); }
    catch { preview.classList.add('bad'); }
  };
  args.onkeydown = (e) => { if (e.key === 'Enter') args.blur(); };
  args.onchange = async () => {
    let list;
    try { list = splitArgs(args.value); } catch (err) { note.textContent = errorText(err); note.className = 'engine-args-note error'; return; }
    engines = await api.engines.update(engine.id, { args: list });
    note.textContent = 'Starting the engine with them…';
    note.className = 'engine-args-note';
    const now = engines.find((e) => e.id === engine.id);
    const h = await checkEngine(now);
    note.textContent = h?.ok ? `It starts with these: ${h.name}${h.author ? ' by ' + h.author : ''}` : `The engine did not start with these: ${h?.error ?? ''}`;
    note.className = `engine-args-note${h?.ok ? ' ok' : ' error'}`;
  };
  const copy = iconBtn('copy', 'Copy');
  copy.onclick = () => copyText(commandLine(engine), 'Command line copied');
  return el('div', { className: 'em-stack' }, [
    card('Arguments', [args, note, el('p', { className: 'em-hint', textContent: 'Spaces separate arguments; quote one that has spaces in it. The engine is started again to check them when you press Return.' })]),
    card('Full command', [el('div', { className: 'em-cmd-row' }, [preview, copy])]),
  ]);
}

// ---- benchmark -------------------------------------------------------------
const BENCH_POSITIONS = [
  { name: 'Start position', fen: 'startpos' },
  { name: 'Middlegame (Kiwipete)', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1' },
  { name: 'Open middlegame', fen: 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R2QKB1R w KQ - 0 8' },
  { name: 'Endgame', fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1' },
];
const benchPrefs = () => { try { return { movetime: 1000, set: 'all', ...JSON.parse(localStorage.getItem('engineBenchPrefs')) }; } catch { return { movetime: 1000, set: 'all' }; } };

async function runBench(engine) {
  if (em.bench) return;
  const prefs = benchPrefs();
  const positions = prefs.set === 'start' ? BENCH_POSITIONS.slice(0, 1) : BENCH_POSITIONS;
  em.bench = { id: engine.id, startedAt: Date.now(), movetime: prefs.movetime, n: positions.length };
  engineError(null);
  renderEngineDetail();
  const tick = setInterval(() => { const p = $('#em-bench-progress'); if (p) updateBenchProgress(p); }, 200);
  try {
    const r = await api.engines.bench(engine.id, { movetime: prefs.movetime, fens: positions.map((p) => p.fen) });
    const depth = r.positions.reduce((a, p) => a + p.depth, 0) / Math.max(1, r.positions.length);
    const entry = {
      at: Date.now(), nps: r.nps, nodes: r.nodes, timeMs: r.timeMs, depth, movetime: r.movetime,
      options: { ...(engine.options ?? {}) }, args: [...(engine.args ?? [])],
      positions: r.positions.map((p, i) => ({ ...p, name: positions[i]?.name ?? p.fen })),
    };
    const all = emLoad(EM_BENCH_KEY);
    all[engine.id] = [entry, ...(all[engine.id] ?? [])].slice(0, 10);
    emSave(EM_BENCH_KEY, all);
    setHealth(engine, { ok: true, name: r.name, author: r.author, options: healthOf(engine)?.options ?? [] });
  } catch (err) {
    engineError(`Benchmark of ${engine.name}: ${errorText(err)}`);
  } finally {
    clearInterval(tick);
    em.bench = null;
    renderEngineStats();
    refreshEngineRow(engine.id);
    renderEngineDetail();
  }
}

function updateBenchProgress(node) {
  if (!em.bench) return;
  const total = em.bench.movetime * em.bench.n + 600 * em.bench.n;
  const pct = Math.min(97, ((Date.now() - em.bench.startedAt) / total) * 100);
  node.style.setProperty('--p', `${pct}%`);
}

function benchTab(engine) {
  const prefs = benchPrefs();
  const savePrefs = (p) => localStorage.setItem('engineBenchPrefs', JSON.stringify({ ...prefs, ...p }));
  const time = el('select', {}, [[500, '0.5 s'], [1000, '1 s'], [3000, '3 s'], [5000, '5 s'], [10000, '10 s']].map(([v, t]) => el('option', { value: v, textContent: `${t} a position` })));
  time.value = String(prefs.movetime);
  time.onchange = () => savePrefs({ movetime: Number(time.value) });
  const set = el('select', {}, [el('option', { value: 'all', textContent: `${BENCH_POSITIONS.length} positions` }), el('option', { value: 'start', textContent: 'Start position only' })]);
  set.value = prefs.set;
  set.onchange = () => savePrefs({ set: set.value });
  const running = em.bench?.id === engine.id;
  const run = iconBtn('play', running ? 'Running…' : 'Run benchmark', 'Search each position for the time set, with this engine’s own options', 'primary em-btn');
  run.disabled = !!em.bench;
  run.onclick = () => runBench(engine);
  const controls = el('div', { className: 'em-bench-tools' }, [time, set, el('span', { className: 'em-spacer' }), run]);
  const parts = [controls];
  if (em.bench) {
    const bar = el('div', { className: 'em-progress', id: running ? 'em-bench-progress' : '' }, [el('i')]);
    if (running) updateBenchProgress(bar);
    parts.push(el('div', { className: 'em-bench-running' }, [
      bar,
      el('span', { className: 'em-muted', textContent: running ? `Searching ${em.bench.n} position${em.bench.n === 1 ? '' : 's'} for ${em.bench.movetime / 1000} s each…` : `Another engine is being benchmarked (${engines.find((e) => e.id === em.bench.id)?.name ?? ''}).` }),
    ]));
  }
  const runs = benchesOf(engine);
  const last = runs[0];
  if (!last) {
    parts.push(el('div', { className: 'em-placeholder big' }, [el('b', { textContent: 'No benchmark yet' }), el('span', { textContent: 'Measure how fast this engine searches on this computer, and how deep it gets, with its own options. Compare variants and settings side by side.' })]));
    return el('div', { className: 'em-stack' }, parts);
  }
  const kpi = (label, value, sub = '') => el('div', { className: 'em-kpi' }, [el('span', { className: 'em-stat-label', textContent: label }), el('span', { className: 'em-kpi-value', textContent: value }), el('span', { className: 'em-stat-sub', textContent: sub })]);
  const prev = runs[1];
  const delta = prev ? Math.round(((last.nps - prev.nps) / Math.max(1, prev.nps)) * 100) : null;
  parts.push(el('div', { className: 'em-kpis' }, [
    kpi('Speed', fmtNps(last.nps), delta == null ? fmtAgo(last.at) : `${delta >= 0 ? '+' : ''}${delta}% on the run before`),
    kpi('Average depth', last.depth.toFixed(1), `${last.movetime / 1000} s a position`),
    kpi('Nodes', fmtCount(last.nodes), `${(last.timeMs / 1000).toFixed(1)} s in all`),
    kpi('Threads · Hash', `${last.options?.Threads ?? last.options?.threads ?? 'default'} · ${last.options?.Hash ?? last.options?.hash ?? 'default'}`, 'as set when it ran'),
  ]));
  parts.push(card('Positions', [el('table', { className: 'em-bench-table' }, [
    el('thead', {}, [el('tr', {}, ['Position', 'Depth', 'Nodes', 'Speed', 'Score', 'Best move'].map((t) => el('th', { textContent: t })))]),
    el('tbody', {}, last.positions.map((p) => el('tr', {}, [
      el('td', { textContent: p.name, title: p.fen }),
      el('td', { textContent: `${p.depth}${p.seldepth ? `/${p.seldepth}` : ''}` }),
      el('td', { textContent: fmtCount(p.nodes) }),
      el('td', { textContent: fmtNps(p.nps) }),
      el('td', { textContent: fmtScore(p) }),
      el('td', { className: 'em-mono', textContent: p.best }),
    ]))),
  ])]));

  // Compared: this engine's family and the other engines' last runs.
  const others = engines.filter((e) => lastBench(e)).map((e) => ({ e, b: lastBench(e) })).sort((a, b) => b.b.nps - a.b.nps).slice(0, 10);
  const max = Math.max(...others.map((x) => x.b.nps), 1);
  parts.push(card('Compared with your other engines', [el('div', { className: 'em-bars' }, others.map(({ e, b }) => {
    const bar = el('div', { className: `em-bar${e.id === engine.id ? ' me' : ''}` }, [
      el('span', { className: 'em-bar-name' }, [avatar(e, 'xs'), el('span', { textContent: e.name })]),
      el('span', { className: 'em-bar-track' }, [el('i')]),
      el('span', { className: 'em-bar-val', textContent: `${fmtCount(b.nps)} · d${b.depth.toFixed(1)}` }),
    ]);
    bar.querySelector('i').style.width = `${(b.nps / max) * 100}%`;
    bar.style.setProperty('--c', groupColor(engineGroupOf(e)));
    bar.onclick = () => selectEngine(e.id);
    bar.title = `${e.name}: ${fmtNps(b.nps)}, depth ${b.depth.toFixed(1)} at ${b.movetime / 1000} s a position, ${fmtAgo(b.at)}`;
    return bar;
  })), el('p', { className: 'em-hint', textContent: 'Each engine’s last run. Runs at different times a position or with other programs busy are not quite comparable.' })]));

  if (runs.length > 1) {
    const hmax = Math.max(...runs.map((r) => r.nps), 1);
    const clear = el('button', { type: 'button', className: 'small engine-link', textContent: 'Clear history' });
    clear.onclick = () => { const all = emLoad(EM_BENCH_KEY); delete all[engine.id]; emSave(EM_BENCH_KEY, all); renderEngineList(); };
    parts.push(card('History', [el('div', { className: 'em-spark' }, [...runs].reverse().map((r) => {
      const b = el('i', { title: `${fmtNps(r.nps)} · depth ${r.depth.toFixed(1)} · ${new Date(r.at).toLocaleString()}` });
      b.style.height = `${Math.max(6, (r.nps / hmax) * 100)}%`;
      return b;
    }))], [clear]));
  }
  return el('div', { className: 'em-stack' }, parts);
}

function notesTab(engine) {
  const notes = el('textarea', { className: 'engine-notes em-notes', value: engine.notes ?? '', maxLength: 1000, placeholder: 'What this engine or variant is for: “1 GB hash for long analysis”, “the version that plays the bot”, where it came from…', spellcheck: true });
  notes.dataset.key = 'notes';
  const count = el('span', { className: 'em-muted', textContent: `${notes.value.length}/1000` });
  notes.oninput = () => { count.textContent = `${notes.value.length}/1000`; };
  notes.onchange = async () => { try { engines = await api.engines.update(engine.id, { notes: notes.value }); renderEngineItems(); } catch (err) { engineError(err); } };
  return el('div', { className: 'em-stack' }, [card('Notes', [notes, el('div', { className: 'em-card-actions' }, [el('span', { className: 'em-hint', textContent: 'Saved when you leave the box. Searching finds words in notes too.' }), el('span', { className: 'em-spacer' }), count])])]);
}

// ---- wiring ----------------------------------------------------------------
$('#engine-list').onkeydown = (e) => {
  if (e.target.closest('input, select, textarea')) return;
  const engine = engines.find((x) => x.id === engineSel);
  const mod = e.metaKey || e.ctrlKey;
  if (engine && mod && e.key.toLowerCase() === 'd') { e.preventDefault(); cloneEngine(engine); return; }
  if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); for (const x of engineShown()) em.checked.add(x.id); renderEngineItems(); return; }
  if (e.key === 'Escape' && em.checked.size) { e.preventDefault(); e.stopPropagation(); em.checked.clear(); renderEngineItems(); return; }
  if (engine && e.key === ' ') { e.preventDefault(); toggleChecked(engine.id, e.shiftKey); $(`#engine-list .engine-item[data-id="${CSS.escape(engine.id)}"]`)?.focus(); return; }
  if (engine && (e.key === 'Delete' || e.key === 'Backspace')) {
    e.preventDefault();
    removeEngines(em.checked.size ? engines.filter((x) => em.checked.has(x.id)) : [engine]);
    return;
  }
  if (engine && e.key === 'F2') { e.preventDefault(); const n = $('#engine-detail .em-name'); n?.focus(); n?.select(); return; }
  if (engine && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
    e.preventDefault();
    const r = $('#engine-list .engine-item[tabindex="0"]')?.getBoundingClientRect();
    if (r) openEngineMenuAt(engine, r.left + 24, r.bottom);
    return;
  }
  const order = engineShown();
  const at = order.findIndex((x) => x.id === engineSel);
  const cards = engineMeta().view === 'cards';
  const perRow = cards ? Math.max(1, Math.round(($('#engine-list .em-cards')?.clientWidth ?? 1) / ($('#engine-list .em-card')?.offsetWidth || 1))) : 1;
  const to = { ArrowDown: at + perRow, ArrowUp: at - perRow, ...(cards ? { ArrowRight: at + 1, ArrowLeft: at - 1 } : {}), Home: 0, End: order.length - 1, PageDown: at + 8, PageUp: at - 8 }[e.key];
  if (to === undefined || !order.length) return;
  e.preventDefault();
  if (e.key === 'ArrowUp' && at <= 0) { $('#engine-filter').focus(); return; }
  const next = order[Math.max(0, Math.min(order.length - 1, to))];
  if (e.shiftKey) { em.checked.add(engineSel); em.checked.add(next.id); renderEngineItems(); }
  selectEngine(next.id);
};
$('#engine-filter').oninput = () => {
  const shown = engineShown();
  if (shown.length && !shown.some((e) => e.id === engineSel)) { engineSel = shown[0].id; renderEngineDetail(); }
  renderEngineToolbar();
  renderEngineItems();
};
$('#engine-filter').onkeydown = (e) => {
  const shown = engineShown();
  if (e.key === 'Escape' && e.target.value) { e.preventDefault(); e.stopPropagation(); e.target.value = ''; renderEngineToolbar(); renderEngineItems(); selectEngine(engineSel, { focus: false }); }
  else if ((e.key === 'ArrowDown' || e.key === 'Enter') && shown.length) {
    e.preventDefault();
    selectEngine(shown.some((x) => x.id === engineSel) && e.key === 'ArrowDown' ? engineSel : shown[0].id);
  }
};
// "/" goes to the search box from anywhere on the page.
$('#dlg-settings').addEventListener('keydown', (e) => {
  if (e.key !== '/' || $('.settings-pane[data-pane="engines"]').hidden) return;
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  $('#engine-filter').focus();
  $('#engine-filter').select();
});
$('#em-sort').onchange = (e) => { const m = engineMeta(); m.sort = e.target.value; saveEngineMeta(m); renderEngineItems(); };
for (const b of document.querySelectorAll('.em-view button')) {
  b.onclick = () => { const m = engineMeta(); m.view = b.dataset.view; saveEngineMeta(m); renderEngineToolbar(); renderEngineItems(); selectEngine(engineSel, { focus: false }); };
}
$('#em-check-all').onclick = () => checkMany([...engines]);
$('#engine-new-group').onclick = () => { em.newGroup = true; $('#engine-filter').value = ''; em.chip = 'all'; renderEngineToolbar(); renderEngineItems(); $('#engine-list').scrollTop = 0; };

$('#engine-add').onclick = async () => {
  engineError(null);
  const btn = $('#engine-add');
  btn.disabled = true;
  try {
    const added = await api.engines.add();
    const here = engines.find((e) => e.id === engineSel);
    if (added?.engine && here?.group) {
      try { await api.engines.update(added.engine.id, { group: here.group }); } catch { /* stays ungrouped */ }
    }
    engines = await api.engines.list();
    if (added?.engine) {
      engineSel = added.engine.id;
      $('#engine-filter').value = '';
      em.chip = 'all';
      em.tab = 'overview';
      const now = engines.find((e) => e.id === added.engine.id);
      if (now && !added.error) setHealth(now, { ok: true, name: added.engine.name });
    }
    renderEngineList();
    if (added?.engine) selectEngine(added.engine.id, { focus: false });
    engineChanged();
    if (added?.error) {
      engineError(`${added.engine.name} was added, but did not start as a UCI engine (${added.error}). If it needs command-line options, set them under Command line.`);
    } else if (added?.engine) {
      const engine = engines.find((e) => e.id === added.engine.id);
      if (engine) { await checkEngine(engine, { quiet: true }); em.tab = 'options'; renderEngineDetail(); }
    }
  } catch (err) {
    engineError(err);
  } finally {
    btn.disabled = false;
  }
};

// Program files dropped on the list are added as engines.
{
  const box = $('#em-listbox');
  const drop = $('#em-drop');
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  let depth = 0;
  box.addEventListener('dragenter', (e) => { if (!hasFiles(e) || em.drag) return; depth++; drop.hidden = false; });
  box.addEventListener('dragleave', (e) => { if (!hasFiles(e) || em.drag) return; depth = Math.max(0, depth - 1); if (!depth) drop.hidden = true; });
  box.addEventListener('dragover', (e) => { if (hasFiles(e) && !em.drag) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  box.addEventListener('drop', (e) => {
    if (!hasFiles(e) || em.drag) return;
    e.preventDefault();
    depth = 0;
    drop.hidden = true;
    const paths = [...e.dataTransfer.files].map((f) => api.engines.pathForFile?.(f) || '').filter(Boolean);
    if (!paths.length) { engineError('Engines are added from files in Ponder on the computer itself.'); return; }
    addEngineFiles(paths);
  });
}

// What the rest of the page calls.
// An engine's UCI options as it lists them: known from its last check, or
// read now by starting it once. null when it does not start.
window.engineUciOptions = async (engine) => {
  const h = healthOf(engine) ?? await checkEngine(engine, { quiet: true });
  return h?.ok ? h.options ?? [] : null;
};
window.renderEngineList = renderEngineList;
window.selectEngine = selectEngine;
})();
