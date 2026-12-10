using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Win32;
using NitechSpark.MonitoringAgent.Configuration;

namespace NitechSpark.MonitoringAgent.Sensors;

public sealed class DlpStatusSnapshot
{
    public bool Enabled { get; set; }
    public bool RemoteAppDetected { get; set; }
    public string ActiveRemoteApp { get; set; } = string.Empty;
    public bool ClipboardLockdownActive { get; set; }
    public long ClipboardClearedTotal { get; set; }
    public bool FileTransferBlockActive { get; set; }
    public long FileTransferBlockedTotal { get; set; }
    public bool WallpaperEnforced { get; set; }
    public bool UsbStorageBlocked { get; set; }
    public bool ScreenCaptureDetected { get; set; }
    public long ProcessViolationsTotal { get; set; }
    public bool WebDomainsBlocked { get; set; }
    public int BlockedWebDomainsCount { get; set; }
    public string LastPolicyEvent { get; set; } = "Nominal";
    public DateTimeOffset EvaluatedAtUtc { get; set; } = DateTimeOffset.UtcNow;
}

/// <summary>
/// Module 2: SparkLock DLP Guard
/// Enforces remote session clipboard lockdown, corporate wallpaper policy,
/// USB mass storage restriction, screen capture detection, and process blacklist.
/// Compatible with Windows 7 SP1 (net462) through Windows 11 (net8.0).
/// </summary>
public sealed class DlpGuardService
{
    private readonly ILogger<DlpGuardService> _logger;
    private readonly AgentOptions _options;
    private readonly object _lock = new();

    private long _clipboardClearedTotal;
    private long _fileTransferBlockedTotal;
    private long _processViolationsTotal;
    private uint _lastClipboardSeq;
    private string _lastPolicyEvent = "Nominal";
    private string _cachedWallpaperUrl = string.Empty;
    private string _cachedWallpaperLocalPath = string.Empty;
    private DlpStatusSnapshot _latestSnapshot = new();

    private static readonly string[] ScreenCaptureProcessNames =
    {
        "snippingtool",
        "screenclippinghost",
        "obs64",
        "obs32",
        "sharex",
        "greenshot",
        "lightshot"
    };

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool OpenClipboard(IntPtr hWndNewOwner);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool EmptyClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseClipboard();

    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern int SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni);

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    private const uint WM_CLOSE = 0x0010;
    private const int SPI_SETDESKWALLPAPER = 20;
    private const int SPIF_UPDATEINIFILE = 0x01;
    private const int SPIF_SENDCHANGE = 0x02;

    public DlpGuardService(ILogger<DlpGuardService> logger, IOptions<AgentOptions> options)
    {
        _logger = logger;
        _options = options.Value;
    }

    public DlpStatusSnapshot LatestSnapshot
    {
        get { lock (_lock) { return _latestSnapshot; } }
    }

    public DlpStatusSnapshot Evaluate(bool moduleLicensed, bool isSessionActive = true)
    {
        var dlp = _options.DlpGuard ?? new DlpGuardOptions();
        if (!dlp.Enabled || !moduleLicensed)
        {
            var disabled = new DlpStatusSnapshot
            {
                Enabled = false,
                LastPolicyEvent = !dlp.Enabled ? "DLP Guard Disabled" : "Module Not Licensed",
                EvaluatedAtUtc = DateTimeOffset.UtcNow
            };
            lock (_lock) { _latestSnapshot = disabled; }
            return disabled;
        }

        Process[] processes = Array.Empty<Process>();
        try
        {
            processes = Process.GetProcesses();
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "DLP Guard failed to enumerate processes.");
        }

        try
        {
            // 1. Detect active remote desktop applications (UltraViewer, AnyDesk, TeamViewer)
            string? activeRemoteApp = null;
            var remoteTargets = dlp.RemoteDesktopProcesses ?? new List<string>();
            foreach (var proc in processes)
            {
                try
                {
                    string pname = proc.ProcessName;
                    foreach (var target in remoteTargets)
                    {
                        if (pname.IndexOf(target, StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            activeRemoteApp = pname;
                            break;
                        }
                    }
                    if (activeRemoteApp != null) break;
                }
                catch { }
            }

            bool remoteActive = activeRemoteApp != null;

#if NETFRAMEWORK
            bool isWindows = true;
#else
            bool isWindows = OperatingSystem.IsWindows();
#endif

            // 2. Clipboard Lockdown during active remote sessions (Windows user32.dll)
            // Locks down clipboard ONLY during an active remote control session, allowing normal local copy-paste when idle.
            bool clipboardLockdownActive = isWindows && dlp.BlockClipboardDuringRemoteSession && remoteActive && isSessionActive;
            if (clipboardLockdownActive)
            {
                EnforceClipboardLockdown(activeRemoteApp!);
            }

            // 2b. Remote File Transfer Window Blocker (Windows user32.dll)
            bool fileTransferBlockActive = isWindows && dlp.BlockRemoteFileTransfer && remoteActive;
            if (fileTransferBlockActive)
            {
                BlockRemoteFileTransferWindows(processes, remoteTargets);
            }

            // 3. Corporate Wallpaper Policy (Windows Registry)
            bool wallpaperOk = false;
            if (isWindows && dlp.EnforceCorporateWallpaper && !string.IsNullOrWhiteSpace(dlp.CorporateWallpaperPath))
            {
                wallpaperOk = EnforceWallpaperPolicy(dlp.CorporateWallpaperPath);
            }

            // 4. USB Mass Storage Policy (Windows Registry)
            bool usbBlocked = isWindows && CheckOrEnforceUsbPolicy(dlp.BlockUsbMassStorage);

            // 5. Screen Capture Tool Detection
            bool screenCaptureDetected = false;
            if (dlp.MonitorScreenCaptureTools)
            {
                foreach (var proc in processes)
                {
                    try
                    {
                        string pname = proc.ProcessName.ToLowerInvariant();
                        if (Array.IndexOf(ScreenCaptureProcessNames, pname) >= 0)
                        {
                            screenCaptureDetected = true;
                            _lastPolicyEvent = $"Screen capture tool detected: {proc.ProcessName}";
                            break;
                        }
                    }
                    catch { }
                }
            }

            // 6. Process Blacklist Enforcement
            if (dlp.EnforceProcessBlacklist && dlp.BlacklistedProcesses != null && dlp.BlacklistedProcesses.Count > 0)
            {
                EnforceProcessBlacklist(processes, dlp.BlacklistedProcesses);
            }

            // 7. System-Wide Web Domain & URL Blocker (Hosts Engine)
            bool webBlocked = isWindows && dlp.BlockWebDomains;
            if (isWindows)
            {
                EnforceWebDomainBlockPolicy(dlp.BlockWebDomains, dlp.BlockedWebDomains);
            }

            var snapshot = new DlpStatusSnapshot
            {
                Enabled = true,
                RemoteAppDetected = remoteActive,
                ActiveRemoteApp = activeRemoteApp ?? string.Empty,
                ClipboardLockdownActive = clipboardLockdownActive,
                ClipboardClearedTotal = Interlocked.Read(ref _clipboardClearedTotal),
                FileTransferBlockActive = fileTransferBlockActive,
                FileTransferBlockedTotal = Interlocked.Read(ref _fileTransferBlockedTotal),
                WallpaperEnforced = wallpaperOk,
                UsbStorageBlocked = usbBlocked,
                ScreenCaptureDetected = screenCaptureDetected,
                ProcessViolationsTotal = Interlocked.Read(ref _processViolationsTotal),
                WebDomainsBlocked = webBlocked,
                BlockedWebDomainsCount = dlp.BlockedWebDomains?.Count ?? 0,
                LastPolicyEvent = _lastPolicyEvent,
                EvaluatedAtUtc = DateTimeOffset.UtcNow
            };

            lock (_lock) { _latestSnapshot = snapshot; }
            return snapshot;
        }
        finally
        {
            foreach (var p in processes)
            {
                try { p.Dispose(); } catch { }
            }
        }
    }

    private void BlockRemoteFileTransferWindows(Process[] processes, List<string> remoteTargets)
    {
        try
        {
            var remotePids = new HashSet<uint>();
            foreach (var proc in processes)
            {
                try
                {
                    foreach (var target in remoteTargets)
                    {
                        if (proc.ProcessName.IndexOf(target, StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            remotePids.Add((uint)proc.Id);
                            break;
                        }
                    }
                }
                catch { }
            }

            if (remotePids.Count == 0) return;

            EnumWindows((hWnd, _) =>
            {
                if (!IsWindowVisible(hWnd)) return true;
                GetWindowThreadProcessId(hWnd, out uint pid);
                if (!remotePids.Contains(pid)) return true;

                int len = GetWindowTextLength(hWnd);
                if (len <= 0 || len > 256) return true;

                var sb = new System.Text.StringBuilder(len + 1);
                GetWindowText(hWnd, sb, sb.Capacity);
                string title = sb.ToString();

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
                    Interlocked.Increment(ref _fileTransferBlockedTotal);
                    _lastPolicyEvent = $"Blocked remote file transfer window: {title}";
                    _logger.LogWarning("DLP Guard closed remote file transfer window: {Title}", title);
                }

                return true;
            }, IntPtr.Zero);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Remote file transfer window check failed.");
        }
    }

    private void EnforceClipboardLockdown(string remoteAppName)
    {
        try
        {
            uint seq = GetClipboardSequenceNumber();
            if (seq == 0 || seq == _lastClipboardSeq) return;

            if (OpenClipboard(IntPtr.Zero))
            {
                try
                {
                    if (EmptyClipboard())
                    {
                        _lastClipboardSeq = GetClipboardSequenceNumber();
                        Interlocked.Increment(ref _clipboardClearedTotal);
                        _lastPolicyEvent = $"Clipboard cleared during {remoteAppName} session";
                        _logger.LogInformation("DLP Guard cleared clipboard during active remote app ({RemoteApp}).", remoteAppName);
                    }
                }
                finally
                {
                    CloseClipboard();
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Clipboard lockdown check failed.");
        }
    }

    // Shared client for corporate wallpaper downloads (replaces the obsolete WebClient).
    private static readonly HttpClient WallpaperHttpClient = new();

    private bool EnforceWallpaperPolicy(string targetPath)
    {
        try
        {
            string localPath = targetPath;
            if (targetPath.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                targetPath.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                if (!string.Equals(_cachedWallpaperUrl, targetPath, StringComparison.OrdinalIgnoreCase) ||
                    string.IsNullOrEmpty(_cachedWallpaperLocalPath) ||
                    !File.Exists(_cachedWallpaperLocalPath))
                {
                    string cacheDir = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                        "SentriGrid");
                    Directory.CreateDirectory(cacheDir);

                    string ext = Path.GetExtension(new Uri(targetPath).AbsolutePath);
                    if (string.IsNullOrWhiteSpace(ext)) ext = ".jpg";
                    string dest = Path.Combine(cacheDir, "corporate_wallpaper" + ext);

                    // Only http and https reach this branch, which HttpClient supports.
                    using (var wallpaperResponse = WallpaperHttpClient.GetAsync(targetPath).GetAwaiter().GetResult())
                    {
                        wallpaperResponse.EnsureSuccessStatusCode();
                        using var wallpaperSource = wallpaperResponse.Content.ReadAsStreamAsync().GetAwaiter().GetResult();
                        using var wallpaperFile = File.Create(dest);
                        wallpaperSource.CopyTo(wallpaperFile);
                    }

                    _cachedWallpaperUrl = targetPath;
                    _cachedWallpaperLocalPath = dest;
                    _logger.LogInformation("DLP Guard downloaded centralized wallpaper from {Url} to {Dest}", targetPath, dest);
                }
                localPath = _cachedWallpaperLocalPath;
            }

            if (!File.Exists(localPath)) return false;

            string effectivePath = localPath;
#if NETFRAMEWORK
            // Windows 7 SPI_SETDESKWALLPAPER requires a .bmp file to render immediately on desktop
            if (!localPath.EndsWith(".bmp", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    string bmpPath = Path.ChangeExtension(localPath, ".bmp");
                    if (!File.Exists(bmpPath) || File.GetLastWriteTimeUtc(bmpPath) < File.GetLastWriteTimeUtc(localPath))
                    {
                        using (var img = System.Drawing.Image.FromFile(localPath))
                        {
                            img.Save(bmpPath, System.Drawing.Imaging.ImageFormat.Bmp);
                        }
                    }
                    effectivePath = bmpPath;
                }
                catch (Exception ex)
                {
                    _logger.LogDebug(ex, "Could not convert image to BMP for Windows 7 wallpaper rendering.");
                }
            }
#endif

            using var key = Registry.CurrentUser.OpenSubKey(@"Control Panel\Desktop", writable: true);
            string? current = key?.GetValue("Wallpaper") as string;
            if (!string.Equals(current, effectivePath, StringComparison.OrdinalIgnoreCase))
            {
                key?.SetValue("Wallpaper", effectivePath);
                key?.SetValue("WallpaperStyle", "2"); // Stretched to fit screen
                key?.SetValue("TileWallpaper", "0");
                SystemParametersInfo(SPI_SETDESKWALLPAPER, 0, effectivePath, SPIF_UPDATEINIFILE | SPIF_SENDCHANGE);
                _lastPolicyEvent = "Corporate wallpaper policy re-applied";
                _logger.LogInformation("DLP Guard enforced corporate wallpaper: {Path}", effectivePath);
            }
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Wallpaper enforcement skipped or unauthorized.");
            return false;
        }
    }

    private bool CheckOrEnforceUsbPolicy(bool blockUsb)
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\USBSTOR", writable: blockUsb);
            if (key == null) return false;

            object? val = key.GetValue("Start");
            int currentStart = val is int i ? i : 3;
            if (blockUsb && currentStart != 4)
            {
                key.SetValue("Start", 4, RegistryValueKind.DWord);
                _lastPolicyEvent = "USB Mass Storage blocked (USBSTOR=4)";
                _logger.LogWarning("DLP Guard blocked USB Mass Storage via USBSTOR registry policy.");
                return true;
            }
            return currentStart == 4;
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "USBSTOR policy check requires elevated privileges.");
            return false;
        }
    }

    private void EnforceProcessBlacklist(Process[] processes, List<string> blacklist)
    {
        foreach (var proc in processes)
        {
            try
            {
                string pname = proc.ProcessName;
                foreach (var blocked in blacklist)
                {
                    if (string.IsNullOrWhiteSpace(blocked)) continue;
                    if (string.Equals(pname, blocked.Trim(), StringComparison.OrdinalIgnoreCase))
                    {
                        proc.Kill();
                        Interlocked.Increment(ref _processViolationsTotal);
                        _lastPolicyEvent = $"Terminated blacklisted process: {pname}";
                        _logger.LogWarning("DLP Guard terminated blacklisted process: {ProcessName} (PID {Pid})", pname, proc.Id);
                    }
                }
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "Failed to terminate blacklisted process.");
            }
        }
    }

    private void EnforceWebDomainBlockPolicy(bool enabled, List<string>? domains)
    {
        try
        {
            string hostsPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "drivers", "etc", "hosts");
            if (!File.Exists(hostsPath)) return;

            string content = File.ReadAllText(hostsPath);
            const string startMarker = "# START NITEOPS DLP BLOCKED DOMAINS";
            const string endMarker = "# END NITEOPS DLP BLOCKED DOMAINS";

            int sIdx = content.IndexOf(startMarker, StringComparison.OrdinalIgnoreCase);
            int eIdx = content.IndexOf(endMarker, StringComparison.OrdinalIgnoreCase);

            string cleanContent = content;
            if (sIdx >= 0 && eIdx >= 0 && eIdx > sIdx)
            {
                cleanContent = content.Substring(0, sIdx).TrimEnd() + Environment.NewLine +
                               content.Substring(eIdx + endMarker.Length).TrimStart();
            }

            if (enabled && domains != null && domains.Count > 0)
            {
                var sb = new System.Text.StringBuilder(cleanContent.TrimEnd());
                sb.AppendLine();
                sb.AppendLine(startMarker);
                foreach (var raw in domains)
                {
                    string d = raw.Trim().ToLowerInvariant();
                    if (string.IsNullOrWhiteSpace(d)) continue;
                    sb.AppendLine($"127.0.0.1 {d}");
                    if (!d.StartsWith("www.", StringComparison.OrdinalIgnoreCase))
                    {
                        sb.AppendLine($"127.0.0.1 www.{d}");
                    }
                }
                sb.AppendLine(endMarker);
                string newContent = sb.ToString();
                if (!string.Equals(content, newContent, StringComparison.Ordinal))
                {
                    File.WriteAllText(hostsPath, newContent);
                    _logger.LogInformation("NiteOps DLP Guard applied system-wide web block on {Count} domain(s).", domains.Count);
                }
            }
            else if (sIdx >= 0)
            {
                File.WriteAllText(hostsPath, cleanContent.TrimEnd() + Environment.NewLine);
                _logger.LogInformation("NiteOps DLP Guard cleared web domain block policy.");
            }
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Failed to enforce web domain block policy.");
        }
    }
}
