# MirTracks v2 – Server Owner Guide

## How it works
1. Your **game server** sends a signed heartbeat every 5 minutes to MirTracks: player count plus, per player, name, IP, map, x/y, online time.
2. Your **game client** pings MirTracks every 2 minutes with its character name, map and coordinates.
3. MirTracks matches each client ping to the server's roster (same name, and the ping's network source IP equals the IP your server reported). Matches are **verified** players; a server can't invent verified players because the source IP of a web request can't be faked.
4. The heartbeat is signed with HMAC-SHA256 using a **per-server secret**, plus timestamp and one-time nonce, so it can't be forged, edited or replayed.
5. MirTracks stores only hashed IPs and names. Raw IPs are never saved or shown.

## What the public site shows
- **Unique** players (one per IP) and **Total** (all characters, including multiple on one IP)
- **AFK** (same map and coordinates for 10+ minutes) and **Active** = Total − AFK
- **Verified** count and trust score
- Peak times, averages by hour of day and day of week, 24h / 7d / 30d / all-time windows
- Uptime %, downtime minutes, restart count and times

## Steps
1. Ask the MirTracks admin to register your server at `/admin.html` (or do it yourself with the admin key). You get a **Server ID** and a **Secret**, shown once. Keep the secret private and never put it in the client.
2. Follow the guide for your game:
   - Mir 2 [Crystal](https://github.com/Suprcode/Crystal): [`integration/crystal/README.md`](../integration/crystal/README.md)
   - Mir 3 [Zircon](https://github.com/Suprcode/Zircon): [`integration/zircon/README.md`](../integration/zircon/README.md)
   - Mir 1 [Carbon](https://github.com/JevLOMCN/Carbon): [`integration/carbon/README.md`](../integration/carbon/README.md)

   Each has the new files (`files/`), a `.patch`, before/after edits and ini settings. Server needs `Url`, `ServerId`, `Secret`. Client needs only `Url` and `ServerId`.
3. Use the same MirTracks URL on both sides. Use HTTPS on a public deployment.
4. Verify: the server appears on the site within ~5 minutes (the first heartbeat); log in with a client and the Verified count rises.

## Troubleshooting
| Symptom | Cause |
|---|---|
| 401 on heartbeat | Wrong secret, or server clock off by more than 2 minutes (sync Windows time) |
| 404 | Wrong server ID |
| 429 | Heartbeats sent more often than every 30 s (normal interval is 5 minutes) |
| Players never verified | Players connect via proxy/tunnel so their IP differs from the one the server sees, client has no URL/ID set, or name mismatch |
| Server shows offline | No heartbeat for ~11 minutes |

## Running MirTracks (host)
```
dotnet run          # http://localhost:5080
```
Set `AdminKey` in `appsettings.json` before exposing it. All data lives as plain JSON files in the data folder (`DataPath` in `appsettings.json`, default `data/` next to the app), no database:
```
data/system.json                      hashing pepper + next server id  (do not lose this!)
data/Mir2/<Server name>/server.json   server settings, secret, restarts, downtime
data/Mir2/<Server name>/state.json    live roster (hashed) restored after a restart
data/Mir2/<Server name>/Logs/2026-12-25.json   one file per UTC day: summary, samples, events
```
The folder is the game family: `Mir2` = Crystal/Heroes, `Mir3` = Zircon/3.55/Xtreme, plus `Mir1`, `Mir3D`, `Mir4`, `Woool`. Deleted servers are moved to `data/_deleted/`. **Backup = copy the whole data folder** (stop the app or copy while idle; files are written atomically). Restoring = put the folder back. Losing `system.json` changes the pepper, which breaks matching of old hashed players. The public site shows a "Daily history" per server, backed by `GET /api/servers/{id}/days`. Behind a reverse proxy, set `TrustProxy=true`. Simulator for testing: `tools/Simulator/sim.js` (see `docs/PROTOCOL.md` and the header of the script).
