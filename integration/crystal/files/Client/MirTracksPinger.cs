// MirTracks v2 client ping (docs/PROTOCOL.md section 3). Unsigned, fire-and-forget, never throws.
// Tick() is called from GameScene.Process (only runs while in the world); the first call after entering
// sends immediately, then every 120 s. Disabled unless Settings.MirTracksUrl and MirTracksServerId are set.
using System.Net.Http;
using System.Text;
using System.Text.Json;
using Client.MirObjects;

namespace Client
{
    public static class MirTracksPinger
    {
        private const string ClientVersion = "1.0";
        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        private static long _next;
        private static int _inFlight;

        public static void Tick(UserObject user, string mapFile)
        {
            try
            {
                if (user == null || string.IsNullOrWhiteSpace(Settings.MirTracksUrl) || Settings.MirTracksServerId <= 0) return;
                if (CMain.Time < _next) return;
                if (string.IsNullOrEmpty(user.Name)) return;
                _next = CMain.Time + 120000;
                if (Interlocked.CompareExchange(ref _inFlight, 1, 0) != 0) return;

                string name = user.Name;
                string map = string.IsNullOrEmpty(mapFile) ? "" : Path.GetFileNameWithoutExtension(mapFile);
                int x = user.CurrentLocation.X, y = user.CurrentLocation.Y;
                _ = Task.Run(() => Send(name, map, x, y));
            }
            catch { }
        }

        /// <summary>Call when leaving the world so the next entry pings immediately.</summary>
        public static void Reset() { _next = 0; }

        private static async Task Send(string name, string map, int x, int y)
        {
            try
            {
                string json = JsonSerializer.Serialize(new
                {
                    serverId = Settings.MirTracksServerId,
                    name,
                    map,
                    x,
                    y,
                    clientVersion = ClientVersion
                });
                using var content = new StringContent(json, Encoding.UTF8, "application/json");
                using var resp = await Http.PostAsync(Settings.MirTracksUrl.TrimEnd('/') + "/api/ingest/client", content).ConfigureAwait(false);
            }
            catch { }
            finally { Interlocked.Exchange(ref _inFlight, 0); }
        }
    }
}
