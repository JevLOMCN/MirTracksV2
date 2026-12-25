# MirTracks v2 – Wire Protocol & API Contract (source of truth)

All components (backend, frontend, Crystal patch, Zircon patch) MUST follow this file exactly.
Default dev base URL: `http://localhost:5080`. All times UTC. JSON is camelCase.

## 1. Concepts
- **Server registration**: an admin registers a server (`POST /api/admin/servers`) and gets back `serverId` (int) and `secret` (64 hex chars, shown once). The game server owner puts both in their server config.
- **Heartbeat (server -> MirTracks)**: signed with HMAC. Carries the full online roster.
- **Client ping (game client -> MirTracks)**: unsigned (clients hold no secret). It is only counted as *verification* when it matches a roster entry of the server's latest heartbeat: same `name`, and the HTTP **source IP** of the ping equals the `ip` the server reported for that player. Source IP can't be spoofed over TCP, so a fake server owner cannot fabricate verified players.
- **Verified player** = roster entry with a matching client ping in the last `ClientPingMaxAgeSeconds` (default 360, must exceed the heartbeat interval: pings are matched against the roster at heartbeat time).
- MirTracks stores only **hashes** of IPs (`HMAC-SHA256(Pepper, ip)`) and player names; raw IPs are never persisted or exposed.

## 2. Heartbeat  `POST /api/ingest/heartbeat`
Interval: every **300 s (5 min)** (`HeartbeatIntervalSeconds`, default 300, min 60; the response tells the sender the interval to use). Body (Content-Type application/json):
```json
{
  "serverId": 1,
  "seq": 123,
  "startedAt": "2026-12-25T10:00:00Z",
  "uptimeSeconds": 3600,
  "gameType": "Crystal",
  "gameVersion": "1.2.3.4",
  "playerCount": 2,
  "players": [
    { "name": "Bob", "ip": "203.0.113.5", "map": "0", "x": 291, "y": 301, "onlineSeconds": 540, "level": 40, "class": "Warrior" }
  ]
}
```
- `seq` increments per heartbeat, resets to 1 on process start. `startedAt` = process/server start (UTC), used for restart detection.
- `gameType` is informational (e.g. "Crystal" or "Zircon" from the integrations): any known edition or game name is accepted, case-insensitively. The server's game/edition is fixed at registration.
- Max 5000 players, max body 2 MB.

Headers:
- `X-MT-Server: <serverId>`
- `X-MT-Timestamp: <unix seconds>`   (rejected if |now - ts| > 120 s)
- `X-MT-Nonce: <random 16+ hex chars>` (rejected if reused within 10 min)
- `X-MT-Signature: <lowercase hex>` where
  `signature = HMAC_SHA256(key = UTF8(secret), msg = UTF8(timestamp + "." + nonce + "." + lowercaseHex(SHA256(rawBodyBytes))))`

Responses: `200 {"ok":true,"intervalSeconds":300}`; `400` bad body; `401` bad/missing signature, stale ts, replayed nonce; `404` unknown server; `429` too fast (< 30 s since last heartbeat).

## 3. Client ping  `POST /api/ingest/client`
Interval: every **120 s** while in game (after entering the world), plus once on entering. Body:
```json
{ "serverId": 1, "name": "Bob", "map": "0", "x": 291, "y": 301, "clientVersion": "1.0" }
```
No auth headers. Validation: serverId exists, body < 2 KB, rate limit 1 ping / 20 s per (source IP + name) and 120 / min per source IP. Response `200 {"ok":true}` always for well-formed requests (does not reveal whether it matched). Source IP honours `X-Forwarded-For` only if `TrustProxy=true` in config.

## 4. Derived metrics (computed by backend on each heartbeat)
- `total` = number of roster entries (all characters).
- `unique` = distinct IP hashes in roster (multi-boxing on one IP counts once).
- `afk` = roster entries whose (map,x,y) have not changed for >= `AfkMinutes` (default 10 min; tracked per player-name-hash).
- `active` = total - afk.  `verified` = see section 1.  `trustScore` = verified / total (1.0 when total = 0).
- **Online/offline**: server is *online* if last heartbeat <= 2 x interval + 60 s (default 660 s, ~11 min) ago. Gaps larger than that are **downtime** (accumulated in minutes).
- **Restart**: a heartbeat whose `startedAt` differs from the previous one (or seq goes backwards) = restart. Count + timestamps stored.
- Uptime % over a window = (window minutes - downtime minutes) / window minutes, counted only since `trackedSince`.
- Peak/avg per hour-of-day (0-23, UTC) and per day-of-week (0=Sun), for unique and total.

## 5. Public API (all GET, JSON, CORS open)
`GET /api/servers` ->
```json
[{ "id":1,"name":"...","type":"Crystal","game":"Mir2","gameLabel":"Mir 2","edition":"Crystal",
   "expRate":"High","expLevel":"High","expCustom":"","dropRate":"x3","dropLevel":"Custom","dropCustom":"x3",
   "launchDate":"2024-05-01","launchedDaysAgo":238,"website":"https://...",
   "online":true,"lastSeen":"ISO","trackedSince":"ISO","lastRestart":"ISO|null",
   "current":{"total":10,"unique":7,"afk":2,"active":8,"verified":9,"trustScore":0.9},
   "stats24h":{"peakTotal":0,"peakUnique":0,"avgTotal":0,"avgUnique":0,"minUnique":0},
   "uptimePct30d":99.2,"restarts30d":3 }]
```
Also on every server object: `website`, `lomcnAdvertUrl`, `lomcnDiscussionUrl`, `ownerName`, `ownerLomcnUrl` (strings, empty when unset) and, when an independent probe result exists, `"probe":{"statusReachable":true,"checkedAt":"ISO","countMatches":true|false|null}` (`null` when there is no probe; `countMatches` = legacy user-count within +/-10% or +/-3 of the latest heartbeat total, `null` without a legacy count or while offline). Host and ports are **never** public.

`GET /api/servers/{id}` -> everything above plus:
```json
{ "stats":{"24h":{},"7d":{},"30d":{},"allTime":{}},
  "downtimeMinutes30d":120,"restartsTotal":9,
  "recentRestarts":["ISO"],
  "byHour":[{"hour":0,"avgTotal":0,"avgUnique":0,"peakUnique":0}],
  "byDayOfWeek":[{"dow":0,"avgTotal":0,"avgUnique":0,"peakUnique":0}],
  "peakTimes":[{"at":"ISO","unique":0,"total":0}]
}
```
(each `stats.*` has the same shape as `stats24h`; `byHour` has 24 items, `byDayOfWeek` 7; `recentRestarts` last 20; `peakTimes` top 5 on distinct days, last 30d.)

`GET /api/servers/{id}/series?range=24h|7d|30d` -> `{ "bucketMinutes":5, "points":[{"t":"ISO","total":0,"unique":0,"afk":0,"verified":0,"online":true}] }` (buckets: 24h=5 min, 7d=30 min, 30d=120 min; averages per bucket; a bucket without a sample is still `online:true` (carrying the previous values) when it lies between two heartbeats no further apart than the online threshold, otherwise `online:false` with counts 0). Samples are one per heartbeat (about 288 per day).
`GET /api/overview` -> `{ "serversOnline":0,"serversTotal":0,"totalPlayers":0,"uniquePlayers":0,"afkPlayers":0 }`
`GET /api/health` -> `{"ok":true}`
`GET /api/types` -> the game catalogue (single table in the backend, `Store.Catalogue`): `[{"game":"Mir2","label":"Mir 2","folder":"Mir2","editions":["Crystal","Heroes"]}, ...]`. Games: `Mir1` (Carbon), `Mir2` (Crystal, Heroes), `Mir3` (Zircon, 3.55, Xtreme), `Mir3D` (Official), `Mir4` (Topaz), `Woool` (Onyx). The first edition is the default.

Every server object (`/api/servers`, `/api/servers/{id}`, admin list) carries `type` (= the **edition** name, e.g. "Crystal", "Zircon", "3.55", kept for backward compatibility) plus `game` ("Mir2"), `gameLabel` ("Mir 2") and `edition` (same as `type`).

`GET /api/servers/{id}/days` -> every day with data, newest first:
```json
[{ "date":"2026-12-25","peakUnique":0,"peakTotal":0,"avgUnique":0,"avgTotal":0,"minUnique":0,"avgAfk":0,"samples":0,"restarts":0,"downtimeMinutes":0 }]
```
`GET /api/servers/{id}/days/{yyyy-MM-dd}` -> the full day document (identical to the day file, section 8): `404` if no data for that UTC day, `400` for a malformed date.

## 6. Admin API (header `X-Admin-Key: <AdminKey from appsettings>`)
- `POST /api/admin/servers` body `{ "name","game","edition","launchDate","expLevel","expCustom","dropLevel","dropCustom","website" }` (`edition` optional = first edition of the game; the legacy `type` field is still accepted and may be an edition name such as "Crystal" -> Mir2/Crystal, "Zircon" -> Mir3/Zircon, or a game name; unknown game/edition -> 400). `launchDate` is `yyyy-MM-dd`, may be in the past, default = today. `expLevel`/`dropLevel` are `Low|Medium|High|Custom` (default Medium); with `Custom` the text in `expCustom`/`dropCustom` (e.g. "x50") is required. The legacy free-text `expRate` is still accepted and stored as Custom (or as the level if it equals Low/Medium/High). In API objects `expRate`/`dropRate` are display strings: the level name, or the custom text when Custom.
- `PATCH` (or `PUT`) `/api/admin/servers/{id}` body: any subset of `name, website, game, edition, launchDate, expLevel, expCustom, dropLevel, dropCustom` (`type`/`expRate` legacy accepted; also `host`, `statusPort`, `ucPort` and the link fields below) -> the updated admin object. `id` and `secret` are kept; the data folder is moved when the name or game changes. 400 on invalid values, 404 unknown id. -> `{ "id","secret" }`
- **Connection info (admin only)**: `host` (IP or hostname, optional, "" clears), `statusPort` (1-65535, default 7000, game/status port), `ucPort` (1-65535, default 3000, legacy user-count port); accepted by POST/PATCH/PUT and returned by the admin list together with `probe` (`{at,statusReachable,latencyMs,ucReachable,legacyCount}`). 400 on invalid values.
- **Links (all optional, "" clears)**: `website`, `lomcnAdvertUrl`, `lomcnDiscussionUrl`, `ownerName` (<= 60 chars), `ownerLomcnUrl`. URLs must be absolute http/https, <= 300 chars, without credentials; the three LOMCN URLs must additionally be on a host from `AllowedLinkHosts` (default lomcn.net, www.lomcn.net, lomcn.org, www.lomcn.org); otherwise 400 with a message.
- **Prober** (config `ProbeEnabled` default true, `ProbeIntervalSeconds` 300, `ProbeTimeoutSeconds` 5, `ProbeAllowPrivate` false): for servers that have a `host`, the backend TCP-connects to `host:statusPort` (reachable + latency) and to `host:ucPort`, reading up to 256 bytes and parsing the legacy `c;/<name>/<count>/...;` format into `legacyCount`. It only contacts the configured host, resolves DNS once, refuses loopback/private/link-local/multicast addresses unless `ProbeAllowPrivate=true`, runs at most one probe per server at a time and never blocks ingest. The latest result is stored in `server.json` (`probe`).
- `GET /api/admin/servers` -> list incl. ids and the game/edition/launch/rate fields, `createdAt`, `lastSeen`, `online`, `demo` (no secrets)
- `POST /api/admin/servers/{id}/rotate-secret` -> `{ "secret" }`
- `DELETE /api/admin/servers/{id}`
Admin web page at `/admin.html` (enter key, register/rotate/delete).

## 7. Layout
```
MirTracks by Jev/
  (repo root)           ASP.NET Core 8 minimal API + JSON file storage (backend) + wwwroot/ (frontend, vanilla JS, no build step)
  data/                 runtime storage (DataPath), git-ignored, see section 8
  tools/Simulator/      node script simulating a server + clients for testing
  integration/crystal/  drop-in C# + step-by-step MD for Mir 2 Crystal
  integration/zircon/   drop-in C# + step-by-step MD for Mir 3 Zircon
  docs/                 PROTOCOL.md (this), SERVER-OWNER-GUIDE.md
```

## 8. Storage (JSON files, no database)
Root = `DataPath` (default `data`). Everything is kept in memory and mirrored to disk; dirty files are flushed every ~10 s (state.json every ~30 s) and on shutdown, using temp-file + atomic move. Corrupt files are logged and skipped. `RetentionDays` (default 0 = keep forever) only prunes old days from memory, never deletes files.
```
data/
  system.json                 { pepper, nextServerId }   <- never lose the pepper
  <Game>/<ServerName>/        Game folder from the catalogue (Mir1, Mir2, Mir3, Mir3D, Mir4, Woool)
    server.json               id,name,game,edition,launchDate,expLevel,expCustom,dropLevel,dropCustom,expRate,dropRate,demo,website,secret,createdAt,trackedSince,lastSeen,lastSeq,lastStartedAt,lastRestart,
                              restarts[] (ISO), downtime[] ({ts,minutes}), current {total,unique,afk}
    state.json                live roster (hashed name/ip, map,x,y,since) + recent client pings, reloaded at startup
    Logs/2026-12-25.json      one file per UTC day (below)
  _deleted/                   folders of deleted servers are moved here
```
Folder name = server name stripped of characters invalid on Windows and trailing dots/spaces; on collision `-<id>` is appended. Only hashes of IPs and names are ever stored.

Day file / `GET .../days/{date}`:
```json
{ "date":"2026-12-25","serverId":1,"serverName":"..",
  "summary":{"peakTotal":0,"peakUnique":0,"avgTotal":0,"avgUnique":0,"minUnique":0,"peakAt":"ISO","afkAvg":0,"samples":0,"restarts":0,"downtimeMinutes":0},
  "samples":[{"t":"ISO","total":0,"unique":0,"afk":0,"active":0,"verified":0}],
  "events":[{"t":"ISO","type":"restart|down|up","detail":".."}] }
```
