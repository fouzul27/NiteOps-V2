using System.Runtime.InteropServices;
using Microsoft.Extensions.Logging;

namespace NitechSpark.MonitoringAgent.Sensors;

public class Win32IdleSensor : IIdleSensor
{
    private readonly ILogger<Win32IdleSensor> _logger;

    [StructLayout(LayoutKind.Sequential)]
    private struct LASTINPUTINFO
    {
        public uint cbSize;
        public uint dwTime;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    public Win32IdleSensor(ILogger<Win32IdleSensor> logger)
    {
        _logger = logger;
    }

    public IdleSensorResult GetSystemIdleDuration()
    {
        try
        {
#if NETFRAMEWORK
            // .NET Framework 4.6.2 targets Windows only
#else
            if (!OperatingSystem.IsWindows())
            {
                return GetPosixIdleDuration();
            }
#endif

            var lii = new LASTINPUTINFO
            {
                cbSize = (uint)Marshal.SizeOf<LASTINPUTINFO>()
            };

            if (!GetLastInputInfo(ref lii))
            {
                int error = Marshal.GetLastWin32Error();
                string errorMsg = $"GetLastInputInfo failed with Win32 error code {error}.";
                _logger.LogWarning(errorMsg);
                return new IdleSensorResult(0, false, errorMsg);
            }

            // Calculate milliseconds since last input
            // uint dwTime represents the tick count when the last input occurred.
            // (uint)Environment.TickCount handles 32-bit tick rollover correctly via modular arithmetic.
            uint currentTick = (uint)Environment.TickCount;
            uint idleTicks = currentTick >= lii.dwTime 
                ? (currentTick - lii.dwTime) 
                : (uint.MaxValue - lii.dwTime + currentTick);

            double idleSeconds = idleTicks / 1000.0;
            return new IdleSensorResult(idleSeconds, true);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving system idle duration.");
            return new IdleSensorResult(0, false, ex.Message);
        }
    }

    private IdleSensorResult GetPosixIdleDuration()
    {
        try
        {
#if !NETFRAMEWORK
            if (OperatingSystem.IsMacOS())
            {
                var psi = new System.Diagnostics.ProcessStartInfo
                {
                    FileName = "/bin/sh",
                    Arguments = "-c \"ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}'\"",
                    RedirectStandardOutput = true,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using var proc = System.Diagnostics.Process.Start(psi);
                string? output = proc?.StandardOutput.ReadToEnd()?.Trim();
                proc?.WaitForExit(1000);
                if (double.TryParse(output, out double macSec))
                {
                    return new IdleSensorResult(macSec, true);
                }
            }
            else if (OperatingSystem.IsLinux())
            {
                var psi = new System.Diagnostics.ProcessStartInfo
                {
                    FileName = "/bin/sh",
                    Arguments = "-c \"command -v xprintidle >/dev/null 2>&1 && xprintidle || echo 0\"",
                    RedirectStandardOutput = true,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using var proc = System.Diagnostics.Process.Start(psi);
                string? output = proc?.StandardOutput.ReadToEnd()?.Trim();
                proc?.WaitForExit(1000);
                if (double.TryParse(output, out double ms))
                {
                    return new IdleSensorResult(ms / 1000.0, true);
                }
            }
#endif
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "POSIX idle probe fallback.");
        }

        return new IdleSensorResult(0, true);
    }
}
