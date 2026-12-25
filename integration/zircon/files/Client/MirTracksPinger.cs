// MirTracks v2 client ping for Mir 3 Zircon. See docs/PROTOCOL.md section 3.
// Unsigned, fire-and-forget. Disabled when URL or server id is not set.
using Client.Envir;
using Client.Models;
using Client.Scenes;
using System;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;

namespace Client
{
    public static class MirTracksPinger
    {
        // Server owners: set these two constants before building the client (or leave them empty and set
        // MirTracksUrl / MirTracksServerId in the [MirTracks] section of Zircon.ini).
        public const string DefaultUrl = "";      // e.g. "https://tracks.example.com"
        public const int DefaultServerId = 0;     // from /admin.html

        private const int IntervalSeconds = 120;

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
        private static DateTime _next = DateTime.MinValue;
        private static string _lastName;

        /// <summary>Call from the game scene's Process(); cheap and self-throttled.</summary>
        public static void Tick()
        {
            try
            {
                DateTime now = DateTime.UtcNow;
                string url = string.IsNullOrWhiteSpace(Config.MirTracksUrl) ? DefaultUrl : Config.MirTracksUrl;
                int serverId = Config.MirTracksServerId > 0 ? Config.MirTracksServerId : DefaultServerId;
                if (string.IsNullOrWhiteSpace(url) || serverId <= 0) { return; }

                var user = MapObject.User;
                var map = GameScene.Game?.MapControl?.MapInfo;
                if (user == null || map == null || string.IsNullOrEmpty(user.Name)) return; // not in world yet

                // Entering the world (new/different character) pings immediately; otherwise every 120 s.
                if (now < _next && user.Name == _lastName) return;
                _lastName = user.Name;
                _next = now.AddSeconds(IntervalSeconds);

                string json = JsonSerializer.Serialize(new
                {
                    serverId,
                    name = user.Name,
                    map = map.FileName ?? "",
                    x = user.CurrentLocation.X,
                    y = user.CurrentLocation.Y,
                    clientVersion = "1.0"
                });
                string endpoint = url.TrimEnd('/') + "/api/ingest/client";
                _ = Task.Run(async () =>
                {
                    try
                    {
                        using var content = new StringContent(json, Encoding.UTF8, "application/json");
                        using var res = await Http.PostAsync(endpoint, content).ConfigureAwait(false);
                    }
                    catch { }
                });
            }
            catch { }
        }

        /// <summary>Optional: call when leaving the world so the next login pings immediately.</summary>
        public static void Reset() { _next = DateTime.MinValue; }
    }
}
