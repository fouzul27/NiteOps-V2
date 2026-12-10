using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Sensors;

namespace NitechSpark.MonitoringAgent.Services;

public enum AlertConditionType
{
    None,
    ProcessOpenNoSession,
    ActiveSessionIdleExceeded,
    ActiveSessionActiveUser,
    AgentTelemetryStale,
    SessionDetectionInvalid
}

public record AlertEvaluationResult(
    AlertConditionType Condition,
    bool IsFiring,
    string Summary,
    DateTimeOffset Timestamp
);

public class AlertLogicEvaluator
{
    private readonly ILogger<AlertLogicEvaluator> _logger;
    private readonly AgentOptions _options;
    
    // State-change tracking & cooldown management
    private AlertConditionType _lastFiredCondition = AlertConditionType.None;
    private DateTimeOffset _lastAlertTime = DateTimeOffset.MinValue;
    private bool _wasIdleFiring = false;

    public AlertLogicEvaluator(
        ILogger<AlertLogicEvaluator> logger,
        IOptions<AgentOptions> options)
    {
        _logger = logger;
        _options = options.Value;
    }

    public AlertEvaluationResult Evaluate(
        UltraViewerSessionState sessionState,
        IdleSensorResult idleResult)
    {
        var now = DateTimeOffset.UtcNow;
        var activeCondition = AlertConditionType.None;
        string summary = "Normal operation.";

        // Rule 5: Session detection unavailable or invalid
        if (!sessionState.IsTelemetryValid || sessionState.SessionState == RemoteSessionState.Unknown)
        {
            activeCondition = AlertConditionType.SessionDetectionInvalid;
            summary = $"Session-state detection unavailable or invalid: {sessionState.StatusDescription}";
        }
        // Rule 2 & 3: Active remote session logic
        else if (sessionState.SessionState == RemoteSessionState.Active)
        {
            if (idleResult.IsSuccess && idleResult.IdleSeconds > _options.IdleThresholdSeconds)
            {
                activeCondition = AlertConditionType.ActiveSessionIdleExceeded;
                summary = $"Active UltraViewer session ({sessionState.SessionType}) with endpoint idle for {idleResult.IdleSeconds:F0}s (threshold: {_options.IdleThresholdSeconds}s).";
            }
            else
            {
                activeCondition = AlertConditionType.ActiveSessionActiveUser;
                summary = $"Active UltraViewer session with user activity present (idle: {idleResult.IdleSeconds:F0}s).";
            }
        }
        // Rule 1: UltraViewer open, but no active remote session detected
        else if (sessionState.IsProcessRunning && sessionState.SessionState == RemoteSessionState.Inactive)
        {
            activeCondition = AlertConditionType.ProcessOpenNoSession;
            summary = "UltraViewer application is open, but no remote session is active.";
        }

        // Deduplication and cooldown processing
        bool isStateChanged = (activeCondition != _lastFiredCondition);
        bool cooldownExpired = (now - _lastAlertTime).TotalSeconds >= _options.AlertCooldownSeconds;

        if (activeCondition == AlertConditionType.ActiveSessionIdleExceeded)
        {
            if (isStateChanged || cooldownExpired)
            {
                _lastAlertTime = now;
                _logger.LogWarning("[ALERT] {Summary}", summary);
            }
            _wasIdleFiring = true;
        }
        else
        {
            if (_wasIdleFiring && activeCondition != AlertConditionType.ActiveSessionIdleExceeded)
            {
                _logger.LogInformation("[RESOLVED] Idle during active session condition resolved: {Summary}", summary);
                _wasIdleFiring = false;
            }
        }

        _lastFiredCondition = activeCondition;

        return new AlertEvaluationResult(
            Condition: activeCondition,
            IsFiring: activeCondition == AlertConditionType.ActiveSessionIdleExceeded,
            Summary: summary,
            Timestamp: now
        );
    }
}
