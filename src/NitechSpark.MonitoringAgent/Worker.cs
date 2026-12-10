using System.Diagnostics;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Metrics;
using NitechSpark.MonitoringAgent.Sensors;
using NitechSpark.MonitoringAgent.Server;
using NitechSpark.MonitoringAgent.Services;

namespace NitechSpark.MonitoringAgent;

public class Worker : BackgroundService
{
    private readonly ILogger<Worker> _logger;
    private readonly AgentOptions _options;
    private readonly IUltraViewerSensor _ultraViewerSensor;
    private readonly IIdleSensor _idleSensor;
    private readonly AlertLogicEvaluator _alertEvaluator;
    private readonly LicenseValidator _licenseValidator;
    private readonly DlpGuardService _dlpGuardService;
    private readonly NetPulseService _netPulseService;
    private readonly PrometheusMetricsRegistry _metricsRegistry;
    private readonly PrometheusHttpServer _httpServer;
    private bool _isRemoteSessionActive;

    public Worker(
        ILogger<Worker> logger,
        IOptions<AgentOptions> options,
        IUltraViewerSensor ultraViewerSensor,
        IIdleSensor idleSensor,
        AlertLogicEvaluator alertEvaluator,
        LicenseValidator licenseValidator,
        DlpGuardService dlpGuardService,
        NetPulseService netPulseService,
        PrometheusMetricsRegistry metricsRegistry,
        PrometheusHttpServer httpServer)
    {
        _logger = logger;
        _options = options.Value;
        _ultraViewerSensor = ultraViewerSensor;
        _idleSensor = idleSensor;
        _alertEvaluator = alertEvaluator;
        _licenseValidator = licenseValidator;
        _dlpGuardService = dlpGuardService;
        _netPulseService = netPulseService;
        _metricsRegistry = metricsRegistry;
        _httpServer = httpServer;
    }

    public override Task StartAsync(CancellationToken cancellationToken)
    {
        _logger.LogInformation("Starting Partum Solutions Windows Monitoring Agent...");
        _httpServer.Start();
        return base.StartAsync(cancellationToken);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _logger.LogInformation(
            "Monitoring loop running. Polling interval: {Interval}s, Idle threshold: {Threshold}s, Metrics port: {Port}",
            _options.PollingIntervalSeconds,
            _options.IdleThresholdSeconds,
            _options.Port);

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                CollectTelemetryCycle();
                await CollectPhase2ModulesAsync(stoppingToken);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error occurred during telemetry collection cycle.");
                _metricsRegistry.SessionDetectionStatus = "error";
            }

            try
            {
                await Task.Delay(TimeSpan.FromSeconds(_options.PollingIntervalSeconds), stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    public void CollectTelemetryCycle()
    {
        // 1. Evaluate UltraViewer Session State
        var uvState = _ultraViewerSensor.EvaluateSessionState();
        _isRemoteSessionActive = uvState.SessionState == RemoteSessionState.Active;

        // 2. Evaluate Endpoint Idle Duration
        var idleState = _idleSensor.GetSystemIdleDuration();

        // 3. Evaluate Configured Alert Rules
        var alertResult = _alertEvaluator.Evaluate(uvState, idleState);

        // 4. Update Prometheus Metrics Registry
        _metricsRegistry.UltraViewerProcessRunning = uvState.IsProcessRunning ? 1.0 : 0.0;
        _metricsRegistry.UltraViewerSessionActive = (double)uvState.SessionState;
        _metricsRegistry.UltraViewerSessionDurationSeconds = uvState.DurationSeconds;
        _metricsRegistry.UltraViewerSessionType = (double)uvState.SessionType;
        _metricsRegistry.EndpointIdleSeconds = idleState.IsSuccess ? idleState.IdleSeconds : 0.0;
        _metricsRegistry.AlertIdleDuringSessionFiring = alertResult.IsFiring ? 1.0 : 0.0;
        _metricsRegistry.MonitorAgentUp = 1.0;
        _metricsRegistry.MonitorLastSuccessTimestampSeconds = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        _metricsRegistry.SessionDetectionStatus = uvState.IsTelemetryValid ? "valid" : "unknown";

        // 5. Update System Resource Metrics
        UpdateSystemMetrics();

        _logger.LogDebug(
            "Cycle complete: UV Running={Running}, Session={State}, Idle={Idle:F1}s, AlertFiring={Alert}",
            uvState.IsProcessRunning,
            uvState.SessionState,
            idleState.IdleSeconds,
            alertResult.IsFiring);
    }

    private async Task CollectPhase2ModulesAsync(CancellationToken ct)
    {
        var license = _licenseValidator.GetStatus();
        _metricsRegistry.LicenseValid = license.IsValid ? 1.0 : 0.0;
        _metricsRegistry.LicenseDaysRemaining = license.DaysRemaining;

        // Module 2: SparkLock DLP Guard (isolated so Module 1 is never affected)
        try
        {
            // Ensure interactive User Session Guard is running for Session 1 real-time clipboard & UI lockdown
            UserSessionLauncher.EnsureSessionGuardRunning(_logger);

            bool dlpLicensed = license.IsValid && license.EnabledModules.Contains("sparklock_dlp_guard");
            var dlp = _dlpGuardService.Evaluate(dlpLicensed, _isRemoteSessionActive);
            _metricsRegistry.DlpEnabled = dlp.Enabled ? 1.0 : 0.0;
            _metricsRegistry.DlpRemoteAppActive = dlp.RemoteAppDetected ? 1.0 : 0.0;
            _metricsRegistry.DlpClipboardLockdownActive = dlp.ClipboardLockdownActive ? 1.0 : 0.0;
            _metricsRegistry.DlpClipboardClearedTotal = dlp.ClipboardClearedTotal;
            _metricsRegistry.DlpFileTransferBlockedTotal = dlp.FileTransferBlockedTotal;
            _metricsRegistry.DlpWallpaperEnforced = dlp.WallpaperEnforced ? 1.0 : 0.0;
            _metricsRegistry.DlpUsbBlocked = dlp.UsbStorageBlocked ? 1.0 : 0.0;
            _metricsRegistry.DlpScreenCaptureDetected = dlp.ScreenCaptureDetected ? 1.0 : 0.0;
            _metricsRegistry.DlpProcessViolationsTotal = dlp.ProcessViolationsTotal;
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "DLP Guard cycle encountered a non-fatal error.");
        }

        // Module 3: SparkLock NetPulse (isolated so Module 1 is never affected)
        try
        {
            bool netPulseLicensed = license.IsValid && license.EnabledModules.Contains("sparklock_netpulse");
            var np = await _netPulseService.EvaluateAsync(netPulseLicensed, ct);
            _metricsRegistry.NetPulseEnabled = np.Enabled ? 1.0 : 0.0;
            _metricsRegistry.NetPulseGatewayLatencyMs = np.GatewayLatencyMs;
            _metricsRegistry.NetPulseTargetLatencyMs = np.TargetLatencyMs;
            _metricsRegistry.NetPulsePacketLossPercent = np.PacketLossPercent;
            _metricsRegistry.NetPulseTcpProbeLatencyMs = np.TcpProbeLatencyMs;
            _metricsRegistry.NetPulseRxBytesPerSec = np.RxBytesPerSec;
            _metricsRegistry.NetPulseTxBytesPerSec = np.TxBytesPerSec;
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "NetPulse cycle encountered a non-fatal error.");
        }
    }

    private void UpdateSystemMetrics()
    {
        try
        {
            // System Memory
#if NETCOREAPP
            var gcMemory = GC.GetGCMemoryInfo();
            if (gcMemory.TotalAvailableMemoryBytes > 0)
            {
                _metricsRegistry.SystemMemoryAvailableBytes = gcMemory.TotalAvailableMemoryBytes;
                _metricsRegistry.SystemMemoryUsedBytes = GC.GetTotalMemory(false);
            }
#else
            _metricsRegistry.SystemMemoryUsedBytes = GC.GetTotalMemory(false);
#endif

            // System Drive Disk Space
            var sysDrive = new DriveInfo(Path.GetPathRoot(Environment.SystemDirectory) ?? "C:\\");
            if (sysDrive.IsReady)
            {
                _metricsRegistry.SystemDiskFreeBytes = sysDrive.AvailableFreeSpace;
            }

            // CPU utilization estimate for current process
            using var currentProc = Process.GetCurrentProcess();
            _metricsRegistry.SystemCpuUsagePercent = currentProc.TotalProcessorTime.TotalSeconds;
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Could not sample system metrics.");
        }
    }

    public override Task StopAsync(CancellationToken cancellationToken)
    {
        _logger.LogInformation("Stopping Partum Solutions Windows Monitoring Agent...");
        _metricsRegistry.MonitorAgentUp = 0.0;
        _httpServer.Stop();
        return base.StopAsync(cancellationToken);
    }
}
