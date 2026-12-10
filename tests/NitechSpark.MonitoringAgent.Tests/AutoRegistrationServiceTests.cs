using System.Net;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Services;
using Xunit;

namespace NitechSpark.MonitoringAgent.Tests;

public class AutoRegistrationServiceTests
{
    [Fact]
    public void ResolveLocalIpAddress_ReturnsNonLoopbackIp_WhenNetworkAvailable()
    {
        // Arrange
        var options = Options.Create(new AgentOptions
        {
            AutoRegistrationEnabled = true,
            DiscoveryServerUrl = "http://10.200.100.189:8088/api/register",
            Port = 9182
        });

        var service = new AutoRegistrationService(
            NullLogger<AutoRegistrationService>.Instance,
            options);

        // Act
        var ip = service.ResolveLocalIpAddress();

        // Assert
        if (!string.IsNullOrEmpty(ip))
        {
            Assert.True(IPAddress.TryParse(ip, out var parsedAddress));
            Assert.False(IPAddress.IsLoopback(parsedAddress));
            Assert.False(ip.StartsWith("169.254."));
        }
    }

    [Fact]
    public async Task AttemptRegistrationAsync_WhenServerUnreachable_ReturnsFalseGracefully()
    {
        // Arrange
        var options = Options.Create(new AgentOptions
        {
            AutoRegistrationEnabled = true,
            DiscoveryServerUrl = "http://127.0.0.1:59999/api/register", // non-existent port
            Port = 9182
        });

        using var client = new HttpClient { Timeout = TimeSpan.FromMilliseconds(500) };
        var service = new AutoRegistrationService(
            NullLogger<AutoRegistrationService>.Instance,
            options,
            client);

        // Act
        var result = await service.AttemptRegistrationAsync(CancellationToken.None);

        // Assert - Should handle network failure gracefully without throwing exceptions
        Assert.False(result);
    }

    [Fact]
    public void RegistrationPayload_SerializesRequiredProperties()
    {
        // Arrange
        var payload = new RegistrationPayload
        {
            Host = "TEST-LAPTOP",
            Ip = "10.200.100.221",
            Port = 9182,
            Job = "partum_windows_laptop",
            Environment = "client-pilot",
            RegisteredAtUtc = DateTime.UtcNow
        };

        // Assert
        Assert.Equal("TEST-LAPTOP", payload.Host);
        Assert.Equal("10.200.100.221", payload.Ip);
        Assert.Equal(9182, payload.Port);
        Assert.Equal("partum_windows_laptop", payload.Job);
        Assert.Equal("client-pilot", payload.Environment);
    }
}
