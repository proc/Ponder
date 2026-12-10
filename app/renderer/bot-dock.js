'use strict';
// Your engine's Lichess game on the board: nothing floats over the app.
// Beside the moves, one card with a tab for each of the game, the chat,
// the opponent and the match history; the engine's window under both. The
// challenges sent still float, free to be moved anywhere. A tab
// shows only while it has something in it; the one picked is kept. The
// layout is in style.css (.workspace.botwatch).
//
// (Away from your engine's game, the match history floats as before:
// there is no column for it then.)

const DOCK_TABS = [
  { key: 'game', label: 'Game', panel: '#game-info' },
  { key: 'chat', label: 'Chat', panel: '#chat' },
  { key: 'opponent', label: 'Opponent', panel: '#opponent' },
  { key: 'history', label: 'History', panel: '#match-history' },
];
const dock = {
  tab: (() => { try { return localStorage.getItem('botDockTab') || 'game'; } catch { return 'game'; } })(),
  was: false,
  chatGame: null, // the game whose chat lines were counted
  chatSeen: 0, // lines read, of the other people's
};

const botDocked = () => workspace.classList.contains('botwatch');
window.botDocked = botDocked;

const dockBar = el('div', { className: 'dock-tabs', id: 'dock-tabs', role: 'tablist', hidden: true });
dockBar.setAttribute('aria-label', 'Engine game panels');
const dockButtons = new Map(DOCK_TABS.map((t) => {
  const b = el('button', { type: 'button', className: 'dock-tab', id: `dock-tab-${t.key}` }, [
    el('span', { className: 'dock-label', textContent: t.label }),
    el('span', { className: 'dock-badge' }),
  ]);
  b.setAttribute('role', 'tab');
  b.setAttribute('aria-controls', $(t.panel).id);
  b.onclick = () => pickDockTab(t.key);
  dockBar.append(b);
  return [t.key, b];
}));
$('#info').append(dockBar);

// Left and right arrows move along the tabs.
dockBar.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const shown = [...dockButtons.values()].filter((b) => !b.hidden);
  const i = shown.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = shown[(i + (e.key === 'ArrowRight' ? 1 : shown.length - 1)) % shown.length];
  next.focus();
  next.click();
});

function pickDockTab(key) {
  dock.tab = key;
  try { localStorage.setItem('botDockTab', key); } catch { /* not kept */ }
  syncBotDock();
  if (key === 'chat') {
    const box = $('#chat-lines');
    box.scrollTop = box.scrollHeight;
  }
}

// The other people's chat lines in this game.
function dockChatCount() {
  if (typeof chat === 'undefined') return 0;
  if (chat.gameId !== dock.chatGame) { dock.chatGame = chat.gameId; dock.chatSeen = 0; }
  return chat.lines.filter((l) => !l.mine && !l.system).length;
}

// The match history: in the info column while docked,
// otherwise in the page, where they float.
function dockPlace(panel, docked) {
  const info = $('#info');
  if (docked && panel.parentElement !== info) info.append(panel);
  else if (!docked && panel.parentElement === info) document.body.insertBefore(panel, $('#float-tray'));
}

function syncBotDock() {
  const docked = botDocked();
  if (docked !== dock.was) {
    dock.was = docked;
    // Each sets itself up again: floating or not, folded or not.
    window.syncMatchHistory?.();
  }
  // (Each time: the match history's window, put back where it floated
  // from, may have just left the column.)
  dockPlace($('#match-history'), docked);
  const panels = DOCK_TABS.map((t) => ({ ...t, node: $(t.panel) }));
  // (Each attribute set only when it changes: the info column watches its
  // own for changes, and would go round again.)
  if (!docked) {
    if (!dockBar.hidden) dockBar.hidden = true;
    for (const p of panels) {
      if (p.node.classList.contains('dock-off')) p.node.classList.remove('dock-off');
      if (p.node.classList.contains('dock-on')) p.node.classList.remove('dock-on');
      if (p.node.getAttribute('role') === 'tabpanel') p.node.removeAttribute('role');
      if (p.node.hasAttribute('aria-labelledby')) p.node.removeAttribute('aria-labelledby');
    }
    return;
  }
  const shown = panels.filter((p) => !p.node.hidden);
  const active = shown.find((p) => p.key === dock.tab) ?? shown[0];
  if (dockBar.hidden !== (shown.length === 0)) dockBar.hidden = shown.length === 0;
  for (const p of panels) {
    const on = p === active;
    p.node.classList.toggle('dock-off', !on);
    p.node.classList.toggle('dock-on', on);
    setAttr(p.node, 'role', 'tabpanel');
    setAttr(p.node, 'aria-labelledby', `dock-tab-${p.key}`);
    const b = dockButtons.get(p.key);
    if (b.hidden !== p.node.hidden) b.hidden = p.node.hidden;
    b.classList.toggle('on', on);
    setAttr(b, 'aria-selected', String(on));
    setAttr(b, 'tabindex', on ? '0' : '-1');
  }

  // Badge: chat lines not read yet.
  const lines = dockChatCount();
  if (active?.key === 'chat') dock.chatSeen = lines;
  const unread = Math.max(0, lines - dock.chatSeen);
  setDockBadge('chat', unread ? String(unread) : '', true);
}

function setAttr(node, name, value) {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

function setDockBadge(key, text, hot) {
  const badge = $('.dock-badge', dockButtons.get(key));
  if (badge.textContent !== text) badge.textContent = text;
  badge.classList.toggle('hot', Boolean(hot && text));
}

window.syncBotDock = syncBotDock;
// The layout turning to your engine's game, or back.
new MutationObserver(() => { if (botDocked() !== dock.was) syncBotDock(); }).observe(workspace, { attributes: true, attributeFilter: ['class'] });
syncBotDock();
