using System.Net;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Metrics;
using NitechSpark.MonitoringAgent.Server;
using Xunit;

namespace NitechSpark.MonitoringAgent.Tests;

public class PrometheusHttpServerSecurityTests
{
    private PrometheusHttpServer CreateServer(AgentOptions options)
    {
        var registry = new PrometheusMetricsRegistry(Options.Create(options));
        return new PrometheusHttpServer(
            NullLogger<PrometheusHttpServer>.Instance,
            Options.Create(options),
            registry);
    }

    [Theory]
    [InlineData("127.0.0.1", true)]
    [InlineData("::1", true)]
    [InlineData("192.168.1.100", true)]
    [InlineData("10.50.1.20", true)]
    [InlineData("172.20.5.1", true)]
    [InlineData("203.0.113.195", false)] // Public unauthorized IP
    [InlineData("8.8.8.8", false)]       // Public unauthorized IP
    [InlineData("198.51.100.42", false)] // Public unauthorized IP
    public void IsClientAuthorized_EnforcesApprovedNetworkRestriction(string ipString, bool expectedAuthorized)
    {
        var options = new AgentOptions
        {
            EnforceIpAllowlist = true,
            AllowedSubnets = new List<string>
            {
                "127.0.0.1/32",
                "::1/128",
                "10.0.0.0/8",
                "172.16.0.0/12",
                "192.168.0.0/16"
            }
        };

        using var server = CreateServer(options);
        var ip = IPAddress.Parse(ipString);

        bool result = server.IsClientAuthorized(ip);

        Assert.Equal(expectedAuthorized, result);
    }

    [Fact]
    public void IsClientAuthorized_HandlesIPv4MappedIPv6Address()
    {
        var options = new AgentOptions
        {
            EnforceIpAllowlist = true,
            AllowedSubnets = new List<string> { "192.168.1.0/24" }
        };

        using var server = CreateServer(options);

        // ::ffff:192.168.1.50
        var mappedIp = IPAddress.Parse("::ffff:192.168.1.50");

        bool result = server.IsClientAuthorized(mappedIp);

        Assert.True(result);
    }
}
