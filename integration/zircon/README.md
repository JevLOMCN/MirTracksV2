# MirTracks v2 for Mir 3 Zircon

Adds MirTracks reporting to a Zircon server and client:

- **Server heartbeat** (every 300 s = 5 min by default, first one sent immediately at start-up; signed with HMAC-SHA256): the full online roster (name, IP, map, x/y, level, class, time online). Runs on a thread-pool task, never on the game loop; failures are logged and retried with exponential backoff (max 10 min).
- **Client ping** (on entering the world, then every 120 s, unsigned): name, map, x, y. MirTracks counts a player as *verified* when the ping source IP matches the IP in your heartbeat. Fire-and-forget, errors ignored.

The existing legacy user-count mechanism (`CountConnection`, `UserCountPort`, 5-minute broadcast) is untouched. Wire format: `docs/PROTOCOL.md` sections 2 and 3.

Tested against the Zircon-master tree: `ServerLibrary` and `Client` both build with 0 errors on .NET SDK 11 (net10.0 targets). Not tested against a live MirTracks backend or an in-game session.

## 1. Register your server

1. Open `https://<your-mirtracks-host>/admin.html`, enter the admin key.
2. Register the server (name, type `Zircon`, exp rate, website). You get a **serverId** (integer) and a **secret** (64 hex chars, shown once; use "rotate secret" if lost).

## 2. Add the new files

Copy from `files/` into the Zircon source tree (same relative paths):

| File | Project |
|---|---|
| `ServerLibrary/Envir/MirTracksReporter.cs` | ServerLibrary (namespace `Server.Envir`) |
| `Client/MirTracksPinger.cs` | Client (namespace `Client`) |

SDK-style projects compile new `.cs` files automatically; nothing to add to the csproj.

## 3. Edit four existing files (each edit is marked `// MirTracks`)

Either apply `mirtracks-zircon.patch` from the Zircon repo root (`git apply --ignore-whitespace mirtracks-zircon.patch`), or make the edits by hand. `files/` also contains already-patched copies of the four edited files for reference (they match Zircon-master; do not overwrite your own modified files with them).

**ServerLibrary/Envir/Config.cs** - add just before `public static void LoadVersion()`:
```csharp
        // MirTracks
        [ConfigSection("MirTracks")]
        public static bool MirTracksEnabled { get; set; } = false;
        public static string MirTracksUrl { get; set; } = "";
        public static int MirTracksServerId { get; set; } = 0;
        public static string MirTracksSecret { get; set; } = "";
        public static int MirTracksIntervalSeconds { get; set; } = 300;
```

**ServerLibrary/Envir/SEnvir.cs** - in `EnvirLoop`, inside the once-per-second block, right before `if (Now >= UserCountTime)`:
```csharp
                        MirTracksReporter.Tick(); // MirTracks

                        if (Now >= UserCountTime)
```

**Client/Envir/Config.cs** - add before `[ConfigSection("Audit")]`:
```csharp
        // MirTracks (optional override of the constants in MirTracksPinger.cs)
        [ConfigSection("MirTracks")]
        public static string MirTracksUrl { get; set; } = "";
        public static int MirTracksServerId { get; set; } = 0;
```

**Client/Scenes/GameScene.cs** - in `Process()`, after `base.Process();`:
```csharp
            base.Process();

            MirTracksPinger.Tick(); // MirTracks
```

## 4. Configure

**Server** (`Server.ini`, section `[MirTracks]`, created automatically with defaults on first run/save; edit with the server stopped, or edit and restart):
```ini
[MirTracks]
MirTracksEnabled=True
MirTracksUrl=https://tracks.example.com
MirTracksServerId=1
MirTracksSecret=<64 hex chars>
MirTracksIntervalSeconds=300
```
Interval is clamped to a minimum of 60 s (default 300 s). The settings are not in the DevExpress ConfigView UI (edit the ini; no designer changes were made). Keep the secret private; never ship it in the client.

**Client**: the client holds no secret. Set the public URL and id in one of two ways:
- Compile-time (recommended; players cannot forget it): edit `DefaultUrl` and `DefaultServerId` constants in `Client/MirTracksPinger.cs`.
- Or in the client's `Zircon.ini`: `[MirTracks]` `MirTracksUrl=...` `MirTracksServerId=...` (ini overrides constants).

If either is unset the client pinger does nothing.

## 5. Network notes

- Server needs outbound HTTPS (or HTTP) to the MirTracks URL. Players' clients need outbound access to the same URL (port 443/80, or your custom port).
- Use HTTPS in production. Heartbeats are signed but not encrypted; the roster contains player IPs.
- If MirTracks runs behind a reverse proxy, its `TrustProxy` option must be on or every client ping appears to come from the proxy IP and nothing verifies.
- The IP in the roster is `Connection.IPAddress` (the address the game server sees). If players reach your server through a proxy/tunnel, verification will not match.
- Server clock must be correct (timestamp tolerance 120 s).

## 6. Verify

1. Start the server with `MirTracksEnabled=True`. The first heartbeat is sent immediately at start-up, so the server page on MirTracks shows "online" within seconds (offline after ~11 minutes without a heartbeat).
2. Log in with a client; within one heartbeat interval (up to 5 min) the player shows as **verified** (trust score rises).
3. Check the server log (`SEnvir.Log` output / Logs folder) for lines starting with `[MirTracks]`; only failures are logged.
4. Manual check of the API: `GET /api/servers` should list your server with `current.total` equal to online players.

## 7. Troubleshooting

| Symptom | Cause |
|---|---|
| Log: `heartbeat failed (HTTP 401)` | Wrong secret, wrong serverId, or clock skew over 120 s (sync Windows time). Replayed nonce is also 401 (only if two instances share one id). |
| `HTTP 404` | Unknown serverId (deleted server, or wrong id). |
| `HTTP 429` | Interval below 30 s (minimum allowed is 60 s) or two server instances using the same id. |
| `HTTP 400` | Body rejected (more than 5000 players or malformed); report as a bug. |
| Log: `heartbeat failed (A task was canceled / name resolution...)` | URL wrong or host unreachable; check firewall and DNS. Retries back off up to 10 min, then continue at the normal rate once it succeeds. |
| Nothing logged and nothing appears | `MirTracksEnabled` false, or Url/ServerId/Secret empty (feature stays silent when unconfigured). |
| Server online but players not verified | Client URL/serverId unset, client cannot reach MirTracks, proxy hides source IP (see above), or the ping is older than 6 minutes (360 s). |

## Design notes

- `MirTracksReporter.Tick()` is called about once per second from the game loop; it returns immediately unless a heartbeat is due. When due, it copies the player list (name, IP, map, location, level, class, `Character.LastLogin`) on the game thread, then builds the JSON (`System.Text.Json`), signs, and POSTs on the thread pool. Only one request is in flight at a time.
- Signature: `HMAC_SHA256(UTF8(secret), timestamp + "." + nonce + "." + sha256hex(body))`, lowercase hex, headers `X-MT-Server/Timestamp/Nonce/Signature`.
- `startedAt` is the process start (UTC), `seq` starts at 1 per process, `gameType` is `Zircon`, `gameVersion` is the ServerLibrary assembly version.
