/* MirTracks shared helpers: API client, mock data (?mock=1), theme, formatting. */
(function () {
  'use strict';
  const MT = (window.MT = {});
  const qs = new URLSearchParams(location.search);
  if (qs.get('mock') === '1') { try { sessionStorage.setItem('mt-mock', '1'); } catch (e) {} }
  if (qs.get('mock') === '0') { try { sessionStorage.removeItem('mt-mock'); } catch (e) {} }
  MT.mock = qs.get('mock') === '1' || (qs.get('mock') !== '0' && safe(() => sessionStorage.getItem('mt-mock')) === '1');
  MT.qs = qs;
  function safe(f) { try { return f(); } catch (e) { return null; } }

  /* ---------- DOM + format ---------- */
  MT.el = function (tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
    return e;
  };
  MT.clear = n => { while (n.firstChild) n.removeChild(n.firstChild); return n; };
  const nf = new Intl.NumberFormat();
  MT.num = v => (v == null || isNaN(v) ? '–' : nf.format(Math.round(v)));
  MT.dec = (v, d = 1) => (v == null || isNaN(v) ? '–' : (Math.round(v * 10 ** d) / 10 ** d).toLocaleString(undefined, { maximumFractionDigits: d }));
  MT.pct = v => (v == null || isNaN(v) ? '–' : MT.dec(v, 1) + '%');
  MT.dt = iso => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '–');
  MT.ago = iso => {
    if (!iso) return 'never';
    const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
    if (s < 90) return Math.round(s) + 's ago';
    if (s < 5400) return Math.round(s / 60) + 'm ago';
    if (s < 129600) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + 'd ago';
  };
  MT.dur = min => {
    if (min == null) return '–';
    if (min < 60) return Math.round(min) + ' min';
    if (min < 2880) return MT.dec(min / 60, 1) + ' h';
    return MT.dec(min / 1440, 1) + ' d';
  };
  MT.verifyTip = 'Verified players are characters seen by the server whose game client also reported in to MirTracks from the same IP address. ' +
    'Server owners cannot fake this, so a high trust score means the player count is real.';
  MT.trust = function (s) {
    const t = s.current ? s.current.trustScore : 0, total = s.current ? s.current.total : 0;
    let cls = 'gray', label = 'No players';
    if (total > 0) { const p = Math.round(t * 100); label = p + '% verified'; cls = p >= 70 ? 'on' : p >= 30 ? 'warn' : 'off'; }
    const icon = cls === 'on' ? '✔ ' : cls === 'warn' ? '◐ ' : cls === 'off' ? '✖ ' : '';
    return MT.el('span', { class: 'tip' },
      MT.el('button', { type: 'button', 'aria-label': 'Trust: ' + label + '. What is verification?' },
        MT.el('span', { class: 'badge ' + cls }, icon + label)),
      MT.el('span', { class: 'pop', role: 'tooltip' }, MT.verifyTip));
  };
  /* Game icons: edit this single map to swap in real artwork. Games without an entry get a generated initials icon. */
  MT.gameIcons = { Mir1: 'img/mir1.png', Mir2: 'img/MIR2.ico', Mir3: 'img/Zircon.ico', Mir3D: 'img/mir3d.png', Mir4: 'img/mir4.png', Woool: 'img/woool.png' };
  MT.gameColors = { Mir1: '#b45309', Mir2: '#2563eb', Mir3: '#7c3aed', Mir3D: '#0f766e', Mir4: '#be123c', Woool: '#4d7c0f' };
  const initials = g => ({ Mir1: 'M1', Mir2: 'M2', Mir3: 'M3', Mir3D: '3D', Mir4: 'M4', Woool: 'W' }[g] || String(g || '?').slice(0, 2).toUpperCase());
  MT.gameIconSrc = game => MT.gameIcons[game] || MT.gameIconFallback(game);
  MT.gameIconFallback = game => {
    const col = MT.gameColors[game] || '#64748b';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${col}"/><text x="16" y="21.5" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="14" fill="#fff">${initials(game)}</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  };
  /* s = server object (preferred) or an edition/type string */
  MT.typeIcon = s => {
    const game = s && typeof s === 'object' ? (s.game || (/zircon/i.test(s.type) ? 'Mir3' : 'Mir2')) : (/zircon/i.test(s) ? 'Mir3' : 'Mir2');
    const label = s && typeof s === 'object' ? MT.gameText(s) : s;
    return MT.gameImg(game, label);
  };
  MT.gameImg = (game, label) => MT.el('img', { class: 'gicon', src: MT.gameIconSrc(game), alt: label || '', title: label || '', width: 20, height: 20,
    onerror: e => { const i = e.target, fb = MT.gameIconFallback(game); if (i.src !== fb) i.src = fb; } });
  MT.gameText = s => (s.gameLabel ? s.gameLabel + ' · ' : '') + (s.edition || s.type || '');
  MT.running = s => {
    const d = s.launchedDaysAgo, t = s.launchDate ? 'Launched ' + s.launchDate : '';
    if (d == null) return null;
    let txt;
    if (d < 1) txt = 'Launched today'; else if (d < 2) txt = 'Running 1 day';
    else if (d < 60) txt = 'Running ' + d + ' days';
    else if (d < 730) txt = 'Running ' + Math.floor(d / 30.44) + ' months';
    else txt = 'Running ' + MT.dec(d / 365.25, 1) + ' years';
    return MT.el('span', { class: 'running', title: t }, txt);
  };
  MT.rateBadge = (label, level, custom) => MT.el('span', { class: 'badge rate r-' + String(level || 'custom').toLowerCase(), title: label + ' rate: ' + (level === 'Custom' ? custom : level) }, label + ': ' + (level === 'Custom' ? 'Custom ' + custom : level));
  MT.safeUrl = u => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);
  MT.extLink = (label, url, cls, title) => { const u = MT.safeUrl(url); if (!u) return null; const a = MT.el('a', { class: cls || '', target: '_blank', rel: 'noopener noreferrer nofollow', title: title || null }, label); a.href = u; return a; };
  /* links row: compact = small text links for the list, otherwise buttons for the detail page */
  MT.links = (s, compact) => {
    const cls = compact ? 'xlink' : 'btn sm';
    const items = [MT.extLink(compact ? 'Web' : 'Website', s.website, cls, 'Official website (opens in a new tab)'),
      MT.extLink(compact ? 'LOMCN' : 'LOMCN advert', s.lomcnAdvertUrl, cls, 'LOMCN advertisement thread'),
      compact ? null : MT.extLink('Discussion', s.lomcnDiscussionUrl, cls, 'LOMCN discussion thread'),
      compact ? null : MT.extLink('Owner: ' + (s.ownerName || 'profile'), s.ownerLomcnUrl, cls, 'Owner profile on LOMCN'),
      compact || s.ownerLomcnUrl || !s.ownerName ? null : MT.el('span', { class: 'small muted' }, 'Owner: ' + s.ownerName)].filter(Boolean);
    return items.length ? MT.el('span', { class: compact ? 'xlinks' : 'linksrow', role: compact ? null : 'group', 'aria-label': compact ? null : 'Links' }, items.flatMap((x, i) => (compact && i ? [' ', x] : [x]))) : null;
  };
  MT.probeBadges = d => {
    const p = d.probe; if (!p) return null;
    const when = p.checkedAt ? ' Checked ' + MT.ago(p.checkedAt) + '.' : '';
    const out = [MT.el('span', { class: 'badge ' + (p.statusReachable ? 'on' : 'off'), title: (p.statusReachable ? 'An independent check could connect to the server\'s game port.' : 'An independent check could not connect to the server\'s game port.') + when, tabindex: '0' }, p.statusReachable ? '✔ Port reachable' : '✖ Port unreachable')];
    if (p.countMatches != null) out.push(MT.el('span', { class: 'badge ' + (p.countMatches ? 'on' : 'warn'), title: 'The server\'s public user-count port was compared with the heartbeat player total (tolerance 10% or 3).' + when, tabindex: '0' }, p.countMatches ? '✔ Count cross-check OK' : '◐ Count mismatch'));
    return MT.el('span', { class: 'rates' }, out);
  };
  MT.rates = s => MT.el('span', { class: 'rates' }, MT.rateBadge('EXP', s.expLevel || 'Custom', s.expCustom || s.expRate), ' ', MT.rateBadge('Drop', s.dropLevel || 'Medium', s.dropCustom || s.dropRate));
  MT.onlineBadge = on => MT.el('span', { class: 'badge ' + (on ? 'on' : 'off') }, on ? '● Online' : '○ Offline');

  /* ---------- theme ---------- */
  MT.initTheme = function () {
    const saved = safe(() => localStorage.getItem('mt-theme'));
    if (saved) document.documentElement.dataset.theme = saved;
    const btn = document.getElementById('themeBtn');
    if (!btn) return;
    const cur = () => document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const upd = () => { btn.textContent = cur() === 'dark' ? '☀ Light' : '☾ Dark'; btn.setAttribute('aria-label', 'Switch to ' + (cur() === 'dark' ? 'light' : 'dark') + ' theme'); };
    btn.addEventListener('click', () => {
      const n = cur() === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = n; safe(() => localStorage.setItem('mt-theme', n)); upd();
      document.dispatchEvent(new Event('themechange'));
    });
    upd();
  };
  MT.css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  /* ---------- API ---------- */
  MT.api = async function (path, opts) {
    if (MT.mock) return MT._mockApi(path, opts || {});
    const o = Object.assign({ headers: {} }, opts);
    const r = await fetch(path, o);
    let body = null;
    try { body = await r.json(); } catch (e) {}
    if (!r.ok) { const err = new Error((body && (body.error || body.title)) || r.status + ' ' + r.statusText); err.status = r.status; throw err; }
    return body;
  };
  MT.adminKey = {
    get: () => safe(() => sessionStorage.getItem('mt-admin-key')) || '',
    set: k => safe(() => sessionStorage.setItem('mt-admin-key', k)),
    clear: () => safe(() => sessionStorage.removeItem('mt-admin-key'))
  };

  /* auto refresh every 30s, paused when tab hidden */
  MT.every = function (fn, ms = 30000) {
    let busy = false;
    const run = async () => { if (busy) return; busy = true; try { await fn(); } finally { busy = false; } };
    setInterval(() => { if (!document.hidden) run(); }, ms);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
    return run();
  };
  MT.mockBanner = function () {
    if (!MT.mock) return;
    const b = MT.el('div', { class: 'banner', role: 'status' }, 'Mock data mode (?mock=1) - not live. ', MT.el('a', { href: '?mock=0' }, 'Switch to live'));
    const m = document.querySelector('main .wrap'); if (m) m.prepend(b);
  };

  /* ---------- sparkline (inline SVG) ---------- */
  MT.sparkline = function (vals, w = 110, h = 30) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.setAttribute('width', w); svg.setAttribute('height', h);
    svg.setAttribute('class', 'spark'); svg.setAttribute('role', 'img');
    const pts = vals.filter(v => v != null);
    svg.setAttribute('aria-label', pts.length ? `Unique players, last 24 hours: min ${Math.min(...pts)}, max ${Math.max(...pts)}` : 'No data');
    if (pts.length < 2) return svg;
    const max = Math.max(...pts, 1), min = Math.min(...pts, 0), n = vals.length;
    let d = '', pen = false;
    vals.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      const x = (i / (n - 1)) * (w - 4) + 2, y = h - 3 - ((v - min) / (max - min || 1)) * (h - 6);
      d += (pen ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1); pen = true;
    });
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'var(--s-unique)');
    p.setAttribute('stroke-width', '2'); p.setAttribute('stroke-linejoin', 'round'); p.setAttribute('stroke-linecap', 'round');
    svg.append(p); return svg;
  };
  MT.downsample = function (points, n = 48) {
    if (!points.length) return [];
    const step = points.length / n, out = [];
    for (let i = 0; i < n; i++) {
      const sl = points.slice(Math.floor(i * step), Math.floor((i + 1) * step) || undefined).filter(p => p.online);
      out.push(sl.length ? sl.reduce((a, p) => a + p.unique, 0) / sl.length : null);
    }
    return out;
  };

  /* ---------- mock data ---------- */
  const rnd = (s => () => (s = (s * 16807) % 2147483647) / 2147483647)(42);
  const GAMES = [
    { game: 'Mir1', label: 'Mir 1', folder: 'Mir1', editions: ['Carbon'] }, { game: 'Mir2', label: 'Mir 2', folder: 'Mir2', editions: ['Crystal', 'Heroes'] },
    { game: 'Mir3', label: 'Mir 3', folder: 'Mir3', editions: ['Zircon', '3.55', 'Xtreme'] }, { game: 'Mir3D', label: 'Mir 3D', folder: 'Mir3D', editions: ['Official'] },
    { game: 'Mir4', label: 'Mir 4', folder: 'Mir4', editions: ['Topaz'] }, { game: 'Woool', label: 'Woool', folder: 'Woool', editions: ['Onyx'] }];
  const mk = (id, name, game, type, e, d, base, trust, up, rs, days, extra) => Object.assign({ id, name, game, type, expLevel: e[0], expCustom: e[1] || '', dropLevel: d[0], dropCustom: d[1] || '', expRate: '', website: '', base, trust, up, rs, days }, extra);
  const mockServers = [
    mk(1, 'Dragon Realm', 'Mir2', 'Crystal', ['High'], ['Medium'], 140, 0.92, 99.6, 1, 842, { website: 'https://example.com' }),
    mk(2, 'Zircon Legends', 'Mir3', 'Zircon', ['Custom', 'x50'], ['Custom', 'x3'], 85, 0.55, 97.2, 4, 400),
    mk(3, 'Old School Mir', 'Mir2', 'Crystal', ['Low'], ['Low'], 30, 0.12, 88.1, 9, 2300, { website: 'https://example.org' }),
    mk(4, 'Sleepy Server', 'Mir2', 'Heroes', ['Medium'], ['Medium'], 8, 0.0, 41, 12, 12, { offline: true }),
    mk(5, 'Legend of Carbon', 'Mir1', 'Carbon', ['Low'], ['Medium'], 22, 0.7, 98.1, 2, 120),
    mk(6, 'Classic 3.55', 'Mir3', '3.55', ['Medium'], ['High'], 48, 0.8, 96.4, 3, 1, {}),
    mk(7, 'Xtreme Mir', 'Mir3', 'Xtreme', ['High'], ['High'], 61, 0.66, 95.0, 5, 73),
    mk(8, 'Mir3D Arena', 'Mir3D', 'Official', ['Medium'], ['Medium'], 35, 0.9, 99.1, 1, 300),
    mk(9, 'Topaz Online', 'Mir4', 'Topaz', ['Custom', 'x20'], ['High'], 54, 0.6, 94.2, 6, 45),
    mk(10, 'Onyx Woool', 'Woool', 'Onyx', ['High'], ['Low'], 27, 0.5, 92.7, 7, 5)
  ];
  const OWN = ['Jev', 'Mirfan', 'Aelith', 'DragonKing', 'Wulf'];
  mockServers.forEach((s, i) => {
    s.ownerName = OWN[i % 5]; s.host = i % 3 === 2 ? '' : '203.0.113.' + (10 + i); s.statusPort = 7000; s.ucPort = 3000;
    if (i % 4 !== 3) s.lomcnAdvertUrl = 'https://www.lomcn.net/forum/threads/example-server.' + (12345 + i) + '/';
    if (i % 2 === 0) { s.lomcnDiscussionUrl = 'https://www.lomcn.net/forum/threads/example-discussion.' + (22345 + i) + '/'; s.ownerLomcnUrl = 'https://www.lomcn.net/forum/members/jev.29880/'; }
    if (i % 5 === 1) s.website = 'https://example.com/' + i;
    if (s.host && !s.offline) s.probe = { statusReachable: i !== 1, checkedAt: new Date(Date.now() - 120e3).toISOString(), countMatches: i === 1 ? false : (i === 4 ? null : true) };
  });
  mockServers.forEach(s => { s.gameLabel = GAMES.find(g => g.game === s.game).label; s.edition = s.type; s.expRate = s.expLevel === 'Custom' ? s.expCustom : s.expLevel; s.dropRate = s.dropLevel === 'Custom' ? s.dropCustom : s.dropLevel; });
  const launchOf = s => new Date(Date.now() - s.days * 86400e3).toISOString().slice(0, 10);
  const rateFields = s => ({ type: s.type, game: s.game, gameLabel: s.gameLabel, edition: s.type, expRate: s.expRate, expLevel: s.expLevel, expCustom: s.expCustom, dropRate: s.dropRate, dropLevel: s.dropLevel, dropCustom: s.dropCustom, launchDate: launchOf(s), launchedDaysAgo: s.days, website: s.website || '', lomcnAdvertUrl: s.lomcnAdvertUrl || '', lomcnDiscussionUrl: s.lomcnDiscussionUrl || '', ownerName: s.ownerName || '', ownerLomcnUrl: s.ownerLomcnUrl || '' });  const ISO = t => new Date(t).toISOString();
  function level(s, t) {
    const d = new Date(t), h = d.getUTCHours() + d.getUTCMinutes() / 60, dow = d.getUTCDay();
    return s.base * (0.55 + 0.45 * Math.sin(((h - 14) / 24) * 2 * Math.PI + Math.PI / 2)) * (dow === 0 || dow === 6 ? 1.2 : 1);
  }
  function mkSeries(s, range) {
    const cfg = { '24h': [5, 86400000], '7d': [30, 7 * 86400000], '30d': [120, 30 * 86400000] }[range] || [5, 86400000];
    const step = cfg[0] * 60000, end = Math.floor(Date.now() / step) * step, pts = [];
    for (let t = end - cfg[1]; t <= end; t += step) {
      const gap = s.offline ? t < end - cfg[1] * 0.97 : (Math.sin(t / 3.1e7 + s.id * 7) > 0.97) || (s.id === 3 && Math.sin(t / 9e6) > 0.9);
      if (gap || (s.offline)) { pts.push({ t: ISO(t), total: 0, unique: 0, afk: 0, verified: 0, online: false }); continue; }
      const u = Math.max(0, Math.round(level(s, t) + (rnd() - .5) * s.base * .12)), total = Math.round(u * 1.25), afk = Math.round(total * (.12 + .08 * rnd()));
      pts.push({ t: ISO(t), total, unique: u, afk, verified: Math.round(total * s.trust), online: true });
    }
    return { bucketMinutes: cfg[0], points: pts };
  }
  function stats(s, f) {
    const u = s.base * f;
    return { peakTotal: Math.round(u * 1.9), peakUnique: Math.round(u * 1.5), avgTotal: Math.round(u * 1.1), avgUnique: Math.round(u * .85), minUnique: Math.round(u * .3) };
  }
  function summary(s) {
    const tot = s.offline ? 0 : Math.round(s.base * 1.25 * (.8 + rnd() * .3));
    const un = Math.round(tot * .8), afk = Math.round(tot * .15);
    return {
      id: s.id, name: s.name, website: s.website, online: !s.offline,
      lastSeen: ISO(Date.now() - (s.offline ? 6 * 3600e3 : 25e3)), trackedSince: ISO(Date.now() - 40 * 86400e3),
      lastRestart: ISO(Date.now() - 31 * 3600e3),
      current: { total: tot, unique: un, afk, active: tot - afk, verified: Math.round(tot * s.trust), trustScore: tot ? s.trust : 1 },
      stats24h: stats(s, 1), uptimePct30d: s.up, restarts30d: s.rs, probe: s.probe || null, ...rateFields(s)
    };
  }
  function detail(s) {
    const o = summary(s), byHour = [], byDow = [];
    for (let h = 0; h < 24; h++) { const v = level(s, Date.UTC(2026, 0, 6, h)); byHour.push({ hour: h, avgTotal: v * 1.25, avgUnique: v, peakUnique: v * 1.4 }); }
    for (let d = 0; d < 7; d++) { const v = s.base * .8 * (d === 0 || d === 6 ? 1.25 : 1); byDow.push({ dow: d, avgTotal: v * 1.25, avgUnique: v, peakUnique: v * 1.5 }); }
    return Object.assign(o, {
      stats: { '24h': stats(s, 1), '7d': stats(s, .95), '30d': stats(s, .9), allTime: stats(s, .88) },
      downtimeMinutes30d: Math.round((100 - s.up) * 432), restartsTotal: s.rs + 5,
      recentRestarts: Array.from({ length: Math.min(20, s.rs + 5) }, (_, i) => ISO(Date.now() - (i + 1.3) * 1.7 * 86400e3)),
      byHour, byDayOfWeek: byDow,
      peakTimes: Array.from({ length: 5 }, (_, i) => ({ at: ISO(Date.now() - (i * 3 + 1) * 86400e3), unique: Math.round(s.base * (1.5 - i * .05)), total: Math.round(s.base * (1.9 - i * .06)) }))
    });
  }
  function dayIso(back) { return new Date(Date.now() - back * 86400e3).toISOString().slice(0, 10); }
  function mkDay(s, date) {
    const start = Date.parse(date + 'T00:00:00Z'), end = Math.min(start + 86400e3, Date.now()), samples = [], events = [];
    const back = Math.round((Date.parse(dayIso(0) + 'T00:00:00Z') - start) / 86400e3);
    for (let t = start; t < end; t += 5 * 60e3) {
      const u = Math.max(0, Math.round(level(s, t) * (0.9 + 0.2 * Math.abs(Math.sin(t / 1e7 + back))))), total = Math.round(u * 1.25), afk = Math.round(total * .15);
      samples.push({ t: ISO(t), total, unique: u, afk, active: total - afk, verified: Math.round(total * s.trust) });
    }
    if (back % 3 === 1 && samples.length > 100) {
      events.push({ t: samples[60].t, type: 'restart', detail: 'Server restarted' });
      events.push({ t: samples[100].t, type: 'down', detail: 'No heartbeat for 12.5 min' }, { t: samples[103].t, type: 'up', detail: 'Heartbeat received again' });
    }
    const us = samples.map(x => x.unique), ts = samples.map(x => x.total), avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
    const pk = samples.reduce((b, x) => (!b || x.unique > b.unique ? x : b), null);
    return { date, serverId: s.id, serverName: s.name, summary: { peakTotal: Math.max(0, ...ts), peakUnique: Math.max(0, ...us), avgTotal: +avg(ts).toFixed(1), avgUnique: +avg(us).toFixed(1),
      minUnique: us.length ? Math.min(...us) : 0, peakAt: pk ? pk.t : null, afkAvg: +avg(samples.map(x => x.afk)).toFixed(1), samples: samples.length,
      restarts: events.filter(e => e.type === 'restart').length, downtimeMinutes: events.some(e => e.type === 'down') ? 12.5 : 0 }, samples, events };
  }
  function mkDays(s) {
    if (s.offline) return [];
    return Array.from({ length: 30 }, (_, i) => { const d = mkDay(s, dayIso(i)), m = d.summary;
      return { date: d.date, peakUnique: m.peakUnique, peakTotal: m.peakTotal, avgUnique: m.avgUnique, avgTotal: m.avgTotal, minUnique: m.minUnique, avgAfk: m.afkAvg, samples: m.samples, restarts: m.restarts, downtimeMinutes: m.downtimeMinutes }; });
  }  const mockAdmin = mockServers.map(s => Object.assign({ id: s.id, name: s.name, website: s.website, createdAt: ISO(Date.now() - 40 * 86400e3), online: !s.offline, lastSeen: null, host: s.host, statusPort: s.statusPort, ucPort: s.ucPort, probe: s.host && !s.offline ? { at: new Date(Date.now() - 120e3).toISOString(), statusReachable: !!(s.probe && s.probe.statusReachable), latencyMs: 41, ucReachable: true, legacyCount: 120 } : null }, rateFields(s)));
  const hex = n => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  function mockFromBody(x, b) {
    for (const k of ['name', 'website', 'host', 'statusPort', 'ucPort', 'lomcnAdvertUrl', 'lomcnDiscussionUrl', 'ownerName', 'ownerLomcnUrl', 'game', 'edition', 'launchDate', 'expLevel', 'expCustom', 'dropLevel', 'dropCustom']) if (b[k] != null) x[k] = b[k];
    const g = GAMES.find(g => g.game === x.game) || GAMES[1]; x.game = g.game; x.gameLabel = g.label; x.edition = x.type = (g.editions.includes(x.edition) ? x.edition : g.editions[0]);
    x.expRate = x.expLevel === 'Custom' ? x.expCustom : x.expLevel; x.dropRate = x.dropLevel === 'Custom' ? x.dropCustom : x.dropLevel;
    x.launchedDaysAgo = x.launchDate ? Math.max(0, Math.floor((Date.now() - Date.parse(x.launchDate)) / 86400e3)) : 0; return x;
  }
  MT._mockApi = async function (path, o) {
    await new Promise(r => setTimeout(r, 150));
    const u = new URL(path, location.origin), p = u.pathname, m = (o.method || 'GET').toUpperCase();
    if (p === '/api/health') return { ok: true };
    if (p === '/api/overview') { const l = mockServers.map(summary); return { serversOnline: l.filter(x => x.online).length, serversTotal: l.length, totalPlayers: l.reduce((a, x) => a + x.current.total, 0), uniquePlayers: l.reduce((a, x) => a + x.current.unique, 0), afkPlayers: l.reduce((a, x) => a + x.current.afk, 0) }; }
    if (p === '/api/types') return GAMES;
    if (false) return [{ game: 'Mir1', label: 'Mir 1', folder: 'Mir1', editions: ['Carbon'] }, { game: 'Mir2', label: 'Mir 2', folder: 'Mir2', editions: ['Crystal', 'Heroes'] }, { game: 'Mir3', label: 'Mir 3', folder: 'Mir3', editions: ['Zircon', '3.55', 'Xtreme'] }, { game: 'Mir3D', label: 'Mir 3D', folder: 'Mir3D', editions: ['Official'] }, { game: 'Mir4', label: 'Mir 4', folder: 'Mir4', editions: ['Topaz'] }, { game: 'Woool', label: 'Woool', folder: 'Woool', editions: ['Onyx'] }];
    if (p === '/api/servers') return mockServers.map(summary);
    let r;
    if ((r = p.match(/^\/api\/servers\/(\d+)\/days$/))) return mkDays(mockServers.find(s => s.id == r[1]));
    if ((r = p.match(/^\/api\/servers\/(\d+)\/days\/(\d{4}-\d{2}-\d{2})$/))) {
      const s = mockServers.find(s => s.id == r[1]), ok = s && !s.offline && mkDays(s).some(d => d.date === r[2]);
      if (!ok) { const e = new Error('no data for that day'); e.status = 404; throw e; }
      return mkDay(s, r[2]);
    }
    if ((r = p.match(/^\/api\/servers\/(\d+)\/series$/))) return mkSeries(mockServers.find(s => s.id == r[1]), u.searchParams.get('range'));
    if ((r = p.match(/^\/api\/servers\/(\d+)$/))) { const s = mockServers.find(s => s.id == r[1]); if (!s) { const e = new Error('Server not found'); e.status = 404; throw e; } return detail(s); }
    if (p.startsWith('/api/admin')) {
      const k = (o.headers || {})['X-Admin-Key'];
      if (!k || k === 'bad') { const e = new Error('Invalid admin key'); e.status = 401; throw e; }
      if (p === '/api/admin/servers' && m === 'GET') return mockAdmin.slice();
      if (p === '/api/admin/servers' && m === 'POST') { const b = JSON.parse(o.body), id = Math.max(0, ...mockAdmin.map(x => x.id)) + 1; mockAdmin.push(mockFromBody({ id, createdAt: ISO(Date.now()), online: false }, b)); return { id, secret: hex(64) }; }
      if ((r = p.match(/^\/api\/admin\/servers\/(\d+)$/)) && (m === 'PATCH' || m === 'PUT')) { const x = mockAdmin.find(x => x.id == r[1]); if (!x) { const e = new Error('unknown server'); e.status = 404; throw e; } return mockFromBody(x, JSON.parse(o.body)); }
      if ((r = p.match(/^\/api\/admin\/servers\/(\d+)\/rotate-secret$/))) return { secret: hex(64) };
      if ((r = p.match(/^\/api\/admin\/servers\/(\d+)$/)) && m === 'DELETE') { const i = mockAdmin.findIndex(x => x.id == r[1]); if (i >= 0) mockAdmin.splice(i, 1); return { ok: true }; }
    }
    const e = new Error('Not found'); e.status = 404; throw e;
  };
})();
