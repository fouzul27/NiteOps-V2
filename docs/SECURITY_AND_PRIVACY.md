# Security and Privacy Policy Documentation

**Project:** NiteOps Windows Monitoring Agent  
**Compliance Standard:** Corporate Endpoint Governance, Privacy by Design, and GDPR/CCPA Employee Privacy Principles  

---

## 1. Security Architecture & Controls

### 1.1 Least-Privilege Execution Model
- **Service Identity:** Runs as `NT AUTHORITY\SYSTEM` (or a dedicated gMSA / Virtual Service Account `NT SERVICE\NitechSparkMonitoringAgent`).
- **File System Permissions:** The installation directory (`C:\Program Files\PartumSolutions\MonitoringAgent`) has inheritance disabled. Only `BUILTIN\Administrators` and `NT AUTHORITY\SYSTEM` possess Full Control. Standard domain users and interactive users have no write or execute alteration permissions.
- **Service Security Descriptor:** Configured via `sc.exe` to prevent unprivileged users from pausing, reconfiguring, or stopping the service.

### 1.2 Network Security & Attack Surface Minimization
- **No Remote Command Execution (RCE):** The agent does **not** implement any command execution, RPC, shell, or remote management API. It is **not** read-only, though: when DLP Guard (section 2.3) is enabled, it changes local system state.
- **No Dynamic Code Loading or Auto-Updates:** The agent does not download, evaluate, or execute external scripts, packages, or binaries. Upgrades are handled strictly via enterprise configuration management (SCCM, Intune, or Group Policy).
- **IP / Subnet Restriction:** The embedded HTTP listener enforces strict IP allowlisting (`AllowedSubnets`). Scrape requests originating outside authorized monitoring subnets receive `403 Forbidden` and are logged as security audit events.
- **Windows Firewall Hardening:** Inbound firewall rules restrict port `9182` strictly to the `Domain` and `Private` network profiles.

### 1.3 Credential Safety
- No passwords, tokens, database secrets, or API keys belong in source code or configuration files (`appsettings.json`). Backend secrets come from environment variables (see `centralized-dashboard/backend/.env.example`).
- License signing keys must never be committed. Only the vendor **public** key ships with the agent.

---

## 2. Employee Privacy Compliance

NiteOps deployments must enforce strict employee privacy boundaries. Monitoring agents deployed on company workstations must never infringe upon personal privacy or collect sensitive user data.

### 2.1 Prohibited Data Collections (Strictly Enforced)

| Telemetry Type | Status | Implementation Guarantee |
| :--- | :--- | :--- |
| **Keystroke Logging** | **PROHIBITED** | The agent never inspects keyboard scan codes or character streams. `GetLastInputInfo` returns only the system timestamp of the last activity event. |
| **Screen Capture / Screenshots** | **PROHIBITED** | Zero GDI, DirectX, or screen-scraping APIs are invoked. No image files or video streams are captured or stored. |
| **Clipboard Content Reading** | **PROHIBITED** | `GetClipboardData` is never called, so clipboard contents are never read. Note that DLP Guard can **clear** the clipboard (see 2.3). |
| **Passwords / Passphrases** | **PROHIBITED** | The agent does not read form inputs, credential vaults, or browser memory. |
| **Private Messages & Email** | **PROHIBITED** | Chat text and messaging applications are not inspected. |
| **Web Browsing History** | **PROHIBITED** | URL histories, DNS caches, and browser profiles are never read. DLP Guard can **block** configured domains through the hosts file (see 2.3). |

### 2.2 Approved Telemetry Collected
The agent collects **only** the following operational signals:
1. UltraViewer process presence (`UltraViewer_Desktop.exe`, `UltraViewer_Service.exe`, `uv_x64.exe`).
2. Confirmed remote session state (active, inactive, or unknown) via multi-signal network socket and window handle analysis.
3. Elapsed duration of active remote sessions.
4. Seconds since last input (mouse movement or keypress) to detect idle state.
5. Standard host resource usage (CPU%, RAM bytes, disk free space).
6. Agent uptime and telemetry freshness timestamps.

### 2.3 DLP Guard: Enforcement Controls

Besides collecting telemetry, the agent includes **DLP Guard** (`Sensors/DlpGuardService.cs`, `Services/SessionGuard.cs`). It is configured under `DlpGuard` in `appsettings.json`. When enabled, it **changes the endpoint**:

| Control | Setting | Default | What it does |
| :--- | :--- | :--- | :--- |
| Clipboard lockdown | `BlockClipboardDuringRemoteSession` | **on** | Empties the clipboard (`EmptyClipboard`) while a remote-desktop session is active. It does not read the contents. |
| Remote file transfer block | `BlockRemoteFileTransfer` | **on** | Closes or blocks file-transfer windows of remote-desktop tools |
| Screen-capture tool monitoring | `MonitorScreenCaptureTools` | **on** | Detects running screen-capture tools |
| USB mass storage block | `BlockUsbMassStorage` | off | Disables USB mass-storage devices |
| Process blacklist | `EnforceProcessBlacklist` | off | Terminates listed processes |
| Web domain block | `BlockWebDomains` | off | Adds entries to `%SystemRoot%\System32\drivers\etc\hosts` |
| Corporate wallpaper | `EnforceCorporateWallpaper` | off | Forces a set wallpaper |

Remote tools watched by default: UltraViewer, AnyDesk, TeamViewer.

To run in telemetry-only mode, set `"DlpGuard": { "Enabled": false }`.

---

## 3. Employee Notification Guidelines

In accordance with corporate governance and applicable privacy laws, employees must be notified prior to agent deployment on their endpoints:

> **Notice to Employees:**  
> *"Company endpoints are equipped with an automated operational telemetry agent that monitors workstation availability and remote support tool activity (UltraViewer). The agent tracks whether remote assistance sessions are active and measures workstation idle time during sessions to ensure support security. This agent DOES NOT record keystrokes, capture screen images, read clipboard contents, or track web browsing. When data-loss-prevention controls are enabled, it may clear the clipboard and block file transfers during remote sessions, and may block USB storage or specific websites as set by IT policy."*
