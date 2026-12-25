using System.Net;
using System.Net.Sockets;
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;

/// <summary>
/// Optional independent prober: for servers with a configured host it checks that the status port accepts TCP connections
/// and reads the legacy user-count port (format "c;/Name/Count/...;"). Only ever connects to the configured host,
/// refuses non-public addresses unless ProbeAllowPrivate, and resolves DNS exactly once per probe.
/// </summary>
public sealed class Prober
{
    readonly Store store; readonly ILogger log; readonly int timeoutMs; readonly bool allowPrivate;
    readonly System.Collections.Concurrent.ConcurrentDictionary<long, byte> inFlight = new();
    static readonly Regex LegacyRe = new(@"c;/[^/]*/(\d{1,7})/", RegexOptions.Compiled);

    public Prober(Store store, ILogger log, int timeoutSeconds, bool allowPrivate)
    { this.store = store; this.log = log; timeoutMs = Math.Clamp(timeoutSeconds, 1, 30) * 1000; this.allowPrivate = allowPrivate; }

    public static bool IsBlocked(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip) || ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any) || ip.Equals(IPAddress.None)) return true;
        if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.IsIPv6Multicast || ip.IsIPv6UniqueLocal) return true;
            return false;
        }
        var b = ip.GetAddressBytes();
        return b[0] == 0 || b[0] == 10 || b[0] >= 224 || (b[0] == 127) || (b[0] == 169 && b[1] == 254) || (b[0] == 172 && b[1] >= 16 && b[1] <= 31)
            || (b[0] == 192 && b[1] == 168) || (b[0] == 100 && b[1] >= 64 && b[1] <= 127) || (b[0] == 192 && b[1] == 0 && b[2] == 0) || (b[0] == 198 && (b[1] == 18 || b[1] == 19));
    }

    public async Task RunAsync(int intervalSeconds, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            foreach (var sv in store.Servers.Values.ToList())
            {
                string host; lock (sv) host = sv.Host;
                if (string.IsNullOrWhiteSpace(host) || !inFlight.TryAdd(sv.Id, 0)) continue;
                _ = Task.Run(async () => { try { await ProbeOne(sv); } catch (Exception e) { log.LogDebug(e, "probe failed for {Id}", sv.Id); } finally { inFlight.TryRemove(sv.Id, out _); } }, ct);
            }
            try { await Task.Delay(TimeSpan.FromSeconds(Math.Max(30, intervalSeconds)), ct); } catch (OperationCanceledException) { return; }
        }
    }

    async Task ProbeOne(ServerData sv)
    {
        string host; int sp, up; lock (sv) { host = sv.Host; sp = sv.StatusPort; up = sv.UcPort; }
        IPAddress? ip = null;
        try
        {
            ip = IPAddress.TryParse(host, out var lit) ? lit : (await Dns.GetHostAddressesAsync(host)).FirstOrDefault(a => a.AddressFamily is AddressFamily.InterNetwork or AddressFamily.InterNetworkV6);
        }
        catch { }
        if (ip == null) { Save(sv, host, false, null, false, null); return; }
        if (!allowPrivate && IsBlocked(ip)) { log.LogWarning("Probe of server {Id} skipped: {Host} resolves to a non-public address (set ProbeAllowPrivate=true for LAN tests)", sv.Id, host); Save(sv, host, false, null, false, null); return; }

        var sw = Stopwatch.StartNew();
        bool statusOk = await Connect(ip, sp, null);
        int? latency = statusOk ? (int)sw.ElapsedMilliseconds : null;
        int? count = null;
        bool ucOk = await Connect(ip, up, bytes =>
        {
            var m = LegacyRe.Match(Encoding.ASCII.GetString(bytes));
            if (m.Success && int.TryParse(m.Groups[1].Value, out var c)) count = c;
        });
        Save(sv, host, statusOk, latency, ucOk, count);
    }

    void Save(ServerData sv, string host, bool statusOk, int? latency, bool ucOk, int? count)
    {
        lock (sv)
        {
            if (sv.Deleted || sv.Host != host) return;   // config changed or server removed meanwhile
            sv.Probe = new ProbeResult { At = Store.Now(), StatusReachable = statusOk, LatencyMs = latency, UcReachable = ucOk, LegacyCount = count };
            sv.MetaDirty = true;
        }
    }

    async Task<bool> Connect(IPAddress ip, int port, Action<byte[]>? onData)
    {
        using var cts = new CancellationTokenSource(timeoutMs);
        try
        {
            using var c = new TcpClient(ip.AddressFamily);
            await c.ConnectAsync(ip, port, cts.Token);
            if (onData != null)
            {
                var buf = new byte[256]; int n = 0;
                var s = c.GetStream();
                try
                {
                    while (n < buf.Length)
                    {
                        int r = await s.ReadAsync(buf.AsMemory(n), cts.Token);
                        if (r <= 0) break;
                        n += r;
                        if (n > 2 && buf.AsSpan(2, n - 2).IndexOf((byte)';') >= 0) break;
                    }
                }
                catch (OperationCanceledException) { }
                if (n > 0) onData(buf[..n]);
            }
            return true;
        }
        catch { return false; }
    }
}
