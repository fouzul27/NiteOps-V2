using System.Net;
using NitechSpark.MonitoringAgent;
using NitechSpark.MonitoringAgent.Configuration;
using NitechSpark.MonitoringAgent.Metrics;
using NitechSpark.MonitoringAgent.Sensors;
using NitechSpark.MonitoringAgent.Server;
using NitechSpark.MonitoringAgent.Services;

try
{
    // Fast path: User Session Guard mode (runs in interactive user session)
    if (args != null && args.Any(a => string.Equals(a, "--session-guard", StringComparison.OrdinalIgnoreCase)))
    {
        SessionGuard.Run(args);
        return;
    }

    // Ensure modern TLS 1.2 support on Windows 7 (.NET Framework default is TLS 1.0)
    try
    {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;
    }
    catch { }

    // Set working directory to the application binary folder (essential for Windows Services running in C:\Windows\System32)
    Directory.SetCurrentDirectory(AppContext.BaseDirectory);

    var builder = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings
    {
        Args = args,
        ContentRootPath = AppContext.BaseDirectory
    });

    // Enable Windows Service lifecycle management
    builder.Services.AddWindowsService(options =>
    {
        options.ServiceName = "NitechSparkMonitoringAgent";
    });

    // Bind configuration
    builder.Services.Configure<AgentOptions>(
        builder.Configuration.GetSection(AgentOptions.SectionName));

    // Validate configuration early
    var agentConfig = builder.Configuration
        .GetSection(AgentOptions.SectionName)
        .Get<AgentOptions>() ?? new AgentOptions();

    if (agentConfig.IdleThresholdSeconds <= 0)
    {
        throw new InvalidOperationException("IdleThresholdSeconds must be greater than 0.");
    }

    if (agentConfig.Port is < 1 or > 65535)
    {
        throw new InvalidOperationException($"Invalid port {agentConfig.Port}. Must be between 1 and 65535.");
    }

    // Register Sensors and Services
    builder.Services.AddSingleton<IIdleSensor, Win32IdleSensor>();
    builder.Services.AddSingleton<IUltraViewerSensor, UltraViewerSensor>();
    builder.Services.AddSingleton<AlertLogicEvaluator>();
    builder.Services.AddSingleton<LicenseValidator>();
    builder.Services.AddSingleton<DlpGuardService>();
    builder.Services.AddSingleton<NetPulseService>();
    builder.Services.AddSingleton<PrometheusMetricsRegistry>();
    builder.Services.AddSingleton<PrometheusHttpServer>();

    // Register Worker and Background Services
    builder.Services.AddHostedService<Worker>();
    builder.Services.AddHostedService<AutoRegistrationService>();

    var host = builder.Build();
    host.Run();
}
catch (Exception ex)
{
    try
    {
        string logPath = Path.Combine(AppContext.BaseDirectory, "startup_error.log");
        File.WriteAllText(logPath, $"[{DateTime.UtcNow:O}] FATAL STARTUP ERROR:\n{ex}\n");
    }
    catch { }
    throw;
}
