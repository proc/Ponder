'use strict';
// Loaded first, before every other script of the page. A script that does
// not load, or stops with an error while the page starts, takes everything
// it would have set up with it, and nothing else says so: buttons, panels
// and settings simply are not there. (The page's scripts share one scope,
// so even a name declared twice in two of them stops the second whole.)
// This shows such a failure at the top of the window: which file, what
// went wrong and where, so it is seen and can be reported.
(() => {
  const failures = [];
  let started = false; // the page has loaded: later errors are not this
  let banner = null;
  const file = (url) => String(url || '').split(/[\\/]/).pop().split('?')[0] || 'a script';

  function show() {
    if (!document.body) return; // shown once the page is there
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'load-guard';
      banner.setAttribute('role', 'alert');
      // Styled here, not in style.css: it must show even if that is what failed.
      Object.assign(banner.style, {
        position: 'fixed', top: '0', left: '0', right: '0', zIndex: '2147483647',
        display: 'flex', alignItems: 'flex-start', gap: '0.75rem',
        padding: '0.6rem 0.9rem', background: '#b3261e', color: '#fff',
        font: '13px/1.4 -apple-system, system-ui, sans-serif', boxShadow: '0 2px 10px rgb(0 0 0 / .35)',
      });
      const text = document.createElement('div');
      text.className = 'lg-text';
      text.style.flex = '1';
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = '✕';
      close.title = 'Hide this (the features stay missing until it is fixed and Ponder is started again)';
      Object.assign(close.style, { background: 'none', border: '0', color: '#fff', font: 'inherit', fontSize: '15px', cursor: 'pointer', padding: '0 0.2rem' });
      close.onclick = () => { banner.hidden = true; };
      banner.append(text, close);
      document.body.append(banner);
    }
    const text = banner.querySelector('.lg-text');
    const head = document.createElement('b');
    head.textContent = 'Part of Ponder did not load, so some of its features are missing:';
    const list = document.createElement('ul');
    Object.assign(list.style, { margin: '0.25rem 0 0', paddingLeft: '1.2rem', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: '12px' });
    for (const f of failures) {
      const li = document.createElement('li');
      li.textContent = f;
      list.append(li);
    }
    text.replaceChildren(head, list);
    banner.hidden = false;
  }

  function add(text) {
    if (failures.includes(text)) return;
    failures.push(text);
    show();
  }

  window.addEventListener('error', (e) => {
    const t = e.target;
    // A script (or the stylesheet) that could not be fetched at all.
    if (t && t !== window && (t.tagName === 'SCRIPT' || t.tagName === 'LINK')) {
      add(`${file(t.src || t.href)}: could not be loaded`);
      return;
    }
    // An error while the scripts run as the page starts: one that is not
    // caught stops the rest of its script, or (a syntax error, a name
    // declared again) all of it.
    if (!started && e.filename) add(`${file(e.filename)}, line ${e.lineno}: ${e.message}`);
  }, true);

  document.addEventListener('DOMContentLoaded', () => { if (failures.length) show(); });
  window.addEventListener('load', () => { started = true; });
  window.ponderLoadFailures = failures; // for tests and the console
})();
