using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

/// <summary>
/// File based storage: data/system.json, data/Mir2|Mir3/&lt;Server&gt;/{server.json,state.json,Logs/yyyy-MM-dd.json}.
/// Everything is held in memory; dirty files are flushed periodically (and on shutdown) with atomic writes.
/// </summary>
public struct Sample { public long T; public int Total, Unique, Afk, Verified; }
public sealed class Ev { public long T; public string Type = ""; public string Detail = ""; }
public sealed class RosterEntry { public string Ip = "", Map = ""; public int X, Y; public long Since; }

public sealed class DayAgg
{
    public int Count; public long SumTotal, SumUnique, SumAfk; public int MaxTotal, MaxUnique, MinUnique; public long PeakAt; public int PeakAtTotal;
    public int[] HCount = new int[24], HMaxU = new int[24]; public long[] HSumT = new long[24], HSumU = new long[24];
}

public sealed class DayData
{
    public long Idx; public List<Sample> Samples = new(); public List<Ev> Events = new(); public bool Dirty; public DayAgg? Agg;
}

public sealed class ProbeResult { public long At; public bool StatusReachable, UcReachable; public int? LatencyMs, LegacyCount; }

public sealed class ServerData
{
    public long Id; public string Name = "", Game = "Mir2", Type = "Crystal" /* = edition */, ExpRate = "", Website = "", Secret = "";
    public long LaunchDate; public string ExpLevel = "Medium", ExpCustom = "", DropLevel = "Medium", DropCustom = ""; public bool Demo;
    public string LomcnAdvertUrl = "", LomcnDiscussionUrl = "", OwnerName = "", OwnerLomcnUrl = ""; public string Host = ""; public int StatusPort = 7000, UcPort = 3000; public ProbeResult? Probe;
    public long CreatedAt; public long? TrackedSince, LastSeen, LastSeq, LastStartedAt, LastRestart;
    public string? GameVersion; public int CurTotal, CurUnique, CurAfk;
    public List<long> Restarts = new(); public List<(long ts, double minutes)> Downtime = new();
    public Dictionary<string, RosterEntry> Roster = new(); public Dictionary<string, long> Pings = new();
    public SortedDictionary<long, DayData> Days = new();
    public string Dir = ""; public bool MetaDirty, StateDirty, Deleted; public long LastStateSave;
}

public sealed class Store
{
    /// <summary>Single source of truth: game family -> label, data folder, editions (first = default). Order = display order.</summary>
    public static readonly (string Game, string Label, string Folder, string[] Editions)[] Catalogue =
    {
        ("Mir1", "Mir 1", "Mir1", new[] { "Carbon" }),
        ("Mir2", "Mir 2", "Mir2", new[] { "Crystal", "Heroes" }),
        ("Mir3", "Mir 3", "Mir3", new[] { "Zircon", "3.55", "Xtreme" }),
        ("Mir3D", "Mir 3D", "Mir3D", new[] { "Official" }),
        ("Mir4", "Mir 4", "Mir4", new[] { "Topaz" }),
        ("Woool", "Woool", "Woool", new[] { "Onyx" }),
    };
    static bool Eq(string? a, string? b) => string.Equals(a?.Trim(), b?.Trim(), StringComparison.OrdinalIgnoreCase);
    /// <summary>Resolve (game, edition) from the new fields and/or the legacy "type" (an edition or game name). Null if unknown.</summary>
    public static (string Game, string Edition)? ResolveGame(string? game, string? edition, string? legacyType = null)
    {
        if (!string.IsNullOrWhiteSpace(game))
        {
            var g = Catalogue.Where(c => Eq(c.Game, game) || Eq(c.Label, game)).Select(c => ((string, string, string, string[])?)c).FirstOrDefault();
            if (g == null) return null;
            if (string.IsNullOrWhiteSpace(edition)) return (g.Value.Item1, g.Value.Item4[0]);
            var e = g.Value.Item4.FirstOrDefault(x => Eq(x, edition));
            return e == null ? null : (g.Value.Item1, e);
        }
        var t = !string.IsNullOrWhiteSpace(legacyType) ? legacyType : edition;
        if (string.IsNullOrWhiteSpace(t)) return null;
        foreach (var c in Catalogue) { var e = c.Editions.FirstOrDefault(x => Eq(x, t)); if (e != null) return (c.Game, e); }
        foreach (var c in Catalogue) if (Eq(c.Game, t)) return (c.Game, c.Editions[0]);
        return null;
    }
    public static string FolderFor(string game) => Catalogue.First(g => g.Game == game).Folder;
    public static string LabelFor(string game) => Catalogue.First(g => g.Game == game).Label;
    /// <summary>Seconds after the last heartbeat before a server counts as offline (2 x interval + 60); set by Program at startup.</summary>
    public static int OnlineGrace = 660;
    public readonly string Root; public readonly string Pepper;
    readonly ILogger log; readonly int pingMaxAge; readonly int retentionDays;
    public readonly ConcurrentDictionary<long, ServerData> Servers = new();
    readonly object globalLock = new(), flushLock = new();
    long nextServerId = 1;
    string pepperFromFile = "";

    static readonly JsonSerializerOptions Compact = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.Never };
    static readonly JsonSerializerOptions Pretty = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, WriteIndented = true };
    static readonly JsonSerializerOptions Loose = new() { PropertyNameCaseInsensitive = true };
    public static long Now() => DateTimeOffset.UtcNow.ToUnixTimeSeconds();
    public static string Iso(long ts) => DateTimeOffset.FromUnixTimeSeconds(ts).UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
    public static string? IsoN(long? ts) => ts == null ? null : Iso(ts.Value);
    static long? ParseIso(string? s) => !string.IsNullOrWhiteSpace(s) && DateTimeOffset.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var d) ? d.ToUnixTimeSeconds() : null;
    public static long DayIdx(long t) => Math.DivRem(t, 86400, out var r) - (r < 0 ? 1 : 0);
    public static string DayName(long idx) => DateTime.UnixEpoch.AddDays(idx).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    public static bool TryDayIdx(string s, out long idx)
    {
        idx = 0;
        if (!DateTime.TryParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var d)) return false;
        idx = (long)(d.Date - DateTime.UnixEpoch).TotalDays; return true;
    }
    public static readonly string[] Levels = { "Low", "Medium", "High", "Custom" };
    public static string RateText(string level, string custom) => level == "Custom" ? custom : level;
    public static string DateName(long unix) => Iso(unix)[..10];
    public static long? ParseDate(string? s) => TryDayIdx(s?.Trim() ?? "", out var i) ? i * 86400 : null;
    /// <summary>Normalise a level/custom pair; legacy free text (no level) becomes Custom. Null when the level is unknown.</summary>
    public static (string, string)? NormRate(string? level, string? custom, string? legacy)
    {
        custom = (custom ?? "").Trim();
        if (string.IsNullOrWhiteSpace(level))
        {
            if (!string.IsNullOrWhiteSpace(legacy)) { var l = Levels.FirstOrDefault(x => x != "Custom" && Eq(x, legacy)); return l != null ? (l, "") : ("Custom", legacy.Trim()); }
            return ("Medium", "");
        }
        var lv = Levels.FirstOrDefault(x => Eq(x, level)); if (lv == null) return null;
        if (lv == "Custom") { if (custom == "") custom = (legacy ?? "").Trim(); return custom == "" ? null : ("Custom", custom.Length > 40 ? custom[..40] : custom); }
        return (lv, "");
    }
    static double R(double v, int d = 1) => Math.Round(v, d, MidpointRounding.AwayFromZero);

    // ---------------------------------------------------------------- load
    public Store(string root, string? configPepper, int pingMaxAgeSeconds, int retention, ILogger logger)
    {
        Root = root; log = logger; pingMaxAge = pingMaxAgeSeconds; retentionDays = retention;
        Directory.CreateDirectory(root);
        var sysPath = Path.Combine(root, "system.json");
        string? filePepper = null;
        if (File.Exists(sysPath))
        {
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(sysPath));
                if (doc.RootElement.TryGetProperty("pepper", out var p)) filePepper = p.GetString();
                if (doc.RootElement.TryGetProperty("nextServerId", out var n) && n.TryGetInt64(out var ni)) nextServerId = Math.Max(1, ni);
            }
            catch (Exception e) { log.LogError(e, "system.json is unreadable; refusing to continue silently with a new pepper. Fix or remove {P}", sysPath); throw; }
        }
        pepperFromFile = filePepper ?? "";
        if (!string.IsNullOrWhiteSpace(configPepper)) Pepper = configPepper;
        else if (!string.IsNullOrWhiteSpace(pepperFromFile)) Pepper = pepperFromFile;
        else { Pepper = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32)).ToLowerInvariant(); pepperFromFile = Pepper; log.LogInformation("Generated and persisted a new Pepper in system.json."); }

        foreach (var typeDir in Catalogue.Select(g => g.Folder))
        {
            var td = Path.Combine(root, typeDir);
            if (!Directory.Exists(td)) continue;
            foreach (var dir in Directory.GetDirectories(td))
            {
                try { LoadServer(dir); } catch (Exception e) { log.LogError(e, "Skipping server folder {D}", dir); }
            }
        }
        if (Servers.Count > 0) nextServerId = Math.Max(nextServerId, Servers.Keys.Max() + 1);
        SaveSystem();
        log.LogInformation("Loaded {N} server(s) from {R}", Servers.Count, root);
    }

    void SaveSystem()
    {
        long next; lock (globalLock) next = nextServerId;
        WriteAtomic(Path.Combine(Root, "system.json"), JsonSerializer.Serialize(new { pepper = pepperFromFile, nextServerId = next }, Pretty));
    }

    sealed class ProbeDto { public string? At { get; set; } public bool StatusReachable { get; set; } public bool UcReachable { get; set; } public int? LatencyMs { get; set; } public int? LegacyCount { get; set; } }
    sealed class DownDto { public string? Ts { get; set; } public double Minutes { get; set; } }
    sealed class CurDto { public int Total { get; set; } public int Unique { get; set; } public int Afk { get; set; } }
    sealed class ServerFile
    {
        public long Id { get; set; } public string? Name { get; set; } public string? Type { get; set; } public string? Game { get; set; } public string? Edition { get; set; } public string? LaunchDate { get; set; } public string? ExpLevel { get; set; } public string? ExpCustom { get; set; } public string? DropLevel { get; set; } public string? DropCustom { get; set; } public bool Demo { get; set; } public string? LomcnAdvertUrl { get; set; } public string? LomcnDiscussionUrl { get; set; } public string? OwnerName { get; set; } public string? OwnerLomcnUrl { get; set; } public string? Host { get; set; } public int? StatusPort { get; set; } public int? UcPort { get; set; } public ProbeDto? Probe { get; set; } public string? ExpRate { get; set; } public string? Website { get; set; }
        public string? Secret { get; set; } public string? CreatedAt { get; set; } public string? TrackedSince { get; set; } public string? LastSeen { get; set; }
        public long? LastSeq { get; set; } public string? LastStartedAt { get; set; } public string? LastRestart { get; set; } public string? GameVersion { get; set; }
        public List<string>? Restarts { get; set; } public List<DownDto>? Downtime { get; set; } public CurDto? Current { get; set; }
    }
    sealed class StateRoster { public string? NameHash { get; set; } public string? IpHash { get; set; } public string? Map { get; set; } public int X { get; set; } public int Y { get; set; } public long Since { get; set; } }
    sealed class StatePing { public string? NameHash { get; set; } public string? IpHash { get; set; } public long Ts { get; set; } }
    sealed class StateFile { public List<StateRoster>? Roster { get; set; } public List<StatePing>? Pings { get; set; } }
    sealed class SampleDto { public string? T { get; set; } public int Total { get; set; } public int Unique { get; set; } public int Afk { get; set; } public int Verified { get; set; } }
    sealed class EvDto { public string? T { get; set; } public string? Type { get; set; } public string? Detail { get; set; } }
    sealed class DayFile { public List<SampleDto>? Samples { get; set; } public List<EvDto>? Events { get; set; } }

    void LoadServer(string dir)
    {
        var sp = Path.Combine(dir, "server.json");
        if (!File.Exists(sp)) return;
        var f = JsonSerializer.Deserialize<ServerFile>(File.ReadAllText(sp), Loose);
        if (f == null || f.Id <= 0 || string.IsNullOrEmpty(f.Secret)) { log.LogWarning("Invalid server.json in {D}", dir); return; }
        if (Servers.ContainsKey(f.Id)) { log.LogWarning("Duplicate server id {I} in {D}; skipped", f.Id, dir); return; }
        var ge = ResolveGame(f.Game, f.Edition, f.Type) ?? ("Mir2", "Crystal");
        var sv = new ServerData
        {
            Id = f.Id, Name = f.Name ?? "", Game = ge.Game, Type = ge.Edition, Host = f.Host ?? "", LomcnAdvertUrl = f.LomcnAdvertUrl ?? "", LomcnDiscussionUrl = f.LomcnDiscussionUrl ?? "", OwnerName = f.OwnerName ?? "", OwnerLomcnUrl = f.OwnerLomcnUrl ?? "", StatusPort = f.StatusPort is >= 1 and <= 65535 ? f.StatusPort.Value : 7000, UcPort = f.UcPort is >= 1 and <= 65535 ? f.UcPort.Value : 3000,
            Website = f.Website ?? "", Secret = f.Secret, CreatedAt = ParseIso(f.CreatedAt) ?? Now(), Demo = f.Demo,
            TrackedSince = ParseIso(f.TrackedSince), LastSeen = ParseIso(f.LastSeen), LastSeq = f.LastSeq, LastStartedAt = ParseIso(f.LastStartedAt),
            LastRestart = ParseIso(f.LastRestart), GameVersion = f.GameVersion, Dir = dir,
            CurTotal = f.Current?.Total ?? 0, CurUnique = f.Current?.Unique ?? 0, CurAfk = f.Current?.Afk ?? 0
        };
        var er = NormRate(f.ExpLevel, f.ExpCustom, f.ExpRate) ?? ("Medium", ""); sv.ExpLevel = er.Item1; sv.ExpCustom = er.Item2;
        var dr = NormRate(f.DropLevel, f.DropCustom, null) ?? ("Medium", ""); sv.DropLevel = dr.Item1; sv.DropCustom = dr.Item2;
        if (f.Probe != null && ParseIso(f.Probe.At) is long pat) sv.Probe = new ProbeResult { At = pat, StatusReachable = f.Probe.StatusReachable, UcReachable = f.Probe.UcReachable, LatencyMs = f.Probe.LatencyMs, LegacyCount = f.Probe.LegacyCount };
        sv.LaunchDate = ParseDate(f.LaunchDate) ?? DayIdx(sv.CreatedAt) * 86400;
        foreach (var r in f.Restarts ?? new()) { var t = ParseIso(r); if (t != null) sv.Restarts.Add(t.Value); }
        sv.Restarts.Sort();
        foreach (var d in f.Downtime ?? new()) { var t = ParseIso(d.Ts); if (t != null) sv.Downtime.Add((t.Value, d.Minutes)); }

        var stp = Path.Combine(dir, "state.json");
        if (File.Exists(stp))
        {
            try
            {
                var st = JsonSerializer.Deserialize<StateFile>(File.ReadAllText(stp), Loose);
                foreach (var r in st?.Roster ?? new()) if (r.NameHash != null && r.IpHash != null) sv.Roster[r.NameHash] = new RosterEntry { Ip = r.IpHash, Map = r.Map ?? "", X = r.X, Y = r.Y, Since = r.Since };
                foreach (var p in st?.Pings ?? new()) if (p.NameHash != null && p.IpHash != null) sv.Pings[p.NameHash + "|" + p.IpHash] = p.Ts;
            }
            catch (Exception e) { log.LogWarning(e, "Ignoring unreadable {F}", stp); }
        }

        var logs = Path.Combine(dir, "Logs");
        if (Directory.Exists(logs))
            foreach (var file in Directory.GetFiles(logs, "*.json"))
            {
                try
                {
                    if (!TryDayIdx(Path.GetFileNameWithoutExtension(file), out var idx)) continue;
                    var df = JsonSerializer.Deserialize<DayFile>(File.ReadAllText(file), Loose);
                    if (df == null) continue;
                    var day = new DayData { Idx = idx };
                    foreach (var s in df.Samples ?? new())
                    {
                        var t = ParseIso(s.T); if (t == null) continue;
                        day.Samples.Add(new Sample { T = t.Value, Total = s.Total, Unique = s.Unique, Afk = s.Afk, Verified = s.Verified });
                    }
                    day.Samples.Sort((a, b) => a.T.CompareTo(b.T));
                    foreach (var e in df.Events ?? new()) { var t = ParseIso(e.T); if (t != null) day.Events.Add(new Ev { T = t.Value, Type = e.Type ?? "", Detail = e.Detail ?? "" }); }
                    sv.Days[idx] = day;
                }
                catch (Exception e) { log.LogWarning(e, "Skipping corrupt day file {F}", file); }
            }
        Servers[sv.Id] = sv;
    }

    // ---------------------------------------------------------------- writing
    static void WriteAtomic(string path, string content)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, content, new UTF8Encoding(false));
        File.Move(tmp, path, true);
    }

    string BuildServerJson(ServerData sv) => JsonSerializer.Serialize(new
    {
        id = sv.Id, name = sv.Name, game = sv.Game, edition = sv.Type, launchDate = DateName(sv.LaunchDate), expRate = RateText(sv.ExpLevel, sv.ExpCustom), expLevel = sv.ExpLevel, expCustom = sv.ExpCustom,
        dropRate = RateText(sv.DropLevel, sv.DropCustom), dropLevel = sv.DropLevel, dropCustom = sv.DropCustom, demo = sv.Demo, lomcnAdvertUrl = sv.LomcnAdvertUrl, lomcnDiscussionUrl = sv.LomcnDiscussionUrl, ownerName = sv.OwnerName, ownerLomcnUrl = sv.OwnerLomcnUrl, host = sv.Host, statusPort = sv.StatusPort, ucPort = sv.UcPort,
        probe = sv.Probe == null ? null : new { at = Iso(sv.Probe.At), statusReachable = sv.Probe.StatusReachable, latencyMs = sv.Probe.LatencyMs, ucReachable = sv.Probe.UcReachable, legacyCount = sv.Probe.LegacyCount }, website = sv.Website, secret = sv.Secret,
        createdAt = Iso(sv.CreatedAt), trackedSince = IsoN(sv.TrackedSince), lastSeen = IsoN(sv.LastSeen), lastSeq = sv.LastSeq,
        lastStartedAt = IsoN(sv.LastStartedAt), lastRestart = IsoN(sv.LastRestart), gameVersion = sv.GameVersion,
        restarts = sv.Restarts.Select(Iso).ToList(),
        downtime = sv.Downtime.Select(d => new { ts = Iso(d.ts), minutes = d.minutes }).ToList(),
        current = new { total = sv.CurTotal, unique = sv.CurUnique, afk = sv.CurAfk }
    }, Pretty);

    string BuildStateJson(ServerData sv) => JsonSerializer.Serialize(new
    {
        savedAt = Iso(Now()),
        roster = sv.Roster.Select(r => new { nameHash = r.Key, ipHash = r.Value.Ip, map = r.Value.Map, x = r.Value.X, y = r.Value.Y, since = r.Value.Since }).ToList(),
        pings = sv.Pings.Select(p => { var i = p.Key.IndexOf('|'); return new { nameHash = p.Key[..i], ipHash = p.Key[(i + 1)..], ts = p.Value }; }).ToList()
    }, Compact);

    /// <summary>The full day document (same content as the day file). Caller holds lock(sv).</summary>
    public string BuildDayJson(ServerData sv, DayData d)
    {
        var sb = new StringBuilder(d.Samples.Count * 90 + 512);
        sb.Append("{\n\"date\":").Append(JsonSerializer.Serialize(DayName(d.Idx)))
          .Append(",\"serverId\":").Append(sv.Id).Append(",\"serverName\":").Append(JsonSerializer.Serialize(sv.Name)).Append(",\n\"summary\":");
        var a = Agg(d);
        sb.Append(JsonSerializer.Serialize(new
        {
            peakTotal = a.MaxTotal, peakUnique = a.MaxUnique, avgTotal = Avg(a.SumTotal, a.Count), avgUnique = Avg(a.SumUnique, a.Count), minUnique = a.MinUnique,
            peakAt = a.Count > 0 ? Iso(a.PeakAt) : null, afkAvg = Avg(a.SumAfk, a.Count), samples = a.Count,
            restarts = d.Events.Count(e => e.Type == "restart"), downtimeMinutes = DayDowntime(sv, d.Idx)
        }, Compact));
        sb.Append(",\n\"samples\":[");
        for (int i = 0; i < d.Samples.Count; i++)
        {
            var s = d.Samples[i];
            sb.Append(i == 0 ? "\n" : ",\n").Append("{\"t\":\"").Append(Iso(s.T)).Append("\",\"total\":").Append(s.Total).Append(",\"unique\":").Append(s.Unique)
              .Append(",\"afk\":").Append(s.Afk).Append(",\"active\":").Append(s.Total - s.Afk).Append(",\"verified\":").Append(s.Verified).Append('}');
        }
        sb.Append("\n],\n\"events\":[");
        for (int i = 0; i < d.Events.Count; i++)
            sb.Append(i == 0 ? "\n" : ",\n").Append(JsonSerializer.Serialize(new { t = Iso(d.Events[i].T), type = d.Events[i].Type, detail = d.Events[i].Detail }, Compact));
        sb.Append("\n]\n}\n");
        return sb.ToString();
    }

    public void FlushAll(bool final)
    {
        lock (flushLock)
        {
            var now = Now();
            foreach (var sv in Servers.Values)
            {
                var writes = new List<(string path, string content, Action fail)>();
                lock (sv)
                {
                    if (sv.Deleted) continue;
                    if (sv.MetaDirty) { sv.MetaDirty = false; writes.Add((Path.Combine(sv.Dir, "server.json"), BuildServerJson(sv), () => { lock (sv) sv.MetaDirty = true; })); }
                    if (sv.StateDirty && (final || now - sv.LastStateSave >= 30)) { sv.StateDirty = false; sv.LastStateSave = now; writes.Add((Path.Combine(sv.Dir, "state.json"), BuildStateJson(sv), () => { lock (sv) sv.StateDirty = true; })); }
                    foreach (var d in sv.Days.Values)
                        if (d.Dirty) { d.Dirty = false; var dd = d; writes.Add((Path.Combine(sv.Dir, "Logs", DayName(d.Idx) + ".json"), BuildDayJson(sv, d), () => { lock (sv) dd.Dirty = true; })); }
                }
                foreach (var (path, content, fail) in writes)
                {
                    try { WriteAtomic(path, content); }
                    catch (Exception e) { fail(); log.LogWarning(e, "Failed to write {P}", path); }
                }
            }
        }
    }

    public void Maintenance()
    {
        var now = Now();
        foreach (var sv in Servers.Values)
            lock (sv)
            {
                foreach (var k in sv.Pings.Where(p => now - p.Value > 86400).Select(p => p.Key).ToList()) sv.Pings.Remove(k);
                if (retentionDays > 0)
                {
                    var cutoff = DayIdx(now) - retentionDays;
                    foreach (var k in sv.Days.Keys.Where(k => k < cutoff).ToList()) { if (!sv.Days[k].Dirty) sv.Days.Remove(k); }
                }
            }
    }

    // ---------------------------------------------------------------- server management
    static readonly string[] Reserved = { "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9" };
    static string Sanitize(string name)
    {
        var bad = new HashSet<char>(Path.GetInvalidFileNameChars()) { '<', '>', ':', '"', '/', '\\', '|', '?', '*' };
        var s = new string(name.Where(c => !bad.Contains(c) && !char.IsControl(c)).ToArray()).Trim().Trim('.', ' ');
        if (s.Length > 80) s = s[..80].Trim().Trim('.', ' ');
        return s;
    }

    string AllocDir(string game, string name, long id, ServerData? self)
    {
        var typeDir = Path.Combine(Root, FolderFor(game));
        var folder = Sanitize(name);
        bool Taken(string f) => Directory.Exists(Path.Combine(typeDir, f)) || Servers.Values.Any(s => s != self && string.Equals(s.Dir, Path.Combine(typeDir, f), StringComparison.OrdinalIgnoreCase));
        if (folder == "" || Reserved.Contains(folder.ToUpperInvariant()) || Taken(folder)) folder = (folder == "" ? "server" : folder) + "-" + id;
        return Path.Combine(typeDir, folder);
    }

    public ServerData Create(string name, string game, string edition, string? website, long? launchDate, (string, string) exp, (string, string) drop, string secret, bool demo = false, string? host = null, int? statusPort = null, int? ucPort = null, string[]? links = null)
    {
        lock (globalLock)
        {
            var id = nextServerId++;
            var now = Now();
            var sv = new ServerData { Id = id, Name = name.Trim(), Game = game, Type = edition, Website = website ?? "", Secret = secret, CreatedAt = now, Demo = demo, Host = host ?? "", LomcnAdvertUrl = links?[0] ?? "", LomcnDiscussionUrl = links?[1] ?? "", OwnerName = links?[2] ?? "", OwnerLomcnUrl = links?[3] ?? "", StatusPort = statusPort ?? 7000, UcPort = ucPort ?? 3000,
                LaunchDate = launchDate ?? DayIdx(now) * 86400, ExpLevel = exp.Item1, ExpCustom = exp.Item2, DropLevel = drop.Item1, DropCustom = drop.Item2, Dir = AllocDir(game, name, id, null), MetaDirty = true };
            Directory.CreateDirectory(Path.Combine(sv.Dir, "Logs"));
            lock (sv) WriteAtomic(Path.Combine(sv.Dir, "server.json"), BuildServerJson(sv));
            sv.MetaDirty = false;
            Servers[id] = sv;
            SaveSystem2();
            return sv;
        }
    }

    /// <summary>Edit a server (null = unchanged). Moves the folder when the game or name changes. id and secret are kept.</summary>
    public bool Update(long id, string? name, string? game, string? edition, string? website, long? launchDate, (string, string)? exp, (string, string)? drop, string? host = null, int? statusPort = null, int? ucPort = null, string?[]? links = null)
    {
        if (!Servers.TryGetValue(id, out var sv)) return false;
        lock (globalLock) lock (flushLock) lock (sv)
        {
            if (sv.Deleted) return false;
            var oldDir = sv.Dir; bool relocate = false;
            if (name != null && name.Trim() != sv.Name) { sv.Name = name.Trim(); relocate = true; }
            if (game != null || edition != null)
            {
                var ge = ResolveGame(game ?? sv.Game, edition ?? (game != null && !Eq(game, sv.Game) ? null : sv.Type), null) ?? (sv.Game, sv.Type);
                if (ge.Game != sv.Game) relocate = true;
                sv.Game = ge.Game; sv.Type = ge.Edition;
            }
            if (website != null) sv.Website = website;
            if (host != null) { if (host != sv.Host) sv.Probe = null; sv.Host = host; }
            if (statusPort != null) sv.StatusPort = statusPort.Value;
            if (ucPort != null) sv.UcPort = ucPort.Value;
            if (links != null)
            {
                if (links[0] != null) sv.LomcnAdvertUrl = links[0]!; if (links[1] != null) sv.LomcnDiscussionUrl = links[1]!;
                if (links[2] != null) sv.OwnerName = links[2]!; if (links[3] != null) sv.OwnerLomcnUrl = links[3]!;
            }
            if (launchDate != null) sv.LaunchDate = launchDate.Value;
            if (exp != null) { sv.ExpLevel = exp.Value.Item1; sv.ExpCustom = exp.Value.Item2; }
            if (drop != null) { sv.DropLevel = drop.Value.Item1; sv.DropCustom = drop.Value.Item2; }
            if (relocate)
            {
                var nd = AllocDir(sv.Game, sv.Name, sv.Id, sv);
                if (!string.Equals(nd, oldDir, StringComparison.OrdinalIgnoreCase))
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(nd)!);
                    Directory.Move(oldDir, nd); sv.Dir = nd;
                }
            }
            sv.MetaDirty = false;
            WriteAtomic(Path.Combine(sv.Dir, "server.json"), BuildServerJson(sv));
        }
        return true;
    }    void SaveSystem2() => WriteAtomic(Path.Combine(Root, "system.json"), JsonSerializer.Serialize(new { pepper = pepperFromFile, nextServerId }, Pretty));

    public bool Rotate(long id, string secret)
    {
        if (!Servers.TryGetValue(id, out var sv)) return false;
        lock (flushLock) lock (sv)
        {
            if (sv.Deleted) return false;
            sv.Secret = secret; sv.MetaDirty = false;
            WriteAtomic(Path.Combine(sv.Dir, "server.json"), BuildServerJson(sv));
        }
        return true;
    }

    public bool Delete(long id)
    {
        lock (flushLock)
        {
            if (!Servers.TryRemove(id, out var sv)) return false;
            lock (sv)
            {
                sv.Deleted = true;
                try
                {
                    var del = Path.Combine(Root, "_deleted"); Directory.CreateDirectory(del);
                    var target = Path.Combine(del, $"{Path.GetFileName(Path.GetDirectoryName(sv.Dir))}_{Path.GetFileName(sv.Dir)}_{id}_{DateTime.UtcNow:yyyyMMddHHmmss}");
                    Directory.Move(sv.Dir, target);
                }
                catch (Exception e) { log.LogError(e, "Could not move {D} to _deleted", sv.Dir); }
            }
            return true;
        }
    }

    // ---------------------------------------------------------------- data helpers (caller holds lock(sv))
    public DayData DayFor(ServerData sv, long t)
    {
        var idx = DayIdx(t);
        if (!sv.Days.TryGetValue(idx, out var d)) sv.Days[idx] = d = new DayData { Idx = idx };
        return d;
    }
    public void AddSample(ServerData sv, long t, int total, int unique, int afk, int verified)
    {
        var d = DayFor(sv, t);
        d.Samples.Add(new Sample { T = t, Total = total, Unique = unique, Afk = afk, Verified = verified });
        d.Agg = null; d.Dirty = true;
    }
    public void AddEvent(ServerData sv, long t, string type, string detail)
    {
        var d = DayFor(sv, t);
        int i = d.Events.Count; while (i > 0 && d.Events[i - 1].T > t) i--;
        d.Events.Insert(i, new Ev { T = t, Type = type, Detail = detail });
        d.Dirty = true;
    }
    public void SetLastVerified(ServerData sv, int verified)
    {
        foreach (var d in sv.Days.Values.Reverse())
            if (d.Samples.Count > 0)
            {
                var s = d.Samples[^1]; s.Verified = verified; d.Samples[^1] = s; d.Agg = null; d.Dirty = true; return;
            }
    }
    public int LiveVerified(ServerData sv, long now)
    {
        int n = 0; var cut = now - pingMaxAge;
        foreach (var (nh, e) in sv.Roster) if (sv.Pings.TryGetValue(nh + "|" + e.Ip, out var ts) && ts >= cut) n++;
        return n;
    }

    static double Avg(long sum, int n) => n == 0 ? 0 : R((double)sum / n);
    static double DayDowntime(ServerData sv, long idx) => R(sv.Downtime.Where(d => DayIdx(d.ts) == idx).Sum(d => d.minutes));

    public DayAgg Agg(DayData d)
    {
        if (d.Agg != null) return d.Agg;
        var a = new DayAgg { MinUnique = int.MaxValue };
        long bestU = -1, bestT = -1;
        foreach (var s in d.Samples)
        {
            a.Count++; a.SumTotal += s.Total; a.SumUnique += s.Unique; a.SumAfk += s.Afk;
            if (s.Total > a.MaxTotal) a.MaxTotal = s.Total;
            if (s.Unique > a.MaxUnique) a.MaxUnique = s.Unique;
            if (s.Unique < a.MinUnique) a.MinUnique = s.Unique;
            if (s.Unique > bestU || (s.Unique == bestU && s.Total > bestT)) { bestU = s.Unique; bestT = s.Total; a.PeakAt = s.T; a.PeakAtTotal = s.Total; }
            int h = (int)((s.T % 86400 + 86400) % 86400 / 3600);
            a.HCount[h]++; a.HSumT[h] += s.Total; a.HSumU[h] += s.Unique; if (s.Unique > a.HMaxU[h]) a.HMaxU[h] = s.Unique;
        }
        if (a.Count == 0) a.MinUnique = 0;
        return d.Agg = a;
    }

    // ---------------------------------------------------------------- metrics (caller holds lock(sv))
    public object StatsFor(ServerData sv, long? since)
    {
        int cnt = 0, maxT = 0, maxU = 0, minU = int.MaxValue; long sT = 0, sU = 0;
        foreach (var d in sv.Days.Values)
        {
            if (since != null && (d.Idx + 1) * 86400 <= since.Value) continue;
            if (since == null || d.Idx * 86400 >= since.Value)
            {
                var a = Agg(d); if (a.Count == 0) continue;
                cnt += a.Count; sT += a.SumTotal; sU += a.SumUnique; maxT = Math.Max(maxT, a.MaxTotal); maxU = Math.Max(maxU, a.MaxUnique); minU = Math.Min(minU, a.MinUnique);
            }
            else foreach (var s in d.Samples)
                {
                    if (s.T < since.Value) continue;
                    cnt++; sT += s.Total; sU += s.Unique; maxT = Math.Max(maxT, s.Total); maxU = Math.Max(maxU, s.Unique); minU = Math.Min(minU, s.Unique);
                }
        }
        if (cnt == 0) return new { peakTotal = 0L, peakUnique = 0L, avgTotal = 0.0, avgUnique = 0.0, minUnique = 0L };
        return new { peakTotal = (long)maxT, peakUnique = (long)maxU, avgTotal = Avg(sT, cnt), avgUnique = Avg(sU, cnt), minUnique = (long)minU };
    }

    public (double pct, double downMin) Uptime30(ServerData sv, long now)
    {
        if (sv.TrackedSince == null) return (100, 0);
        var start = Math.Max(now - 30 * 86400, sv.TrackedSince.Value);
        double win = (now - start) / 60.0;
        double down = sv.Downtime.Where(d => d.ts >= start).Sum(d => d.minutes);
        if (sv.LastSeen != null && now - sv.LastSeen.Value > OnlineGrace) down += (now - sv.LastSeen.Value) / 60.0;
        if (win < 1) return (100, R(down));
        return (R(Math.Clamp((win - down) / win, 0, 1) * 100), R(down));
    }

    public List<object> ByHour(ServerData sv)
    {
        var cnt = new int[24]; var sT = new long[24]; var sU = new long[24]; var mx = new int[24];
        foreach (var d in sv.Days.Values) { var a = Agg(d); for (int h = 0; h < 24; h++) { cnt[h] += a.HCount[h]; sT[h] += a.HSumT[h]; sU[h] += a.HSumU[h]; mx[h] = Math.Max(mx[h], a.HMaxU[h]); } }
        return Enumerable.Range(0, 24).Select(h => cnt[h] == 0 ? (object)new { hour = h, avgTotal = 0.0, avgUnique = 0.0, peakUnique = 0L }
            : new { hour = h, avgTotal = Avg(sT[h], cnt[h]), avgUnique = Avg(sU[h], cnt[h]), peakUnique = (long)mx[h] }).ToList();
    }

    public List<object> ByDow(ServerData sv)
    {
        var cnt = new int[7]; var sT = new long[7]; var sU = new long[7]; var mx = new int[7];
        foreach (var d in sv.Days.Values)
        {
            var a = Agg(d); int w = (int)(((d.Idx + 4) % 7 + 7) % 7);
            for (int h = 0; h < 24; h++) { cnt[w] += a.HCount[h]; sT[w] += a.HSumT[h]; sU[w] += a.HSumU[h]; mx[w] = Math.Max(mx[w], a.HMaxU[h]); }
        }
        return Enumerable.Range(0, 7).Select(w => cnt[w] == 0 ? (object)new { dow = w, avgTotal = 0.0, avgUnique = 0.0, peakUnique = 0L }
            : new { dow = w, avgTotal = Avg(sT[w], cnt[w]), avgUnique = Avg(sU[w], cnt[w]), peakUnique = (long)mx[w] }).ToList();
    }

    public List<object> PeakTimes(ServerData sv, long since)
    {
        var best = new List<(long t, int u, int total)>();
        foreach (var d in sv.Days.Values)
        {
            if ((d.Idx + 1) * 86400 <= since) continue;
            bool found = false; long bt = 0; int bu = -1, btot = -1;
            foreach (var s in d.Samples)
            {
                if (s.T < since) continue;
                if (s.Unique > bu || (s.Unique == bu && s.Total > btot)) { bu = s.Unique; btot = s.Total; bt = s.T; found = true; }
            }
            if (found) best.Add((bt, bu, btot));
        }
        return best.OrderByDescending(b => b.u).ThenByDescending(b => b.total).ThenBy(b => b.t).Take(5)
            .Select(b => (object)new { at = Iso(b.t), unique = (long)b.u, total = (long)b.total }).ToList();
    }

    public object Series(ServerData sv, string? range, long now)
    {
        var (span, bm) = (range ?? "24h") switch { "7d" => (7 * 86400L, 30), "30d" => (30 * 86400L, 120), _ => (86400L, 5) };
        long bs = bm * 60L, first = (now - span) / bs * bs, last = now / bs * bs;
        var all = new List<Sample>();
        foreach (var d in sv.Days.Values)
        {
            if ((d.Idx + 1) * 86400 <= first - OnlineGrace) continue;
            foreach (var s in d.Samples) if (s.T >= first - OnlineGrace) all.Add(s);
        }
        var acc = new Dictionary<long, (long t, long u, long a, long v, int n)>();
        foreach (var s in all)
        {
            if (s.T < first) continue;
            var k = s.T / bs * bs; acc.TryGetValue(k, out var x);
            acc[k] = (x.t + s.Total, x.u + s.Unique, x.a + s.Afk, x.v + s.Verified, x.n + 1);
        }
        // Index of the first sample with T >= v
        int LowerBound(long v) { int lo = 0, hi = all.Count; while (lo < hi) { int m = (lo + hi) / 2; if (all[m].T < v) lo = m + 1; else hi = m; } return lo; }
        var pts = new List<object>();
        for (long t = first; t <= last; t += bs)
        {
            if (acc.TryGetValue(t, out var r))
            { pts.Add(new { t = Iso(t), total = Avg(r.t, r.n), unique = Avg(r.u, r.n), afk = Avg(r.a, r.n), verified = Avg(r.v, r.n), online = true }); continue; }
            // empty bucket: still "online" when it lies between two heartbeats that are within the online threshold
            int ni = LowerBound(t + bs); int pi = LowerBound(t) - 1;
            bool inside = pi >= 0 && (ni < all.Count ? all[ni].T - all[pi].T <= OnlineGrace : now - all[pi].T <= OnlineGrace);
            if (inside) { var p = all[pi]; pts.Add(new { t = Iso(t), total = (double)p.Total, unique = (double)p.Unique, afk = (double)p.Afk, verified = (double)p.Verified, online = true }); }
            else pts.Add(new { t = Iso(t), total = 0.0, unique = 0.0, afk = 0.0, verified = 0.0, online = false });
        }
        return new { bucketMinutes = bm, points = pts };
    }
    public List<object> DaysList(ServerData sv)
    {
        var list = new List<object>();
        foreach (var d in sv.Days.Values.Reverse())
        {
            var a = Agg(d);
            if (a.Count == 0 && d.Events.Count == 0) continue;
            list.Add(new
            {
                date = DayName(d.Idx), peakUnique = a.MaxUnique, peakTotal = a.MaxTotal, avgUnique = Avg(a.SumUnique, a.Count), avgTotal = Avg(a.SumTotal, a.Count),
                minUnique = a.MinUnique, avgAfk = Avg(a.SumAfk, a.Count), samples = a.Count, restarts = d.Events.Count(e => e.Type == "restart"), downtimeMinutes = DayDowntime(sv, d.Idx)
            });
        }
        return list;
    }
}
