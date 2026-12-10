# Standalone installer

Scripts that install the Windows monitoring agent on a client machine:

| File | Purpose |
| --- | --- |
| `install.bat` | Installs the agent as a Windows service (asks for administrator rights itself) |
| `install.ps1` | PowerShell version of the same installer |
| `uninstall.bat` | Removes the service, its install folder and its firewall rule |

The agent itself is **not** stored in this repository. Compiled binaries go stale: a copy committed here was built before license signature checking existed, so it would have accepted unsigned licenses. Build the agent from source instead.

## Make an installer package

1. Build the agent in Release mode from the repository root (Windows, .NET 8 SDK):

   ```powershell
   dotnet build NitechSpark.Monitoring.sln -c Release
   ```

2. Copy everything from `src\NitechSpark.MonitoringAgent\bin\Release\net462` into a new `agent` folder next to the scripts here. The [enterprise guide](../../docs/NSK_SPARKLOCK_ENTERPRISE_GUIDE.md) uses `net462` for its installer. A `net48` build also exists, but it needs .NET Framework 4.8 on every client machine.

3. Zip the `install.bat`, `install.ps1`, `uninstall.bat` and `agent` folder together, for example as `Partum-Agent-Installer.zip`, and attach the zip to a GitHub Release.

The install scripts look for `NitechSpark.MonitoringAgent.exe` next to themselves or in `agent\`, so anything you put in `agent\` stays out of Git: everything in this folder except the scripts and this file is git-ignored.

## Install straight from a source checkout

On a development machine you don't need a package. After `dotnet build -c Release`, run `deploy\service\install-service.ps1` instead. It installs from the build output in `src\NitechSpark.MonitoringAgent\bin`.
