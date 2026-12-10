using System.Net;
using System.Net.Http.Json;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;

namespace NitechSpark.MonitoringAgent.Services;

public class AutoRegistrationService : BackgroundService
{
    private readonly ILogger<AutoRegistrationService> _logger;
    private readonly AgentOptions _options;
    private readonly HttpClient _httpClient;
    private string? _lastRegisteredIp;
    private CancellationTokenSource? _debounceCts;

    public AutoRegistrationService(
        ILogger<AutoRegistrationService> logger,
        IOptions<AgentOptions> options,
        HttpClient? httpClient = null)
    {
        _logger = logger;
        _options = options.Value;
        _httpClient = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
    }

    public override Task StartAsync(CancellationToken cancellationToken)
    {
        if (_options.AutoRegistrationEnabled && !string.IsNullOrWhiteSpace(_options.DiscoveryServerUrl))
        {
            NetworkChange.NetworkAddressChanged += OnNetworkAddressChanged;
            _logger.LogInformation(
                "AutoRegistrationService initialized. Discovery URL: {Url}, Heartbeat: {Heartbeat}s",
                _options.DiscoveryServerUrl,
                _options.HeartbeatIntervalSeconds);
        }
        else
        {
            _logger.LogInformation("AutoRegistrationService is disabled in configuration.");
        }

        return base.StartAsync(cancellationToken);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_options.AutoRegistrationEnabled || string.IsNullOrWhiteSpace(_options.DiscoveryServerUrl))
        {
            return;
        }

        // Initial registration immediately upon startup
        await AttemptRegistrationAsync(stoppingToken);

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var delay = Math.Max(10, _options.HeartbeatIntervalSeconds);
                await Task.Delay(TimeSpan.FromSeconds(delay), stoppingToken);
                await AttemptRegistrationAsync(stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "Unexpected error in registration background loop.");
            }
        }
    }

    private void OnNetworkAddressChanged(object? sender, EventArgs e)
    {
        _logger.LogInformation("Network change detected by Windows OS. Re-evaluating local IP in 2s...");

        _debounceCts?.Cancel();
        _debounceCts = new CancellationTokenSource();
        var token = _debounceCts.Token;

        _ = Task.Run(async () =>
        {
            try
            {
                // Debounce network adapter settling time (DHCP negotiation)
                await Task.Delay(TimeSpan.FromSeconds(2), token);
                if (token.IsCancellationRequested) return;

                var currentIp = ResolveLocalIpAddress();
                if (currentIp != null && currentIp != _lastRegisteredIp)
                {
                    _logger.LogInformation(
                        "IP Address changed from '{OldIp}' to '{NewIp}'. Triggering immediate re-registration.",
                        _lastRegisteredIp ?? "none",
                        currentIp);
                    await AttemptRegistrationAsync(CancellationToken.None);
                }
            }
            catch (OperationCanceledException) { }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed during network-change re-registration evaluation.");
            }
        }, token);
    }

    public async Task<bool> AttemptRegistrationAsync(CancellationToken cancellationToken)
    {
        var localIp = ResolveLocalIpAddress();
        if (localIp is null || string.IsNullOrWhiteSpace(localIp))
        {
            _logger.LogWarning("AutoRegistration skipped: Could not resolve any active non-loopback IPv4 address.");
            return false;
        }

        var hostName = !string.IsNullOrWhiteSpace(_options.HostIdentifier)
            ? _options.HostIdentifier
            : (!string.IsNullOrWhiteSpace(Environment.MachineName) 
                ? Environment.MachineName 
                : Environment.GetEnvironmentVariable("COMPUTERNAME") ?? "WORKSTATION");

        var payload = new RegistrationPayload
        {
            Host = hostName,
            Ip = localIp,
            Port = _options.Port,
            Job = _options.DiscoveryJobName,
            Environment = _options.EnvironmentName,
            RegisteredAtUtc = DateTime.UtcNow
        };

        try
        {
            var response = await _httpClient.PostAsJsonAsync(_options.DiscoveryServerUrl, payload, cancellationToken);
            if (response.IsSuccessStatusCode)
            {
                _lastRegisteredIp = localIp;
                _logger.LogInformation(
                    "Registration successful with Discovery Server. Host: {Host}, IP: {Ip}:{Port}, Job: {Job}",
                    payload.Host,
                    payload.Ip,
                    payload.Port,
                    payload.Job);
                return true;
            }

            _logger.LogWarning(
                "Discovery server returned non-success HTTP status {Status} at {Url}",
                (int)response.StatusCode,
                _options.DiscoveryServerUrl);
            return false;
        }
        catch (Exception ex) when (ex is HttpRequestException or SocketException or TaskCanceledException)
        {
            _logger.LogWarning(
                "Could not connect to Discovery Server at {Url} ({Message}). Will retry next cycle.",
                _options.DiscoveryServerUrl,
                ex.Message);
            return false;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error during registration request.");
            return false;
        }
    }

    public string? ResolveLocalIpAddress()
    {
        // 1. Try socket routing resolution towards Discovery Server host
        try
        {
            if (Uri.TryCreate(_options.DiscoveryServerUrl, UriKind.Absolute, out var uri))
            {
                using var socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
                var port = uri.Port > 0 ? uri.Port : 80;
                socket.Connect(uri.Host, port);
                if (socket.LocalEndPoint is IPEndPoint ep && !IPAddress.IsLoopback(ep.Address))
                {
                    return ep.Address.ToString();
                }
            }
        }
        catch
        {
            // Fall back to scanning network interfaces
        }

        // 2. Fall back to scanning active operational network interfaces
        try
        {
            var activeInterface = NetworkInterface.GetAllNetworkInterfaces()
                .Where(ni => ni.OperationalStatus == OperationalStatus.Up &&
                             ni.NetworkInterfaceType != NetworkInterfaceType.Loopback &&
                             ni.NetworkInterfaceType != NetworkInterfaceType.Tunnel)
                .OrderByDescending(ni => ni.NetworkInterfaceType == NetworkInterfaceType.Wireless80211 ||
                                         ni.NetworkInterfaceType == NetworkInterfaceType.Ethernet)
                .FirstOrDefault();

            if (activeInterface != null)
            {
                var ipProp = activeInterface.GetIPProperties().UnicastAddresses
                    .FirstOrDefault(u => u.Address.AddressFamily == AddressFamily.InterNetwork &&
                                         !IPAddress.IsLoopback(u.Address) &&
                                         !u.Address.ToString().StartsWith("169.254."));

                if (ipProp != null)
                {
                    return ipProp.Address.ToString();
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Error scanning network interfaces for local IP.");
        }

        return null;
    }

    public override Task StopAsync(CancellationToken cancellationToken)
    {
        NetworkChange.NetworkAddressChanged -= OnNetworkAddressChanged;
        _debounceCts?.Cancel();
        return base.StopAsync(cancellationToken);
    }
}

public class RegistrationPayload
{
    [JsonPropertyName("host")]
    public string Host { get; set; } = string.Empty;

    [JsonPropertyName("ip")]
    public string Ip { get; set; } = string.Empty;

    [JsonPropertyName("port")]
    public int Port { get; set; }

    [JsonPropertyName("job")]
    public string Job { get; set; } = string.Empty;

    [JsonPropertyName("environment")]
    public string Environment { get; set; } = string.Empty;

    [JsonPropertyName("registeredAtUtc")]
    public DateTime RegisteredAtUtc { get; set; }
}
