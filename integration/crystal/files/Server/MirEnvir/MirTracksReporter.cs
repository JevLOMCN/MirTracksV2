// MirTracks v2 reporter for Mir 2 Crystal. See docs/PROTOCOL.md (section 2).
// Self-contained: the game thread only calls Tick() (cheap time check); when a report is due it copies the
// roster into plain DTOs, and a thread-pool task does all JSON/HMAC/HTTP work. All errors are swallowed.
using System.Diagnostics;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Server.MirObjects;

namespace Server.MirEnvir
{
    public static class MirTracksReporter
    {
        private sealed class PlayerDto
        {
            public string Name, Ip, Map, Class;
            public int X, Y, Level;
            public long OnlineSeconds;
        }

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
        private static readonly DateTime StartedAt = GetStartTime();

        private static long _nextDue;          // Stopwatch ms of the game loop (game thread only)
        private static long _seq;
        private static int _inFlight;          // 0/1, guards against overlapping sends
        private static int _failures;
        private static DateTime _retryAfterUtc = DateTime.MinValue;

        private static DateTime GetStartTime()
        {
            try { return Process.GetCurrentProcess().StartTime.ToUniversalTime(); }
            catch { return DateTime.UtcNow; }
        }

        /// <summary>Called from the game loop thread every iteration. Cheap unless a report is due.</summary>
        public static void Tick(Envir envir)
        {
            try
            {
                if (!Settings.MirTracksEnabled) return;
                long now = envir.Time;
                if (now < _nextDue) return;

                int interval = Math.Max(60, Settings.MirTracksIntervalSeconds);
                _nextDue = now + interval * 1000L;

                if (string.IsNullOrWhiteSpace(Settings.MirTracksUrl) || Settings.MirTracksServerId <= 0 ||
                    string.IsNullOrEmpty(Settings.MirTracksSecret)) return;
                if (DateTime.UtcNow < _retryAfterUtc) return;                 // exponential backoff window
                if (Interlocked.CompareExchange(ref _inFlight, 1, 0) != 0) return; // previous send still running

                // Snapshot on the game thread (the only thread that mutates Envir.Players).
                var list = new List<PlayerDto>(envir.Players.Count);
                var nowEnvir = envir.Now;
                foreach (var p in envir.Players)
                {
                    try
                    {
                        if (p == null || p.Info == null || p.Connection == null) continue;
                        long online = (long)Math.Max(0, (nowEnvir - p.Info.LastLoginDate).TotalSeconds);
                        list.Add(new PlayerDto
                        {
                            Name = p.Name,
                            Ip = p.Connection.IPAddress,
                            Map = p.CurrentMap?.Info?.FileName ?? "",
                            X = p.CurrentLocation.X,
                            Y = p.CurrentLocation.Y,
                            OnlineSeconds = online,
                            Level = p.Level,
                            Class = p.Class.ToString()
                        });
                    }
                    catch { /* skip a half-initialised player */ }
                }

                long seq = ++_seq;
                _ = Task.Run(() => SendAsync(list, seq));
            }
            catch (Exception ex)
            {
                Log("snapshot error: " + ex.Message);
                Interlocked.Exchange(ref _inFlight, 0);
            }
        }

        private static async Task SendAsync(List<PlayerDto> players, long seq)
        {
            try
            {
                var body = BuildJson(players, seq);
                var bodyBytes = Encoding.UTF8.GetBytes(body);

                string ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString();
                string nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
                string bodyHash = Convert.ToHexString(SHA256.HashData(bodyBytes)).ToLowerInvariant();
                string msg = ts + "." + nonce + "." + bodyHash;
                string sig;
                using (var h = new HMACSHA256(Encoding.UTF8.GetBytes(Settings.MirTracksSecret)))
                    sig = Convert.ToHexString(h.ComputeHash(Encoding.UTF8.GetBytes(msg))).ToLowerInvariant();

                string url = Settings.MirTracksUrl.TrimEnd('/') + "/api/ingest/heartbeat";
                using var req = new HttpRequestMessage(HttpMethod.Post, url);
                req.Content = new ByteArrayContent(bodyBytes);
                req.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json");
                req.Headers.Add("X-MT-Server", Settings.MirTracksServerId.ToString());
                req.Headers.Add("X-MT-Timestamp", ts);
                req.Headers.Add("X-MT-Nonce", nonce);
                req.Headers.Add("X-MT-Signature", sig);

                using var resp = await Http.SendAsync(req).ConfigureAwait(false);
                if (resp.IsSuccessStatusCode)
                {
                    if (_failures > 0) Log("reporting recovered");
                    _failures = 0;
                    _retryAfterUtc = DateTime.MinValue;
                }
                else
                {
                    Fail("HTTP " + (int)resp.StatusCode + (resp.StatusCode == System.Net.HttpStatusCode.Unauthorized
                        ? " (check secret / server clock)" : ""));
                }
            }
            catch (Exception ex)
            {
                Fail(ex.GetType().Name + ": " + ex.Message);
            }
            finally
            {
                Interlocked.Exchange(ref _inFlight, 0);
            }
        }

        private static string BuildJson(List<PlayerDto> players, long seq)
        {
            using var ms = new MemoryStream();
            using (var w = new Utf8JsonWriter(ms))
            {
                w.WriteStartObject();
                w.WriteNumber("serverId", Settings.MirTracksServerId);
                w.WriteNumber("seq", seq);
                w.WriteString("startedAt", StartedAt.ToString("yyyy-MM-ddTHH:mm:ssZ"));
                w.WriteNumber("uptimeSeconds", (long)(DateTime.UtcNow - StartedAt).TotalSeconds);
                w.WriteString("gameType", "Crystal");
                w.WriteString("gameVersion", Envir.Version.ToString());
                w.WriteNumber("playerCount", players.Count);
                w.WriteStartArray("players");
                foreach (var p in players)
                {
                    w.WriteStartObject();
                    w.WriteString("name", p.Name);
                    w.WriteString("ip", p.Ip);
                    w.WriteString("map", p.Map);
                    w.WriteNumber("x", p.X);
                    w.WriteNumber("y", p.Y);
                    w.WriteNumber("onlineSeconds", p.OnlineSeconds);
                    w.WriteNumber("level", p.Level);
                    w.WriteString("class", p.Class);
                    w.WriteEndObject();
                }
                w.WriteEndArray();
                w.WriteEndObject();
            }
            return Encoding.UTF8.GetString(ms.ToArray());
        }

        private static void Fail(string reason)
        {
            _failures++;
            int delay = (int)Math.Min(600, 30 * Math.Pow(2, Math.Min(_failures - 1, 5))); // 30s..600s
            _retryAfterUtc = DateTime.UtcNow.AddSeconds(delay);
            Log($"heartbeat failed ({reason}); retry in {delay}s");
        }

        private static void Log(string msg)
        {
            try { MessageQueue.Instance.Enqueue("[MirTracks] " + msg); } catch { }
        }
    }
}
