namespace NitechSpark.MonitoringAgent.Sensors;

public record IdleSensorResult(
    double IdleSeconds,
    bool IsSuccess,
    string? ErrorMessage = null
);

public interface IIdleSensor
{
    IdleSensorResult GetSystemIdleDuration();
}
