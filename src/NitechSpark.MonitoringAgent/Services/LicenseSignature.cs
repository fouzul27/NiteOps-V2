using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace NitechSpark.MonitoringAgent.Services;

/// <summary>
/// Verifies the RSA-PSS (SHA-256) signature on license.lic.
/// The signed payload is license_data serialized the way tools/licensing/issue_license.py does it:
/// Python json.dumps(sort_keys=True, separators=(',', ':'), ensure_ascii=True).
/// </summary>
public static class LicenseSignature
{
    public static bool Verify(JsonElement root) =>
        Verify(root, LicensePublicKey.ModulusBase64, LicensePublicKey.ExponentBase64);

    public static bool Verify(JsonElement root, string modulusBase64, string exponentBase64)
    {
        if (string.IsNullOrEmpty(modulusBase64) || string.IsNullOrEmpty(exponentBase64))
            return false; // no public key configured: fail closed

        if (!root.TryGetProperty("license_data", out var data) || data.ValueKind != JsonValueKind.Object)
            return false;
        if (!root.TryGetProperty("signature_base64", out var sigEl) || sigEl.ValueKind != JsonValueKind.String)
            return false;

        byte[] signature;
        try { signature = Convert.FromBase64String(sigEl.GetString()!); }
        catch (FormatException) { return false; }

        byte[] payload = Encoding.ASCII.GetBytes(Canonicalize(data));

        var parameters = new RSAParameters
        {
            Modulus = Convert.FromBase64String(modulusBase64),
            Exponent = Convert.FromBase64String(exponentBase64)
        };

#if NET5_0_OR_GREATER
        using RSA rsa = RSA.Create();
#else
        using RSA rsa = new RSACng(); // RSACryptoServiceProvider does not support PSS
#endif
        rsa.ImportParameters(parameters);
        try
        {
            return rsa.VerifyData(payload, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pss);
        }
        catch (CryptographicException)
        {
            return false;
        }
    }

    public static string Canonicalize(JsonElement element)
    {
        var sb = new StringBuilder();
        Write(element, sb);
        return sb.ToString();
    }

    private static void Write(JsonElement e, StringBuilder sb)
    {
        switch (e.ValueKind)
        {
            case JsonValueKind.Object:
                sb.Append('{');
                bool first = true;
                foreach (var p in e.EnumerateObject().OrderBy(p => p.Name, StringComparer.Ordinal))
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteString(p.Name, sb);
                    sb.Append(':');
                    Write(p.Value, sb);
                }
                sb.Append('}');
                break;
            case JsonValueKind.Array:
                sb.Append('[');
                bool firstItem = true;
                foreach (var item in e.EnumerateArray())
                {
                    if (!firstItem) sb.Append(',');
                    firstItem = false;
                    Write(item, sb);
                }
                sb.Append(']');
                break;
            case JsonValueKind.String:
                WriteString(e.GetString()!, sb);
                break;
            case JsonValueKind.Number:
                // Licenses only contain integers; anything else is rejected by the signature check.
                sb.Append(e.GetRawText());
                break;
            case JsonValueKind.True: sb.Append("true"); break;
            case JsonValueKind.False: sb.Append("false"); break;
            default: sb.Append("null"); break;
        }
    }

    private static void WriteString(string s, StringBuilder sb)
    {
        sb.Append('"');
        foreach (char c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                default:
                    if (c < 0x20 || c > 0x7e)
                        sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else
                        sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
    }
}
