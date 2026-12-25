# MirTracksV2

A remade, tamper-resistant version of LOMCN's [MirTracks](https://www.lomcn.net/forum/mirtracks/): a live player-count tracker for Legend of Mir private servers ([Mir 1](https://github.com/JevLOMCN/Carbon), Mir 2, Mir 3, [Mir 3D](https://github.com/JevLOMCN/CQYH), [Mir 4](https://github.com/JevLOMCN/Topaz) and Woool).

Instead of the website *pulling* a bare number from each server (which anyone can fake), game servers **push signed heartbeats** with their full online roster, and game clients independently **vouch for their own players**. MirTracks cross-checks the two, so the numbers on the site are hard to inflate.

![Front page](Example%20Images/FrontPage.png)

## Features

**Player statistics**
- **Unique players**: one per IP address (multiple characters on one IP count once)
- **Total players**: every character online, including multiple on the same IP
- **AFK players**: same map and coordinates for 10+ minutes (configurable), plus **Active** = Total − AFK
- **Verified players**: confirmed by the game client itself, with a per-server trust score
- Peak times, average by hour of day and day of week, 24h / 7d / 30d / all-time windows
- **Uptime %, downtime minutes, restart count** and restart times
- **Daily history**: one JSON log per day per server, browsable on the site (pick any day, see that day's curve)

**Server listing**
- Games: [Mir 1](https://github.com/JevLOMCN/Carbon), Mir 2, Mir 3, [Mir 3D](https://github.com/JevLOMCN/CQYH), [Mir 4](https://github.com/JevLOMCN/Topaz), Woool, each with editions ([Crystal](https://github.com/Suprcode/Crystal), Heroes, [Zircon](https://github.com/Suprcode/Zircon), 3.55, Xtreme, [Carbon](https://github.com/JevLOMCN/Carbon), [Topaz](https://github.com/JevLOMCN/Topaz), Onyx, Official)
- Launch date ("Running 8 months"), EXP and Drop rate (Low / Medium / High / Custom)
- Website, LOMCN advert thread, discussion thread and owner's LOMCN profile links
- Optional independent **port probe**: checks that the server's status port is reachable and cross-checks the legacy user-count port against the heartbeat

**No database.** Everything is plain JSON files:
```
data/Mir2/<Server name>/server.json
data/Mir2/<Server name>/Logs/2026-12-25.json     one file per UTC day
```

## Screenshots

| | |
|---|---|
| ![Front page, filtered](Example%20Images/FrontPage3.png) | ![Server view](Example%20Images/ServerView.png) |
| Server list with game and edition filters | Server detail: live counts and 24h / 7d / 30d charts |
| ![Daily history](Example%20Images/ServerView3.png) | ![Admin](Example%20Images/AdminPage2.png) |
| Statistics windows and per-day history | Admin panel: registered servers |

More: [FrontPage2](Example%20Images/FrontPage2.png) · [ServerView2](Example%20Images/ServerView2.png) · [ServerView4](Example%20Images/ServerView4.png) · [AdminPage](Example%20Images/AdminPage.png)

## How the security works

1. **Signed heartbeats.** Every 5 minutes the game server POSTs its roster (name, IP, map, x/y, online time). The request is signed with HMAC-SHA256 using a **per-server secret**, plus a timestamp and one-time nonce, so it cannot be forged, edited or replayed.
2. **Client verification.** The game client pings MirTracks with its own character name, map and coordinates. A player counts as **verified** only when a ping matches a roster entry *and* the ping's network source IP equals the IP the server reported. A fake server cannot fabricate that, because a web request's source IP cannot be spoofed.
3. **Port probe (optional).** MirTracks connects to the server's status and user-count ports itself and compares the legacy count with the heartbeat.
4. **Privacy.** IPs and names are stored only as salted hashes. Raw IPs are never saved or exposed.

Full wire format: [docs/PROTOCOL.md](docs/PROTOCOL.md).

## Quick start

Requires the [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0).

```
dotnet run
```
Open <http://localhost:5080>. The admin page is <http://localhost:5080/admin.html>.

> **Before going public:** change `AdminKey` in `appsettings.json` (the default is `change-me-admin-key`), serve over HTTPS, and set `TrustProxy=true` if you run behind a reverse proxy. Back up the whole `data/` folder, especially `data/system.json` (it holds the hashing pepper; losing it breaks matching of old hashed players).

### Try it with demo data
```
dotnet run                      # stop it again before seeding
node tools/SeedDemo/seed.js     # 14 fake servers, 30 days of history (stop the backend first)
node tools/SeedDemo/seed.js --live --pings --interval 35   # keep them online (needs DevAllowIpOverride=true, DevMinHeartbeatSeconds=30, DevMinClientPingSeconds=1)
node tools/SeedDemo/seed.js --clear                        # remove demo servers
```
`tools/Simulator/sim.js` simulates one server plus clients end to end (see the header of the script).

## Adding your server

1. Register your server on the admin page. You get a **Server ID** and a one-time **Secret**.
2. Add the reporting code to your game server and client:

| Game | Guide |
|---|---|
| Mir 2 [Crystal](https://github.com/Suprcode/Crystal) | [integration/crystal/README.md](integration/crystal/README.md) |
| Mir 3 [Zircon](https://github.com/Suprcode/Zircon) | [integration/zircon/README.md](integration/zircon/README.md) |
| Mir 1 [Carbon](https://github.com/JevLOMCN/Carbon) | [integration/carbon/README.md](integration/carbon/README.md) |
| Mir 2 Heroes, Mir 3 3.55 / Xtreme, [Mir 3D](https://github.com/JevLOMCN/CQYH), [Mir 4](https://github.com/JevLOMCN/Topaz) (Topaz), Woool (Onyx) | Listings supported; reporting code not written yet |

Each guide has the new files, a `.patch`, exact before/after edits and the ini settings. Overview for owners: [docs/SERVER-OWNER-GUIDE.md](docs/SERVER-OWNER-GUIDE.md).

## Status

- The backend and site have been run end to end against the included simulator and demo seeder.
- The [Crystal](https://github.com/Suprcode/Crystal), [Zircon](https://github.com/Suprcode/Zircon) and [Carbon](https://github.com/JevLOMCN/Carbon) integrations **compile** but have **not yet been tested against a live game server and client**. Treat them as a starting point and test on a dev server first.
- Players who connect through a proxy or tunnel will not match the IP their server reports, so they will not count as verified.

## Repository layout

```
Program.cs, Store.cs, Prober.cs   ASP.NET Core 8 backend (minimal API, JSON file storage)
wwwroot/                          frontend (vanilla JS, no build step, Chart.js vendored)
integration/crystal, zircon/      drop-in code + patches + guides for server owners
tools/Simulator, SeedDemo         test and demo tooling
docs/                             protocol spec, owner guide
Example Images/                   screenshots used in this README
data/                             runtime data (git-ignored)
```

## License

See [LICENSE](LICENSE). The files under `integration/` are patches and additions for the [Crystal](https://github.com/Suprcode/Crystal), [Zircon](https://github.com/Suprcode/Zircon) and [Carbon](https://github.com/JevLOMCN/Carbon) projects and remain subject to those projects' own licenses.
