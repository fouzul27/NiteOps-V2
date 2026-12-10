using System.Globalization;
using System.Text;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Sensors;

namespace NitechSpark.MonitoringAgent.Metrics;

public class PrometheusMetricsRegistry
{
    private readonly AgentOptions _options;
    private readonly string _hostLabel;
    private readonly string _envLabel;

    // Metric values (thread-safe atomic updates)
    public double UltraViewerProcessRunning { get; set; }
    public double UltraViewerSessionActive { get; set; } // 0=Inactive, 1=Active, 2=Unknown
    public double UltraViewerSessionDurationSeconds { get; set; }
    public double UltraViewerSessionType { get; set; } // 0=None, 1=Inbound, 2=Outbound, 3=Unknown
    public double EndpointIdleSeconds { get; set; }
    public double MonitorAgentUp { get; set; } = 1.0;
    public double MonitorLastSuccessTimestampSeconds { get; set; }
    public double AlertIdleDuringSessionFiring { get; set; }
    public string SessionDetectionStatus { get; set; } = "valid";

    // System resource metrics
    public double SystemCpuUsagePercent { get; set; }
    public double SystemMemoryUsedBytes { get; set; }
    public double SystemMemoryAvailableBytes { get; set; }
    public double SystemDiskFreeBytes { get; set; }

    // Module 2: SparkLock DLP Guard metrics
    public double DlpEnabled { get; set; }
    public double DlpRemoteAppActive { get; set; }
    public double DlpClipboardLockdownActive { get; set; }
    public double DlpClipboardClearedTotal { get; set; }
    public double DlpFileTransferBlockedTotal { get; set; }
    public double DlpWallpaperEnforced { get; set; }
    public double DlpUsbBlocked { get; set; }
    public double DlpScreenCaptureDetected { get; set; }
    public double DlpProcessViolationsTotal { get; set; }

    // Module 3: SparkLock NetPulse metrics
    public double NetPulseEnabled { get; set; }
    public double NetPulseGatewayLatencyMs { get; set; } = -1;
    public double NetPulseTargetLatencyMs { get; set; } = -1;
    public double NetPulsePacketLossPercent { get; set; }
    public double NetPulseTcpProbeLatencyMs { get; set; } = -1;
    public double NetPulseRxBytesPerSec { get; set; }
    public double NetPulseTxBytesPerSec { get; set; }

    // License metrics
    public double LicenseValid { get; set; } = 1.0;
    public double LicenseDaysRemaining { get; set; } = 365.0;

    public PrometheusMetricsRegistry(IOptions<AgentOptions> options)
    {
        _options = options.Value;
        _hostLabel = !string.IsNullOrWhiteSpace(_options.HostIdentifier)
            ? _options.HostIdentifier
            : (!string.IsNullOrWhiteSpace(Environment.MachineName) 
                ? Environment.MachineName 
                : Environment.GetEnvironmentVariable("COMPUTERNAME") ?? "WORKSTATION");
        _envLabel = _options.EnvironmentName;
    }

    public string GeneratePrometheusExposition()
    {
        var sb = new StringBuilder();
        string labels = $"host=\"{EscapeLabel(_hostLabel)}\",env=\"{EscapeLabel(_envLabel)}\"";

        // 1. Process Running
        AppendGauge(sb,
            "nitechspark_ultraviewer_process_running",
            "Indicates whether any UltraViewer process (desktop, service, or helper) is running (1=Running, 0=Stopped).",
            labels,
            UltraViewerProcessRunning);

        // 2. Session Active (0=Inactive, 1=Active, 2=Unknown)
        AppendGauge(sb,
            "nitechspark_ultraviewer_session_active",
            "Confirmed UltraViewer remote session state (0=Inactive, 1=Active, 2=Detection state unknown/invalid).",
            labels,
            UltraViewerSessionActive);

        // 3. Session Duration
        AppendGauge(sb,
            "nitechspark_ultraviewer_session_duration_seconds",
            "Duration of the currently confirmed remote session in seconds (0 if inactive).",
            labels,
            UltraViewerSessionDurationSeconds);

        // 4. Session Type
        AppendGauge(sb,
            "nitechspark_ultraviewer_session_type",
            "Type of remote session (0=None, 1=Inbound, 2=Outbound, 3=Unknown).",
            labels,
            UltraViewerSessionType);

        // 5. Endpoint Idle Duration
        AppendGauge(sb,
            "nitechspark_endpoint_idle_seconds",
            "Seconds elapsed since last system-wide user mouse or keyboard input.",
            labels,
            EndpointIdleSeconds);

        // 6. Agent Up
        AppendGauge(sb,
            "nitechspark_monitor_agent_up",
            "Status of Partum Solutions Windows Monitoring Agent service (1=Healthy, 0=Down).",
            labels,
            MonitorAgentUp);

        // 7. Last Success Timestamp
        AppendGauge(sb,
            "nitechspark_monitor_last_success_timestamp_seconds",
            "Unix epoch timestamp in seconds of the last successful agent monitoring cycle.",
            labels,
            MonitorLastSuccessTimestampSeconds);

        // 8. Idle Alert Firing
        AppendGauge(sb,
            "nitechspark_alert_idle_during_session_firing",
            "Active alert indicator: remote session is active and endpoint idle duration exceeds configured threshold (1=Alerting, 0=Normal).",
            labels,
            AlertIdleDuringSessionFiring);

        // 9. Session Detection Status Indicator
        sb.Append("# HELP nitechspark_session_detection_status Indicator of session state telemetry validity (1=Current status).\n");
        sb.Append("# TYPE nitechspark_session_detection_status gauge\n");
        sb.Append($"nitechspark_session_detection_status{{{labels},status=\"{EscapeLabel(SessionDetectionStatus)}\"}} 1\n");

        // 10. System metrics
        if (SystemCpuUsagePercent >= 0)
        {
            AppendGauge(sb,
                "nitechspark_system_cpu_usage_percent",
                "Host CPU utilization percentage.",
                labels,
                SystemCpuUsagePercent);
        }

        if (SystemMemoryAvailableBytes > 0)
        {
            AppendGauge(sb,
                "nitechspark_system_memory_available_bytes",
                "Host physical memory available in bytes.",
                labels,
                SystemMemoryAvailableBytes);
        }

        if (SystemMemoryUsedBytes > 0)
        {
            AppendGauge(sb,
                "nitechspark_system_memory_used_bytes",
                "Host physical memory used in bytes.",
                labels,
                SystemMemoryUsedBytes);
        }

        if (SystemDiskFreeBytes > 0)
        {
            AppendGauge(sb,
                "nitechspark_system_disk_free_bytes",
                "Host primary disk available free space in bytes.",
                labels,
                SystemDiskFreeBytes);
        }

        // 11. Module 2: SparkLock DLP Guard
        AppendGauge(sb, "sparklock_dlp_enabled", "Whether SparkLock DLP Guard is active (1=Enabled, 0=Disabled).", labels, DlpEnabled);
        AppendGauge(sb, "sparklock_dlp_remote_app_active", "Whether a remote desktop application (UltraViewer/AnyDesk/TeamViewer) is running (1=Active, 0=None).", labels, DlpRemoteAppActive);
        AppendGauge(sb, "sparklock_dlp_clipboard_lockdown_active", "Whether clipboard lockdown is actively enforcing during a remote session (1=Locked, 0=Idle).", labels, DlpClipboardLockdownActive);
        AppendGauge(sb, "sparklock_dlp_clipboard_cleared_total", "Total number of clipboard clears enforced during remote sessions.", labels, DlpClipboardClearedTotal);
        AppendGauge(sb, "sparklock_dlp_file_transfer_blocked_total", "Total remote file transfer windows blocked during UltraViewer/AnyDesk/TeamViewer sessions.", labels, DlpFileTransferBlockedTotal);
        AppendGauge(sb, "sparklock_dlp_wallpaper_enforced", "Corporate wallpaper policy compliance state (1=Enforced, 0=NotConfigured).", labels, DlpWallpaperEnforced);
        AppendGauge(sb, "sparklock_dlp_usb_blocked", "USB Mass Storage block state (1=Blocked, 0=Allowed).", labels, DlpUsbBlocked);
        AppendGauge(sb, "sparklock_dlp_screen_capture_detected", "Screen capture tool detection state (1=Detected, 0=None).", labels, DlpScreenCaptureDetected);
        AppendGauge(sb, "sparklock_dlp_process_violations_total", "Total blacklisted process terminations.", labels, DlpProcessViolationsTotal);

        // 12. Module 3: SparkLock NetPulse
        AppendGauge(sb, "sparklock_netpulse_enabled", "Whether SparkLock NetPulse is active (1=Enabled, 0=Disabled).", labels, NetPulseEnabled);
        if (NetPulseGatewayLatencyMs >= 0)
            AppendGauge(sb, "sparklock_netpulse_gateway_latency_ms", "ICMP ping latency to default LAN gateway in milliseconds.", labels, NetPulseGatewayLatencyMs);
        if (NetPulseTargetLatencyMs >= 0)
            AppendGauge(sb, "sparklock_netpulse_target_latency_ms", "ICMP ping latency to primary configured target in milliseconds.", labels, NetPulseTargetLatencyMs);
        AppendGauge(sb, "sparklock_netpulse_packet_loss_percent", "ICMP probe packet loss percentage.", labels, NetPulsePacketLossPercent);
        if (NetPulseTcpProbeLatencyMs >= 0)
            AppendGauge(sb, "sparklock_netpulse_tcp_probe_latency_ms", "TCP socket connect latency to configured endpoint in milliseconds.", labels, NetPulseTcpProbeLatencyMs);
        AppendGauge(sb, "sparklock_netpulse_rx_bytes_per_sec", "Active network interface receive throughput in bytes per second.", labels, NetPulseRxBytesPerSec);
        AppendGauge(sb, "sparklock_netpulse_tx_bytes_per_sec", "Active network interface transmit throughput in bytes per second.", labels, NetPulseTxBytesPerSec);

        // 13. License Authority
        AppendGauge(sb, "sparklock_license_valid", "NSK SparkLock license validity (1=Valid, 0=Expired/Invalid).", labels, LicenseValid);
        AppendGauge(sb, "sparklock_license_days_remaining", "Days remaining on active NSK SparkLock license.", labels, LicenseDaysRemaining);

        return sb.ToString().Replace("\r\n", "\n").TrimEnd('\n') + "\n";
    }

    private static void AppendGauge(StringBuilder sb, string name, string help, string labels, double value)
    {
        sb.Append($"# HELP {name} {help}\n");
        sb.Append($"# TYPE {name} gauge\n");
        sb.Append($"{name}{{{labels}}} {value.ToString("F3", CultureInfo.InvariantCulture)}\n");
    }

    private static string EscapeLabel(string val)
    {
        return val.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", "\\n");
    }
}
