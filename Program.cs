using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod()));
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase);
builder.WebHost.ConfigureKestrel(k => k.Limits.MaxRequestBodySize = 2 * 1024 * 1024);
var app = builder.Build();

var cfg = app.Configuration;
string adminKey = cfg["AdminKey"] ?? "change-me-admin-key";
int afkMinutes = cfg.GetValue("AfkMinutes", 10);
int pingMaxAge = cfg.GetValue("ClientPingMaxAgeSeconds", 360);
int hbInterval = Math.Max(60, cfg.GetValue("HeartbeatIntervalSeconds", 300));
Store.OnlineGrace = 2 * hbInterval + 60;
bool trustProxy = cfg.GetValue("TrustProxy", false);
bool devIpOverride = cfg.GetValue("DevAllowIpOverride", false);
int minHeartbeat = cfg.GetValue("DevMinHeartbeatSeconds", 30);
int minClientPing = cfg.GetValue("DevMinClientPingSeconds", 20);
int retentionDays = cfg.GetValue("RetentionDays", 0);
int OnlineGrace = Store.OnlineGrace;

if (adminKey == "change-me-admin-key")
    app.Logger.LogWarning("AdminKey is the default 'change-me-admin-key'. Set a strong AdminKey in appsettings.json before exposing this server!");
if (devIpOverride) app.Logger.LogWarning("DevAllowIpOverride=true: X-MT-Dev-IP header can spoof client ping source IP. DEV ONLY.");

var dataPath = Path.GetFullPath(cfg["DataPath"] ?? "data", app.Environment.ContentRootPath);
var allowedLinkHosts = (cfg.GetSection("AllowedLinkHosts").Get<string[]>() is { Length: > 0 } ah ? ah : new[] { "lomcn.net", "www.lomcn.net", "lomcn.org", "www.lomcn.org" })
    .Select(h => h.Trim().ToLowerInvariant()).ToHashSet();
bool probeEnabled = cfg.GetValue("ProbeEnabled", true);
var store = new Store(dataPath, cfg["Pepper"], pingMaxAge, retentionDays, app.Logger);
var pepperBytes = Encoding.UTF8.GetBytes(store.Pepper);

// ---------- helpers ----------
long Now() => Store.Now();
string Iso(long ts) => Store.Iso(ts);
string? IsoN(long? ts) => Store.IsoN(ts);
string Hex(byte[] b) => Convert.ToHexString(b).ToLowerInvariant();
string Hmac(string s) => Hex(HMACSHA256.HashData(pepperBytes, Encoding.UTF8.GetBytes(s)));
string HashIp(string ip) => Hmac("ip:" + ip);
string HashName(string n) => Hmac("name:" + n.Trim().ToLowerInvariant());
double R(double v, int d = 1) => Math.Round(v, d, MidpointRounding.AwayFromZero);

string NormIp(string? ip)
{
    if (string.IsNullOrWhiteSpace(ip)) return "";
    ip = ip.Trim();
    if (IPAddress.TryParse(ip, out var a)) { if (a.IsIPv4MappedToIPv6) a = a.MapToIPv4(); return a.ToString(); }
    return ip.ToLowerInvariant();
}

string SourceIp(HttpContext ctx)
{
    if (devIpOverride && ctx.Request.Headers.TryGetValue("X-MT-Dev-IP", out var d) && d.Count > 0) return NormIp(d[0]);
    if (trustProxy && ctx.Request.Headers.TryGetValue("X-Forwarded-For", out var xff) && xff.Count > 0)
    {
        var first = xff[0]!.Split(',')[0];
        if (!string.IsNullOrWhiteSpace(first)) return NormIp(first);
    }
    return NormIp(ctx.Connection.RemoteIpAddress?.ToString());
}

static async Task<byte[]?> ReadBody(HttpRequest req, int max)
{
    if (req.ContentLength > max) return null;
    using var ms = new MemoryStream();
    var buf = new byte[8192]; int n;
    while ((n = await req.Body.ReadAsync(buf)) > 0)
    {
        ms.Write(buf, 0, n);
        if (ms.Length > max) return null;
    }
    return ms.ToArray();
}

bool AdminOk(HttpRequest req)
{
    if (!req.Headers.TryGetValue("X-Admin-Key", out var v) || v.Count == 0) return false;
    var a = SHA256.HashData(Encoding.UTF8.GetBytes(v[0]!));
    var b = SHA256.HashData(Encoding.UTF8.GetBytes(adminKey));
    return CryptographicOperations.FixedTimeEquals(a, b);
}

// in-memory protections
var nonces = new ConcurrentDictionary<string, long>();
var clientPingLast = new ConcurrentDictionary<string, long>();
var ipMinuteCounts = new ConcurrentDictionary<string, int>();
var hexRe = new Regex("^[0-9a-fA-F]{16,128}$", RegexOptions.Compiled);

_ = Task.Run(async () =>
{
    int tick = 0;
    while (true)
    {
        await Task.Delay(TimeSpan.FromSeconds(10));
        try { store.FlushAll(false); } catch (Exception e) { app.Logger.LogWarning(e, "flush failed"); }
        if (++tick % 6 != 0) continue;
        try
        {
            var now = Now();
            foreach (var kv in nonces) if (kv.Value < now) nonces.TryRemove(kv.Key, out _);
            foreach (var kv in clientPingLast) if (now - kv.Value > 120) clientPingLast.TryRemove(kv.Key, out _);
            var curMin = now / 60;
            foreach (var kv in ipMinuteCounts) if (long.Parse(kv.Key[(kv.Key.LastIndexOf('|') + 1)..]) < curMin - 1) ipMinuteCounts.TryRemove(kv.Key, out _);
            store.Maintenance();
        }
        catch (Exception e) { app.Logger.LogWarning(e, "cleanup failed"); }
    }
});
if (probeEnabled)
{
    var prober = new Prober(store, app.Logger, cfg.GetValue("ProbeTimeoutSeconds", 5), cfg.GetValue("ProbeAllowPrivate", false));
    _ = Task.Run(() => prober.RunAsync(cfg.GetValue("ProbeIntervalSeconds", 300), app.Lifetime.ApplicationStopping));
}
app.Lifetime.ApplicationStopping.Register(() =>
{
    try { store.FlushAll(true); app.Logger.LogInformation("Data flushed to disk."); }
    catch (Exception e) { app.Logger.LogError(e, "final flush failed"); }
});

// ---------- server fields shared by public + admin objects ----------
void AddFields(Dictionary<string, object?> d, ServerData s, long now)
{
    d["type"] = s.Type; d["game"] = s.Game; d["gameLabel"] = Store.LabelFor(s.Game); d["edition"] = s.Type;
    d["expRate"] = Store.RateText(s.ExpLevel, s.ExpCustom); d["expLevel"] = s.ExpLevel; d["expCustom"] = s.ExpCustom;
    d["dropRate"] = Store.RateText(s.DropLevel, s.DropCustom); d["dropLevel"] = s.DropLevel; d["dropCustom"] = s.DropCustom;
    d["website"] = s.Website; d["lomcnAdvertUrl"] = s.LomcnAdvertUrl; d["lomcnDiscussionUrl"] = s.LomcnDiscussionUrl; d["ownerName"] = s.OwnerName; d["ownerLomcnUrl"] = s.OwnerLomcnUrl;
    d["launchDate"] = Store.DateName(s.LaunchDate); d["launchedDaysAgo"] = (int)Math.Max(0, (now - s.LaunchDate) / 86400);
}

// ---------- metrics ----------
Dictionary<string, object?> ServerSummary(ServerData s, long now)
{
    lock (s)
    {
        bool online = s.LastSeen != null && now - s.LastSeen.Value <= OnlineGrace;
        long total = online ? s.CurTotal : 0, uniq = online ? s.CurUnique : 0, afk = online ? s.CurAfk : 0;
        long verified = online ? Math.Min(store.LiveVerified(s, now), total) : 0;
        var (up, down) = store.Uptime30(s, now);
        var res = new Dictionary<string, object?>
        {
            ["id"] = s.Id, ["name"] = s.Name, ["website"] = s.Website,
            ["online"] = online, ["lastSeen"] = IsoN(s.LastSeen), ["trackedSince"] = IsoN(s.TrackedSince), ["lastRestart"] = IsoN(s.LastRestart),
            ["current"] = new { total, unique = uniq, afk, active = total - afk, verified, trustScore = total == 0 ? 1.0 : R((double)verified / total, 3) },
            ["stats24h"] = store.StatsFor(s, now - 86400),
            ["uptimePct30d"] = up,
            ["restarts30d"] = (long)s.Restarts.Count(r => r >= now - 30 * 86400),
            ["_down"] = down,
            ["probe"] = s.Probe == null ? null : (object)new
            {
                statusReachable = s.Probe.StatusReachable, checkedAt = Iso(s.Probe.At),
                countMatches = s.Probe.LegacyCount == null || !online ? (bool?)null : Math.Abs(s.Probe.LegacyCount.Value - s.CurTotal) <= Math.Max(3, 0.1 * s.CurTotal)
            }
        };
        AddFields(res, s, now);
        return res;
    }
}

// ---------- public API ----------
app.UseCors();

app.MapGet("/api/types", () => Results.Json(Store.Catalogue.Select(g => new { game = g.Game, label = g.Label, folder = g.Folder, editions = g.Editions })));
app.MapGet("/api/health", () => Results.Json(new { ok = true }));

app.MapGet("/api/servers", () =>
{
    var now = Now();
    var list = store.Servers.Values.OrderBy(s => s.Id).Select(s => { var d = ServerSummary(s, now); d.Remove("_down"); return d; }).ToList();
    return Results.Json(list);
});

app.MapGet("/api/servers/{id:long}", (long id) =>
{
    var now = Now();
    if (!store.Servers.TryGetValue(id, out var s)) return Results.NotFound(new { error = "unknown server" });
    var d = ServerSummary(s, now);
    lock (s)
    {
        d["stats"] = new Dictionary<string, object> {
            ["24h"] = store.StatsFor(s, now - 86400), ["7d"] = store.StatsFor(s, now - 7 * 86400),
            ["30d"] = store.StatsFor(s, now - 30 * 86400), ["allTime"] = store.StatsFor(s, null) };
        d["downtimeMinutes30d"] = d["_down"]; d.Remove("_down");
        d["restartsTotal"] = (long)s.Restarts.Count;
        d["recentRestarts"] = s.Restarts.OrderByDescending(r => r).Take(20).Select(Iso).ToList();
        d["byHour"] = store.ByHour(s);
        d["byDayOfWeek"] = store.ByDow(s);
        d["peakTimes"] = store.PeakTimes(s, now - 30 * 86400);
    }
    return Results.Json(d);
});

app.MapGet("/api/servers/{id:long}/series", (long id, string? range) =>
{
    if (!store.Servers.TryGetValue(id, out var s)) return Results.NotFound(new { error = "unknown server" });
    lock (s) return Results.Json(store.Series(s, range, Now()));
});

app.MapGet("/api/servers/{id:long}/days", (long id) =>
{
    if (!store.Servers.TryGetValue(id, out var s)) return Results.NotFound(new { error = "unknown server" });
    lock (s) return Results.Json(store.DaysList(s));
});

app.MapGet("/api/servers/{id:long}/days/{date}", (long id, string date) =>
{
    if (!store.Servers.TryGetValue(id, out var s)) return Results.NotFound(new { error = "unknown server" });
    if (!Store.TryDayIdx(date, out var idx)) return Results.Json(new { error = "date must be yyyy-MM-dd" }, statusCode: 400);
    lock (s)
    {
        if (!s.Days.TryGetValue(idx, out var d) || (d.Samples.Count == 0 && d.Events.Count == 0)) return Results.NotFound(new { error = "no data for that day" });
        return Results.Content(store.BuildDayJson(s, d), "application/json; charset=utf-8");
    }
});

app.MapGet("/api/overview", () =>
{
    var now = Now(); long on = 0, tot = 0, uni = 0, afk = 0, n = 0;
    foreach (var s in store.Servers.Values)
        lock (s)
        {
            n++;
            if (s.LastSeen != null && now - s.LastSeen.Value <= OnlineGrace) { on++; tot += s.CurTotal; uni += s.CurUnique; afk += s.CurAfk; }
        }
    return Results.Json(new { serversOnline = on, serversTotal = n, totalPlayers = tot, uniquePlayers = uni, afkPlayers = afk });
});

// ---------- ingest: heartbeat ----------
app.MapPost("/api/ingest/heartbeat", async (HttpContext ctx) =>
{
    var h = ctx.Request.Headers;
    if (!h.TryGetValue("X-MT-Server", out var sv0) || !long.TryParse(sv0[0], out var serverId)) return Results.Json(new { error = "missing server" }, statusCode: 401);
    if (!h.TryGetValue("X-MT-Timestamp", out var tsH) || !long.TryParse(tsH[0], out var ts)) return Results.Json(new { error = "bad timestamp" }, statusCode: 401);
    if (!h.TryGetValue("X-MT-Nonce", out var nonceH) || !hexRe.IsMatch(nonceH[0] ?? "")) return Results.Json(new { error = "bad nonce" }, statusCode: 401);
    if (!h.TryGetValue("X-MT-Signature", out var sigH) || string.IsNullOrEmpty(sigH[0])) return Results.Json(new { error = "missing signature" }, statusCode: 401);
    string nonce = nonceH[0]!.ToLowerInvariant();

    var body = await ReadBody(ctx.Request, 2 * 1024 * 1024);
    if (body == null) return Results.Json(new { error = "body too large" }, statusCode: 400);

    if (!store.Servers.TryGetValue(serverId, out var sv)) return Results.Json(new { error = "unknown server" }, statusCode: 404);
    var now = Now();
    if (Math.Abs(now - ts) > 120) return Results.Json(new { error = "stale timestamp" }, statusCode: 401);

    string secret; long? lastSeen;
    lock (sv) { secret = sv.Secret; lastSeen = sv.LastSeen; }
    var msg = $"{tsH[0]}.{nonceH[0]}.{Hex(SHA256.HashData(body))}";
    var expected = Encoding.ASCII.GetBytes(Hex(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(msg))));
    var given = Encoding.ASCII.GetBytes(sigH[0]!.Trim().ToLowerInvariant());
    bool sigOk = given.Length == expected.Length && CryptographicOperations.FixedTimeEquals(given, expected);
    if (!sigOk) return Results.Json(new { error = "bad signature" }, statusCode: 401);

    if (!nonces.TryAdd($"{serverId}:{nonce}", now + 600)) return Results.Json(new { error = "replayed nonce" }, statusCode: 401);

    if (lastSeen != null && now - lastSeen.Value < minHeartbeat) return Results.Json(new { error = "too fast" }, statusCode: 429);

    HeartbeatDto? dto;
    try { dto = JsonSerializer.Deserialize<HeartbeatDto>(body, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }); }
    catch { return Results.Json(new { error = "bad body" }, statusCode: 400); }
    if (dto == null || dto.ServerId != serverId || dto.Players == null || dto.Players.Count > 5000 || dto.Players.Any(p => string.IsNullOrWhiteSpace(p.Name) || string.IsNullOrWhiteSpace(p.Ip)))
        return Results.Json(new { error = "bad body" }, statusCode: 400);
    long startedAt = dto.StartedAt?.ToUnixTimeSeconds() ?? 0;

    // hash outside the lock
    var hashed = dto.Players.Select(p => (nh: HashName(p.Name!), ih: HashIp(NormIp(p.Ip)), map: p.Map ?? "", x: p.X, y: p.Y)).ToList();

    lock (sv)
    {
        if (sv.Deleted) return Results.Json(new { error = "unknown server" }, statusCode: 404);
        var prev = sv.Roster;
        var cutoff = now - pingMaxAge;
        lastSeen = sv.LastSeen;

        bool hadPrev = sv.LastStartedAt != null;
        bool restart = hadPrev && (sv.LastStartedAt != startedAt || (sv.LastSeq != null && dto.Seq < sv.LastSeq));
        if (restart)
        {
            sv.Restarts.Add(now); sv.LastRestart = now;
            store.AddEvent(sv, now, "restart", $"Server restarted (seq {dto.Seq})");
        }
        if (lastSeen != null && now - lastSeen.Value > OnlineGrace)
        {
            double mins = (now - lastSeen.Value) / 60.0;
            sv.Downtime.Add((now, mins));
            store.AddEvent(sv, lastSeen.Value, "down", $"No heartbeat for {R(mins)} min");
            store.AddEvent(sv, now, "up", "Heartbeat received again");
        }

        var entries = new Dictionary<string, RosterEntry>();
        int afk = 0, verified = 0;
        var ipSet = new HashSet<string>();
        foreach (var (nh, ih, map, x, y) in hashed)
        {
            long since = now;
            if (prev.TryGetValue(nh, out var pv) && pv.Map == map && pv.X == x && pv.Y == y) since = pv.Since;
            entries[nh] = new RosterEntry { Ip = ih, Map = map, X = x, Y = y, Since = since };
            ipSet.Add(ih);
            if (now - since >= afkMinutes * 60L) afk++;
            if (sv.Pings.TryGetValue(nh + "|" + ih, out var pt) && pt >= cutoff) verified++;
        }
        int total = dto.Players.Count;
        sv.Roster = entries;
        store.AddSample(sv, now, total, ipSet.Count, afk, verified);
        sv.LastSeen = now; sv.LastSeq = dto.Seq; sv.LastStartedAt = startedAt; sv.GameVersion = dto.GameVersion;
        sv.CurTotal = total; sv.CurUnique = ipSet.Count; sv.CurAfk = afk; sv.TrackedSince ??= now;
        sv.MetaDirty = true; sv.StateDirty = true;
    }
    return Results.Json(new { ok = true, intervalSeconds = hbInterval });
});

// ---------- ingest: client ping ----------
app.MapPost("/api/ingest/client", async (HttpContext ctx) =>
{
    var body = await ReadBody(ctx.Request, 2048);
    if (body == null) return Results.Json(new { error = "body too large" }, statusCode: 400);
    ClientPingDto? dto;
    try { dto = JsonSerializer.Deserialize<ClientPingDto>(body, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }); }
    catch { return Results.Json(new { error = "bad body" }, statusCode: 400); }
    if (dto == null || string.IsNullOrWhiteSpace(dto.Name) || dto.Name.Length > 64) return Results.Json(new { error = "bad body" }, statusCode: 400);

    var ip = SourceIp(ctx);
    var now = Now();
    var minuteKey = $"{ip}|{now / 60}";
    if (ipMinuteCounts.AddOrUpdate(minuteKey, 1, (_, v) => v + 1) > 120) return Results.Json(new { error = "rate limited" }, statusCode: 429);

    if (!store.Servers.TryGetValue(dto.ServerId, out var sv)) return Results.Json(new { error = "unknown server" }, statusCode: 404);

    var nh = HashName(dto.Name); var ih = HashIp(ip);
    var key = $"{dto.ServerId}|{ih}|{nh}";
    while (true)
    {
        if (!clientPingLast.TryGetValue(key, out var lastTs)) { if (clientPingLast.TryAdd(key, now)) break; continue; }
        if (now - lastTs < minClientPing) return Results.Json(new { error = "rate limited" }, statusCode: 429);
        if (clientPingLast.TryUpdate(key, now, lastTs)) break;
    }

    lock (sv)
    {
        sv.Pings[nh + "|" + ih] = now; sv.StateDirty = true;
        // refresh verified count on the latest sample if this ping matches the current roster
        if (sv.Roster.TryGetValue(nh, out var re) && re.Ip == ih)
            store.SetLastVerified(sv, store.LiveVerified(sv, now));
    }
    return Results.Json(new { ok = true });
});

// ---------- admin ----------
string NewSecret() => Hex(RandomNumberGenerator.GetBytes(32));

app.MapPost("/api/admin/servers", async (HttpContext ctx) =>
{
    if (!AdminOk(ctx.Request)) return Results.Json(new { error = "unauthorized" }, statusCode: 401);
    var body = await ReadBody(ctx.Request, 16 * 1024);
    RegisterDto? dto = null;
    try { if (body != null) dto = JsonSerializer.Deserialize<RegisterDto>(body, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }); } catch { }
    if (dto == null || string.IsNullOrWhiteSpace(dto.Name) || dto.Name.Length > 100) return Results.Json(new { error = "name required" }, statusCode: 400);
    if (ValidateConn(dto) is string connErr0) return Results.Json(new { error = connErr0 }, statusCode: 400);
    var ge = Store.ResolveGame(dto.Game, dto.Edition, dto.Type);
    if (ge == null) return Results.Json(new { error = "unknown game/edition. Valid: " + string.Join("; ", Store.Catalogue.Select(g => g.Game + " (" + string.Join(", ", g.Editions) + ")")) }, statusCode: 400);
    var secret = NewSecret();
    long? launch = null;
    if (!string.IsNullOrWhiteSpace(dto.LaunchDate)) { launch = Store.ParseDate(dto.LaunchDate); if (launch == null) return Results.Json(new { error = "launchDate must be yyyy-MM-dd" }, statusCode: 400); }
    var exp = Store.NormRate(dto.ExpLevel, dto.ExpCustom, dto.ExpRate);
    if (exp == null) return Results.Json(new { error = "expLevel must be Low, Medium, High or Custom (Custom needs expCustom)" }, statusCode: 400);
    var drop = Store.NormRate(dto.DropLevel, dto.DropCustom, null);
    if (drop == null) return Results.Json(new { error = "dropLevel must be Low, Medium, High or Custom (Custom needs dropCustom)" }, statusCode: 400);
    var sv = store.Create(dto.Name, ge.Value.Game, ge.Value.Edition, dto.Website, launch, exp.Value, drop.Value, secret, false, dto.Host?.Trim(), dto.StatusPort, dto.UcPort, LinkArr(dto)!.Select(x => x ?? "").ToArray());
    return Results.Json(new { id = sv.Id, secret });
});

Dictionary<string, object?> AdminObj(ServerData s, long now)
{
    var d = new Dictionary<string, object?> { ["id"] = s.Id, ["name"] = s.Name, ["website"] = s.Website, ["createdAt"] = Iso(s.CreatedAt),
        ["lastSeen"] = IsoN(s.LastSeen), ["online"] = s.LastSeen != null && now - s.LastSeen.Value <= OnlineGrace, ["demo"] = s.Demo,
        ["host"] = s.Host, ["statusPort"] = s.StatusPort, ["ucPort"] = s.UcPort,
        ["probe"] = s.Probe == null ? null : new { at = Iso(s.Probe.At), statusReachable = s.Probe.StatusReachable, latencyMs = s.Probe.LatencyMs, ucReachable = s.Probe.UcReachable, legacyCount = s.Probe.LegacyCount } };
    AddFields(d, s, now); return d;
}

app.MapGet("/api/admin/servers", (HttpContext ctx) =>
{
    if (!AdminOk(ctx.Request)) return Results.Json(new { error = "unauthorized" }, statusCode: 401);
    var now = Now();
    return Results.Json(store.Servers.Values.OrderBy(s => s.Id).Select(s => AdminObj(s, now)).ToList());
});


// absolute http(s) URL, <= 300 chars, no credentials; lomcn=true also restricts the host. "" clears. Returns error text or null.
string? CheckUrl(string? v, string field, bool lomcn)
{
    if (v == null) return null;
    v = v.Trim(); if (v == "") return null;
    if (v.Length > 300) return $"{field} is too long (max 300 characters)";
    if (!Uri.TryCreate(v, UriKind.Absolute, out var u) || (u.Scheme != Uri.UriSchemeHttp && u.Scheme != Uri.UriSchemeHttps)) return $"{field} must be an absolute http or https URL";
    if (!string.IsNullOrEmpty(u.UserInfo)) return $"{field} must not contain credentials";
    if (lomcn && !allowedLinkHosts.Contains(u.Host.ToLowerInvariant())) return $"{field} must be on one of: {string.Join(", ", allowedLinkHosts)}";
    return null;
}
string? ValidateLinks(RegisterDto dto) =>
    CheckUrl(dto.Website, "website", false) ?? CheckUrl(dto.LomcnAdvertUrl, "lomcnAdvertUrl", true) ?? CheckUrl(dto.LomcnDiscussionUrl, "lomcnDiscussionUrl", true)
    ?? CheckUrl(dto.OwnerLomcnUrl, "ownerLomcnUrl", true) ?? (dto.OwnerName != null && dto.OwnerName.Trim().Length > 60 ? "ownerName is too long (max 60 characters)" : null);
string?[] LinkArr(RegisterDto dto) => new[] { dto.LomcnAdvertUrl?.Trim(), dto.LomcnDiscussionUrl?.Trim(), dto.OwnerName == null ? null : new string(dto.OwnerName.Where(c => !char.IsControl(c)).ToArray()).Trim(), dto.OwnerLomcnUrl?.Trim() };

// returns error text or null; host "" clears
string? ValidateConn(RegisterDto dto)
{
    if (ValidateLinks(dto) is string linkErr) return linkErr;
    if (dto.Host != null)
    {
        var h = dto.Host.Trim();
        if (h.Length > 253 || (h != "" && !IPAddress.TryParse(h, out _) && Uri.CheckHostName(h) != UriHostNameType.Dns)) return "host must be an IP address or a hostname";
    }
    if (dto.StatusPort is < 1 or > 65535) return "statusPort must be 1-65535";
    if (dto.UcPort is < 1 or > 65535) return "ucPort must be 1-65535";
    return null;
}

async Task<IResult> EditServer(HttpContext ctx, long id)
{
    if (!AdminOk(ctx.Request)) return Results.Json(new { error = "unauthorized" }, statusCode: 401);
    var body = await ReadBody(ctx.Request, 16 * 1024);
    RegisterDto? dto = null;
    try { if (body != null) dto = JsonSerializer.Deserialize<RegisterDto>(body, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }); } catch { }
    if (dto == null) return Results.Json(new { error = "bad body" }, statusCode: 400);
    if (!store.Servers.TryGetValue(id, out var cur)) return Results.Json(new { error = "unknown server" }, statusCode: 404);
    if (ValidateConn(dto) is string connErr) return Results.Json(new { error = connErr }, statusCode: 400);
    if (dto.Name != null && (string.IsNullOrWhiteSpace(dto.Name) || dto.Name.Length > 100)) return Results.Json(new { error = "name required" }, statusCode: 400);
    string? game = null, edition = null;
    if (dto.Game != null || dto.Edition != null || dto.Type != null)
    {
        (string, string)? ge = dto.Type != null && dto.Game == null ? Store.ResolveGame(null, null, dto.Type) : Store.ResolveGame(dto.Game ?? cur.Game, dto.Edition, null);
        if (ge == null) return Results.Json(new { error = "unknown game/edition" }, statusCode: 400);
        game = ge.Value.Item1; edition = ge.Value.Item2;
    }
    long? launch = null;
    if (dto.LaunchDate != null) { launch = Store.ParseDate(dto.LaunchDate); if (launch == null) return Results.Json(new { error = "launchDate must be yyyy-MM-dd" }, statusCode: 400); }
    (string, string)? exp = null, drop = null;
    if (dto.ExpLevel != null || dto.ExpCustom != null || dto.ExpRate != null) { exp = Store.NormRate(dto.ExpLevel, dto.ExpCustom, dto.ExpRate); if (exp == null) return Results.Json(new { error = "expLevel must be Low, Medium, High or Custom (Custom needs expCustom)" }, statusCode: 400); }
    if (dto.DropLevel != null || dto.DropCustom != null) { drop = Store.NormRate(dto.DropLevel, dto.DropCustom, null); if (drop == null) return Results.Json(new { error = "dropLevel must be Low, Medium, High or Custom (Custom needs dropCustom)" }, statusCode: 400); }
    try { if (!store.Update(id, dto.Name, game, edition, dto.Website, launch, exp, drop, dto.Host?.Trim(), dto.StatusPort, dto.UcPort, LinkArr(dto))) return Results.Json(new { error = "unknown server" }, statusCode: 404); }
    catch (Exception e) { app.Logger.LogError(e, "edit failed"); return Results.Json(new { error = "could not update (folder in use?)" }, statusCode: 500); }
    return Results.Json(AdminObj(cur, Now()));
}
app.MapPatch("/api/admin/servers/{id:long}", EditServer);
app.MapPut("/api/admin/servers/{id:long}", EditServer);
app.MapPost("/api/admin/servers/{id:long}/rotate-secret", (HttpContext ctx, long id) =>
{
    if (!AdminOk(ctx.Request)) return Results.Json(new { error = "unauthorized" }, statusCode: 401);
    var secret = NewSecret();
    if (!store.Rotate(id, secret)) return Results.Json(new { error = "unknown server" }, statusCode: 404);
    return Results.Json(new { secret });
});

app.MapDelete("/api/admin/servers/{id:long}", (HttpContext ctx, long id) =>
{
    if (!AdminOk(ctx.Request)) return Results.Json(new { error = "unauthorized" }, statusCode: 401);
    if (!store.Delete(id)) return Results.Json(new { error = "unknown server" }, statusCode: 404);
    return Results.Json(new { ok = true });
});

app.UseDefaultFiles();
app.UseStaticFiles();
app.Run();

// ---------- DTOs ----------
class HeartbeatDto
{
    public long ServerId { get; set; }
    public long Seq { get; set; }
    public DateTimeOffset? StartedAt { get; set; }
    public long UptimeSeconds { get; set; }
    public string? GameType { get; set; }
    public string? GameVersion { get; set; }
    public int PlayerCount { get; set; }
    public List<PlayerDto>? Players { get; set; }
}
class PlayerDto
{
    public string? Name { get; set; }
    public string? Ip { get; set; }
    public string? Map { get; set; }
    public int X { get; set; }
    public int Y { get; set; }
    public long OnlineSeconds { get; set; }
    public int? Level { get; set; }
    [JsonPropertyName("class")] public string? Class { get; set; }
}
class ClientPingDto
{
    public long ServerId { get; set; }
    public string? Name { get; set; }
    public string? Map { get; set; }
    public int X { get; set; }
    public int Y { get; set; }
    public string? ClientVersion { get; set; }
}
class RegisterDto
{
    public string? Name { get; set; }
    public string? Type { get; set; }
    public string? Game { get; set; }
    public string? Edition { get; set; }
    public string? LaunchDate { get; set; }
    public string? LomcnAdvertUrl { get; set; }
    public string? LomcnDiscussionUrl { get; set; }
    public string? OwnerName { get; set; }
    public string? OwnerLomcnUrl { get; set; }
    public string? Host { get; set; }
    public int? StatusPort { get; set; }
    public int? UcPort { get; set; }
    public string? ExpLevel { get; set; }
    public string? ExpCustom { get; set; }
    public string? DropLevel { get; set; }
    public string? DropCustom { get; set; }
    public string? ExpRate { get; set; }
    public string? Website { get; set; }
}
