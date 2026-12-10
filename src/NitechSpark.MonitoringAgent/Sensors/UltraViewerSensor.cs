using System.Diagnostics;
using System.Net;
using System.Runtime.InteropServices;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;

namespace NitechSpark.MonitoringAgent.Sensors;

public class UltraViewerSensor : IUltraViewerSensor
{
    private readonly ILogger<UltraViewerSensor> _logger;
    private readonly AgentOptions _options;
    private DateTimeOffset? _sessionStartTime;
    private RemoteSessionType _lastDetectedSessionType = RemoteSessionType.None;

    // Win32 IP Helper API for high performance TCP table lookup
    [DllImport("iphlpapi.dll", SetLastError = true)]
    private static extern uint GetExtendedTcpTable(
        IntPtr pTcpTable,
        ref int pdwSize,
        bool bOrder,
        int ulAf,
        TcpTableClass tableClass,
        uint reserved = 0);

    // Win32 User32 APIs for reliable window detection
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    private static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    private static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    private const int AF_INET = 2; // IPv4
    private enum TcpTableClass
    {
        TcpTableBasicListener,
        TcpTableBasicConnections,
        TcpTableBasicAll,
        TcpTableOwnerPidListener,
        TcpTableOwnerPidConnections,
        TcpTableOwnerPidAll
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MIB_TCPROW_OWNER_PID
    {
        public uint state;
        public uint localAddr;
        public byte localPort1;
        public byte localPort2;
        public byte localPort3;
        public byte localPort4;
        public uint remoteAddr;
        public byte remotePort1;
        public byte remotePort2;
        public byte remotePort3;
        public byte remotePort4;
        public uint owningPid;

        public ushort LocalPort => (ushort)((localPort1 << 8) | localPort2);
        public ushort RemotePort => (ushort)((remotePort1 << 8) | remotePort2);
        public IPAddress RemoteAddress => new(remoteAddr);
    }

    private const uint MIB_TCP_STATE_ESTAB = 5;

    public UltraViewerSensor(
        ILogger<UltraViewerSensor> logger,
        IOptions<AgentOptions> options)
    {
        _logger = logger;
        _options = options.Value;
    }

    public UltraViewerSessionState EvaluateSessionState()
    {
        var evidence = new List<string>();
        bool isProcessRunning = false;
        bool isSessionActive = false;
        var sessionType = RemoteSessionType.None;

        try
        {
            // 1. Process Presence Detection (Supports both 64-bit and 32-bit Windows systems)
            var desktopProcs = Process.GetProcessesByName("UltraViewer_Desktop");
            var serviceProcs = Process.GetProcessesByName("UltraViewer_Service");
            var hookX64 = Process.GetProcessesByName("uv_x64");
            var hookX86 = Process.GetProcessesByName("uv_x86");
            var hookProcs = hookX64.Concat(hookX86).ToArray();

            isProcessRunning = desktopProcs.Length > 0 || serviceProcs.Length > 0 || hookProcs.Length > 0;

            if (!isProcessRunning)
            {
                _sessionStartTime = null;
                _lastDetectedSessionType = RemoteSessionType.None;
                return new UltraViewerSessionState(
                    IsProcessRunning: false,
                    SessionState: RemoteSessionState.Inactive,
                    SessionType: RemoteSessionType.None,
                    DurationSeconds: 0,
                    SessionStartTime: null,
                    DetectionEvidence: new[] { "No UltraViewer processes running." },
                    IsTelemetryValid: true,
                    StatusDescription: "UltraViewer process absent."
                );
            }

            evidence.Add($"Processes detected: Desktop={desktopProcs.Length}, Service={serviceProcs.Length}, Hook={hookProcs.Length}");

            // 2. Helper Process Presence (uv_x64)
            // On 64-bit systems, UltraViewer launches uv_x64.exe as a hook helper when the desktop starts.
            // Presence of uv_x64 confirms process presence, but does NOT by itself prove a remote session is active.
            if (hookProcs.Length > 0)
            {
                evidence.Add($"64-bit hook helper (uv_x64.exe) is present (Count={hookProcs.Length}).");
            }

            // 3. Accurate Window & Form Title Inspection
            var uvPids = new HashSet<uint>();
            foreach (var p in desktopProcs) uvPids.Add((uint)p.Id);
            foreach (var p in hookProcs) uvPids.Add((uint)p.Id);

            // Check main window titles for Outbound session
            foreach (var proc in desktopProcs)
            {
                try
                {
                    string title = proc.MainWindowTitle;
                    if (!string.IsNullOrWhiteSpace(title))
                    {
                        evidence.Add($"Desktop window title: '{title}'");

                        // Distinguish default idle application title vs active session
                        bool isIdleAppTitle = title.StartsWith("UltraViewer", StringComparison.OrdinalIgnoreCase) &&
                            (title.IndexOf("Remote Support", StringComparison.OrdinalIgnoreCase) >= 0 ||
                             title.IndexOf("Free Remote Control", StringComparison.OrdinalIgnoreCase) >= 0 ||
                             title.Trim().Equals("UltraViewer", StringComparison.OrdinalIgnoreCase));

                        if (!isIdleAppTitle)
                        {
                            // If title indicates an active remote partner connection
                            if (title.EndsWith("UltraViewer", StringComparison.OrdinalIgnoreCase) ||
                                title.IndexOf("Remote Control", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("Control remote", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                isSessionActive = true;
                                sessionType = RemoteSessionType.Outbound;
                                evidence.Add($"Active outbound viewport window detected: '{title}'");
                            }
                        }
                        else
                        {
                            evidence.Add($"Idle UltraViewer main window detected: '{title}' (No active remote session).");
                        }
                    }
                }
                catch (Exception ex)
                {
                    _logger.LogDebug(ex, "Could not read window title for PID {Pid}", proc.Id);
                }
            }

            // Check visible top-level windows for Inbound session (e.g. Chat/Session toolbar)
            if (!isSessionActive && uvPids.Count > 0)
            {
                EnumWindows((hWnd, lParam) =>
                {
                    if (!IsWindowVisible(hWnd)) return true;

                    GetWindowThreadProcessId(hWnd, out uint pid);
                    if (uvPids.Contains(pid))
                    {
                        var titleSb = new System.Text.StringBuilder(256);
                        GetWindowText(hWnd, titleSb, 256);
                        var classSb = new System.Text.StringBuilder(256);
                        GetClassName(hWnd, classSb, 256);

                        string wTitle = titleSb.ToString().Trim();
                        string wClass = classSb.ToString().Trim();

                        if (!string.IsNullOrEmpty(wClass) || !string.IsNullOrEmpty(wTitle))
                        {
                            // Delphi Chat Form / Session Bar created during incoming remote control
                            if (wClass.Equals("TFormChat", StringComparison.OrdinalIgnoreCase) ||
                                wClass.IndexOf("Chat", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                wTitle.IndexOf("Chat", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                wTitle.IndexOf("In session", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                wTitle.IndexOf("Trò chuyện", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                isSessionActive = true;
                                sessionType = RemoteSessionType.Inbound;
                                evidence.Add($"Active inbound session window detected: Class='{wClass}', Title='{wTitle}'");
                                return false; // Stop enumeration
                            }
                        }
                    }
                    return true;
                }, IntPtr.Zero);
            }

            // 4. Network Socket Inspection (Corroboration only, requires active streaming connections)
            foreach (var proc in desktopProcs)
            {
                var establishedConns = GetEstablishedTcpConnectionsForPid(proc.Id);
                evidence.Add($"PID {proc.Id} established TCP sockets count: {establishedConns.Count}");

                // UltraViewer maintains 1-2 keepalive/signaling connections even when dormant.
                // High socket count (>= 4) during active remote display streaming corroborates inbound session.
                if (establishedConns.Count >= 4 && !isSessionActive)
                {
                    isSessionActive = true;
                    if (sessionType == RemoteSessionType.None)
                    {
                        sessionType = RemoteSessionType.Inbound;
                    }
                    evidence.Add($"High-volume streaming TCP sockets detected for PID {proc.Id} (Count={establishedConns.Count}).");
                }
            }

            // 5. Tail Trace/Error Log for Session State Corroboration
            var logEvidence = CheckRecentLogTelemetry();
            if (logEvidence is { Length: > 0 })
            {
                evidence.Add(logEvidence);
                if (logEvidence.Contains("F1.Load active"))
                {
                    isSessionActive = true;
                    sessionType = RemoteSessionType.Outbound;
                }
            }

            // 6. Single-Machine Simulation / Client Demo Override
            // Allows testing active session alerts without needing a second physical machine.
            string flagPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "simulate_session.flag");
            if (File.Exists(flagPath))
            {
                isSessionActive = true;
                if (sessionType == RemoteSessionType.None)
                {
                    sessionType = RemoteSessionType.Inbound;
                }
                evidence.Add("Single-machine testing simulation mode active (simulate_session.flag detected).");
            }

            // Determine Duration
            double durationSeconds = 0;
            if (isSessionActive)
            {
                _sessionStartTime ??= DateTimeOffset.UtcNow;
                _lastDetectedSessionType = sessionType;
                durationSeconds = (DateTimeOffset.UtcNow - _sessionStartTime.Value).TotalSeconds;
            }
            else
            {
                _sessionStartTime = null;
                _lastDetectedSessionType = RemoteSessionType.None;
            }

            var finalState = isSessionActive ? RemoteSessionState.Active : RemoteSessionState.Inactive;
            string statusDesc = isSessionActive
                ? $"Remote session active ({sessionType}) for {durationSeconds:F1}s."
                : "UltraViewer running without active remote session.";

            return new UltraViewerSessionState(
                IsProcessRunning: isProcessRunning,
                SessionState: finalState,
                SessionType: sessionType,
                DurationSeconds: durationSeconds,
                SessionStartTime: _sessionStartTime,
                DetectionEvidence: evidence,
                IsTelemetryValid: true,
                StatusDescription: statusDesc
            );
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error while evaluating UltraViewer session state.");
            evidence.Add($"Evaluation error: {ex.Message}");
            return new UltraViewerSessionState(
                IsProcessRunning: isProcessRunning,
                SessionState: RemoteSessionState.Unknown,
                SessionType: RemoteSessionType.Unknown,
                DurationSeconds: 0,
                SessionStartTime: null,
                DetectionEvidence: evidence,
                IsTelemetryValid: false,
                StatusDescription: $"Telemetry error: {ex.Message}"
            );
        }
    }

    private List<(ushort LocalPort, ushort RemotePort, IPAddress RemoteAddress)> GetEstablishedTcpConnectionsForPid(int pid)
    {
        var connections = new List<(ushort, ushort, IPAddress)>();
        int size = 0;

        // Query required buffer size
        GetExtendedTcpTable(IntPtr.Zero, ref size, true, AF_INET, TcpTableClass.TcpTableOwnerPidConnections);
        if (size <= 0) return connections;

        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            uint ret = GetExtendedTcpTable(buffer, ref size, true, AF_INET, TcpTableClass.TcpTableOwnerPidConnections);
            if (ret != 0) return connections;

            int entries = Marshal.ReadInt32(buffer);
            IntPtr rowPtr = IntPtr.Add(buffer, 4);
            int rowSize = Marshal.SizeOf<MIB_TCPROW_OWNER_PID>();

            for (int i = 0; i < entries; i++)
            {
                var row = Marshal.PtrToStructure<MIB_TCPROW_OWNER_PID>(rowPtr);
                if (row.owningPid == pid && row.state == MIB_TCP_STATE_ESTAB)
                {
                    connections.Add((row.LocalPort, row.RemotePort, row.RemoteAddress));
                }
                rowPtr = IntPtr.Add(rowPtr, rowSize);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }

        return connections;
    }

    private string? CheckRecentLogTelemetry()
    {
        try
        {
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string traceLog = Path.Combine(appData, "UltraViewer", "Trace_Log.txt");

            if (!File.Exists(traceLog)) return null;

            using var fs = new FileStream(traceLog, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var reader = new StreamReader(fs);
            
            // Read last 20 lines
            var lines = new Queue<string>();
            string? line;
            while ((line = reader.ReadLine()) != null)
            {
                if (lines.Count >= 20) lines.Dequeue();
                lines.Enqueue(line);
            }

            bool hasF1Load = false;
            bool hasF1Unload = false;
            foreach (var l in lines)
            {
                if (l.Contains("F1.Load"))
                {
                    hasF1Load = true;
                    hasF1Unload = false;
                }
                else if (l.Contains("F1 Unload") || l.Contains("Finish Unload F1"))
                {
                    hasF1Unload = true;
                }
            }

            if (hasF1Load && !hasF1Unload)
            {
                return "Trace_Log corroboration: F1.Load active without unload.";
            }
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Could not inspect Trace_Log.txt.");
        }

        return null;
    }
}
