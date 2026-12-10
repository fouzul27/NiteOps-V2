using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Metrics;
using Xunit;

namespace NitechSpark.MonitoringAgent.Tests;

public class PrometheusMetricsRegistryTests
{
    [Fact]
    public void GeneratePrometheusExposition_OutputsValidFormatAndMetrics()
    {
        var options = new AgentOptions
        {
            HostIdentifier = "TEST-DESKTOP-01",
            EnvironmentName = "production"
        };

        var registry = new PrometheusMetricsRegistry(Options.Create(options))
        {
            UltraViewerProcessRunning = 1.0,
            UltraViewerSessionActive = 1.0,
            UltraViewerSessionDurationSeconds = 425.5,
            UltraViewerSessionType = 1.0,
            EndpointIdleSeconds = 312.0,
            MonitorAgentUp = 1.0,
            MonitorLastSuccessTimestampSeconds = 1715500000,
            AlertIdleDuringSessionFiring = 1.0,
            SessionDetectionStatus = "valid"
        };

        string output = registry.GeneratePrometheusExposition();

        // Validate presence of required Prometheus metric names
        Assert.Contains("nitechspark_ultraviewer_process_running", output);
        Assert.Contains("nitechspark_ultraviewer_session_active", output);
        Assert.Contains("nitechspark_ultraviewer_session_duration_seconds", output);
        Assert.Contains("nitechspark_ultraviewer_session_type", output);
        Assert.Contains("nitechspark_endpoint_idle_seconds", output);
        Assert.Contains("nitechspark_monitor_agent_up", output);
        Assert.Contains("nitechspark_monitor_last_success_timestamp_seconds", output);
        Assert.Contains("nitechspark_alert_idle_during_session_firing", output);

        // Validate low cardinality labels
        Assert.Contains("host=\"TEST-DESKTOP-01\"", output);
        Assert.Contains("env=\"production\"", output);

        // Validate HELP and TYPE definitions exist
        Assert.Contains("# HELP nitechspark_ultraviewer_process_running", output);
        Assert.Contains("# TYPE nitechspark_ultraviewer_process_running gauge", output);

        // Validate numeric booleans and gauge values
        Assert.Contains("nitechspark_ultraviewer_process_running{host=\"TEST-DESKTOP-01\",env=\"production\"} 1.000", output);
        Assert.Contains("nitechspark_ultraviewer_session_active{host=\"TEST-DESKTOP-01\",env=\"production\"} 1.000", output);
        Assert.Contains("nitechspark_alert_idle_during_session_firing{host=\"TEST-DESKTOP-01\",env=\"production\"} 1.000", output);
    }

    [Fact]
    public void SessionActive_WhenUnknown_EmitsValueTwo()
    {
        var options = new AgentOptions();
        var registry = new PrometheusMetricsRegistry(Options.Create(options))
        {
            UltraViewerSessionActive = 2.0, // Unknown state
            SessionDetectionStatus = "unknown"
        };

        string output = registry.GeneratePrometheusExposition();

        Assert.Contains("nitechspark_ultraviewer_session_active", output);
        Assert.Contains("2.000", output);
        Assert.Contains("status=\"unknown\"", output);
    }
}
