#!/usr/bin/env node
// MirTracks simulator: registers a server via the admin API, simulates players, sends signed heartbeats
// and unsigned client pings, performs a restart halfway, then runs negative tests (bad sig / replay / stale ts).
//
// Usage: node sim.js [--base http://localhost:5080] [--admin-key KEY] [--players 12] [--interval 300]
//                    [--duration 300] [--fast] [--no-restart] [--name "Sim Server"] [--type Crystal]
// Default interval is 300 s (5 min, the real heartbeat cadence); ping window 360 s; server is offline after ~11 min.
// --fast        : interval 3s (backend needs DevMinHeartbeatSeconds<=3, DevMinClientPingSeconds<=3, DevAllowIpOverride=true)
// Data is written as JSON under the backend's data/<Mir2|Mir3|..>/<server>/Logs/<yyyy-MM-dd>.json (no database).
// Client pings carry X-MT-Dev-IP so the backend (DevAllowIpOverride=true) treats them as coming from the player's IP.
const crypto = require('crypto');
const http = require('http');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = k => argv.includes('--' + k);
const BASE = new URL(opt('base', 'http://localhost:5080'));
const ADMIN = opt('admin-key', 'change-me-admin-key');
const FAST = flag('fast');
const INTERVAL = parseInt(opt('interval', FAST ? '3' : '300'), 10);
const DURATION = parseInt(opt('duration', FAST ? '90' : '1500'), 10);
const NPLAYERS = parseInt(opt('players', '12'), 10);

function request(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : (Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    const req = http.request({ host: BASE.hostname, port: BASE.port, path, method,
      headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString(); let j = null; try { j = JSON.parse(t); } catch {} resolve({ status: res.statusCode, json: j, text: t }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}

function signedHeaders(serverId, secret, rawBody, { ts = Math.floor(Date.now() / 1000), nonce = crypto.randomBytes(12).toString('hex'), tamper = false } = {}) {
  const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  let sig = crypto.createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${ts}.${nonce}.${bodyHash}`).digest('hex');
  if (tamper) sig = (sig[0] === '0' ? '1' : '0') + sig.slice(1);
  return { 'X-MT-Server': String(serverId), 'X-MT-Timestamp': String(ts), 'X-MT-Nonce': nonce, 'X-MT-Signature': sig };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const classes = ['Warrior', 'Wizard', 'Taoist', 'Assassin', 'Archer'];

async function main() {
  const reg = await request('POST', '/api/admin/servers', { headers: { 'X-Admin-Key': ADMIN },
    body: { name: opt('name', 'Sim Server ' + Date.now().toString(36)), type: opt('type', 'Crystal'), expRate: 'x10', website: 'https://example.com' } });
  if (reg.status !== 200) { console.error('register failed', reg.status, reg.text); process.exit(1); }
  const { id: serverId, secret } = reg.json;
  console.log(`registered serverId=${serverId} secret=${secret}`);

  // players: first 3 multi-box on one IP; players 4..(4+AFK) stand still; last 2 are "fake" (never send client pings)
  const players = [];
  for (let i = 0; i < NPLAYERS; i++) {
    const multibox = i < 3;
    players.push({
      name: 'Player' + (i + 1),
      ip: multibox ? '198.51.100.7' : `203.0.113.${10 + i}`,
      map: String(i % 3), x: 100 + i * 5, y: 100 + i * 3,
      level: 20 + i, class: classes[i % classes.length],
      afk: i >= 3 && i < 6,
      fake: i >= NPLAYERS - 2,
      joined: Date.now(),
    });
  }
  const sendPings = async p => {
    if (p.fake) return;
    return request('POST', '/api/ingest/client', { headers: { 'X-MT-Dev-IP': p.ip },
      body: { serverId, name: p.name, map: p.map, x: p.x, y: p.y, clientVersion: 'sim-1.0' } });
  };

  let startedAt = new Date(); let seq = 0; const t0 = Date.now(); let restarted = false;
  const total = Math.max(1, Math.floor(DURATION / INTERVAL));
  for (let tick = 0; tick < total; tick++) {
    if (!flag('no-restart') && !restarted && tick === Math.floor(total / 2)) {
      console.log('--- simulating server restart ---'); startedAt = new Date(); seq = 0; restarted = true;
    }
    seq++;
    for (const p of players) if (!p.afk) { p.x += Math.floor(Math.random() * 5) - 2; p.y += Math.floor(Math.random() * 5) - 2; }
    const hb = { serverId, seq, startedAt: startedAt.toISOString(), uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      gameType: 'Crystal', gameVersion: '1.2.3.4', playerCount: players.length,
      players: players.map(p => ({ name: p.name, ip: p.ip, map: p.map, x: p.x, y: p.y, onlineSeconds: Math.floor((Date.now() - p.joined) / 1000), level: p.level, class: p.class })) };
    const raw = Buffer.from(JSON.stringify(hb));
    const r = await request('POST', '/api/ingest/heartbeat', { headers: signedHeaders(serverId, secret, raw), body: raw });
    await Promise.all(players.map(sendPings));
    console.log(`tick ${tick + 1}/${total} seq=${seq} heartbeat -> ${r.status} ${r.text}`);
    if (tick === 0) await runNegativeTests(serverId, secret, hb);
    if (tick < total - 1) await sleep(INTERVAL * 1000);
  }
  const s = await request('GET', `/api/servers/${serverId}`);
  console.log('final current:', JSON.stringify(s.json.current), 'restartsTotal:', s.json.restartsTotal);
}

async function runNegativeTests(serverId, secret, hb) {
  const raw = Buffer.from(JSON.stringify({ ...hb, seq: hb.seq + 1000 }));
  const check = (name, got, want) => console.log(`  [${got === want ? 'PASS' : 'FAIL'}] ${name}: ${got} (expected ${want})`);
  const now = Math.floor(Date.now() / 1000);
  check('bad signature', (await request('POST', '/api/ingest/heartbeat', { headers: signedHeaders(serverId, secret, raw, { tamper: true }), body: raw })).status, 401);
  check('stale timestamp', (await request('POST', '/api/ingest/heartbeat', { headers: signedHeaders(serverId, secret, raw, { ts: now - 600 }), body: raw })).status, 401);
  check('wrong secret', (await request('POST', '/api/ingest/heartbeat', { headers: signedHeaders(serverId, 'a'.repeat(64), raw), body: raw })).status, 401);
  check('unknown server', (await request('POST', '/api/ingest/heartbeat', { headers: signedHeaders(99999, secret, raw), body: raw })).status, 404);
  const hdr = signedHeaders(serverId, secret, raw);
  const first = (await request('POST', '/api/ingest/heartbeat', { headers: hdr, body: raw })).status;
  // first is valid signature but likely 429 (too fast) since we just sent one, or 200; nonce is consumed either way
  console.log(`  first use of nonce -> ${first} (200 or 429 both fine)`);
  check('replayed nonce', (await request('POST', '/api/ingest/heartbeat', { headers: hdr, body: raw })).status, 401);
  check('tampered body', (await request('POST', '/api/ingest/heartbeat', { headers: signedHeaders(serverId, secret, raw), body: Buffer.from(JSON.stringify({ ...hb, seq: 5 })) })).status, 401);
}

main().catch(e => { console.error(e); process.exit(1); });
