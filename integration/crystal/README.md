# MirTracks v2 integration for Mir 2 Crystal

Reports your server's online roster to a MirTracks instance (wire contract: `docs/PROTOCOL.md`).

- **Server** sends a signed (HMAC-SHA256) heartbeat every `IntervalSeconds` (default 300 s = 5 min, minimum 60 s; the first heartbeat is sent immediately at start-up) with name, IP, map, x/y, level, class, online time per player. MirTracks stores only hashes of IPs/names.
- **Client** (optional but recommended) sends an unsigned ping on entering the world and every 120 s. When the ping's source IP and name match the roster, the player counts as *verified* (raises your trust score).
- Runs entirely off the game thread. The game loop only takes a cheap snapshot of `Envir.Players` every interval; JSON, signing and HTTP happen on the thread pool, errors are swallowed (logged to the server log as `[MirTracks] ...`) and failures back off exponentially (30 s up to 10 min). The legacy `MirStatusConnection` is untouched.

Tested: `Server\Server.Library.csproj` and `Client\Client.csproj` build with 0 errors (.NET SDK 11.0.101 targeting net8.0). Not run against a live server.

## 1. Register your server
1. Open `https://<your-mirtracks-host>/admin.html`, enter the admin key.
2. Register the server (name, type `Crystal`, exp rate, website). You get a **serverId** (int) and a **secret** (64 hex chars, shown once; use "rotate secret" if lost).

## 2. Add the new files (copy from `files\`, paths relative to the Crystal repo root)
| File | Purpose |
|---|---|
| `Server\MirEnvir\MirTracksReporter.cs` | heartbeat reporter (static class) |
| `Client\MirTracksPinger.cs` | client ping |

Both use only the framework (System.Net.Http, System.Text.Json); no NuGet packages needed. SDK-style projects pick up new .cs files automatically.

## 3. Edit existing files
Fastest: from the Crystal repo root run `git apply --ignore-whitespace integration/crystal/mirtracks-crystal.patch` (or `patch -p1 < ...`). Otherwise apply by hand (every edit is tagged `// MirTracks`). Whole edited files are also in `files\` for reference, but they are from this Crystal snapshot, so prefer the patch/snippets on a modified codebase.

**Server\MirEnvir\Envir.cs** (in `WorkLoop`, after `Process();`)
```diff
                         Process();
 
+                        MirTracksReporter.Tick(this); // MirTracks
+
                         if (Time >= saveTime)
```

**Server\Settings.cs** (three places)
```diff
         public static int LineMessageTimer = 10;
 
+        // MirTracks
+        public static bool MirTracksEnabled = false;
+        public static string MirTracksUrl = "", MirTracksSecret = "";
+        public static int MirTracksServerId = 0, MirTracksIntervalSeconds = 300;
+
```
In `Load()` after the `LineMessageTimer` read:
```csharp
            // MirTracks
            MirTracksEnabled = Reader.ReadBoolean("MirTracks", "Enabled", MirTracksEnabled);
            MirTracksUrl = Reader.ReadString("MirTracks", "Url", MirTracksUrl);
            MirTracksServerId = Reader.ReadInt32("MirTracks", "ServerId", MirTracksServerId);
            MirTracksSecret = Reader.ReadString("MirTracks", "Secret", MirTracksSecret);
            MirTracksIntervalSeconds = Reader.ReadInt32("MirTracks", "IntervalSeconds", MirTracksIntervalSeconds);
```
In `Save()` after the `LineMessageTimer` write:
```csharp
            // MirTracks
            Reader.Write("MirTracks", "Enabled", MirTracksEnabled);
            Reader.Write("MirTracks", "Url", MirTracksUrl);
            Reader.Write("MirTracks", "ServerId", MirTracksServerId);
            Reader.Write("MirTracks", "Secret", MirTracksSecret);
            Reader.Write("MirTracks", "IntervalSeconds", MirTracksIntervalSeconds);
```

**Client\Settings.cs**
After `public const int TimeOut = 5000;`:
```csharp
        // MirTracks (set here, or in Mir2Config.ini [MirTracks] Url= / ServerId=; disabled when empty/0)
        public static string MirTracksUrl = "";
        public static int MirTracksServerId = 0;
```
In `Load()` just before `//Logs`:
```csharp
            // MirTracks
            MirTracksUrl = Reader.ReadString("MirTracks", "Url", MirTracksUrl);
            MirTracksServerId = Reader.ReadInt32("MirTracks", "ServerId", MirTracksServerId);
```

**Client\MirScenes\GameScene.cs** (in `Process()`, right before `TimerControl.Process();`)
```diff
+            MirTracksPinger.Tick(User, MapControl?.FileName); // MirTracks
+
             TimerControl.Process();
```

## 4. Configuration
Server: `Setup.ini` in the server's `Configs` folder (the file `Settings.Load/Save` use). Not added to the MirForms config form; edit the ini (Save() writes the keys once the server has started and saved settings):
```ini
[MirTracks]
Enabled=True
Url=https://tracks.example.com
ServerId=1
Secret=<64 hex chars from admin page>
IntervalSeconds=300
```
Client: `Mir2Config.ini` next to the client exe (or hard-code the defaults in `Client\Settings.cs` so players need no edits, which is the usual way, since the URL/serverId are not secret):
```ini
[MirTracks]
Url=https://tracks.example.com
ServerId=1
```
Client pings are disabled when `Url` is empty or `ServerId` is 0. Never ship the secret in the client.

## 5. Network notes
- Server host needs outbound HTTPS/HTTP to the MirTracks URL only; no inbound port is opened.
- Use HTTPS in production (the secret never travels, only the signature, but player names/IPs do). Player machines also need outbound access to the URL.
- Server clock must be accurate (NTP): timestamps more than 120 s off are rejected.
- If MirTracks is behind a reverse proxy, set `TrustProxy=true` on the MirTracks side so client ping source IPs are read from `X-Forwarded-For`; otherwise verification will not match.
- If players connect to your game server through a proxy/tunnel (e.g. all IPs show as 127.0.0.1), roster IPs will not match client source IPs and verification stays low.

## 6. Verify
1. Start the server; the log should show no `[MirTracks]` errors. Keep `Enabled=True`.
2. The first heartbeat is sent immediately at start-up (within seconds): `GET <url>/api/servers` shows your server `online:true` with `current.total` matching your online players.
3. Log in with a client configured with Url/ServerId; within one heartbeat interval (up to 5 min) `current.verified` increments. A server with no heartbeat for ~11 minutes is shown offline.
4. For a smoke test without a game server, use `tools/Simulator`.

## 7. Troubleshooting
| Symptom | Cause / fix |
|---|---|
| log: `HTTP 401 (check secret / server clock)` | wrong `ServerId`/`Secret` (rotate in admin page), whitespace in ini, or server clock off by more than 120 s |
| `HTTP 404` | serverId does not exist, or wrong `Url` (no `/api` suffix, no trailing path) |
| `HTTP 429` | heartbeats faster than 30 s; keep `IntervalSeconds` at 60 or more (default 300), and only one server process per id |
| `HttpRequestException` / timeout | firewall/DNS/TLS; test `curl <url>/api/health` from the server box |
| Server online but verified = 0 | clients not configured, proxy without `TrustProxy`, players behind a tunnel, or client blocked from the URL |
| Nothing is sent | `Enabled=False`, empty `Url`/`Secret`, or `ServerId` is 0. Settings are read at server start. |
After failures the reporter waits 30 s, 60 s, ... up to 10 min (then resumes the 300 s cadence) before retrying, and logs the recovery.
