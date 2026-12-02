'use strict';
// The renderer's plain scripts (index.html, not modules) share one global
// scope: a const, let or class at the top of one with the same name as a
// top-level declaration in another stops the later script from running at
// all. annotate.js once declared PIECE_NAMES, already renderer.js's, and the
// Annotate panel, its Save and AI annotate, and computer analysis's saving
// all broke with it.
//   node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '../app/renderer');
const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?![^>]*type="module")[^>]*\ssrc="([^"]+\.js)"/g)].map((m) => m[1]).filter((f) => !/^https?:/.test(f));

// Top-level declarations: those starting a line, as these files write them.
function declared(file) {
  const out = [];
  for (const line of fs.readFileSync(path.join(DIR, file), 'utf8').split('\n')) {
    const m = /^(?:(const|let|class)\s+([A-Za-z_$][\w$]*)|(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*))/.exec(line);
    if (m) out.push({ name: m[2] ?? m[3], lexical: Boolean(m[1]) });
  }
  return out;
}

test('the renderer scripts are found', () => {
  assert.ok(scripts.includes('renderer.js') && scripts.includes('annotate.js') && scripts.includes('review.js'), scripts.join(', '));
});

test('no two renderer scripts declare the same top-level name', () => {
  const seen = new Map(); // name → { file, lexical }
  const clashes = [];
  for (const file of scripts) {
    if (!fs.existsSync(path.join(DIR, file))) continue;
    for (const { name, lexical } of declared(file)) {
      const before = seen.get(name);
      // Two functions are allowed (the later wins); a const, let or class
      // with any other declaration of the name is not.
      if (before && before.file !== file && (lexical || before.lexical)) clashes.push(`${name}: ${before.file} and ${file}`);
      if (!before) seen.set(name, { file, lexical });
    }
  }
  assert.deepEqual(clashes, []);
});

// load-guard.js shows any script that fails to load: it must come before
// all of them to see them.
test('load-guard.js is the first script of the page', () => {
  const all = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(all[0], 'load-guard.js');
});
