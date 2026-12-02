'use strict';
// Engine chat's personality preview (engine-chat-data.js previewScenes and
// the Preview button in engine-chat.js): made-up moments of a game, asked
// of the AI with the same prompts and limits as a real game, shown in the
// settings. No AI is asked here (its answers are made up), and nothing is
// posted: the backend is recorded, and must not be told to post.
//   node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const d = require('../app/renderer/engine-chat-data.js');

const SRC = fs.readFileSync(path.join(__dirname, '../app/renderer/engine-chat.js'), 'utf8');
const anything = () => new Proxy(function () {}, {
  get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k in t ? t[k] : (t[k] = anything())),
  apply: () => anything(),
  set: (t, k, v) => { t[k] = v; return true; },
});
const KEYS = ['greet', 'blunder', 'winning', 'losing', 'drawish', 'stats', 'reply', 'gg'];

test('the scenes: each moment of a game, with the prompts a real game uses', () => {
  const scenes = d.previewScenes({ name: '', style: 'pirate', custom: '' }, 'Stockfish 17');
  assert.deepEqual(scenes.map((s) => s.key), KEYS);
  const user = Object.fromEntries(scenes.map((s) => [s.key, s.messages.at(-1).content]));
  const system = Object.fromEntries(scenes.map((s) => [s.key, s.messages[0].content]));
  for (const s of scenes) {
    assert.equal(s.messages[0].role, 'system');
    assert.match(system[s.key], /You are Stockfish 17, a chess engine/);
    assert.match(system[s.key], /a jolly pirate captain/, `${s.key}: the personality`);
    assert.match(system[s.key], /be kind to the person/, `${s.key}: kept kind`);
    assert.match(system[s.key], new RegExp(`${d.MAX} characters`), `${s.key}: Lichess's limit`);
    assert.ok(s.label);
  }
  assert.match(system.greet, /greet your opponent/);
  assert.match(user.blunder, /g6, was a blunder/);
  assert.match(user.winning, /mate in 2/);
  assert.match(user.winning, /drawn or decisive/);
  assert.match(user.losing, /You are losing/);
  assert.match(user.losing, /short of time/);
  assert.match(user.drawish, /very drawish/);
  assert.match(user.drawish, /draw 92%/);
  assert.match(user.stats, /depth 31/);
  assert.match(user.stats, /also say something of your search/);
  assert.match(user.reply, /KnightOwl just wrote: wait, what did I just miss/);
  assert.match(user.gg, /You won/);
  assert.match(user.gg, /checkmate/);
});

test('the scenes: the name set comes first, and a personality of your own goes as written', () => {
  const scenes = d.previewScenes({ name: 'Captain Pawn', style: 'custom', custom: 'a cheerful pirate who loves knights and hates trading queens' }, 'Stockfish 17');
  for (const s of scenes) {
    assert.match(s.messages[0].content, /You are Captain Pawn/);
    assert.match(s.messages[0].content, /a cheerful pirate who loves knights and hates trading queens/);
  }
  // No engine name: the prompts still name someone.
  assert.match(d.previewScenes({ style: 'stoic' })[0].messages[0].content, /You are the engine/);
});

// engine-chat.js with the page stood in for. reply: the AI's answer, or a
// list of them in turn (an Error is thrown).
function load({ reply = 'Ahoy, KnightOwl! Fair winds.', persona = { name: '', style: 'pirate', custom: '' }, chat = true, hold = false } = {}) {
  const replies = Array.isArray(reply) ? [...reply] : null;
  const asked = [];
  const backend = [];
  const cancelled = [];
  const waiting = [];
  const store = { engineChat: JSON.stringify({ on: false, every: 2, ...persona }) };
  const ctx = {
    console, Date, Promise, JSON, Math, Map,
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    document: anything(), $: () => anything(), el: () => anything(),
    errorText: (e) => String(e?.message ?? e),
    setTimeout: (f) => setImmediate(f), clearTimeout: () => {},
    api: {
      ai: chat ? {
        chat: async (id, messages, channel, options) => {
          asked.push({ id, messages, channel, options });
          if (hold) await new Promise((r) => waiting.push(r));
          const r = replies ? replies.shift() : reply;
          if (r instanceof Error) throw r;
          return typeof r === 'string' ? { text: r } : r;
        },
        chatCancel: async (channel) => { cancelled.push(channel); },
      } : undefined,
      backend: async (cmd, args) => { backend.push({ cmd, args }); },
      engines: { list: async () => [] },
    },
  };
  ctx.window = ctx;
  ctx.engineChatData = d;
  vm.createContext(ctx);
  vm.runInContext(`${SRC}\n;globalThis.ec = ec; globalThis.ecPv = ecPv;`, ctx);
  return { ctx, asked, backend, cancelled, waiting };
}
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const posts = (backend) => backend.filter((b) => b.cmd !== 'lichessEngineChat');

test('Preview: every scene asked in turn, with the cap, on channels of its own; shown, and nothing posted', async () => {
  const { ctx, asked, backend } = load();
  await ctx.ecPreview();
  assert.equal(asked.length, KEYS.length);
  assert.deepEqual(asked.map((a) => a.channel), KEYS.map((k) => `engine-preview:${k}`));
  for (const a of asked) assert.equal(a.options.maxTokens, d.MAX_TOKENS);
  assert.match(asked[0].messages[0].content, /a jolly pirate captain/);
  assert.equal(ctx.ecPv.busy, false);
  assert.equal(ctx.ecPv.error, '');
  assert.deepEqual(ctx.ecPv.items.map((it) => [it.key, it.state, it.text]), KEYS.map((k) => [k, 'done', 'Ahoy, KnightOwl! Fair winds.']));
  assert.match(ctx.ecPv.head, /Pirate/);
  assert.deepEqual(posts(backend), [], 'nothing goes to Lichess');
});

test('Preview: works with engine chat off, from the personality shown (an engine\'s own when chosen)', async () => {
  const { ctx, asked } = load();
  assert.equal(ctx.ec.on, false);
  await settle(); // the engine list filled at load
  ctx.ec.personas['/engines/sf'] = { name: 'Fishy', style: 'custom', custom: 'a nervous goldfish' };
  ctx.ec.editing = '/engines/sf';
  // The engine list stood in for: its names are read from the options.
  const forSel = Object.assign(anything(), { options: [{ value: '/engines/sf', dataset: { name: 'Stockfish 17' } }] });
  ctx.$ = (sel) => (sel === '#ec-for' ? forSel : anything());
  await ctx.ecPreview();
  assert.equal(asked.length, KEYS.length);
  for (const a of asked) {
    assert.match(a.messages[0].content, /You are Fishy/);
    assert.match(a.messages[0].content, /a nervous goldfish/);
  }
  assert.match(ctx.ecPv.head, /^Fishy, your own personality/);
});

test('Preview: an answer over the limit is asked again, as in a game, and cut to fit as a last resort', async () => {
  const long = 'Arr! '.repeat(120).trim();
  const { ctx, asked } = load({ reply: [long, long, ...Array(KEYS.length - 1).fill('Short.')] });
  await ctx.ecPreview();
  assert.equal(asked.length, KEYS.length + 1, 'the first asked twice');
  assert.match(asked[1].messages.at(-1).content, /too long|shorter|characters/i);
  const first = ctx.ecPv.items[0];
  assert.ok([...first.text].length <= d.LONG);
  assert.equal(first.cut, true);
  assert.ok(d.split(first.text).every((p) => [...p].length <= d.MAX));
});

test('Preview: AI not set up: one request, its error shown, the rest not asked', async () => {
  const { ctx, asked, backend } = load({ reply: new Error('AI is off: turn it on in Settings → AI.') });
  await ctx.ecPreview();
  assert.equal(asked.length, 1);
  assert.equal(ctx.ecPv.error, 'No preview: AI is off: turn it on in Settings → AI.');
  assert.deepEqual(ctx.ecPv.items, []);
  assert.equal(ctx.ecPv.busy, false);
  assert.deepEqual(posts(backend), []);
});

test('Preview: an endpoint failing part way: what came is kept, the error said', async () => {
  const { ctx, asked } = load({ reply: ['Ahoy!', 'Arr, a blunder!', new Error('HTTP 429: rate limited')] });
  await ctx.ecPreview();
  assert.equal(asked.length, 3);
  assert.deepEqual(ctx.ecPv.items.map((it) => it.text), ['Ahoy!', 'Arr, a blunder!']);
  assert.equal(ctx.ecPv.error, 'No preview: HTTP 429: rate limited');
});

test('Preview: no AI in the build: said, nothing asked', async () => {
  const { ctx } = load({ chat: false });
  await ctx.ecPreview();
  assert.match(ctx.ecPv.error, /no AI/);
  assert.equal(ctx.ecPv.busy, false);
});

test('Preview: clicked again while writing: stops, cancels the request, and a late answer is not shown', async () => {
  const { ctx, asked, cancelled, waiting } = load({ hold: true });
  const run = ctx.ecPreview();
  await settle();
  assert.equal(ctx.ecPv.busy, true);
  assert.equal(ctx.ecPv.items[0].state, 'waiting');
  await ctx.ecPreview(); // Stop
  assert.equal(ctx.ecPv.busy, false);
  assert.deepEqual(cancelled, ['engine-preview:greet']);
  assert.equal(ctx.ecPv.items[0].state, 'stopped');
  waiting.splice(0).forEach((r) => r());
  await run;
  await settle();
  assert.equal(asked.length, 1, 'the rest not asked');
  assert.equal(ctx.ecPv.items[0].text, undefined);
  assert.equal(ctx.ecPv.items[0].state, 'stopped');
});
