'use strict';
// The opening-book plate: while an engine plays from an opening book
// instead of searching, a plate at the top of the board says so and names
// the book. Only engines that tell (Esper's telemetry, kind "book") get it;
// with any other engine it never shows.
//
// It stays while the engine is still in its book, and goes when that engine
// searches again (its telemetry is of another kind), the game ends, a new
// one starts, or a takeback goes back past the book move.
(() => {
  const plate = document.getElementById('book-note');
  if (!plate) return;
  const SOURCES = {
    book: 'Opening book',
    sharp: 'Opening book · decisive line',
    prep: 'Preparation',
  };
  let shown = null; // { side, ply }

  const moveText = (ply, san) => `${Math.floor(ply / 2) + 1}${ply % 2 ? '…' : '.'}${san}`;

  function hide() {
    shown = null;
    plate.hidden = true;
    plate.replaceChildren();
  }

  function show(d) {
    shown = { side: d.side, ply: d.ply };
    const head = document.createElement('b');
    head.textContent = SOURCES[d.source] ?? SOURCES.book;
    const name = document.createElement('span');
    name.className = 'bn-name';
    name.textContent = d.book;
    const move = document.createElement('span');
    move.className = 'bn-move';
    move.textContent = d.ply != null && d.move ? moveText(d.ply, d.move) : (d.move ?? '');
    plate.replaceChildren(head, name, move);
    plate.title = `${d.side === 'black' ? 'Black' : 'White'} played ${move.textContent} from ${d.book}, without searching`;
    plate.hidden = false;
  }

  window.bookNote = {
    // Every "engineTelemetry" event.
    telemetry(d) {
      if (!d?.side) return;
      if (d.kind === 'book' && d.book) show(d);
      else if (shown?.side === d.side) hide(); // searching again: out of its book
    },
    // Every new state from the backend.
    state(next, newGame) {
      if (!shown) return;
      const decided = next.result && next.result !== '*';
      const over = next.external ? !next.external.live || decided : decided && !next.active;
      if (newGame || over || (shown.ply != null && next.moves.length < shown.ply)) hide();
    },
  };
})();
