'use strict';
// Settings → Web: Ponder in a browser over Tailscale (app/web.js). In the
// window this turns it on and says who may sign in; in a browser it shows
// who is signed in, with Sign out.
(() => {
  const inBrowser = api.web?.browser === true;
  $('#web-host').hidden = inBrowser;
  $('#web-guest').hidden = !inBrowser;

  if (inBrowser) {
    api.web.me().then((me) => {
      if (me.method === 'password') {
        $('#web-me-name').textContent = 'Signed in with the password';
        return;
      }
      $('#web-me-name').textContent = `Signed in as ${me.name}`;
      $('#web-me-login').textContent = `${me.login}${me.device ? ` · ${me.device}` : ''} · through Tailscale`;
    }).catch(() => {});
    $('#web-signout').onclick = () => api.web.signOut();
    return;
  }

  let web = null;
  function fill() {
    $('#web-on').checked = web.enabled;
    $('#web-host').classList.toggle('off', !web.enabled);
    $('#web-status').textContent = !web.enabled ? 'Off' : web.running ? 'On' : 'On, but not running';
    $('#web-url').value = web.urls[0] ?? '';
    $('#web-url').title = web.urls.join('\n');
    $('#web-url').placeholder = web.enabled ? '' : 'Turn it on to get the address';
    $('#web-copy').disabled = !web.urls.length;
    if (document.activeElement !== $('#web-port')) $('#web-port').value = web.port;
    if (document.activeElement !== $('#web-allow')) $('#web-allow').value = web.allow.join('\n');
    $('#web-owner').textContent = web.owner
      ? `You: ${web.owner}, the Tailscale account this computer is signed in to.`
      : 'You, with the Tailscale account this computer is signed in to.';
    $('#web-pass-status').textContent = web.password
      ? 'A password is set: Ponder is also reached from your local network'
      : 'None: only the Tailscale accounts above get in';
    $('#web-pass').placeholder = web.password ? 'Change the password' : 'New password (8 or more)';
    $('#web-pass-save').textContent = web.password ? 'Change' : 'Set';
    $('#web-pass-remove').hidden = !web.password;
    $('#web-lan-row').hidden = !web.lanUrls.length;
    $('#web-lan-url').value = web.lanUrls[0] ?? '';
    $('#web-lan-url').title = web.lanUrls.join('\n');
    // Without Tailscale the password still works; say why Tailscale's part does not.
    const problem = web.enabled ? web.error || (web.tailnetError ? `Without Tailscale for now, password only. ${web.tailnetError}` : '') : '';
    $('#web-error').textContent = problem;
    $('#web-error').hidden = !problem;
  }
  async function save(patch) {
    try {
      web = await api.web.save(patch);
      fill();
      return true;
    } catch (err) {
      $('#web-error').textContent = errorText(err);
      $('#web-error').hidden = false;
      return false;
    }
  }
  async function refresh() {
    try { web = await api.web.settings(); fill(); } catch { /* shown when saved */ }
  }
  $('#web-on').onchange = (e) => save({ enabled: e.target.checked });
  $('#web-port').onchange = (e) => save({ port: Number(e.target.value) });
  $('#web-allow').onchange = (e) => save({ allow: e.target.value.split(/[\s,;]+/).filter(Boolean) });
  async function setPassword() {
    const given = $('#web-pass').value;
    if (!given) { $('#web-pass').focus(); return; }
    if (await save({ password: given })) $('#web-pass').value = '';
  }
  $('#web-pass-save').onclick = setPassword;
  $('#web-pass').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); setPassword(); } };
  $('#web-pass-remove').onclick = () => { $('#web-pass').value = ''; save({ password: null }); };
  $('#web-lan-copy').onclick = async () => {
    await api.copyText($('#web-lan-url').value);
    $('#web-lan-copy').textContent = 'Copied';
    setTimeout(() => { $('#web-lan-copy').textContent = 'Copy'; }, 1200);
  };
  $('#web-copy').onclick = async () => {
    await api.copyText($('#web-url').value);
    $('#web-copy').textContent = 'Copied';
    setTimeout(() => { $('#web-copy').textContent = 'Copy'; }, 1200);
  };
  // Tailscale may connect after the app has started: the pane shows how it is now.
  document.querySelector('.settings-tabs .tab[data-pane="web"]').addEventListener('click', refresh);
  refresh();
})();
