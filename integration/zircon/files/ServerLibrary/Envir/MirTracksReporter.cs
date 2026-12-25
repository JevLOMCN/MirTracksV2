// MirTracks v2 heartbeat reporter for Mir 3 Zircon. See docs/PROTOCOL.md section 2.
// Self-contained: the game loop only calls MirTracksReporter.Tick() (cheap, ~once per second).
// A snapshot of the roster is taken on the game thread; all JSON/HMAC/HTTP work happens on the thread pool.
using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Server.Envir
{
    public static class MirTracksReporter
    {
        private sealed class Entry
        {
            public string Name, Ip, Map, Class;
            public int X, Y, Level;
            public long OnlineSeconds;
        }

        private static readonly HttpClient Http = CreateClient();
        private static readonly DateTime ProcessStartUtc = DateTime.UtcNow;
        private static readonly string GameVersion = GetVersion();

        private static DateTime _nextDueUtc = DateTime.MinValue;
        private static int _failures;
        private static long _seq;
        private static int _inFlight;

        private static HttpClient CreateClient()
        {
            HttpClient c = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
            c.DefaultRequestHeaders.UserAgent.ParseAdd("MirTracks-Zircon/1.0");
            return c;
        }

        private static string GetVersion()
        {
            try { return typeof(MirTracksReporter).Assembly.GetName().Version?.ToString() ?? "0"; }
            catch { return "0"; }
        }

        /// <summary>Call from the game loop (about once per second). Never throws, never blocks.</summary>
        public static void Tick()
        {
            try
            {
                if (!Config.MirTracksEnabled) return;
                if (Config.MirTracksServerId <= 0 || string.IsNullOrWhiteSpace(Config.MirTracksUrl) || string.IsNullOrEmpty(Config.MirTracksSecret)) return;

                DateTime now = DateTime.UtcNow;
                if (now < _nextDueUtc) return;
                if (Interlocked.CompareExchange(ref _inFlight, 1, 0) != 0) return;

                int interval = Math.Max(60, Config.MirTracksIntervalSeconds);
                _nextDueUtc = now.AddSeconds(interval);

                // Snapshot on the game thread (cheap: copies a few fields per player).
                List<Entry> roster = new List<Entry>(SEnvir.Players.Count);
                foreach (var p in SEnvir.Players.ToArray())
                {
                    try
                    {
                        if (p?.Character == null || p.CurrentMap == null || p.Connection == null) continue;
                        roster.Add(new Entry
                        {
                            Name = p.Name,
                            Ip = p.Connection.IPAddress,
                            Map = p.CurrentMap.Info?.FileName ?? "",
                            X = p.CurrentLocation.X,
                            Y = p.CurrentLocation.Y,
                            Level = p.Level,
                            Class = p.Class.ToString(),
                            OnlineSeconds = Math.Max(0, (long)(SEnvir.Now - p.Character.LastLogin).TotalSeconds)
                        });
                    }
                    catch { }
                }

                long seq = ++_seq;
                Task.Run(() => SendAsync(roster, seq, now, interval));
            }
            catch (Exception ex)
            {
                Interlocked.Exchange(ref _inFlight, 0);
                try { SEnvir.Log("[MirTracks] " + ex.Message); } catch { }
            }
        }

        private static async Task SendAsync(List<Entry> roster, long seq, DateTime nowUtc, int interval)
        {
            try
            {
                byte[] body = BuildBody(roster, seq, nowUtc);

                string ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString();
                string nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
                string bodyHash = Convert.ToHexString(SHA256.HashData(body)).ToLowerInvariant();
                string msg = ts + "." + nonce + "." + bodyHash;
                string sig;
                using (HMACSHA256 h = new HMACSHA256(Encoding.UTF8.GetBytes(Config.MirTracksSecret)))
                    sig = Convert.ToHexString(h.ComputeHash(Encoding.UTF8.GetBytes(msg))).ToLowerInvariant();

                string url = Config.MirTracksUrl.TrimEnd('/') + "/api/ingest/heartbeat";
                using HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Post, url);
                req.Content = new ByteArrayContent(body);
                req.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json");
                req.Headers.TryAddWithoutValidation("X-MT-Server", Config.MirTracksServerId.ToString());
                req.Headers.TryAddWithoutValidation("X-MT-Timestamp", ts);
                req.Headers.TryAddWithoutValidation("X-MT-Nonce", nonce);
                req.Headers.TryAddWithoutValidation("X-MT-Signature", sig);

                using HttpResponseMessage res = await Http.SendAsync(req).ConfigureAwait(false);
                if (res.IsSuccessStatusCode)
                {
                    _failures = 0;
                }
                else
                {
                    Fail(interval, "HTTP " + (int)res.StatusCode);
                }
            }
            catch (Exception ex)
            {
                Fail(interval, ex.Message);
            }
            finally
            {
                Interlocked.Exchange(ref _inFlight, 0);
            }
        }

        private static void Fail(int interval, string reason)
        {
            int f = Math.Min(++_failures, 6);
            double delay = Math.Min(600, interval * Math.Pow(2, f));
            _nextDueUtc = DateTime.UtcNow.AddSeconds(delay);
            try { SEnvir.Log($"[MirTracks] heartbeat failed ({reason}); retry in {delay:0}s"); } catch { }
        }

        private static byte[] BuildBody(List<Entry> roster, long seq, DateTime nowUtc)
        {
            using var ms = new System.IO.MemoryStream();
            using (var w = new Utf8JsonWriter(ms))
            {
                w.WriteStartObject();
                w.WriteNumber("serverId", Config.MirTracksServerId);
                w.WriteNumber("seq", seq);
                w.WriteString("startedAt", ProcessStartUtc.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"));
                w.WriteNumber("uptimeSeconds", (long)(nowUtc - ProcessStartUtc).TotalSeconds);
                w.WriteString("gameType", "Zircon");
                w.WriteString("gameVersion", GameVersion);
                w.WriteNumber("playerCount", roster.Count);
                w.WriteStartArray("players");
                foreach (Entry e in roster)
                {
                    w.WriteStartObject();
                    w.WriteString("name", e.Name);
                    w.WriteString("ip", e.Ip);
                    w.WriteString("map", e.Map);
                    w.WriteNumber("x", e.X);
                    w.WriteNumber("y", e.Y);
                    w.WriteNumber("onlineSeconds", e.OnlineSeconds);
                    w.WriteNumber("level", e.Level);
                    w.WriteString("class", e.Class);
                    w.WriteEndObject();
                }
                w.WriteEndArray();
                w.WriteEndObject();
            }
            return ms.ToArray();
        }
    }
}
