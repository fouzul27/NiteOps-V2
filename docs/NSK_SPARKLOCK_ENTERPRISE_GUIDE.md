# NSK SparkLock™ Enterprise — Unified Platform Guide

**Product:** NSK SparkLock™ v2.0  
**Parent Company:** NSK Groups  
**Division:** NitechSpark  

> *"Unified Endpoint DLP · Remote Exfiltration Guard · Network Intelligence"*

---

## 1. Three-Module Architecture

| Module | Port / Scope | Capabilities |
| :--- | :--- | :--- |
| **SparkLock Workstation & Remote Monitor** (Module 1) | `:9182` | Win32 idle duration, UltraViewer multi-signal session tracking, CPU/RAM/Disk hardware counters, LAN Discovery registration (`:8088`). Windows 7 SP1+ (`net462`) & Windows 10/11 (`net8.0`). |
| **SparkLock DLP Guard** (Module 2) | `:9182` (`sparklock_dlp_*`) | Remote session clipboard lockdown (`UltraViewer`, `AnyDesk`, `TeamViewer`), corporate wallpaper enforcement, USB mass storage restriction (`USBSTOR`), screen capture tool detection, process blacklist enforcement. |
| **SparkLock NetPulse** (Module 3) | `:9182` (`sparklock_netpulse_*`) | Auto-detected default gateway ICMP latency, target ping latency, packet loss %, TCP socket probe latency, active interface `Rx`/`Tx` throughput. |

---

## 2. Enterprise Portal & RBAC (`centralized-dashboard/`)

- **Super Admin** (default password: `NitechSpark@2026#SecureAdmin`)
  - Full access: Overview, Live Fleet & DLP, Clients & Licenses, Date-to-Date License Studio, Deployments, Module Catalog, Grafana Links.
- **Operator** (`operator` / `Operator@NSK2026`)
  - Read-only Overview, Live Fleet & DLP, and Module Catalog.
- **Client Tenant** (`PARTUM-SOFTWARES-001` / `Client@NSK2026`)
  - Scoped view showing only their license status, licensed endpoints, live machine telemetry, and read-only incident log.

---

## 3. Date-to-Date License Studio & `.lic` Verification

1. Open **License Studio** in the Super Admin portal.
2. Select a client, choose **1 Month**, **3 Months**, **6 Months**, **1 Year**, or **Custom Date-to-Date**.
3. Toggle licensed modules (`SparkLock Core`, `DLP Guard`, `NetPulse`) and click **Generate & Sign License**.
4. Download `<client_id>.lic` and place it next to `NitechSpark.MonitoringAgent.exe` (configured via `LicenseFilePath` in `appsettings.json`).

---

## 4. Live Telemetry, Remote Policy Push & Observability

- **Agent HTTP Endpoints (`:9182`):**
  - `GET /metrics` — Prometheus exposition (`nitechspark_*`, `sparklock_dlp_*`, `sparklock_netpulse_*`, `sparklock_license_*`)
  - `GET /health` — Service health JSON
  - `GET /api/status` — Full Core + DLP + NetPulse + License JSON snapshot (CORS enabled)
  - `POST /api/policy` — Live hot-reload of `DlpGuard` and `NetPulse` policies from the portal (persists to `appsettings.json`, protected by `AllowedSubnets`)
- **Grafana & Prometheus (Separate Stack):**
  - Import [deploy/grafana/dashboard.json](file:///c:/Users/Nithyananthan/Desktop/Ideal_windows_Agent/deploy/grafana/dashboard.json) into Grafana (`http://10.252.1.189:3000`) to visualize all 3 modules.
- **Client Installer Package:**
  - [Partum-Agent-Installer.zip](file:///c:/Users/Nithyananthan/Desktop/Ideal_windows_Agent/Partum-Agent-Installer.zip) (`net462` binaries + `install.bat` + `install.ps1` + `appsettings.json`).
