'use strict';
// AI annotate puts each comment on the move it is about: models miscount
// plies, so the move they name decides, and a comment that contradicts what
// the move did is left out. (A game where "Black's inaccuracy" sat on a move
// of White's, and an "underpromotion to a knight" on a queen taking on d5.)
//   node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseReply, buildMessages } = require('../app/ai.js');

// Plies 43-54 of such a game, as the app sends them.
const W = (san, piece, extra = {}) => ({ san, colour: 'White', piece, ...extra });
const B = (san, piece, extra = {}) => ({ san, colour: 'Black', piece, ...extra });
const tail = [
  W('a3', 'pawn'), B('Qb1+', 'queen'), W('Kh2', 'king'), B('Bf8', 'bishop'), W('f4', 'pawn'), B('Bg7', 'bishop'),
  W('Re1', 'rook'), B('Nd8', 'knight'), W('Qd4', 'queen'), B('Qc6', 'queen'), W('c4', 'pawn'), B('Ne6', 'knight'),
  W('Qxd5', 'queen', { captured: 'rook' }), B('Rxd5', 'rook', { captured: 'queen' }), W('cxd5', 'pawn', { captured: 'rook' }), B('e8=N', 'pawn', { promotion: 'knight' }),
];
const moves = [...Array(42)].map((_, i) => ({ san: i % 2 ? 'Nf6' : 'Nf3', colour: i % 2 ? 'Black' : 'White', piece: 'knight' })).concat(tail);
const ply = (san) => moves.findIndex((m) => m.san === san) + 1;
const reply = (comments) => JSON.stringify({ summary: 'S.', comments });

test('a comment goes to the move it names, though its ply is off', () => {
  const r = parseReply(reply([{ ply: ply('Qxd5') + 1, move: 'Qxd5', mark: '!!', comment: 'A queen sacrifice that wins.' }]), moves);
  assert.deepEqual(r.comments.map((c) => [c.ply, c.mark]), [[ply('Qxd5'), '!!']]);
});

test('the move may be written with its number and check sign', () => {
  const r = parseReply(reply([{ ply: 1, move: '22... Qb1+', mark: '', comment: 'Checks the king.' }]), moves);
  assert.deepEqual(r.comments.map((c) => c.ply), [ply('Qb1+')]);
});

test('of two plies with the same move, the nearest is taken', () => {
  // Nf3 is ply 1, 3, 5…: ply 8 named Nf3 is the Nf3 of ply 7 or 9 (7 first).
  const r = parseReply(reply([{ ply: 8, move: 'Nf3', mark: '', comment: 'Develops.' }]), moves);
  assert.deepEqual(r.comments.map((c) => c.ply), [7]);
});

test('a move that is not in the game is nobody\'s', () => {
  const r = parseReply(reply([{ ply: 50, move: 'Qh7#', mark: '!!', comment: 'Mate.' }]), moves);
  assert.deepEqual(r.comments, []);
});

test('a promotion claimed where none was made is left out', () => {
  const r = parseReply(reply([
    { ply: ply('Qxd5'), mark: '!!', comment: 'A clever underpromotion to a knight that forces the bishop away.' },
    { ply: ply('e8=N'), mark: '!', comment: 'An underpromotion to a knight, with check.' },
    { ply: ply('cxd5'), mark: '', comment: 'The pawn races toward promotion.' },
  ]), moves);
  assert.deepEqual(r.comments.map((c) => c.ply), [ply('cxd5'), ply('e8=N')]);
});

test('a comment opening on the other side\'s play is left out when the move is not named', () => {
  const r = parseReply(reply([
    { ply: ply('a3'), mark: '?', comment: "Black's inaccuracy; Qb1+ would have been stronger." },
    { ply: ply('Qb1+'), mark: '', comment: "Black's best: the check wins time." },
  ]), moves);
  assert.deepEqual(r.comments.map((c) => c.ply), [ply('Qb1+')]);
});

test('with only a number of plies, as before, the ply given stands', () => {
  const r = parseReply(reply([{ ply: 3, move: 'Zz9', mark: '!', comment: 'Fine.' }]), 10);
  assert.deepEqual(r.comments.map((c) => c.ply), [3]);
});

test('the prompt asks for the move with each comment', () => {
  const [system, user] = buildMessages({ moves: [{ ply: 1, number: 1, white: true, ...W('e4', 'pawn'), from: 'e2', to: 'e4' }], pgn: '1. e4 *' });
  assert.match(system.content, /"move": "Nf6"/);
  assert.match(user.content, /ply 1: 1\. e4 \(White pawn e2-e4\)/);
});

test('a move named with its mate sign is that move, not one alike without it', () => {
  // A model that gave move numbers for plies: "ply 17" for 17. Rd8#.
  const game = [...moves.slice(0, 23), W('Rd8', 'rook'), ...moves.slice(24, 32), W('Rd8#', 'rook')];
  const r = parseReply(reply([{ ply: 17, move: 'Rd8#', mark: '!!', comment: 'Mate.' }]), game);
  assert.deepEqual(r.comments.map((c) => c.ply), [33]);
  // Named without the sign, the nearest Rd8 of either kind.
  const loose = parseReply(reply([{ ply: 30, move: 'Rd8', mark: '', comment: 'The rook comes in.' }]), game);
  assert.deepEqual(loose.comments.map((c) => c.ply), [24]);
});
