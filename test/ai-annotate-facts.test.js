'use strict';
// AI annotate tells the model what each move did (app/renderer/annotate.js
// moveFacts, app/ai.js buildMessages), so a small model need not work out
// from the SAN alone which side moved which piece. No AI is asked.
//   node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ai = require('../app/ai.js');

const SRC = fs.readFileSync(path.join(__dirname, '../app/renderer/annotate.js'), 'utf8');
const piece = SRC.slice(SRC.indexOf('const FACT_PIECES'), SRC.indexOf('function renderAiButton'));
const ctx = {};
vm.runInNewContext(`${piece}\nthis.moveFacts = moveFacts;`, ctx);
const { moveFacts } = ctx;
const plain = (o) => JSON.parse(JSON.stringify(o));

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('a pawn move and a knight move', () => {
  assert.deepEqual(plain(moveFacts(START, 'e2e4')), { colour: 'White', piece: 'pawn', from: 'e2', to: 'e4' });
  assert.deepEqual(plain(moveFacts('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'g8f6')), { colour: 'Black', piece: 'knight', from: 'g8', to: 'f6' });
});

test('a queen taking is a queen, of the side that moved', () => {
  // 1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#
  const fen = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  assert.deepEqual(plain(moveFacts(fen, 'h5f7')), { colour: 'White', piece: 'queen', from: 'h5', to: 'f7', captured: 'pawn' });
});

test('en passant, castling and promotion', () => {
  assert.equal(moveFacts('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6').captured, 'pawn');
  assert.equal(moveFacts('4k3/8/8/8/8/8/8/4K2R w K - 0 1', 'e1h1').captured, undefined); // king onto its rook
  assert.equal(moveFacts('4k3/8/8/8/8/8/8/4K2R w K - 0 1', 'e1g1').piece, 'king');
  assert.deepEqual(plain(moveFacts('8/4P3/8/8/8/8/8/k3K3 w - - 0 1', 'e7e8q')), { colour: 'White', piece: 'pawn', from: 'e7', to: 'e8', promotion: 'queen' });
});

test('the prompt names the piece and side of each move', () => {
  const [, user] = ai.buildMessages({ pgn: '', moves: [
    { ply: 7, number: 4, white: true, san: 'Qxf7#', colour: 'White', piece: 'queen', from: 'h5', to: 'f7', captured: 'pawn' },
    { ply: 8, number: 4, white: false, san: 'O-O', colour: 'Black', piece: 'king', from: 'e8', to: 'g8' },
  ] });
  assert.match(user.content, /ply 7: 4\. Qxf7# \(White queen h5-f7, takes Black's pawn, checkmate\)/);
  assert.match(user.content, /ply 8: 4\.\.\. O-O \(Black king e8-g8, castles kingside\)/);
  // Moves without facts (older callers) are listed as before.
  assert.match(ai.buildMessages({ moves: [{ ply: 1, number: 1, white: true, san: 'e4' }] })[1].content, /ply 1: 1\. e4\n/);
});
