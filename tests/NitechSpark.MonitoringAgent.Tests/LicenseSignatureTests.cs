using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using NitechSpark.MonitoringAgent.Services;
using Xunit;

namespace NitechSpark.MonitoringAgent.Tests;

public class LicenseSignatureTests
{
    private const string LicenseData =
        "{\"client_name\":\"Acme Caf\\u00e9\",\"client_id\":\"ACME-001\",\"expires_at_utc\":\"2027-01-01T00:00:00Z\"," +
        "\"max_workstations\":50,\"features\":[\"security_alerts\",\"endpoint_idle_monitoring\"]}";

    // Exactly what Python json.dumps(data, sort_keys=True, separators=(',', ':')) produces.
    private const string PythonCanonical =
        "{\"client_id\":\"ACME-001\",\"client_name\":\"Acme Caf\\u00e9\",\"expires_at_utc\":\"2027-01-01T00:00:00Z\"," +
        "\"features\":[\"security_alerts\",\"endpoint_idle_monitoring\"],\"max_workstations\":50}";

    [Fact]
    public void Canonicalize_MatchesPythonJsonDumps()
    {
        using var doc = JsonDocument.Parse(LicenseData);
        Assert.Equal(PythonCanonical, LicenseSignature.Canonicalize(doc.RootElement));
    }

    [Fact]
    public void Verify_AcceptsValidSignature()
    {
        using var rsa = RSA.Create(2048);
        var (license, mod, exp) = Sign(rsa, LicenseData);
        using var doc = JsonDocument.Parse(license);
        Assert.True(LicenseSignature.Verify(doc.RootElement, mod, exp));
    }

    [Fact]
    public void Verify_RejectsTamperedExpiry()
    {
        using var rsa = RSA.Create(2048);
        var (license, mod, exp) = Sign(rsa, LicenseData);
        using var doc = JsonDocument.Parse(license.Replace("2027-01-01", "2099-01-01"));
        Assert.False(LicenseSignature.Verify(doc.RootElement, mod, exp));
    }

    [Fact]
    public void Verify_RejectsAddedFeature()
    {
        using var rsa = RSA.Create(2048);
        var (license, mod, exp) = Sign(rsa, LicenseData);
        using var doc = JsonDocument.Parse(license.Replace("\"security_alerts\"", "\"security_alerts\",\"extra\""));
        Assert.False(LicenseSignature.Verify(doc.RootElement, mod, exp));
    }

    [Fact]
    public void Verify_RejectsSignatureFromOtherKey()
    {
        using var rsa = RSA.Create(2048);
        using var other = RSA.Create(2048);
        var (license, _, _) = Sign(rsa, LicenseData);
        var p = other.ExportParameters(false);
        using var doc = JsonDocument.Parse(license);
        Assert.False(LicenseSignature.Verify(doc.RootElement,
            Convert.ToBase64String(p.Modulus!), Convert.ToBase64String(p.Exponent!)));
    }

    [Theory]
    [InlineData("{\"license_data\":{\"client_id\":\"X\"}}")]
    [InlineData("{\"license_data\":{\"client_id\":\"X\"},\"signature_base64\":\"not base64!\"}")]
    [InlineData("{\"signature_base64\":\"AAAA\"}")]
    public void Verify_RejectsMalformedLicense(string json)
    {
        using var rsa = RSA.Create(2048);
        var p = rsa.ExportParameters(false);
        using var doc = JsonDocument.Parse(json);
        Assert.False(LicenseSignature.Verify(doc.RootElement,
            Convert.ToBase64String(p.Modulus!), Convert.ToBase64String(p.Exponent!)));
    }

    [Fact]
    public void Verify_RejectsEverythingWhenNoKeyConfigured()
    {
        using var rsa = RSA.Create(2048);
        var (license, _, _) = Sign(rsa, LicenseData);
        using var doc = JsonDocument.Parse(license);
        Assert.False(LicenseSignature.Verify(doc.RootElement, "", ""));
    }

    private static (string License, string Modulus, string Exponent) Sign(RSA rsa, string licenseData)
    {
        using var data = JsonDocument.Parse(licenseData);
        byte[] payload = Encoding.ASCII.GetBytes(LicenseSignature.Canonicalize(data.RootElement));
        byte[] sig = rsa.SignData(payload, HashAlgorithmName.SHA256, RSASignaturePadding.Pss);
        var p = rsa.ExportParameters(false);
        string license = "{\"license_data\":" + licenseData + ",\"signature_base64\":\"" + Convert.ToBase64String(sig) + "\"}";
        return (license, Convert.ToBase64String(p.Modulus!), Convert.ToBase64String(p.Exponent!));
    }
}
