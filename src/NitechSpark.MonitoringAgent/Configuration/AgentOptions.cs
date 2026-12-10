namespace NitechSpark.MonitoringAgent.Configuration;

public class AgentOptions
{
    public const string SectionName = "MonitoringAgent";

    /// <summary>
    /// HTTP port for Prometheus scrape endpoint and health checks. Default: 9182
    /// </summary>
    public int Port { get; set; } = 9182;

    /// <summary>
    /// IP address or hostname to bind. Default: + (all interfaces) or 0.0.0.0
    /// </summary>
    public string HostBinding { get; set; } = "*";

    /// <summary>
    /// CIDR subnets or IP addresses authorized to scrape the /metrics endpoint.
    /// Default includes localhost and private RFC1918 ranges for domain monitoring.
    /// </summary>
    public List<string> AllowedSubnets { get; set; } = new()
    {
        "127.0.0.1/32",
        "::1/128",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16"
    };

    /// <summary>
    /// Idle threshold in seconds beyond which an active remote session triggers an alert state.
    /// Default: 300 seconds (5 minutes). Must be > 0.
    /// </summary>
    public int IdleThresholdSeconds { get; set; } = 300;

    /// <summary>
    /// Sensor sampling and metric update interval in seconds. Default: 5 seconds.
    /// </summary>
    public int PollingIntervalSeconds { get; set; } = 5;

    /// <summary>
    /// Alert cooldown period in seconds to prevent duplicate notification spam. Default: 120 seconds.
    /// </summary>
    public int AlertCooldownSeconds { get; set; } = 120;

    /// <summary>
    /// Custom host identifier label for metrics. If empty, uses Environment.MachineName.
    /// </summary>
    public string HostIdentifier { get; set; } = string.Empty;

    /// <summary>
    /// Environment label (e.g., production, staging, pilot).
    /// </summary>
    public string EnvironmentName { get; set; } = "production";

    /// <summary>
    /// Custom path to UltraViewer installation directory. If empty, probes Program Files (x86).
    /// </summary>
    public string CustomUltraViewerPath { get; set; } = string.Empty;

    /// <summary>
    /// Whether to enforce strict IP allowlisting on HTTP endpoints. Default: true.
    /// </summary>
    public bool EnforceIpAllowlist { get; set; } = true;

    /// <summary>
    /// Whether the agent automatically registers its current IP address with the central discovery server.
    /// </summary>
    public bool AutoRegistrationEnabled { get; set; } = false;

    /// <summary>
    /// HTTP endpoint URL of the central Discovery Hub for dynamic registration.
    /// Example: "http://10.200.100.189:8088/api/register"
    /// </summary>
    public string DiscoveryServerUrl { get; set; } = string.Empty;

    /// <summary>
    /// Prometheus scrape job name to advertise in HTTP service discovery targets.
    /// Default: "partum_windows_laptop"
    /// </summary>
    public string DiscoveryJobName { get; set; } = "partum_windows_laptop";

    /// <summary>
    /// Interval in seconds between periodic registration heartbeats. Default: 60 seconds.
    /// </summary>
    public int HeartbeatIntervalSeconds { get; set; } = 60;

    /// <summary>
    /// Path to SparkLock RSA-signed license file (.lic). Default: "license.lic"
    /// </summary>
    public string LicenseFilePath { get; set; } = "license.lic";

    /// <summary>
    /// Enables centralized one-click or scheduled agent self-updates.
    /// </summary>
    public bool AutoUpdateEnabled { get; set; } = true;

    /// <summary>
    /// Optional URL to poll for centralized update manifest JSON.
    /// </summary>
    public string UpdateManifestUrl { get; set; } = string.Empty;

    /// <summary>
    /// Module 2: SparkLock DLP Guard configuration.
    /// </summary>
    public DlpGuardOptions DlpGuard { get; set; } = new();

    /// <summary>
    /// Module 3: SparkLock NetPulse configuration.
    /// </summary>
    public NetPulseOptions NetPulse { get; set; } = new();
}

public class DlpGuardOptions
{
    public bool Enabled { get; set; } = true;
    public bool BlockClipboardDuringRemoteSession { get; set; } = true;
    public bool BlockRemoteFileTransfer { get; set; } = true;
    public bool EnforceCorporateWallpaper { get; set; } = false;
    public string CorporateWallpaperPath { get; set; } = string.Empty;
    public bool BlockUsbMassStorage { get; set; } = false;
    public bool MonitorScreenCaptureTools { get; set; } = true;
    public bool EnforceProcessBlacklist { get; set; } = false;
    public List<string> BlacklistedProcesses { get; set; } = new();
    public bool BlockWebDomains { get; set; } = false;
    public List<string> BlockedWebDomains { get; set; } = new()
    {
        "facebook.com",
        "instagram.com",
        "tiktok.com",
        "reddit.com",
        "twitter.com",
        "x.com"
    };
    public List<string> RemoteDesktopProcesses { get; set; } = new()
    {
        "UltraViewer_Desktop",
        "UltraViewer_Service",
        "AnyDesk",
        "TeamViewer"
    };
}

public class NetPulseOptions
{
    public bool Enabled { get; set; } = true;
    public List<string> PingTargets { get; set; } = new() { "8.8.8.8" };
    public int PingTimeoutMs { get; set; } = 1500;
    public List<string> TcpProbeTargets { get; set; } = new();
}
