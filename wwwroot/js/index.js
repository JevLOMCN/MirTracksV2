(function () {
  'use strict';
  const { el, num, pct, ago } = MT;
  MT.initTheme(); MT.mockBanner();
  const ov = document.getElementById('overview'), list = document.getElementById('list');
  const sparkCache = {};
  let allServers = [], fGame = '', fEdition = '', gameDefs = null;
  const filtersBox = document.getElementById('filters');
  const GAMEDEFS = [['Mir1', 'Mir 1', ['Carbon']], ['Mir2', 'Mir 2', ['Crystal', 'Heroes']], ['Mir3', 'Mir 3', ['Zircon', '3.55', 'Xtreme']], ['Mir3D', 'Mir 3D', ['Official']], ['Mir4', 'Mir 4', ['Topaz']], ['Woool', 'Woool', ['Onyx']]];
  function renderFilters() {
    const defs = gameDefs || GAMEDEFS.map(([game, label, editions]) => ({ game, label, editions }));
    const chip = (label, game) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(fGame === game), onclick: () => { fGame = game; fEdition = ''; renderFilters(); renderList(allServers); } }, game ? MT.gameImg(game, '') : null, label);
    const g = defs.find(d => d.game === fGame);
    const sel = g && g.editions.length > 1 ? el('select', { id: 'edSel', 'aria-label': 'Edition', onchange: e => { fEdition = e.target.value; renderList(allServers); } },
      el('option', { value: '' }, 'All editions'), ...g.editions.map(ed => el('option', { value: ed, selected: ed === fEdition }, ed))) : null;
    filtersBox.replaceChildren(el('div', { class: 'filters', role: 'group', 'aria-label': 'Filter by game' }, chip('All', ''), ...defs.map(d => chip(d.label, d.game)), sel));
  }

  function tile(label, v, note, color) {
    return el('div', { class: 'tile' }, el('div', { class: 'l' }, color && el('span', { class: 'dot', style: 'background:' + color, 'aria-hidden': 'true' }), label),
      el('div', { class: 'v' }, v), note && el('div', { class: 'n' }, note));
  }
  function renderOverview(o) {
    MT.clear(ov).append(
      tile('Servers online', `${num(o.serversOnline)} / ${num(o.serversTotal)}`, 'currently reporting'),
      tile('Unique players', num(o.uniquePlayers), 'distinct IPs', 'var(--s-unique)'),
      tile('Characters online', num(o.totalPlayers), 'all logged-in characters', 'var(--s-total)'),
      tile('AFK', num(o.afkPlayers), 'idle 10+ minutes', 'var(--s-afk)'));
  }
  const link = s => 'server.html?id=' + s.id + (MT.mock ? '&mock=1' : '');
  const go = s => (location.href = link(s));

  function sparkCell(s) {
    const c = el('span', { 'data-spark': s.id });
    c.append(MT.sparkline(sparkCache[s.id] || []));
    return c;
  }
  function renderList(servers) {
    if (!servers.length) {
      MT.clear(list).append(el('div', { class: 'state card' }, el('h2', {}, 'No servers registered yet'),
        el('p', {}, 'Once a server owner is registered by an admin and starts sending heartbeats, it will appear here.'),
        el('a', { class: 'btn', href: 'admin.html' }, 'Go to admin')));
      return;
    }
    allServers = servers;
    servers = servers.filter(s => (!fGame || s.game === fGame) && (!fEdition || s.edition === fEdition));
    if (!servers.length) {
      MT.clear(list).append(el('div', { class: 'state card' }, el('h2', {}, 'No servers match this filter'), el('button', { class: 'btn', type: 'button', onclick: () => { fGame = ''; fEdition = ''; renderFilters(); renderList(allServers); } }, 'Show all')));
      return;
    }
    servers = servers.slice().sort((a, b) => b.current.unique - a.current.unique || (b.online - a.online));
    const numCols = [3, 4, 6, 7, 8];
    const tbl = el('table', { class: 't' },
      el('caption', { class: 'sr-only' }, 'Servers ranked by unique players'),
      el('thead', {}, el('tr', {}, ...['#', 'Server', 'Status', 'Unique / Total', 'AFK', 'Trust', '24h peak / avg', '30d uptime', 'Restarts', '24h trend'].map((h, i) =>
        el('th', { scope: 'col', class: numCols.includes(i) ? 'num' : '' }, h)))),
      el('tbody', {}, servers.map((s, i) => el('tr', { class: 'row', onclick: e => { if (!e.target.closest('a,button')) go(s); } },
        el('td', { class: 'muted' }, i + 1),
        el('td', {}, MT.typeIcon(s), el('a', { class: 'name', href: link(s) }, s.name), el('div', { class: 'small muted' }, MT.gameText(s)), el('div', { class: 'meta small' }, MT.rates(s), MT.running(s), MT.links(s, true))),
        el('td', {}, MT.onlineBadge(s.online), !s.online && el('div', { class: 'small muted' }, 'seen ' + ago(s.lastSeen))),
        el('td', { class: 'num' }, el('b', {}, num(s.current.unique)), el('span', { class: 'muted' }, ' / ' + num(s.current.total))),
        el('td', { class: 'num' }, num(s.current.afk)),
        el('td', {}, MT.trust(s)),
        el('td', { class: 'num' }, `${num(s.stats24h.peakUnique)} / ${num(s.stats24h.avgUnique)}`),
        el('td', { class: 'num' }, pct(s.uptimePct30d)),
        el('td', { class: 'num' }, num(s.restarts30d)),
        el('td', {}, sparkCell(s))))));
    const cards = el('div', { class: 'cards' }, servers.map(s => el('div', { class: 'scard' },
      el('div', { class: 'hd' }, el('a', { href: link(s), style: 'color:inherit' }, MT.typeIcon(s), el('strong', {}, s.name)), MT.onlineBadge(s.online)),
      el('div', { class: 'small muted' }, `${s.type}${s.expRate ? ' · ' + s.expRate : ''}`),
      el('div', { class: 'small muted' }, MT.gameText(s)), el('div', { class: 'meta small' }, MT.rates(s), MT.running(s), MT.links(s, true)),
      sparkCell(s),
      el('dl', {}, el('div', {}, el('dt', {}, '24h peak'), el('dd', {}, num(s.stats24h.peakUnique))),
        el('div', {}, el('dt', {}, 'Uptime 30d'), el('dd', {}, pct(s.uptimePct30d))),
        el('div', {}, el('dt', {}, 'Restarts'), el('dd', {}, num(s.restarts30d)))),
      el('div', { style: 'margin-top:8px' }, MT.trust(s)))));
    MT.clear(list).append(el('div', { class: 'tablewrap card', style: 'padding:6px 12px' }, tbl), cards);
  }
  async function loadSparks(servers) {
    await Promise.all(servers.map(async s => {
      try {
        const r = await MT.api(`/api/servers/${s.id}/series?range=24h`);
        sparkCache[s.id] = MT.downsample(r.points);
        document.querySelectorAll(`[data-spark="${s.id}"]`).forEach(c => MT.clear(c).append(MT.sparkline(sparkCache[s.id])));
      } catch (e) { /* sparkline optional */ }
    }));
  }
  async function refresh() {
    try {
      const [o, servers] = await Promise.all([MT.api('/api/overview'), MT.api('/api/servers')]);
      renderOverview(o); renderList(servers);
      document.getElementById('upd').textContent = 'Last updated ' + new Date().toLocaleTimeString();
      loadSparks(servers);
    } catch (e) {
      if (!list.querySelector('.tablewrap, .cards')) MT.clear(list).append(el('div', { class: 'state err card', role: 'alert' }, el('h2', {}, 'Cannot reach the MirTracks API'),
        el('p', {}, e.message), el('button', { class: 'btn', type: 'button', onclick: refresh }, 'Retry')));
      else document.getElementById('upd').textContent = 'Update failed (' + e.message + '); retrying...';
    }
  }
  renderFilters();
  MT.api('/api/types').then(t => { if (Array.isArray(t) && t.length) { gameDefs = t; renderFilters(); } }).catch(() => {});
  MT.every(refresh);
})();
