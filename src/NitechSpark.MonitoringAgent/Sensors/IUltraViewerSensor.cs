namespace NitechSpark.MonitoringAgent.Sensors;

public enum RemoteSessionState
{
    Inactive = 0,
    Active = 1,
    Unknown = 2
}

public enum RemoteSessionType
{
    None = 0,
    Inbound = 1,
    Outbound = 2,
    Unknown = 3
}

public record UltraViewerSessionState(
    bool IsProcessRunning,
    RemoteSessionState SessionState,
    RemoteSessionType SessionType,
    double DurationSeconds,
    DateTimeOffset? SessionStartTime,
    IReadOnlyList<string> DetectionEvidence,
    bool IsTelemetryValid,
    string StatusDescription
);

public interface IUltraViewerSensor
{
    UltraViewerSessionState EvaluateSessionState();
}
