using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;

namespace NitechSpark.MonitoringAgent.Services;

public sealed class LicenseStatusSnapshot
{
    public bool LicenseFilePresent { get; set; }
    public bool IsValid { get; set; } = true;
    public string ClientId { get; set; } = "EVALUATION";
    public string ClientName { get; set; } = "Evaluation Mode";
    public DateTimeOffset? ExpiresAtUtc { get; set; }
    public double DaysRemaining { get; set; } = 365;
    public HashSet<string> EnabledModules { get; set; } = new(StringComparer.OrdinalIgnoreCase)
    {
        "sparklock_core",
        "sparklock_dlp_guard",
        "sparklock_netpulse"
    };
}

/// <summary>
/// Evaluates NSK SparkLock™ .lic license files issued by the Enterprise Portal.
/// If no license.lic file is present, runs in grace/evaluation mode so existing
/// Module 1 deployments continue uninterrupted.
/// </summary>
public sealed class LicenseValidator
{
    private readonly ILogger<LicenseValidator> _logger;
    private readonly AgentOptions _options;
    private LicenseStatusSnapshot _cached = new();
    private DateTimeOffset _lastLoad = DateTimeOffset.MinValue;

    public LicenseValidator(ILogger<LicenseValidator> logger, IOptions<AgentOptions> options)
    {
        _logger = logger;
        _options = options.Value;
    }

    public LicenseStatusSnapshot GetStatus()
    {
        if (DateTimeOffset.UtcNow - _lastLoad < TimeSpan.FromSeconds(60))
        {
            return _cached;
        }

        _lastLoad = DateTimeOffset.UtcNow;
        string path = string.IsNullOrWhiteSpace(_options.LicenseFilePath)
            ? Path.Combine(AppContext.BaseDirectory, "license.lic")
            : (Path.IsPathRooted(_options.LicenseFilePath)
                ? _options.LicenseFilePath
                : Path.Combine(AppContext.BaseDirectory, _options.LicenseFilePath));

        if (!File.Exists(path))
        {
            _cached = new LicenseStatusSnapshot();
            return _cached;
        }

        try
        {
            string json = File.ReadAllText(path);
            using var doc = JsonDocument.Parse(json);
            if (!doc.RootElement.TryGetProperty("license_data", out var data))
            {
                _cached = new LicenseStatusSnapshot { LicenseFilePresent = true, IsValid = false, DaysRemaining = 0 };
                return _cached;
            }

            if (!LicenseSignature.Verify(doc.RootElement))
            {
                _logger.LogWarning("License signature is invalid or missing at {Path}. License rejected.", path);
                _cached = new LicenseStatusSnapshot { LicenseFilePresent = true, IsValid = false, DaysRemaining = 0 };
                return _cached;
            }

            string clientId = data.TryGetProperty("client_id", out var cid) ? cid.GetString() ?? "UNKNOWN" : "UNKNOWN";
            string clientName = data.TryGetProperty("client_name", out var cname) ? cname.GetString() ?? "UNKNOWN" : "UNKNOWN";
            string? expiresStr = data.TryGetProperty("expires_at_utc", out var exp) ? exp.GetString() : null;

            if (!DateTimeOffset.TryParse(expiresStr, out var expiresAt))
            {
                _logger.LogWarning("License at {Path} has no valid expires_at_utc. License rejected.", path);
                _cached = new LicenseStatusSnapshot { LicenseFilePresent = true, IsValid = false, DaysRemaining = 0 };
                return _cached;
            }

            double daysRemaining = (expiresAt - DateTimeOffset.UtcNow).TotalDays;
            bool isValid = daysRemaining > 0;

            var modules = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "sparklock_core" };
            if (data.TryGetProperty("modules", out var modsEl) && modsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in modsEl.EnumerateArray())
                {
                    string? m = item.GetString();
                    if (m is not null && !string.IsNullOrWhiteSpace(m)) modules.Add(m);
                }
            }
            if (data.TryGetProperty("features", out var featEl) && featEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in featEl.EnumerateArray())
                {
                    string? f = item.GetString();
                    if (f is not null && !string.IsNullOrWhiteSpace(f))
                    {
                        modules.Add(f);
                        if (string.Equals(f, "security_alerts", StringComparison.OrdinalIgnoreCase))
                        {
                            modules.Add("sparklock_dlp_guard");
                            modules.Add("sparklock_netpulse");
                        }
                    }
                }
            }

            _cached = new LicenseStatusSnapshot
            {
                LicenseFilePresent = true,
                IsValid = isValid,
                ClientId = clientId,
                ClientName = clientName,
                ExpiresAtUtc = expiresAt,
                DaysRemaining = Math.Max(0, daysRemaining),
                EnabledModules = modules
            };
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to parse license file at {Path}.", path);
            _cached = new LicenseStatusSnapshot { LicenseFilePresent = true, IsValid = false, DaysRemaining = 0 };
        }

        return _cached;
    }
}
