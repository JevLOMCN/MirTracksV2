(function () {
  'use strict';
  const { el, dt } = MT;
  MT.initTheme(); MT.mockBanner();
  const $ = id => document.getElementById(id);
  const hdr = () => ({ 'X-Admin-Key': MT.adminKey.get() });
  const msg = (box, text, kind) => { box.replaceChildren(text ? el('div', { class: 'msg ' + (kind || 'err') }, text) : ''); };

  async function admin(path, method, body) {
    const o = { method: method || 'GET', headers: hdr() };
    if (body) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return MT.api(path, o);
  }
  function lock(text) {
    MT.adminKey.clear(); $('panel').hidden = true; $('logout').hidden = true; msg($('loginMsg'), text);
  }
  async function load() {
    try {
      const rows = await admin('/api/admin/servers');
      $('panel').hidden = false; $('logout').hidden = false; msg($('loginMsg'), '');
      renderList(rows);
    } catch (e) {
      if (e.status === 401 || e.status === 403) lock('Invalid admin key.');
      else if ($('panel').hidden) lock('Could not reach the API: ' + e.message);
      else msg($('listMsg'), 'Could not load servers: ' + e.message);
    }
  }
  const FALLBACK_TYPES = [
    { game: 'Mir1', label: 'Mir 1', folder: 'Mir1', editions: ['Carbon'] }, { game: 'Mir2', label: 'Mir 2', folder: 'Mir2', editions: ['Crystal', 'Heroes'] },
    { game: 'Mir3', label: 'Mir 3', folder: 'Mir3', editions: ['Zircon', '3.55', 'Xtreme'] }, { game: 'Mir3D', label: 'Mir 3D', folder: 'Mir3D', editions: ['Official'] },
    { game: 'Mir4', label: 'Mir 4', folder: 'Mir4', editions: ['Topaz'] }, { game: 'Woool', label: 'Woool', folder: 'Woool', editions: ['Onyx'] }];
  let types = FALLBACK_TYPES;
  const gameLabel = s => (s.gameLabel || (types.find(t => t.game === s.game) || {}).label || s.game || '') ;
  const typeText = s => (gameLabel(s) ? gameLabel(s) + ' · ' : '') + (s.edition || s.type || '');
  function fillEditions() {
    const g = types.find(t => t.game === $('n-game').value) || types[0];
    $('n-ed').replaceChildren(...g.editions.map(e => el('option', { value: e }, e)));
  }
  async function loadTypes() {
    try { const r = await MT.api('/api/types'); if (Array.isArray(r) && r.length) types = r; } catch (e) { /* keep fallback */ }
    $('n-game').replaceChildren(...types.map(t => el('option', { value: t.game }, t.label)));
    fillEditions();
  }
  $('n-game').addEventListener('change', fillEditions);
  loadTypes();
  let editId = null;
  const LEVELS = ['Low', 'Medium', 'High', 'Custom'];
  for (const [sel, cust] of [['n-exp', 'n-expc'], ['n-drop', 'n-dropc']]) {
    $(sel).replaceChildren(...LEVELS.map(l => el('option', { value: l }, l)));
    $(sel).value = 'Medium';
    $(sel).addEventListener('change', () => syncCustom(sel, cust));
  }
  function syncCustom(sel, cust) { const on = $(sel).value === 'Custom'; $(cust).hidden = !on; $(cust).required = on; if (!on) $(cust).value = ''; }
  function resetForm() {
    editId = null; $('newForm').reset(); $('h-new').textContent = 'Register a new server'; $('n-submit').textContent = 'Register'; $('n-cancel').hidden = true;
    $('n-game').value = types[0].game; fillEditions(); syncCustom('n-exp', 'n-expc'); syncCustom('n-drop', 'n-dropc');
  }
  function startEdit(s) {
    editId = s.id; $('h-new').textContent = 'Edit server #' + s.id; $('n-submit').textContent = 'Save changes'; $('n-cancel').hidden = false;
    $('n-name').value = s.name; $('n-game').value = s.game || 'Mir2'; fillEditions(); $('n-ed').value = s.edition || s.type;
    $('n-launch').value = s.launchDate || ''; $('n-web').value = s.website || '';
    $('n-host').value = s.host || ''; $('n-sp').value = s.statusPort || 7000; $('n-uc').value = s.ucPort || 3000;
    $('n-ad').value = s.lomcnAdvertUrl || ''; $('n-disc').value = s.lomcnDiscussionUrl || ''; $('n-own').value = s.ownerName || ''; $('n-ownu').value = s.ownerLomcnUrl || '';
    $('n-exp').value = s.expLevel || 'Medium'; syncCustom('n-exp', 'n-expc'); $('n-expc').value = s.expCustom || '';
    $('n-drop').value = s.dropLevel || 'Medium'; syncCustom('n-drop', 'n-dropc'); $('n-dropc').value = s.dropCustom || '';
    msg($('newMsg'), ''); $('n-name').scrollIntoView({ block: 'center' }); $('n-name').focus();
  }
  function probeText(s) {
    const p = s.probe; if (!s.host) return null; if (!p) return el('div', { class: 'small muted' }, 'not probed yet');
    return el('div', { class: 'small' }, el('span', { class: 'badge ' + (p.statusReachable ? 'on' : 'off') }, p.statusReachable ? 'port up' + (p.latencyMs != null ? ' ' + p.latencyMs + ' ms' : '') : 'port down'), ' ',
      el('span', { class: 'badge ' + (p.ucReachable ? 'on' : 'gray') }, p.legacyCount != null ? 'UC count ' + p.legacyCount : (p.ucReachable ? 'UC no count' : 'UC down')), ' ', el('span', { class: 'muted' }, MT.ago(p.at)));
  }
  function renderList(rows) {
    msg($('listMsg'), '');
    if (!rows.length) { $('list').replaceChildren(el('p', { class: 'muted' }, 'No servers registered yet. Use the form above.')); return; }
    $('list').replaceChildren(el('table', { class: 't' },
      el('thead', {}, el('tr', {}, ['ID', 'Name', 'Game · Edition', 'Rates', 'Connection', 'Actions'].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, rows.map(s => el('tr', {},
        el('td', {}, s.id), el('td', {}, el('a', { href: 'server.html?id=' + s.id + (MT.mock ? '&mock=1' : '') }, s.name)), el('td', {}, MT.typeIcon(s), typeText(s), el('div', { class: 'small muted' }, 'Launched ' + (s.launchDate || '–'))), el('td', {}, MT.rates(s)),
        el('td', { class: 'conn' }, s.host ? el('div', {}, s.host + ':' + s.statusPort + ' · UC ' + s.ucPort) : el('div', { class: 'muted' }, 'no host set (ports ' + s.statusPort + ' / ' + s.ucPort + ')'), probeText(s), s.website ? el('div', { class: 'small muted' }, s.website) : null),
        el('td', { style: 'white-space:nowrap' },
          el('button', { class: 'btn sm', type: 'button', 'aria-label': 'Edit ' + s.name, onclick: () => startEdit(s) }, 'Edit'), ' ',
          el('button', { class: 'btn sm', type: 'button', 'aria-label': 'Rotate secret for ' + s.name, onclick: () => confirmDlg('Rotate secret?', `The current secret for "${s.name}" stops working immediately. The server owner must update their config.`, 'Rotate', async () => {
            try { const r = await admin(`/api/admin/servers/${s.id}/rotate-secret`, 'POST'); showSecret(s.id, s.name, r.secret, 'Secret rotated'); } catch (e) { msg($('listMsg'), e.message); }
          }) }, 'Rotate secret'), ' ',
          el('button', { class: 'btn sm danger', type: 'button', 'aria-label': 'Delete ' + s.name, onclick: () => confirmDlg('Delete server?', `"${s.name}" and all its collected statistics will be permanently deleted.`, 'Delete', async () => {
            try { await admin('/api/admin/servers/' + s.id, 'DELETE'); load(); } catch (e) { msg($('listMsg'), e.message); }
          }) }, 'Delete')))))));
  }
  function confirmDlg(title, text, yes, fn) {
    const d = $('dlg'); $('dlgT').textContent = title; $('dlgP').textContent = text; $('dlgYes').textContent = yes;
    const done = () => d.close();
    $('dlgNo').onclick = done; $('dlgYes').onclick = () => { done(); fn(); };
    if (d.showModal) d.showModal(); else if (confirm(title + '\n' + text)) fn();
  }
  function copyBtn(label, text) {
    const b = el('button', { class: 'btn sm', type: 'button' }, label);
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(text); } catch (e) {
        const t = el('textarea', { style: 'position:fixed;opacity:0' }); t.value = text; document.body.append(t); t.select(); try { document.execCommand('copy'); } catch (_) {} t.remove();
      }
      const o = b.textContent; b.textContent = 'Copied!'; setTimeout(() => (b.textContent = o), 1500);
    };
    return b;
  }
  function showSecret(id, name, secret, title) {
    const base = location.origin;
    const snippet = `[MirTracks]\nEnabled=True\nUrl=${base}\nServerId=${id}\nSecret=${secret}\nIntervalSeconds=60`;
    $('secretBox').hidden = false;
    $('secretBox').replaceChildren(
      el('div', { class: 'msg ok' }, `${title} for "${name}". Copy it now: it is shown only once and cannot be recovered.`),
      el('p', {}, el('b', {}, 'Server ID: '), el('code', {}, String(id)), ' ', copyBtn('Copy ID', String(id))),
      el('label', {}, 'Secret'), el('div', { class: 'secret', tabindex: '0' }, secret), el('p', {}, copyBtn('Copy secret', secret)),
      el('label', {}, 'Server ini snippet (Crystal Setup.ini / Zircon Server.ini). Game clients only need Url + ServerId'), el('pre', { class: 'code', tabindex: '0' }, snippet), copyBtn('Copy snippet', snippet));
    $('secretBox').scrollIntoView({ block: 'nearest' });
    load();
  }

  $('loginForm').addEventListener('submit', e => { e.preventDefault(); MT.adminKey.set($('key').value.trim()); $('key').value = ''; load(); });
  $('logout').addEventListener('click', () => { lock(''); $('secretBox').hidden = true; });
  $('n-cancel').addEventListener('click', () => { resetForm(); msg($('newMsg'), ''); });
  $('reload').addEventListener('click', load);
  $('newForm').addEventListener('submit', async e => {
    e.preventDefault(); msg($('newMsg'), '');
    try {
      const body = { name: $('n-name').value.trim(), game: $('n-game').value, edition: $('n-ed').value, website: $('n-web').value.trim(), host: $('n-host').value.trim(), statusPort: parseInt($('n-sp').value, 10) || 7000, ucPort: parseInt($('n-uc').value, 10) || 3000,
        lomcnAdvertUrl: $('n-ad').value.trim(), lomcnDiscussionUrl: $('n-disc').value.trim(), ownerName: $('n-own').value.trim(), ownerLomcnUrl: $('n-ownu').value.trim(),
        expLevel: $('n-exp').value, expCustom: $('n-expc').value.trim(), dropLevel: $('n-drop').value, dropCustom: $('n-dropc').value.trim() };
      if ($('n-launch').value) body.launchDate = $('n-launch').value;
      if (editId != null) { await admin('/api/admin/servers/' + editId, 'PATCH', body); msg($('newMsg'), 'Saved.', 'ok'); resetForm(); load(); return; }
      const r = await admin('/api/admin/servers', 'POST', body);
      showSecret(r.id, body.name, r.secret, 'Server registered'); resetForm();
    } catch (err) { msg($('newMsg'), err.status === 401 ? 'Invalid admin key.' : err.message); }
  });
  if (MT.adminKey.get()) load();
  else if (MT.mock) $('key').placeholder = 'any value except "bad" in mock mode';
})();
