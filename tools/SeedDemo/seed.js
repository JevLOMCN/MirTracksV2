#!/usr/bin/env node
// MirTracks demo seeder: writes FAKE servers + ~30 days of history straight into the data folder
// in the backend's JSON storage format (see docs/PROTOCOL.md section 8). No dependencies.
//
// IMPORTANT: stop the backend while seeding/clearing files (it keeps everything in memory and would overwrite them),
// then start it again. Re-runnable: every run first removes the previous demo servers.
//
//   node tools/SeedDemo/seed.js [--data data] [--days 30] [--step 5]   write demo data (step = minutes between samples)
//   node tools/SeedDemo/seed.js --clear                                            remove only demo servers ("demo": true) and old "Sim Server" leftovers
//   node tools/SeedDemo/seed.js --live [--base http://localhost:5080] [--interval 300] [--pings]
//        keeps the demo servers that should be online alive by sending real signed heartbeats (run while the backend is up).
//        --pings also sends client pings (needs backend env DevAllowIpOverride=true DevMinClientPingSeconds=1; client pings stay valid 360 s) so "verified" stays > 0.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = k => argv.includes('--' + k);
const DATA = path.resolve(opt('data', path.join(__dirname, '..', '..', 'data')));
const DAYS = parseInt(opt('days', '30'), 10);
const STEP = parseInt(opt('step', '5'), 10) * 60;
const GAME_FOLDERS = ['Mir1', 'Mir2', 'Mir3', 'Mir3D', 'Mir4', 'Woool'];

// name, game, edition, base players, exp, drop, launched N days ago, trust (verified ratio), behaviour
const PROFILES = [
  { name: 'Dragon Realm', game: 'Mir2', edition: 'Crystal', base: 140, exp: ['High'], drop: ['Medium'], age: 842, trust: 0.92, mode: 'online', restarts: 2, website: 'https://example.com/dragon' },
  { name: 'Moonlight Mir', game: 'Mir2', edition: 'Heroes', base: 70, exp: ['Medium'], drop: ['High'], age: 260, trust: 0.8, mode: 'online', restarts: 3 },
  { name: 'Zircon Legends', game: 'Mir3', edition: 'Zircon', base: 85, exp: ['Custom', 'x50'], drop: ['Custom', 'x3'], age: 400, trust: 0.55, mode: 'online', restarts: 5 },
  { name: 'Classic 3.55', game: 'Mir3', edition: '3.55', base: 40, exp: ['Low'], drop: ['Low'], age: 1, trust: 0.7, mode: 'online', restarts: 0 },
  { name: 'Xtreme Mir', game: 'Mir3', edition: 'Xtreme', base: 60, exp: ['High'], drop: ['High'], age: 73, trust: 0.66, mode: 'online', restarts: 4 },
  { name: 'Old School Mir', game: 'Mir2', edition: 'Crystal', base: 30, exp: ['Low'], drop: ['Low'], age: 2300, trust: 0.15, mode: 'online', restarts: 6, website: 'https://example.org/oldschool' },
  { name: 'Legend of Carbon', game: 'Mir1', edition: 'Carbon', base: 22, exp: ['Low'], drop: ['Medium'], age: 120, trust: 0.75, mode: 'online', restarts: 2 },
  { name: 'Mir3D Arena', game: 'Mir3D', edition: 'Official', base: 35, exp: ['Medium'], drop: ['Medium'], age: 300, trust: 0.9, mode: 'online', restarts: 1 },
  { name: 'Topaz Online', game: 'Mir4', edition: 'Topaz', base: 54, exp: ['Custom', 'x20'], drop: ['High'], age: 45, trust: 0.6, mode: 'online', restarts: 3 },
  { name: 'Onyx Woool', game: 'Woool', edition: 'Onyx', base: 27, exp: ['High'], drop: ['Low'], age: 5, trust: 0.5, mode: 'online', restarts: 1 },
  { name: 'Phoenix Rising', game: 'Mir3', edition: 'Zircon', base: 110, exp: ['Medium'], drop: ['Medium'], age: 600, trust: 0.95, mode: 'online', restarts: 29 },
  { name: 'Flappy Heroes', game: 'Mir2', edition: 'Heroes', base: 33, exp: ['Custom', 'x10'], drop: ['Medium'], age: 90, trust: 0.4, mode: 'flap', restarts: 4 },
  { name: 'Sleepy Server', game: 'Mir2', edition: 'Crystal', base: 8, exp: ['Medium'], drop: ['Medium'], age: 12, trust: 0.0, mode: 'offline-hours', restarts: 1 },
  { name: 'Ghost Town', game: 'Mir3', edition: 'Zircon', base: 18, exp: ['High'], drop: ['High'], age: 210, trust: 0.3, mode: 'offline-days', restarts: 2 },
];

// example links / owners (demo only), keyed by profile index; probe: fake results written straight into server.json (demo:true)
const OWNERS = [['Jev', 'https://www.lomcn.net/forum/members/jev.29880/'], ['Mirfan', 'https://www.lomcn.net/forum/members/mirfan.1234/'], ['Aelith', 'https://www.lomcn.net/forum/members/aelith.5678/'], ['DragonKing', ''], ['Wulf', 'https://www.lomcn.net/forum/members/wulf.9012/']];
const linksFor = si => ({
  website: si % 5 === 4 ? '' : 'https://example.com/' + PROFILES[si].name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  lomcnAdvertUrl: si % 4 === 3 ? '' : 'https://www.lomcn.net/forum/threads/example-server.' + (12345 + si) + '/',
  lomcnDiscussionUrl: si % 2 === 0 ? 'https://www.lomcn.net/forum/threads/example-discussion.' + (22345 + si) + '/' : '',
  ownerName: OWNERS[si % 5][0], ownerLomcnUrl: OWNERS[si % 5][1],
});
const DEMO_PROBES = { 0: 'match', 2: 'mismatch', 7: 'down' };   // by profile index

// ---------- helpers ----------
const iso = t => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const dayName = t => iso(t).slice(0, 10);
const sanitize = n => n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().replace(/^[. ]+|[. ]+$/g, '');
const rngOf = seed => { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
function level(base, t) {
  const d = new Date(t * 1000), h = d.getUTCHours() + d.getUTCMinutes() / 60, dow = d.getUTCDay();
  return base * (0.55 + 0.45 * Math.sin(((h - 14) / 24) * 2 * Math.PI + Math.PI / 2)) * (dow === 0 || dow === 6 ? 1.2 : 1);
}
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2)); };

function eachServerDir(fn) {
  for (const g of GAME_FOLDERS) {
    const gd = path.join(DATA, g);
    if (!fs.existsSync(gd)) continue;
    for (const s of fs.readdirSync(gd)) {
      const dir = path.join(gd, s), f = path.join(dir, 'server.json');
      if (fs.existsSync(f)) { try { fn(dir, readJson(f)); } catch (e) { console.warn('skip', dir, e.message); } }
    }
  }
}
function clearDemo() {
  let n = 0;
  eachServerDir((dir, sj) => {
    if (sj.demo === true || /^Sim Server/.test(sj.name || '')) { fs.rmSync(dir, { recursive: true, force: true }); n++; }
  });
  return n;
}
function loadSystem() {
  const f = path.join(DATA, 'system.json');
  if (fs.existsSync(f)) { const s = readJson(f); if (s.pepper) return s; }
  return { pepper: crypto.randomBytes(32).toString('hex'), nextServerId: 1 };
}

// deterministic player pool shared by seeding and --live so the roster stays consistent
const NAMES_A = ['Shadow', 'Iron', 'Storm', 'Jade', 'Fire', 'Frost', 'Night', 'Dawn', 'Wolf', 'Tiger', 'Moon', 'Sun'];
const NAMES_B = ['Blade', 'Fang', 'Mage', 'Saint', 'Rider', 'Hunter', 'Claw', 'Heart', 'Sage', 'Guard'];
const CLASSES = ['Warrior', 'Wizard', 'Taoist', 'Assassin', 'Archer'];
const playerName = (si, i) => NAMES_A[(i * 7 + si) % NAMES_A.length] + NAMES_B[(i * 3 + si * 5) % NAMES_B.length] + i;
const uniqueOf = t0 => Math.max(1, Math.round(t0));
const totalOf = u => Math.round(u * 1.25);
const afkOf = total => Math.ceil(total / 7);
const isAfkPlayer = i => i % 7 === 0;
const playerIp = (si, ipIdx) => `10.${20 + si}.${(ipIdx >> 8) & 255}.${(ipIdx & 255) + 1}`;
function roster(si, total, tick, startMs) {
  const u = Math.max(1, Math.round(total / 1.25)), out = [];
  for (let i = 0; i < total; i++) {
    const afk = isAfkPlayer(i);
    out.push({ name: playerName(si, i), ip: playerIp(si, i % u), map: String((i % 5)), x: afk ? 100 + (i % 40) : 100 + ((i * 13 + tick * 7) % 200), y: afk ? 120 + (i % 30) : 100 + ((i * 17 + tick * 11) % 200), level: 20 + (i * 3) % 60, class: CLASSES[i % 5], onlineSeconds: 600 + i * 30 });
  }
  return out;
}

// ---------- seed ----------
function seed() {
  const removed = clearDemo();
  const sys = loadSystem();
  const now = Math.floor(Date.now() / 1000);
  const hmac = s => crypto.createHmac('sha256', Buffer.from(sys.pepper, 'utf8')).update(s, 'utf8').digest('hex');
  let next = sys.nextServerId || 1;
  let sample = 0;

  PROFILES.forEach((p, si) => {
    const rnd = rngOf(1000 + si * 7919);
    const id = next++;
    const launch = Math.floor((now - p.age * 86400) / 86400) * 86400;
    let end = now - 8 - Math.floor(rnd() * 20);
    if (p.mode === 'offline-hours') end = now - 6 * 3600 - Math.floor(rnd() * 1800);
    if (p.mode === 'offline-days') end = now - 3 * 86400 - Math.floor(rnd() * 7200);
    let start = Math.max(now - DAYS * 86400, launch + 6 * 3600);
    start = Math.floor(start / STEP) * STEP;
    if (p.age <= 1) start = Math.max(launch + 6 * 3600, now - 20 * 3600);

    // plan downtime gaps and restarts
    const gaps = [];
    const span = end - start;
    const addGap = (a, mins) => gaps.push([a, a + mins * 60]);
    if (p.mode === 'flap') { for (let t = start + 3 * 3600; t < end - 3600; t += (4 + rnd() * 3) * 3600) addGap(Math.floor(t), 15 + rnd() * 40); }
    else if (span > 3 * 86400) { const k = 1 + Math.floor(rnd() * 3); for (let i = 0; i < k; i++) addGap(start + rnd() * (span - 7200), 14 + rnd() * 80); }
    if (p.mode === 'offline-hours' || p.mode === 'offline-days') { /* history simply stops; downtime is counted live by the backend */ }
    const restartTimes = [];
    for (let i = 0; i < p.restarts && span > 6 * 3600; i++) restartTimes.push(Math.floor(start + (i + 0.5 + (rnd() - 0.5) * 0.6) * span / p.restarts));
    gaps.sort((a, b) => a[0] - b[0]);
    // some gaps end in a restart (server crashed / rebooted)
    gaps.forEach((g, i) => { if (i % 2 === 0) restartTimes.push(Math.floor(g[1])); });
    restartTimes.sort((a, b) => a - b);

    const days = new Map();   // dayName -> {samples, events}
    const dayOf = t => { const k = dayName(t); if (!days.has(k)) days.set(k, { samples: [], events: [] }); return days.get(k); };
    const downtime = [], restartsIso = [];
    for (const g of gaps) {
      const lastBefore = Math.floor((g[0]) / STEP) * STEP;
      dayOf(lastBefore).events.push({ t: iso(lastBefore), type: 'down', detail: `No heartbeat for ${((g[1] - lastBefore) / 60).toFixed(1)} min` });
      dayOf(g[1]).events.push({ t: iso(Math.ceil(g[1])), type: 'up', detail: 'Heartbeat received again' });
      downtime.push({ ts: iso(Math.ceil(g[1])), minutes: +((g[1] - lastBefore) / 60).toFixed(1) });
    }
    let seq = 0, lastRestart = null, last = null;
    for (const t of restartTimes) { dayOf(t).events.push({ t: iso(t), type: 'restart', detail: 'Server restarted' }); restartsIso.push(iso(t)); lastRestart = t; }
    for (let t = start; t <= end; t += STEP) {
      if (gaps.some(g => t > g[0] - STEP && t < g[1])) continue;
      const u = Math.max(1, Math.round(level(p.base, t) * (0.94 + rnd() * 0.12)));
      const total = totalOf(u), afk = afkOf(total), verified = Math.round(total * p.trust * (0.95 + rnd() * 0.1) > total ? total : total * p.trust * (0.95 + rnd() * 0.1));
      const s = { t: iso(t), total, unique: u, afk, active: total - afk, verified: Math.min(total, verified) };
      dayOf(t).samples.push(s); seq++; last = s; sample++;
    }
    events_sort: for (const d of days.values()) d.events.sort((a, b) => a.t.localeCompare(b.t));

    // folder
    let folder = sanitize(p.name);
    const dir = path.join(DATA, p.game, folder);
    const secret = crypto.randomBytes(32).toString('hex');
    const trackedSince = start;
    const startedAt = lastRestart != null ? lastRestart : start - 3600;
    const online = p.mode !== 'offline-hours' && p.mode !== 'offline-days';
    const sj = {
      id, name: p.name, game: p.game, edition: p.edition, launchDate: dayName(launch),
      expRate: p.exp[0] === 'Custom' ? p.exp[1] : p.exp[0], expLevel: p.exp[0], expCustom: p.exp[1] || '',
      dropRate: p.drop[0] === 'Custom' ? p.drop[1] : p.drop[0], dropLevel: p.drop[0], dropCustom: p.drop[1] || '',
      demo: true, ...linksFor(si), secret, createdAt: iso(trackedSince), trackedSince: iso(trackedSince),
      lastSeen: iso(end), lastSeq: seq, lastStartedAt: iso(startedAt), lastRestart: lastRestart != null ? iso(lastRestart) : null, gameVersion: '1.0.0',
      restarts: restartsIso, downtime,
      probe: DEMO_PROBES[si] && last ? { at: iso(now), statusReachable: DEMO_PROBES[si] !== 'down', latencyMs: DEMO_PROBES[si] === 'down' ? null : 30 + si * 7, ucReachable: DEMO_PROBES[si] !== 'down', legacyCount: DEMO_PROBES[si] === 'down' ? null : (DEMO_PROBES[si] === 'match' ? last.total : Math.round(last.total * 1.6)) } : null,
      current: last ? { total: last.total, unique: last.unique, afk: last.afk } : { total: 0, unique: 0, afk: 0 },
    };
    writeJson(path.join(dir, 'server.json'), sj);

    // state.json (hashed roster + recent client pings) for servers that are online right now
    const st = { savedAt: iso(now), roster: [], pings: [] };
    if (online && last) {
      const players = roster(si, last.total, 0, 0);
      const nVer = Math.round(last.total * p.trust);
      players.forEach((pl, i) => {
        const nh = hmac('name:' + pl.name.trim().toLowerCase()), ih = hmac('ip:' + pl.ip);
        st.roster.push({ nameHash: nh, ipHash: ih, map: pl.map, x: pl.x, y: pl.y, since: isAfkPlayer(i) ? now - 45 * 60 : now - Math.floor(rnd() * 500) });
        if (i < nVer) st.pings.push({ nameHash: nh, ipHash: ih, ts: now });
      });
    }
    writeJson(path.join(dir, 'state.json'), st);

    for (const [name, d] of days) {
      const ss = d.samples, n = ss.length;
      const sum = k => ss.reduce((a, x) => a + x[k], 0);
      const r1 = v => Math.round(v * 10) / 10;
      let pk = null; for (const x of ss) if (!pk || x.unique > pk.unique || (x.unique === pk.unique && x.total > pk.total)) pk = x;
      const dayStart = Date.parse(name + 'T00:00:00Z') / 1000;
      const doc = {
        date: name, serverId: id, serverName: p.name,
        summary: {
          peakTotal: n ? Math.max(...ss.map(x => x.total)) : 0, peakUnique: n ? Math.max(...ss.map(x => x.unique)) : 0, avgTotal: n ? r1(sum('total') / n) : 0,
          avgUnique: n ? r1(sum('unique') / n) : 0, minUnique: n ? Math.min(...ss.map(x => x.unique)) : 0, peakAt: pk ? pk.t : null, afkAvg: n ? r1(sum('afk') / n) : 0,
          samples: n, restarts: d.events.filter(e => e.type === 'restart').length,
          downtimeMinutes: r1(downtime.filter(g => dayName(Date.parse(g.ts) / 1000) === name).reduce((a, g) => a + g.minutes, 0)),
        },
        samples: ss, events: d.events,
      };
      const f = path.join(dir, 'Logs', name + '.json');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, '{\n' + ['"date":' + JSON.stringify(doc.date) + ',"serverId":' + id + ',"serverName":' + JSON.stringify(doc.serverName), '"summary":' + JSON.stringify(doc.summary),
        '"samples":[\n' + ss.map(x => JSON.stringify(x)).join(',\n') + '\n]', '"events":[\n' + d.events.map(x => JSON.stringify(x)).join(',\n') + '\n]'].join(',\n') + '\n}\n');
    }
    console.log(`#${id} ${p.game}/${p.name} (${p.edition}) ${p.mode} launched ${dayName(launch)} samples=${seq} restarts=${restartsIso.length} gaps=${gaps.length}`);
  });
  sys.nextServerId = Math.max(sys.nextServerId || 1, next);
  writeJson(path.join(DATA, 'system.json'), { pepper: sys.pepper, nextServerId: sys.nextServerId });
  console.log(`Seeded ${PROFILES.length} demo servers, ${sample} samples into ${DATA} (removed ${removed} old demo/sim servers). Start the backend now.`);
}

// ---------- live heartbeats ----------
function live() {
  const BASE = new URL(opt('base', 'http://localhost:5080'));
  const INTERVAL = parseInt(opt('interval', '300'), 10) * 1000;
  const servers = [];
  eachServerDir((dir, sj) => {
    if (sj.demo !== true) return;
    const si = PROFILES.findIndex(p => p.name === sj.name);
    if (si < 0 || !['online', 'flap'].includes(PROFILES[si].mode)) return;
    servers.push({ si, p: PROFILES[si], id: sj.id, secret: sj.secret, seq: sj.lastSeq || 0, startedAt: sj.lastStartedAt || new Date().toISOString().replace(/\.\d{3}/, ''), tick: 0 });
  });
  if (!servers.length) { console.error('No demo servers found in ' + DATA + ' (run seed first).'); process.exit(1); }
  const post = (p, headers, body) => new Promise(res => {
    const data = Buffer.from(body);
    const r = http.request({ host: BASE.hostname, port: BASE.port, path: p, method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': data.length }, headers) }, resp => { resp.resume(); resp.on('end', () => res(resp.statusCode)); });
    r.on('error', () => res(0)); r.end(data);
  });
  async function beat(s) {
    s.tick++;
    if (s.p.mode === 'flap' && s.tick % 8 < 3) return 'skipped (flapping)';
    const now = Math.floor(Date.now() / 1000), rnd = rngOf(now + s.id);
    const u = Math.max(1, Math.round(level(s.p.base, now) * (0.94 + rnd() * 0.12))), total = totalOf(u);
    const players = roster(s.si, total, s.tick, 0);
    s.seq++;
    const body = JSON.stringify({ serverId: s.id, seq: s.seq, startedAt: s.startedAt, uptimeSeconds: Math.max(0, now - Math.floor(Date.parse(s.startedAt) / 1000)), gameType: s.p.edition, gameVersion: '1.0.0', playerCount: players.length, players });
    const nonce = crypto.randomBytes(12).toString('hex'), ts = String(now);
    const sig = crypto.createHmac('sha256', Buffer.from(s.secret, 'utf8')).update(`${ts}.${nonce}.${crypto.createHash('sha256').update(body).digest('hex')}`).digest('hex');
    const code = await post('/api/ingest/heartbeat', { 'X-MT-Server': String(s.id), 'X-MT-Timestamp': ts, 'X-MT-Nonce': nonce, 'X-MT-Signature': sig }, body);
    if (code === 200 && flag('pings')) {
      const nVer = Math.round(total * s.p.trust);
      for (let i = 0; i < nVer && i < 40; i++) await post('/api/ingest/client', { 'X-MT-Dev-IP': players[i].ip }, JSON.stringify({ serverId: s.id, name: players[i].name, map: players[i].map, x: players[i].x, y: players[i].y, clientVersion: 'demo' }));
    }
    return code;
  }
  const round = async () => { const r = []; for (const s of servers) r.push(`${s.p.name}:${await beat(s)}`); console.log(new Date().toISOString(), r.join(' ')); };
  console.log(`Live mode: ${servers.length} demo servers, interval ${INTERVAL / 1000}s. Ctrl+C to stop.`);
  setTimeout(() => { round(); setInterval(round, INTERVAL); }, 25000);
}

if (flag('clear')) console.log(`Removed ${clearDemo()} demo/sim servers from ${DATA}.`);
else if (flag('live')) live();
else seed();
