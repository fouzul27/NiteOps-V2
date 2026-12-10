using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Metrics;
using NitechSpark.MonitoringAgent.Sensors;
using NitechSpark.MonitoringAgent.Services;

namespace NitechSpark.MonitoringAgent.Server;

public class PrometheusHttpServer : IDisposable
{
    private readonly ILogger<PrometheusHttpServer> _logger;
    private readonly AgentOptions _options;
    private readonly PrometheusMetricsRegistry _registry;
    private readonly DlpGuardService? _dlpGuard;
    private readonly NetPulseService? _netPulse;
    private readonly LicenseValidator? _licenseValidator;
    private HttpListener? _listener;
    private CancellationTokenSource? _cts;
    private Task? _listenerTask;

    public PrometheusHttpServer(
        ILogger<PrometheusHttpServer> logger,
        IOptions<AgentOptions> options,
        PrometheusMetricsRegistry registry,
        DlpGuardService? dlpGuard = null,
        NetPulseService? netPulse = null,
        LicenseValidator? licenseValidator = null)
    {
        _logger = logger;
        _options = options.Value;
        _registry = registry;
        _dlpGuard = dlpGuard;
        _netPulse = netPulse;
        _licenseValidator = licenseValidator;
    }

    public void Start()
    {
        if (_listener != null && _listener.IsListening) return;

        string binding = string.IsNullOrWhiteSpace(_options.HostBinding) ? "*" : _options.HostBinding;
        
        var candidatePrefixes = new List<string[]>
        {
            new[] { $"http://{binding}:{_options.Port}/" },
            new[] { $"http://+:{_options.Port}/" },
            new[] { $"http://*:{_options.Port}/" },
            new[] { $"http://localhost:{_options.Port}/", $"http://127.0.0.1:{_options.Port}/" }
        };

        bool started = false;
        foreach (var prefixes in candidatePrefixes)
        {
            try
            {
                try { _listener?.Close(); } catch { }
                _listener = new HttpListener();
                foreach (var p in prefixes)
                {
                    _listener.Prefixes.Add(p);
                }
                _listener.Start();
                _logger.LogInformation("Prometheus HTTP metrics server started on {Prefixes}", string.Join(", ", prefixes));
                started = true;
                break;
            }
            catch (Exception ex)
            {
                _logger.LogWarning("Could not bind HTTP listener to {Prefixes}: {Message}. Trying next prefix...", string.Join(", ", prefixes), ex.Message);
            }
        }

        if (!started)
        {
            _logger.LogError("Prometheus HTTP server failed to bind to any HTTP prefix on port {Port}.", _options.Port);
            return;
        }

        _cts = new CancellationTokenSource();
        _listenerTask = Task.Run(() => ListenLoopAsync(_cts.Token));
    }

    private async Task ListenLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && _listener != null && _listener.IsListening)
        {
            try
            {
                var context = await _listener.GetContextAsync();
                _ = ProcessRequestAsync(context);
            }
            catch (HttpListenerException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                if (!ct.IsCancellationRequested)
                {
                    _logger.LogError(ex, "Error accepting HTTP connection.");
                }
            }
        }
    }

    private async Task ProcessRequestAsync(HttpListenerContext context)
    {
        var response = context.Response;
        try
        {
            var remoteEndpoint = context.Request.RemoteEndPoint;

            // Security: Enforce IP Allowlist
            if (_options.EnforceIpAllowlist && !IsClientAuthorized(remoteEndpoint?.Address))
            {
                _logger.LogWarning("Blocked unauthorized metrics scrape attempt from {IpAddress}", remoteEndpoint?.Address);
                response.StatusCode = (int)HttpStatusCode.Forbidden;
                byte[] forbiddenBytes = Encoding.UTF8.GetBytes("403 Forbidden: Remote address not authorized.");
                await response.OutputStream.WriteAsync(forbiddenBytes, 0, forbiddenBytes.Length);
                response.Close();
                return;
            }

            string rawPath = context.Request.Url?.AbsolutePath ?? "/";

            if (context.Request.HttpMethod.Equals("OPTIONS", StringComparison.OrdinalIgnoreCase))
            {
                response.AddHeader("Access-Control-Allow-Origin", "*");
                response.AddHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
                response.AddHeader("Access-Control-Allow-Headers", "Content-Type");
                response.StatusCode = (int)HttpStatusCode.NoContent;
                response.Close();
                return;
            }

            if (rawPath.Equals("/metrics", StringComparison.OrdinalIgnoreCase))
            {
                string metricsText = _registry.GeneratePrometheusExposition();
                byte[] buffer = Encoding.UTF8.GetBytes(metricsText);
                response.ContentType = "text/plain; version=0.0.4; charset=utf-8";
                response.StatusCode = (int)HttpStatusCode.OK;
                response.ContentLength64 = buffer.Length;
                await response.OutputStream.WriteAsync(buffer, 0, buffer.Length);
            }
            else if (rawPath.Equals("/api/status", StringComparison.OrdinalIgnoreCase))
            {
                response.AddHeader("Access-Control-Allow-Origin", "*");
                var statusPayload = new
                {
                    product = "NSK SparkLock™ Agent",
                    vendor = "NSK Groups — NitechSpark Division",
                    version = "2.0.0",
                    host = Environment.MachineName,
                    environment = _options.EnvironmentName,
                    core = new
                    {
                        ultraViewerRunning = _registry.UltraViewerProcessRunning == 1.0,
                        sessionActive = _registry.UltraViewerSessionActive == 1.0,
                        idleSeconds = _registry.EndpointIdleSeconds,
                        idleAlertFiring = _registry.AlertIdleDuringSessionFiring == 1.0
                    },
                    dlpGuard = _dlpGuard?.LatestSnapshot,
                    netPulse = _netPulse?.LatestSnapshot,
                    license = _licenseValidator?.GetStatus(),
                    timestamp = DateTimeOffset.UtcNow
                };

                byte[] buffer = JsonSerializer.SerializeToUtf8Bytes(statusPayload);
                response.ContentType = "application/json; charset=utf-8";
                response.StatusCode = (int)HttpStatusCode.OK;
                response.ContentLength64 = buffer.Length;
                await response.OutputStream.WriteAsync(buffer, 0, buffer.Length);
            }
            else if (rawPath.Equals("/api/policy", StringComparison.OrdinalIgnoreCase) &&
                     context.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            {
                response.AddHeader("Access-Control-Allow-Origin", "*");
                using var reader = new StreamReader(context.Request.InputStream, Encoding.UTF8);
                string body = await reader.ReadToEndAsync();
                var jsonOpts = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };

                using var doc = JsonDocument.Parse(body);
                var root = doc.RootElement;
                if (root.TryGetProperty("dlpGuard", out var dlpEl))
                {
                    var updatedDlp = JsonSerializer.Deserialize<DlpGuardOptions>(dlpEl.GetRawText(), jsonOpts);
                    if (updatedDlp != null) _options.DlpGuard = updatedDlp;
                }
                if (root.TryGetProperty("netPulse", out var npEl))
                {
                    var updatedNp = JsonSerializer.Deserialize<NetPulseOptions>(npEl.GetRawText(), jsonOpts);
                    if (updatedNp != null) _options.NetPulse = updatedNp;
                }

                // Persist to appsettings.json if present in BaseDirectory
                try
                {
                    string appSettingsPath = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
                    if (File.Exists(appSettingsPath))
                    {
                        var fullConfig = JsonSerializer.Deserialize<Dictionary<string, object>>(File.ReadAllText(appSettingsPath))
                            ?? new Dictionary<string, object>();
                        fullConfig["MonitoringAgent"] = _options;
                        File.WriteAllText(appSettingsPath, JsonSerializer.Serialize(fullConfig, new JsonSerializerOptions { WriteIndented = true }));
                    }
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Live policy applied in memory, but failed to persist appsettings.json.");
                }

                _logger.LogInformation("NSK SparkLock live policy updated via POST /api/policy.");
                byte[] buffer = JsonSerializer.SerializeToUtf8Bytes(new { status = "applied", timestamp = DateTimeOffset.UtcNow });
                response.ContentType = "application/json; charset=utf-8";
                response.StatusCode = (int)HttpStatusCode.OK;
                response.ContentLength64 = buffer.Length;
                await response.OutputStream.WriteAsync(buffer, 0, buffer.Length);
            }
            else if (rawPath.Equals("/api/update", StringComparison.OrdinalIgnoreCase) &&
                     context.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            {
                response.AddHeader("Access-Control-Allow-Origin", "*");
                if (!_options.AutoUpdateEnabled)
                {
                    response.StatusCode = (int)HttpStatusCode.Forbidden;
                    byte[] disabledBytes = Encoding.UTF8.GetBytes("{\"error\":\"AutoUpdateEnabled is false\"}");
                    await response.OutputStream.WriteAsync(disabledBytes, 0, disabledBytes.Length);
                    response.Close();
                    return;
                }

                using var reader = new StreamReader(context.Request.InputStream, Encoding.UTF8);
                string body = await reader.ReadToEndAsync();
                using var doc = JsonDocument.Parse(body);
                string? packageUrl = doc.RootElement.TryGetProperty("packageUrl", out var u) ? u.GetString() : null;
                string version = doc.RootElement.TryGetProperty("version", out var v) ? (v.GetString() ?? "latest") : "latest";

                if (string.IsNullOrWhiteSpace(packageUrl))
                {
                    response.StatusCode = (int)HttpStatusCode.BadRequest;
                    byte[] badBytes = Encoding.UTF8.GetBytes("{\"error\":\"packageUrl is required\"}");
                    await response.OutputStream.WriteAsync(badBytes, 0, badBytes.Length);
                    response.Close();
                    return;
                }

                _ = Task.Run(() => DownloadAndApplyUpdateAsync(packageUrl!, version));

                byte[] buffer = JsonSerializer.SerializeToUtf8Bytes(new
                {
                    status = "updating",
                    targetVersion = version,
                    packageUrl,
                    timestamp = DateTimeOffset.UtcNow
                });
                response.ContentType = "application/json; charset=utf-8";
                response.StatusCode = (int)HttpStatusCode.Accepted;
                response.ContentLength64 = buffer.Length;
                await response.OutputStream.WriteAsync(buffer, 0, buffer.Length);
            }
            else if (rawPath.Equals("/health", StringComparison.OrdinalIgnoreCase) ||
                     rawPath.Equals("/", StringComparison.OrdinalIgnoreCase))
            {
                response.AddHeader("Access-Control-Allow-Origin", "*");
                var health = new
                {
                    status = "healthy",
                    service = "Partum Solutions Windows Monitoring Agent",
                    version = "1.0.0",
                    host = Environment.MachineName,
                    environment = _options.EnvironmentName,
                    sessionActive = _registry.UltraViewerSessionActive == 1.0,
                    idleAlertFiring = _registry.AlertIdleDuringSessionFiring == 1.0,
                    timestamp = DateTimeOffset.UtcNow
                };

                byte[] buffer = JsonSerializer.SerializeToUtf8Bytes(health);
                response.ContentType = "application/json; charset=utf-8";
                response.StatusCode = (int)HttpStatusCode.OK;
                response.ContentLength64 = buffer.Length;
                await response.OutputStream.WriteAsync(buffer, 0, buffer.Length);
            }
            else
            {
                response.StatusCode = (int)HttpStatusCode.NotFound;
                byte[] notFound = Encoding.UTF8.GetBytes("404 Not Found");
                await response.OutputStream.WriteAsync(notFound, 0, notFound.Length);
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error handling HTTP request.");
            try
            {
                response.StatusCode = (int)HttpStatusCode.InternalServerError;
            }
            catch { }
        }
        finally
        {
            try { response.Close(); } catch { }
        }
    }

    public bool IsClientAuthorized(IPAddress? clientIp)
    {
        if (clientIp == null) return false;

        // Convert IPv4-mapped IPv6 addresses (e.g. ::ffff:192.168.1.5) to IPv4
        if (clientIp.IsIPv4MappedToIPv6)
        {
            clientIp = clientIp.MapToIPv4();
        }

        // Loopback always authorized
        if (IPAddress.IsLoopback(clientIp)) return true;

        foreach (string subnet in _options.AllowedSubnets)
        {
            if (IsIpInSubnet(clientIp, subnet)) return true;
        }

        return false;
    }

    private static bool IsIpInSubnet(IPAddress ip, string subnetCidr)
    {
        try
        {
            string[] parts = subnetCidr.Split('/');
            var networkIp = IPAddress.Parse(parts[0]);

            if (parts.Length == 1)
            {
                return ip.Equals(networkIp);
            }

            int prefixLength = int.Parse(parts[1]);
            byte[] ipBytes = ip.GetAddressBytes();
            byte[] netBytes = networkIp.GetAddressBytes();

            if (ipBytes.Length != netBytes.Length) return false;

            int fullBytes = prefixLength / 8;
            int remainingBits = prefixLength % 8;

            for (int i = 0; i < fullBytes; i++)
            {
                if (ipBytes[i] != netBytes[i]) return false;
            }

            if (remainingBits > 0 && fullBytes < ipBytes.Length)
            {
                byte mask = (byte)(0xFF << (8 - remainingBits));
                if ((ipBytes[fullBytes] & mask) != (netBytes[fullBytes] & mask)) return false;
            }

            return true;
        }
        catch
        {
            return false;
        }
    }

    private async Task DownloadAndApplyUpdateAsync(string packageUrl, string version)
    {
        try
        {
            _logger.LogInformation("SparkLock Auto-Update initiated (version {Version}) from {Url}", version, packageUrl);
            string workDir = Path.Combine(Path.GetTempPath(), "SparkLockUpdate");
            string zipPath = Path.Combine(workDir, "package.zip");
            string extractDir = Path.Combine(workDir, "extracted");

            if (Directory.Exists(workDir)) Directory.Delete(workDir, true);
            Directory.CreateDirectory(workDir);

            using (var http = new HttpClient { Timeout = TimeSpan.FromMinutes(3) })
            {
                byte[] bytes = await http.GetByteArrayAsync(packageUrl);
                File.WriteAllBytes(zipPath, bytes);
            }

            ZipFile.ExtractToDirectory(zipPath, extractDir);

            string targetDir = AppContext.BaseDirectory.TrimEnd('\\', '/');
#if NETFRAMEWORK
            bool isWindows = true;
#else
            bool isWindows = OperatingSystem.IsWindows();
#endif
            if (isWindows)
            {
                bool isInteractive = Environment.UserInteractive;
                string batPath = Path.Combine(workDir, "apply_update.bat");
                string restartLine = isInteractive
                    ? $"start \"SentriGrid Agent\" /D \"{targetDir}\" \"{Path.Combine(targetDir, "NitechSpark.MonitoringAgent.exe")}\""
                    : "net start NitechSparkMonitoringAgent >nul 2>&1";
                string batContent = $@"@echo off
ping 127.0.0.1 -n 3 >nul
net stop NitechSparkMonitoringAgent >nul 2>&1
taskkill /F /IM NitechSpark.MonitoringAgent.exe >nul 2>&1
ping 127.0.0.1 -n 3 >nul
robocopy ""{extractDir}"" ""{targetDir}"" /E /IS /IT /XF appsettings.json license.lic >nul
{restartLine}
";
                File.WriteAllText(batPath, batContent, Encoding.ASCII);

                Process.Start(new ProcessStartInfo
                {
                    FileName = "cmd.exe",
                    Arguments = $"/c \"{batPath}\"",
                    CreateNoWindow = !isInteractive,
                    UseShellExecute = true
                });
            }
            else
            {
                string shPath = Path.Combine(workDir, "apply_update.sh");
                string shContent = $@"#!/bin/sh
sleep 2
pkill -f NitechSpark.MonitoringAgent || true
cp -rn ""{extractDir}""/. ""{targetDir}""/ || true
";
                File.WriteAllText(shPath, shContent, Encoding.UTF8);
                Process.Start(new ProcessStartInfo
                {
                    FileName = "/bin/sh",
                    Arguments = $"\"{shPath}\"",
                    CreateNoWindow = true,
                    UseShellExecute = false
                });
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "SparkLock Auto-Update failed.");
        }
    }

    public void Stop()
    {
        try
        {
            _cts?.Cancel();
        }
        catch { }

        try
        {
            if (_listener != null && _listener.IsListening)
            {
                _listener.Stop();
            }
        }
        catch { }

        try
        {
            _listenerTask?.Wait(1000);
            _logger.LogInformation("Prometheus HTTP server stopped.");
        }
        catch { }
    }

    public void Dispose()
    {
        Stop();
        _cts?.Dispose();
        _listener?.Close();
    }
}
