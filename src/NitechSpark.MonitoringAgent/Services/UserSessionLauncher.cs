using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Extensions.Logging;

namespace NitechSpark.MonitoringAgent.Services;

/// <summary>
/// Spawns the lightweight Session Guard into the active interactive user session (Session 1+)
/// from the Session 0 Windows Service, overcoming Session 0 Isolation for real-time clipboard
/// and UI manipulation. Compatible with Windows 7 through Windows 11.
/// </summary>
public static class UserSessionLauncher
{
    [DllImport("kernel32.dll")]
    private static extern uint WTSGetActiveConsoleSessionId();

    [DllImport("wtsapi32.dll", SetLastError = true)]
    private static extern bool WTSQueryUserToken(uint sessionId, out IntPtr phToken);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    private static extern bool DuplicateTokenEx(
        IntPtr hExistingToken,
        uint dwDesiredAccess,
        IntPtr lpTokenAttributes,
        int ImpersonationLevel,
        int TokenType,
        out IntPtr phNewToken);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUser(
        IntPtr hToken,
        string? lpApplicationName,
        string lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string? lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string? lpReserved;
        public string? lpDesktop;
        public string? lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    private const uint MAXIMUM_ALLOWED = 0x02000000;
    private const int SecurityIdentification = 2;
    private const int TokenPrimary = 1;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint NORMAL_PRIORITY_CLASS = 0x00000020;

    public static void EnsureSessionGuardRunning(ILogger? logger = null)
    {
#if NETFRAMEWORK
        bool isWindows = true;
#else
        bool isWindows = OperatingSystem.IsWindows();
#endif
        if (!isWindows) return;

        try
        {
            uint activeSessionId = WTSGetActiveConsoleSessionId();
            if (activeSessionId == 0xFFFFFFFF)
            {
                // No active interactive console session
                return;
            }

            // Check if Session Guard is already running in the active session
            string currentExe = Process.GetCurrentProcess().MainModule?.FileName ?? string.Empty;
            string exeName = Path.GetFileNameWithoutExtension(currentExe);
            if (string.IsNullOrWhiteSpace(exeName)) exeName = "NitechSpark.MonitoringAgent";

            var procs = Process.GetProcessesByName(exeName);
            bool guardAlreadyRunning = false;
            foreach (var p in procs)
            {
                try
                {
                    if (p.Id != Process.GetCurrentProcess().Id && p.SessionId == (int)activeSessionId)
                    {
                        guardAlreadyRunning = true;
                        break;
                    }
                }
                catch { }
                finally
                {
                    p.Dispose();
                }
            }

            if (guardAlreadyRunning) return;

            // Session guard not running in the active user session; launch it via CreateProcessAsUser
            if (!WTSQueryUserToken(activeSessionId, out IntPtr hUserToken))
            {
                return;
            }

            IntPtr hPrimaryToken = IntPtr.Zero;
            try
            {
                if (!DuplicateTokenEx(hUserToken, MAXIMUM_ALLOWED, IntPtr.Zero, SecurityIdentification, TokenPrimary, out hPrimaryToken))
                {
                    return;
                }

                var si = new STARTUPINFO();
                si.cb = Marshal.SizeOf(si);
                si.lpDesktop = @"winsta0\default"; // Target interactive desktop
                si.wShowWindow = 0; // SW_HIDE

                string cmdLine = $"\"{currentExe}\" --session-guard";
                string workDir = AppContext.BaseDirectory;

                if (CreateProcessAsUser(
                    hPrimaryToken,
                    null,
                    cmdLine,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    false,
                    NORMAL_PRIORITY_CLASS | CREATE_NO_WINDOW,
                    IntPtr.Zero,
                    workDir,
                    ref si,
                    out PROCESS_INFORMATION pi))
                {
                    logger?.LogInformation("Launched SentriGrid Session Guard into user session {SessionId} (PID: {Pid})", activeSessionId, pi.dwProcessId);
                    CloseHandle(pi.hProcess);
                    CloseHandle(pi.hThread);
                }
            }
            finally
            {
                if (hPrimaryToken != IntPtr.Zero) CloseHandle(hPrimaryToken);
                CloseHandle(hUserToken);
            }
        }
        catch (Exception ex)
        {
            logger?.LogDebug(ex, "Failed to ensure session guard is running.");
        }
    }
}
