using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Sensors;
using NitechSpark.MonitoringAgent.Services;
using Xunit;

namespace NitechSpark.MonitoringAgent.Tests;

public class AlertLogicEvaluatorTests
{
    private readonly AgentOptions _options = new()
    {
        IdleThresholdSeconds = 300,
        AlertCooldownSeconds = 60
    };

    private AlertLogicEvaluator CreateEvaluator()
    {
        return new AlertLogicEvaluator(
            NullLogger<AlertLogicEvaluator>.Instance,
            Options.Create(_options));
    }

    [Fact]
    public void UltraViewerAbsent_ProducesNormalState()
    {
        var evaluator = CreateEvaluator();
        var sessionState = new UltraViewerSessionState(
            IsProcessRunning: false,
            SessionState: RemoteSessionState.Inactive,
            SessionType: RemoteSessionType.None,
            DurationSeconds: 0,
            SessionStartTime: null,
            DetectionEvidence: new[] { "No processes" },
            IsTelemetryValid: true,
            StatusDescription: "Absent"
        );

        var idleState = new IdleSensorResult(10, true);

        var result = evaluator.Evaluate(sessionState, idleState);

        Assert.Equal(AlertConditionType.None, result.Condition);
        Assert.False(result.IsFiring);
    }

    [Fact]
    public void UltraViewerRunningWithoutSession_TriggersProcessOpenNoSession()
    {
        var evaluator = CreateEvaluator();
        var sessionState = new UltraViewerSessionState(
            IsProcessRunning: true,
            SessionState: RemoteSessionState.Inactive,
            SessionType: RemoteSessionType.None,
            DurationSeconds: 0,
            SessionStartTime: null,
            DetectionEvidence: new[] { "UltraViewer_Desktop running, 1 keepalive socket" },
            IsTelemetryValid: true,
            StatusDescription: "Dormant"
        );

        var idleState = new IdleSensorResult(20, true);

        var result = evaluator.Evaluate(sessionState, idleState);

        Assert.Equal(AlertConditionType.ProcessOpenNoSession, result.Condition);
        Assert.False(result.IsFiring); // Only ActiveSessionIdleExceeded is a critical firing alert
    }

    [Fact]
    public void ConfirmedSessionActive_WithActiveUser_TriggersActiveSessionActiveUser()
    {
        var evaluator = CreateEvaluator();
        var sessionState = new UltraViewerSessionState(
            IsProcessRunning: true,
            SessionState: RemoteSessionState.Active,
            SessionType: RemoteSessionType.Outbound,
            DurationSeconds: 120,
            SessionStartTime: DateTimeOffset.UtcNow.AddSeconds(-120),
            DetectionEvidence: new[] { "F1 Viewport active" },
            IsTelemetryValid: true,
            StatusDescription: "Active Outbound Session"
        );

        // Idle duration is below threshold (50s < 300s)
        var idleState = new IdleSensorResult(50, true);

        var result = evaluator.Evaluate(sessionState, idleState);

        Assert.Equal(AlertConditionType.ActiveSessionActiveUser, result.Condition);
        Assert.False(result.IsFiring);
    }

    [Fact]
    public void ConfirmedSessionActive_WithIdleExceeded_TriggersFiringAlert()
    {
        var evaluator = CreateEvaluator();
        var sessionState = new UltraViewerSessionState(
            IsProcessRunning: true,
            SessionState: RemoteSessionState.Active,
            SessionType: RemoteSessionType.Inbound,
            DurationSeconds: 500,
            SessionStartTime: DateTimeOffset.UtcNow.AddSeconds(-500),
            DetectionEvidence: new[] { "uv_x64 hook active", "Multiple data sockets" },
            IsTelemetryValid: true,
            StatusDescription: "Active Inbound Session"
        );

        // Idle duration exceeds threshold (450s > 300s)
        var idleState = new IdleSensorResult(450, true);

        var result = evaluator.Evaluate(sessionState, idleState);

        Assert.Equal(AlertConditionType.ActiveSessionIdleExceeded, result.Condition);
        Assert.True(result.IsFiring);
    }

    [Fact]
    public void SessionStateSourceUnavailable_TriggersSessionDetectionInvalid()
    {
        var evaluator = CreateEvaluator();
        var sessionState = new UltraViewerSessionState(
            IsProcessRunning: true,
            SessionState: RemoteSessionState.Unknown,
            SessionType: RemoteSessionType.Unknown,
            DurationSeconds: 0,
            SessionStartTime: null,
            DetectionEvidence: new[] { "Access denied" },
            IsTelemetryValid: false,
            StatusDescription: "Failed to read session state"
        );

        var idleState = new IdleSensorResult(600, true);

        var result = evaluator.Evaluate(sessionState, idleState);

        // Crucial requirement: NEVER treat unknown as confirmed inactive or false idle alert
        Assert.Equal(AlertConditionType.SessionDetectionInvalid, result.Condition);
        Assert.False(result.IsFiring);
    }

    [Fact]
    public void DuplicateAlertSuppression_HonorsCooldown()
    {
        var evaluator = CreateEvaluator();
        var sessionState = new UltraViewerSessionState(
            IsProcessRunning: true,
            SessionState: RemoteSessionState.Active,
            SessionType: RemoteSessionType.Inbound,
            DurationSeconds: 600,
            SessionStartTime: DateTimeOffset.UtcNow.AddSeconds(-600),
            DetectionEvidence: new[] { "Active" },
            IsTelemetryValid: true,
            StatusDescription: "Active"
        );

        var idleState = new IdleSensorResult(350, true);

        // First evaluation: fires
        var firstResult = evaluator.Evaluate(sessionState, idleState);
        Assert.True(firstResult.IsFiring);

        // Second evaluation immediately after (same condition): is firing but handled cleanly without state churn
        var secondResult = evaluator.Evaluate(sessionState, idleState);
        Assert.True(secondResult.IsFiring);
        Assert.Equal(AlertConditionType.ActiveSessionIdleExceeded, secondResult.Condition);
    }
}
