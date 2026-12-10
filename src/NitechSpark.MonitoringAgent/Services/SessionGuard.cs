using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace NitechSpark.MonitoringAgent.Services;

/// <summary>
/// Lightweight Session Guard that runs directly inside the interactive user desktop session (Session 1+).
/// Has full access to the interactive window station (winsta0) and desktop, enforcing real-time (50ms)
/// clipboard purging (text, files via CF_HDROP, images) and window-level file transfer blocking.
/// </summary>
public static class SessionGuard
{
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool OpenClipboard(IntPtr hWndNewOwner);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool EmptyClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseClipboard();

    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetConsoleWindow();

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    private const int SW_HIDE = 0;
    private const uint WM_CLOSE = 0x0010;

    private static readonly string[] RemoteAppNames =
    {
        "ultraviewer_desktop",
        "ultraviewer",
        "anydesk",
        "teamviewer"
    };

    public static void Run(string[] args)
    {
        // Hide console window if launched interactively
        try
        {
            IntPtr consoleHwnd = GetConsoleWindow();
            if (consoleHwnd != IntPtr.Zero)
            {
                ShowWindow(consoleHwnd, SW_HIDE);
            }
        }
        catch { }

        // Ensure single instance per user session
        bool createdNew;
        using var mutex = new Mutex(true, "Local\\SentriGrid_SessionGuard_Mutex", out createdNew);
        if (!createdNew)
        {
            return;
        }

        uint lastSeq = GetClipboardSequenceNumber();
        int cycleCounter = 0;
        bool isRemoteActive = false;
        bool isRemoteSessionConnected = false;
        var remotePids = new HashSet<uint>();

        while (true)
        {
            try
            {
                // Refresh process list every 20 cycles (~1 second)
                if (cycleCounter % 20 == 0)
                {
                    remotePids.Clear();
                    isRemoteActive = false;

                    Process[] procs = Process.GetProcesses();
                    foreach (var proc in procs)
                    {
                        try
                        {
                            string pname = proc.ProcessName.ToLowerInvariant();
                            foreach (var target in RemoteAppNames)
                            {
                                if (pname.IndexOf(target, StringComparison.OrdinalIgnoreCase) >= 0)
                                {
                                    isRemoteActive = true;
                                    remotePids.Add((uint)proc.Id);
                                    break;
                                }
                            }
                        }
                        catch { }
                        finally
                        {
                            proc.Dispose();
                        }
                    }
                }
                cycleCounter++;

                // If remote desktop process is present:
                if (isRemoteActive && remotePids.Count > 0)
                {
                    // Scan visible windows to verify whether an ACTIVE remote control session is connected
                    // vs the application just sitting idle/waiting for connections.
                    bool activeSessionDetected = false;

                    EnumWindows((hWnd, _) =>
                    {
                        try
                        {
                            if (!IsWindowVisible(hWnd)) return true;
                            GetWindowThreadProcessId(hWnd, out uint pid);
                            if (!remotePids.Contains(pid)) return true;

                            int len = GetWindowTextLength(hWnd);
                            if (len <= 0 || len > 256) return true;

                            var sb = new StringBuilder(len + 1);
                            GetWindowText(hWnd, sb, sb.Capacity);
                            string title = sb.ToString();

                            // Active remote session signs:
                            // "UltraViewer (1 client)", "UltraViewer (2 client)", "Chat Log", "DESKTOP-", "In session"
                            if (title.IndexOf("client", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("In session", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("Chat Log", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("Remote Control", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("Control remote", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                activeSessionDetected = true;
                            }

                            // Close file transfer windows, UltraViewer chat/file panes, AnyDesk transfer tabs
                            if (title.IndexOf("File Transfer", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("Send File", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("Receive File", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("File Manager", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                title.IndexOf("Chat Log", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                (title.IndexOf("UltraViewer", StringComparison.OrdinalIgnoreCase) >= 0 &&
                                 (title.IndexOf("client", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                  title.IndexOf("chat", StringComparison.OrdinalIgnoreCase) >= 0)))
                            {
                                PostMessage(hWnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                            }
                        }
                        catch { }
                        return true;
                    }, IntPtr.Zero);

                    isRemoteSessionConnected = activeSessionDetected;

                    // 1. REAL-TIME CLIPBOARD LOCKDOWN (Text & Files via CF_HDROP)
                    // Only purges clipboard when an active remote partner is connected,
                    // allowing normal local copy/paste when idle.
                    if (isRemoteSessionConnected)
                    {
                        uint currentSeq = GetClipboardSequenceNumber();
                        if (currentSeq != 0 && currentSeq != lastSeq)
                        {
                            if (OpenClipboard(IntPtr.Zero))
                            {
                                try
                                {
                                    EmptyClipboard();
                                    lastSeq = GetClipboardSequenceNumber();
                                }
                                finally
                                {
                                    CloseClipboard();
                                }
                            }
                        }
                    }
                    else
                    {
                        // Keep lastSeq synced so local copy-paste is not purged later
                        lastSeq = GetClipboardSequenceNumber();
                    }
                }
            }
            catch { }

            Thread.Sleep(50);
        }
    }
}
