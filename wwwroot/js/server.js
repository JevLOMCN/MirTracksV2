(function () {
  'use strict';
  const { el, num, dec, pct, dt, dur } = MT;
  MT.initTheme(); MT.mockBanner();
  const id = parseInt(MT.qs.get('id'), 10);
  const root = document.getElementById('root');
  if (MT.mock) document.getElementById('back').href = 'index.html?mock=1';
  const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  let range = '24h', built = false, charts = {}, lastDetail = null, lastSeries = null;
  const refs = {};

  function colors() {
    return { unique: MT.css('--s-unique'), total: MT.css('--s-total'), afk: MT.css('--s-afk'), grid: MT.css('--grid'), text: MT.css('--text2'), surface: MT.css('--surface'), ink: MT.css('--text') };
  }
  function baseOpts(c) {
    return {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { backgroundColor: c.surface, titleColor: c.ink, bodyColor: c.ink, borderColor: c.grid, borderWidth: 1, padding: 10, boxPadding: 4 }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: c.text, maxRotation: 0, autoSkip: true }, border: { color: c.grid } },
        y: { beginAtZero: true, grid: { color: c.grid }, ticks: { color: c.text, precision: 0 }, border: { display: false } }
      }
    };
  }
  function tile(label, v, color, note) {
    return el('div', { class: 'tile' }, el('div', { class: 'l' }, color && el('span', { class: 'dot', style: 'background:' + color, 'aria-hidden': 'true' }), label),
      el('div', { class: 'v' }, v), note && el('div', { class: 'n' }, note));
  }
  function statsTable(d) {
    const rows = [['24 hours', d.stats['24h']], ['7 days', d.stats['7d']], ['30 days', d.stats['30d']], ['All time', d.stats.allTime]];
    return el('div', { class: 'tscroll' }, el('table', { class: 't' },
      el('thead', {}, el('tr', {}, ['Window', 'Peak unique', 'Avg unique', 'Min unique', 'Peak total', 'Avg total'].map((h, i) => el('th', { scope: 'col', class: i ? 'num' : '' }, h)))),
      el('tbody', {}, rows.map(([n, s]) => el('tr', {}, el('th', { scope: 'row' }, n),
        ...[s.peakUnique, s.avgUnique, s.minUnique, s.peakTotal, s.avgTotal].map(v => el('td', { class: 'num' }, num(v))))))));
  }

  function build(d) {
    built = true; document.title = d.name + ' - MirTracks';
    refs.head = el('div'); refs.tiles = el('section', { class: 'tiles', 'aria-label': 'Current stats' });
    const rangeBtns = ['24h', '7d', '30d'].map(r => el('button', { type: 'button', 'aria-pressed': String(r === range), 'data-r': r, onclick: () => { range = r; rangeBtns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.r === r))); loadSeries(); } }, r));
    refs.line = el('canvas', { role: 'img', 'aria-label': 'Line chart of unique players, total characters and AFK over time' });
    refs.lineNote = el('p', { class: 'small muted', style: 'margin:8px 0 0' });
    refs.hour = el('canvas', { role: 'img', 'aria-label': 'Average players by hour of day, UTC' });
    refs.dow = el('canvas', { role: 'img', 'aria-label': 'Average players by day of week, UTC' });
    refs.peaks = el('div'); refs.up = el('div'); refs.restarts = el('div'); refs.stats = el('div');
    const legend = (items) => el('div', { class: 'legend', 'aria-label': 'Legend' }, items.map(([n, c]) => el('span', {}, el('i', { style: 'background:' + c }), n)));
    root.replaceChildren(
      refs.head, refs.tiles,
      el('section', { class: 'card', style: 'margin-bottom:16px', 'aria-labelledby': 'h-line' },
        el('div', { class: 'toolbar' }, el('h2', { id: 'h-line', class: 'grow', style: 'margin:0' }, 'Players over time'), el('div', { class: 'seg', role: 'group', 'aria-label': 'Time range' }, rangeBtns)),
        el('div', { class: 'chartbox' }, refs.line),
        legend([['Unique (IPs)', 'var(--s-unique)'], ['Total characters', 'var(--s-total)'], ['AFK', 'var(--s-afk)']]), refs.lineNote),
      el('div', { class: 'grid2' },
        el('section', { class: 'card', 'aria-labelledby': 'h-hr' }, el('h2', { id: 'h-hr' }, 'Average by hour of day (UTC)'),
          el('div', { class: 'chartbox sm' }, refs.hour), legend([['Avg unique', 'var(--s-unique)'], ['Avg total', 'var(--s-total)']])),
        el('section', { class: 'card', 'aria-labelledby': 'h-dw' }, el('h2', { id: 'h-dw' }, 'Average by day of week (UTC)'),
          el('div', { class: 'chartbox sm' }, refs.dow), legend([['Avg unique', 'var(--s-unique)'], ['Avg total', 'var(--s-total)']]))),
      el('div', { class: 'grid2' },
        el('section', { class: 'card', 'aria-labelledby': 'h-pk' }, el('h2', { id: 'h-pk' }, 'Peak times (last 30 days)'), refs.peaks),
        el('section', { class: 'card', 'aria-labelledby': 'h-up' }, el('h2', { id: 'h-up' }, 'Uptime and restarts'), refs.up, refs.restarts)),
      el('section', { class: 'card', style: 'margin-bottom:16px', 'aria-labelledby': 'h-st' }, el('h2', { id: 'h-st' }, 'Statistics windows'), refs.stats),
      buildHistory());
  }

  /* ---------- daily history ---------- */
  const hs = { days: [], sel: null, doc: null, req: 0 };
  const todayStr = () => new Date().toISOString().slice(0, 10);
  const shiftDay = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
  function buildHistory() {
    refs.hList = el('div', { class: 'dh-list tscroll', tabindex: '0', role: 'region', 'aria-label': 'Table of days, newest first' });
    refs.hPrev = el('button', { type: 'button', class: 'btn', 'aria-label': 'Previous day', onclick: () => selectDay(shiftDay(hs.sel, -1)) }, '‹ Prev');
    refs.hNext = el('button', { type: 'button', class: 'btn', 'aria-label': 'Next day', onclick: () => selectDay(shiftDay(hs.sel, 1)) }, 'Next ›');
    refs.hDate = el('input', { type: 'date', id: 'dh-date', onchange: e => { if (e.target.value) selectDay(e.target.value); } });
    refs.hTiles = el('div', { class: 'dh-tiles', 'aria-label': 'Summary of the selected day' });
    refs.hCanvas = el('canvas', { role: 'img', 'aria-label': 'Line chart of unique players, total characters and AFK over the selected UTC day' });
    refs.hNote = el('p', { class: 'small muted', style: 'margin:8px 0 0', role: 'status' });
    refs.hEvents = el('div');
    return el('section', { class: 'card', 'aria-labelledby': 'h-dh' },
      el('div', { class: 'toolbar' }, el('h2', { id: 'h-dh', class: 'grow', style: 'margin:0' }, 'Daily history'),
        el('div', { class: 'dh-pick' }, refs.hPrev, el('label', { for: 'dh-date', class: 'sr-only' }, 'Choose a day (UTC)'), refs.hDate, refs.hNext)),
      el('p', { class: 'small muted', style: 'margin:0 0 10px' }, 'One row per UTC day. Select a day to see its 24 hours.'),
      refs.hList, el('h3', { id: 'dh-title', style: 'font-size:1rem;margin:0', 'aria-live': 'polite' }, ''), refs.hTiles,
      el('div', { class: 'chartbox' }, refs.hCanvas),
      el('div', { class: 'legend', 'aria-label': 'Legend' }, el('span', {}, el('i', { style: 'background:var(--s-unique)' }), 'Unique (IPs)'), el('span', {}, el('i', { style: 'background:var(--s-total)' }), 'Total characters'),
        el('span', {}, el('i', { style: 'background:var(--s-afk)' }), 'AFK'), el('span', {}, el('i', { class: 'mk' }), 'Restart'), el('span', {}, el('i', { class: 'mk dn' }), 'Offline / back online')),
      refs.hNote, refs.hEvents,
      el('p', { style: 'margin:14px 0 0' }, el('a', { href: MT.mock ? 'index.html?mock=1' : 'index.html' }, '← Back to the server list')));
  }
  function renderDayList() {
    const rows = hs.days;
    refs.hList.replaceChildren(rows.length ? el('table', { class: 't' },
      el('caption', { class: 'sr-only' }, 'Daily history'),
      el('thead', {}, el('tr', {}, ['Date (UTC)', 'Peak unique', 'Peak total', 'Avg unique', 'Avg total', 'Avg AFK', 'Restarts', 'Downtime'].map((h, i) => el('th', { scope: 'col', class: i ? 'num' : '' }, h)))),
      el('tbody', {}, rows.map(r => el('tr', { class: 'row' + (r.date === hs.sel ? ' sel' : ''), onclick: () => selectDay(r.date), 'aria-current': r.date === hs.sel ? 'date' : null },
        el('th', { scope: 'row' }, el('button', { type: 'button', class: 'link', 'aria-label': 'Show ' + r.date, onclick: ev => { ev.stopPropagation(); selectDay(r.date); } }, r.date)),
        ...[r.peakUnique, r.peakTotal, r.avgUnique, r.avgTotal, r.avgAfk, r.restarts].map(v => el('td', { class: 'num' }, num(v))), el('td', { class: 'num' }, r.downtimeMinutes ? dur(r.downtimeMinutes) : '–')))))
      : el('p', { class: 'muted', style: 'padding:12px' }, 'No daily history yet.'));
    const dates = rows.map(r => r.date);
    if (dates.length) { refs.hDate.min = dates[dates.length - 1]; refs.hDate.max = todayStr(); }
    refs.hPrev.disabled = !hs.sel || !dates.length || hs.sel <= dates[dates.length - 1];
    refs.hNext.disabled = !hs.sel || !dates.length || hs.sel >= dates[0];
  }
  async function loadDays() {
    try {
      hs.days = await MT.api(`/api/servers/${id}/days`);
      if (!hs.sel && hs.days.length) { hs.sel = hs.days[0].date; refs.hDate.value = hs.sel; renderDayList(); await loadDay(); return; }
      renderDayList();
      if (hs.sel === todayStr()) await loadDay();
    } catch (e) { refs.hNote.textContent = 'Could not load daily history: ' + e.message; }
  }
  function selectDay(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    hs.sel = date; refs.hDate.value = date; renderDayList(); loadDay();
  }
  async function loadDay() {
    const my = ++hs.req, date = hs.sel;
    try { const d = await MT.api(`/api/servers/${id}/days/${date}`); if (my === hs.req) { hs.doc = d; renderDay(d); } }
    catch (e) {
      if (my !== hs.req) return;
      hs.doc = null; refs.hTiles.replaceChildren(); refs.hEvents.replaceChildren(); document.getElementById('dh-title').textContent = date;
      if (charts.day) { charts.day.destroy(); delete charts.day; }
      refs.hNote.textContent = e.status === 404 ? 'No data recorded for ' + date + '.' : 'Could not load that day: ' + e.message;
    }
  }
  const eventMarks = { id: 'mtEvents', afterDatasetsDraw(chart) {
    const evs = chart.options.mtEvents || [], { ctx, chartArea: a, scales } = chart; if (!scales.x) return;
    ctx.save(); ctx.lineWidth = 2;
    for (const e of evs) {
      const x = scales.x.getPixelForValue(e.ms); if (x < a.left || x > a.right) continue;
      ctx.strokeStyle = e.type === 'restart' ? MT.css('--bad') : MT.css('--muted'); ctx.setLineDash(e.type === 'restart' ? [6, 4] : [2, 4]);
      ctx.beginPath(); ctx.moveTo(x, a.top); ctx.lineTo(x, a.bottom); ctx.stroke();
    }
    ctx.restore();
  } };
  const hhmm = ms => new Date(ms).toISOString().slice(11, 16);
  function renderDay(d) {
    const col = colors(), s = d.summary || {}, start = Date.parse(d.date + 'T00:00:00Z');
    document.getElementById('dh-title').textContent = new Date(start).toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }) + ' (UTC)';
    refs.hTiles.replaceChildren(tile('Peak unique', num(s.peakUnique), 'var(--s-unique)', s.peakAt ? 'at ' + hhmm(Date.parse(s.peakAt)) + ' UTC' : null), tile('Peak total', num(s.peakTotal), 'var(--s-total)'),
      tile('Avg unique', dec(s.avgUnique, 1), 'var(--s-unique)', 'min ' + num(s.minUnique)), tile('Avg total', dec(s.avgTotal, 1), 'var(--s-total)'),
      tile('Avg AFK', dec(s.afkAvg, 1), 'var(--s-afk)'), tile('Restarts', num(s.restarts)), tile('Downtime', s.downtimeMinutes ? dur(s.downtimeMinutes) : '–'), tile('Samples', num(s.samples)));
    const pt = k => d.samples.map(p => ({ x: Date.parse(p.t), y: p[k] }));
    const mk = (label, k, color, w) => ({ label, data: pt(k), borderColor: color, backgroundColor: color, borderWidth: w, pointRadius: 0, pointHoverRadius: 5, tension: 0.2, spanGaps: false });
    const data = { datasets: [mk('Unique', 'unique', col.unique, 2.5), mk('Total', 'total', col.total, 2), mk('AFK', 'afk', col.afk, 2)] };
    const o = baseOpts(col);
    o.parsing = false; o.interaction = { mode: 'nearest', axis: 'x', intersect: false };
    o.scales.x = { type: 'linear', min: start, max: start + 86400e3, grid: { display: false }, border: { color: col.grid },
      ticks: { color: col.text, maxRotation: 0, stepSize: 3 * 3600e3, callback: v => hhmm(v) } };
    o.plugins.tooltip.callbacks = { title: i => d.date + ' ' + hhmm(i[0].parsed.x) + ' UTC' };
    o.mtEvents = (d.events || []).filter(e => e.type !== 'up' || true).map(e => ({ ms: Date.parse(e.t), type: e.type }));
    if (charts.day) { charts.day.data = data; charts.day.options = o; charts.day.update(); }
    else charts.day = new Chart(refs.hCanvas, { type: 'line', data, options: o, plugins: [eventMarks] });
    refs.hNote.textContent = `${d.samples.length} samples. Times are UTC.` + (d.samples.length ? '' : ' No samples on this day.');
    const evs = d.events || [];
    refs.hEvents.replaceChildren(evs.length ? el('ul', { class: 'plain', style: 'margin-top:8px', 'aria-label': 'Events on this day' },
      evs.map(e => el('li', {}, el('span', {}, hhmm(Date.parse(e.t)) + ' UTC · ' + ({ restart: 'Restart', down: 'Went offline', up: 'Back online' }[e.type] || e.type)), el('span', { class: 'muted' }, e.detail || '')))) : '');
  }
  function renderDetail(d) {
    lastDetail = d;
    if (!built) build(d);
    const c = d.current;
    refs.head.replaceChildren(
      el('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, el('h1', { style: 'margin:0' }, d.name), MT.onlineBadge(d.online), MT.trust(d)),
      el('p', { class: 'sub', style: 'margin-top:6px' }, MT.typeIcon(d), MT.gameText(d), ' · ', MT.rates(d), ' · ', MT.running(d), ` · last seen ${MT.ago(d.lastSeen)} · tracked since ${dt(d.trackedSince)}`,),
      el('div', { class: 'linksrow' }, MT.probeBadges(d)), MT.links(d, false) || '');
    refs.tiles.replaceChildren(
      tile('Unique', num(c.unique), 'var(--s-unique)', 'distinct IPs'), tile('Total', num(c.total), 'var(--s-total)', 'characters'),
      tile('AFK', num(c.afk), 'var(--s-afk)', 'idle 10+ min'), tile('Active', num(c.active), null, 'not AFK'),
      tile('Verified', num(c.verified), null, c.total ? Math.round(c.trustScore * 100) + '% of characters' : 'no players'));
    const col = colors();
    const hrs = d.byHour.slice().sort((a, b) => a.hour - b.hour), dws = d.byDayOfWeek.slice().sort((a, b) => a.dow - b.dow);
    const bar = (key, canvas, labels, rows, label) => {
      const data = { labels, datasets: [
        { label: 'Avg unique', data: rows.map(r => r.avgUnique), backgroundColor: col.unique, borderRadius: 4, borderSkipped: 'bottom' },
        { label: 'Avg total', data: rows.map(r => r.avgTotal), backgroundColor: col.total, borderRadius: 4, borderSkipped: 'bottom' }] };
      const o = baseOpts(col);
      o.plugins.tooltip.callbacks = { title: i => label(i[0].label), label: i => `${i.dataset.label}: ${dec(i.parsed.y, 1)}` };
      if (charts[key]) { charts[key].data = data; charts[key].options = o; charts[key].update(); }
      else charts[key] = new Chart(canvas, { type: 'bar', data, options: o });
    };
    bar('hour', refs.hour, hrs.map(h => String(h.hour).padStart(2, '0')), hrs, l => l + ':00 UTC');
    bar('dow', refs.dow, dws.map(x => DOW[x.dow].slice(0, 3)), dws, l => DOW.find(n => n.startsWith(l)) + ' (UTC)');

    refs.peaks.replaceChildren(d.peakTimes && d.peakTimes.length
      ? el('ul', { class: 'plain' }, d.peakTimes.map(p => el('li', {}, el('span', {}, dt(p.at)), el('span', {}, el('b', {}, num(p.unique)), el('span', { class: 'muted' }, ` unique / ${num(p.total)} total`)))))
      : el('p', { class: 'muted' }, 'No peaks recorded yet.'));
    refs.up.replaceChildren(el('div', { class: 'kv' },
      el('div', {}, el('b', {}, pct(d.uptimePct30d)), el('span', {}, 'Uptime (30d)')),
      el('div', {}, el('b', {}, dur(d.downtimeMinutes30d)), el('span', {}, 'Downtime (30d)')),
      el('div', {}, el('b', {}, num(d.restarts30d)), el('span', {}, 'Restarts (30d)')),
      el('div', {}, el('b', {}, num(d.restartsTotal)), el('span', {}, 'Restarts (total)'))));
    refs.restarts.replaceChildren(el('h3', { style: 'font-size:.95rem;margin:16px 0 4px' }, 'Recent restarts'),
      d.recentRestarts && d.recentRestarts.length
        ? el('ul', { class: 'plain', style: 'max-height:200px;overflow:auto' }, d.recentRestarts.map(r => el('li', {}, el('span', {}, dt(r)), el('span', { class: 'muted' }, MT.ago(r)))))
        : el('p', { class: 'muted' }, 'No restarts recorded.'));
    refs.stats.replaceChildren(statsTable(d));
  }

  function renderSeries(s) {
    lastSeries = s;
    const col = colors(), pts = s.points;
    const labels = pts.map(p => new Date(p.t));
    const gapsOnly = (k) => pts.map(p => (p.online ? p[k] : null));   // null = break in line
    const mk = (label, k, color, w) => ({ label, data: gapsOnly(k), borderColor: color, backgroundColor: color, borderWidth: w, pointRadius: 0, pointHoverRadius: 5, pointHoverBackgroundColor: color, pointHoverBorderColor: col.surface, pointHoverBorderWidth: 2, tension: 0.2, spanGaps: false });
    const data = { labels, datasets: [mk('Unique', 'unique', col.unique, 2.5), mk('Total', 'total', col.total, 2), mk('AFK', 'afk', col.afk, 2)] };
    const o = baseOpts(col);
    const day = range === '24h';
    o.scales.x = { type: 'category', grid: { display: false }, border: { color: col.grid }, ticks: { color: col.text, maxRotation: 0, autoSkip: true, maxTicksLimit: 8,
      callback(v) { const d = labels[v]; return d ? (day ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' })) : ''; } } };
    o.plugins.tooltip.callbacks = { title: i => { const p = pts[i[0].dataIndex]; return new Date(p.t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) + (p.online ? '' : ' - server offline'); } };
    if (charts.line) { charts.line.data = data; charts.line.options = o; charts.line.update(); }
    else charts.line = new Chart(refs.line, { type: 'line', data, options: o });
    const off = pts.filter(p => !p.online).length;
    refs.lineNote.textContent = (off ? 'Breaks in the lines mark periods when the server was offline or not reporting. ' : '') + `Each point is a ${s.bucketMinutes}-minute average. Times in your local time zone.`;
  }

  async function loadSeries() {
    try { renderSeries(await MT.api(`/api/servers/${id}/series?range=${range}`)); }
    catch (e) { if (refs.lineNote) refs.lineNote.textContent = 'Could not load chart data: ' + e.message; }
  }
  async function refresh() {
    if (!id) { root.replaceChildren(el('div', { class: 'state card' }, el('h2', {}, 'No server selected'), el('a', { class: 'btn', href: 'index.html' }, 'Back to list'))); return; }
    try { renderDetail(await MT.api('/api/servers/' + id)); await Promise.all([loadSeries(), loadDays()]); }
    catch (e) {
      if (built) { refs.lineNote.textContent = 'Update failed: ' + e.message + ' (retrying)'; return; }
      root.replaceChildren(el('div', { class: 'state card ' + (e.status === 404 ? '' : 'err'), role: 'alert' },
        el('h2', {}, e.status === 404 ? 'Server not found' : 'Cannot load this server'), el('p', {}, e.message),
        el('a', { class: 'btn', href: 'index.html' }, 'Back to list')));
    }
  }
  document.addEventListener('themechange', () => { if (lastDetail) { renderDetail(lastDetail); if (lastSeries) renderSeries(lastSeries); if (hs.doc) renderDay(hs.doc); } });
  MT.every(refresh);
})();
