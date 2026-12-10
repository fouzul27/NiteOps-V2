using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;

namespace NitechSpark.MonitoringAgent.Sensors;

public sealed class NetPulseStatusSnapshot
{
    public bool Enabled { get; set; }
    public string GatewayIp { get; set; } = string.Empty;
    public double GatewayLatencyMs { get; set; } = -1;
    public double TargetLatencyMs { get; set; } = -1;
    public double PacketLossPercent { get; set; }
    public double TcpProbeLatencyMs { get; set; } = -1;
    public string ActiveInterfaceName { get; set; } = string.Empty;
    public double RxBytesPerSec { get; set; }
    public double TxBytesPerSec { get; set; }
    public DateTimeOffset EvaluatedAtUtc { get; set; } = DateTimeOffset.UtcNow;
}

/// <summary>
/// Module 3: SparkLock NetPulse
/// Measures default gateway latency, external/custom ICMP ping, packet loss,
/// TCP socket probe latency, and active NIC Rx/Tx throughput.
/// Compatible with Windows 7 SP1 (net462) through Windows 11 (net8.0).
/// </summary>
public sealed class NetPulseService
{
    private readonly ILogger<NetPulseService> _logger;
    private readonly AgentOptions _options;
    private readonly object _lock = new();

    private long _prevBytesReceived;
    private long _prevBytesSent;
    private DateTimeOffset _prevSampleTime = DateTimeOffset.MinValue;
    private NetPulseStatusSnapshot _latestSnapshot = new();

    public NetPulseService(ILogger<NetPulseService> logger, IOptions<AgentOptions> options)
    {
        _logger = logger;
        _options = options.Value;
    }

    public NetPulseStatusSnapshot LatestSnapshot
    {
        get { lock (_lock) { return _latestSnapshot; } }
    }

    public async Task<NetPulseStatusSnapshot> EvaluateAsync(bool moduleLicensed, CancellationToken ct)
    {
        var np = _options.NetPulse ?? new NetPulseOptions();
        if (!np.Enabled || !moduleLicensed)
        {
            var disabled = new NetPulseStatusSnapshot
            {
                Enabled = false,
                EvaluatedAtUtc = DateTimeOffset.UtcNow
            };
            lock (_lock) { _latestSnapshot = disabled; }
            return disabled;
        }

        int timeoutMs = np.PingTimeoutMs > 0 ? np.PingTimeoutMs : 1500;
        var snapshot = new NetPulseStatusSnapshot
        {
            Enabled = true,
            EvaluatedAtUtc = DateTimeOffset.UtcNow
        };

        // 1. Active Interface Throughput & Default Gateway Discovery
        string? gatewayIp = null;
        try
        {
            var (ifaceName, gw, rxBytes, txBytes) = SamplePrimaryInterface();
            snapshot.ActiveInterfaceName = ifaceName;
            snapshot.GatewayIp = gw ?? string.Empty;
            gatewayIp = gw;

            var now = DateTimeOffset.UtcNow;
            if (_prevSampleTime != DateTimeOffset.MinValue)
            {
                double elapsedSec = (now - _prevSampleTime).TotalSeconds;
                if (elapsedSec > 0.2)
                {
                    long rxDelta = Math.Max(0, rxBytes - _prevBytesReceived);
                    long txDelta = Math.Max(0, txBytes - _prevBytesSent);
                    snapshot.RxBytesPerSec = rxDelta / elapsedSec;
                    snapshot.TxBytesPerSec = txDelta / elapsedSec;
                }
            }
            _prevBytesReceived = rxBytes;
            _prevBytesSent = txBytes;
            _prevSampleTime = now;
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "NetPulse interface sampling failed.");
        }

        // 2. ICMP Ping to Default Gateway
        int totalProbes = 0;
        int failedProbes = 0;

        if (gatewayIp is not null && !string.IsNullOrWhiteSpace(gatewayIp))
        {
            totalProbes++;
            double rtt = await PingHostAsync(gatewayIp, timeoutMs);
            snapshot.GatewayLatencyMs = rtt;
            if (rtt < 0) failedProbes++;
        }

        // 3. ICMP Ping to first configured target
        if (np.PingTargets != null && np.PingTargets.Count > 0)
        {
            string target = np.PingTargets[0];
            if (!string.IsNullOrWhiteSpace(target))
            {
                totalProbes++;
                double rtt = await PingHostAsync(target.Trim(), timeoutMs);
                snapshot.TargetLatencyMs = rtt;
                if (rtt < 0) failedProbes++;
            }
        }

        snapshot.PacketLossPercent = totalProbes > 0 ? (failedProbes * 100.0) / totalProbes : 0.0;

        // 4. Optional TCP Socket Probe
        if (np.TcpProbeTargets != null && np.TcpProbeTargets.Count > 0)
        {
            string tcpTarget = np.TcpProbeTargets[0];
            if (!string.IsNullOrWhiteSpace(tcpTarget))
            {
                snapshot.TcpProbeLatencyMs = await ProbeTcpAsync(tcpTarget.Trim(), timeoutMs, ct);
            }
        }

        lock (_lock) { _latestSnapshot = snapshot; }
        return snapshot;
    }

    private static (string ifaceName, string? gatewayIp, long rxBytes, long txBytes) SamplePrimaryInterface()
    {
        long totalRx = 0;
        long totalTx = 0;
        string primaryName = "Unknown";
        string? primaryGateway = null;

        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up) continue;
            if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback ||
                nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;

            var ipProps = nic.GetIPProperties();
            var stats = nic.GetIPv4Statistics();
            totalRx += stats.BytesReceived;
            totalTx += stats.BytesSent;

            if (primaryGateway == null && ipProps.GatewayAddresses.Count > 0)
            {
                foreach (var gw in ipProps.GatewayAddresses)
                {
                    if (gw.Address.AddressFamily == AddressFamily.InterNetwork &&
                        !gw.Address.ToString().Equals("0.0.0.0"))
                    {
                        primaryGateway = gw.Address.ToString();
                        primaryName = nic.Name;
                        break;
                    }
                }
            }
        }

        return (primaryName, primaryGateway, totalRx, totalTx);
    }

    private static async Task<double> PingHostAsync(string host, int timeoutMs)
    {
        try
        {
            using var ping = new Ping();
            var reply = await ping.SendPingAsync(host, timeoutMs);
            return reply.Status == IPStatus.Success ? reply.RoundtripTime : -1;
        }
        catch
        {
            return -1;
        }
    }

    private static async Task<double> ProbeTcpAsync(string hostPort, int timeoutMs, CancellationToken ct)
    {
        try
        {
            var parts = hostPort.Split(':');
            if (parts.Length != 2 || !int.TryParse(parts[1], out int port)) return -1;

            using var client = new TcpClient();
            var sw = Stopwatch.StartNew();
            var connectTask = client.ConnectAsync(parts[0], port);
            var completed = await Task.WhenAny(connectTask, Task.Delay(timeoutMs, ct));
            sw.Stop();
            if (completed != connectTask || !client.Connected) return -1;
            return sw.Elapsed.TotalMilliseconds;
        }
        catch
        {
            return -1;
        }
    }
}
