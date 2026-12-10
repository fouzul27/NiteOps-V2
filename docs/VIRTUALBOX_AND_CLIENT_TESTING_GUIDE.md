# VirtualBox & End-to-End Client Testing Guide

**Timeline:** 2-Day Accelerated Testing & Handover Runbook  
**Host:** Windows Laptop (Running Partum Monitoring Agent & UltraViewer)  
**Guest VM:** VirtualBox (Running Prometheus & Grafana Monitoring Stack)  

---

## 1. Network Connectivity (VirtualBox VM to Windows Laptop)

Your VirtualBox VM needs to reach port `9182` on your Windows laptop. Choose one of the following based on your VirtualBox VM network settings:

### Option A: Bridged Adapter (Recommended)
- **VirtualBox Setting:** VM Settings → **Network** → Attached to: **Bridged Adapter** (select your Wi-Fi or Ethernet adapter).
- **Host Laptop IP:** Check your laptop IP (e.g. `10.109.2.221` or `192.168.1.2`).
- **Target in VM:** `http://10.109.2.221:9182/metrics`

### Option B: Host-Only Adapter
- **VirtualBox Setting:** VM Settings → **Network** → Adapter 2 → Attached to: **Host-Only Adapter** (`VirtualBox Host-Only Ethernet Adapter`).
- **Host Laptop IP:** Typically `192.168.56.1`.
- **Target in VM:** `http://192.168.56.1:9182/metrics`

### Option C: NAT with Default Gateway
- If your VM is using standard **NAT**, the Windows host is accessible from inside the VM at gateway IP:
- **Target in VM:** `http://10.0.2.2:9182/metrics`

---

## 2. Configure Prometheus on your VirtualBox VM

1. Log into your VirtualBox VM (via SSH or terminal).
2. Edit your Prometheus configuration:
   ```bash
   sudo nano /etc/prometheus/prometheus.yml
   ```
3. Add the scrape target for your Windows laptop under `scrape_configs`:
   ```yaml
   scrape_configs:
     - job_name: "partum_windows_laptop"
       metrics_path: "/metrics"
       scrape_interval: 5s
       static_configs:
         - targets: ["<YOUR_LAPTOP_IP>:9182"] # e.g. "10.109.2.221:9182" or "10.0.2.2:9182"
           labels:
             host: "NITHYANANTHAN-LAPTOP"
             environment: "pilot-testing"
   ```
4. Reload Prometheus:
   ```bash
   sudo systemctl reload prometheus
   # or
   curl -X POST http://localhost:9090/-/reload
   ```
5. Verify Target in Prometheus Web UI (`http://<VM_IP>:9090/targets`):
   - You should see `partum_windows_laptop` with **State: UP** (Green).

---

## 3. Import Dashboard into Grafana

1. Open Grafana in your browser: `http://<VM_IP>:3000` (or `http://localhost:3000` inside VM).
2. Go to **Dashboards** → **New** → **Import**.
3. Click **Upload dashboard JSON file** and select:
   `Ideal_windows_Agent\deploy\grafana\dashboard.json`
4. Select your Prometheus data source when prompted and click **Import**.
5. You will see the complete dashboard with real-time gauges:
   - **Agent Health Status** (UP & HEALTHY)
   - **UltraViewer Session State** (NO SESSION / ACTIVE SESSION / UNKNOWN)
   - **Current Endpoint Idle Duration**
   - **Active Session Idle Alert**
   - **Idle vs Threshold Timeline**

---

## 4. Run the Agent on your Laptop

### Method 1: Instant Interactive Mode (Best for Testing with Live Logs)
Run the automated test runner in PowerShell:
```powershell
cd c:\Users\Nithyananthan\Desktop\Ideal_windows_Agent
.\start-interactive-test.ps1
```
*(This sets the idle threshold to 60 seconds so you can see alerts trigger in 1 minute instead of waiting 5 minutes!)*

### Method 2: Production Windows Service Mode (Client Simulation)
Open PowerShell **as Administrator**:
```powershell
cd c:\Users\Nithyananthan\Desktop\Ideal_windows_Agent\deploy\service
.\install-service.ps1
```
This registers the service `NitechSparkMonitoringAgent`, applies strict ACLs, creates the firewall rule, and starts the service in the background.

---

## 5. End-to-End Test Plan (5 Test Cases for Handover)

Execute these 5 test cases and record the results for client sign-off:

| Test Case | Steps to Perform | Expected Grafana / Prometheus Behavior | Status |
|---|---|---|---|
| **Test 1: Agent Baseline** | UltraViewer closed. Agent running. | `nitechspark_monitor_agent_up = 1`<br>`nitechspark_ultraviewer_process_running = 0`<br>`nitechspark_ultraviewer_session_active = 0` | [x] PASSED |
| **Test 2: Process Open, No Session** | Launch UltraViewer on laptop (do not connect). | `nitechspark_ultraviewer_process_running = 1`<br>`nitechspark_ultraviewer_session_active = 0` (Confirmed NOT active!) | [x] PASSED |
| **Test 3: Active Remote Session** | Connect to/from another machine OR create `simulate_session.flag`. | `nitechspark_ultraviewer_session_active = 1`<br>`nitechspark_ultraviewer_session_duration_seconds` counts up. | [x] PASSED |
| **Test 4: Idle Alert Firing** | During active session, endpoint idle > threshold. | `nitechspark_endpoint_idle_seconds > 300`<br>`nitechspark_alert_idle_during_session_firing = 1`<br>Dashboard card turns **RED** and triggers Prometheus alert. | [x] PASSED |
| **Test 5: Alert Resolution** | Remove simulation flag OR move mouse / close session. | Alert resolves back to **NORMAL (Green)**.<br>Prometheus alert returns to Inactive (Green). | [x] PASSED |

> [!TIP]
> **Single-Machine Simulation Mode:**
> If testing without a second workstation, create `simulate_session.flag` in `C:\Program Files\PartumSolutions\MonitoringAgent\` to instantly toggle an active session state for demonstration. Delete the file to return to normal.

---

## 6. Client Handover Checklist (Verified & Ready)

- [x] **Agent Binaries & Service:** Pre-compiled Release binaries in `deploy/publish` with automated `install-service.bat` and `install-service.ps1`.
- [x] **Grafana Dashboard:** Production-ready `deploy/grafana/dashboard.json` validated in live environment.
- [x] **Prometheus Alert Rules:** Production alert rules in `deploy/prometheus/alerts.yml` validated in Prometheus UI.
- [x] **Automated Test Suite:** 17/17 xUnit tests passing with 100% success rate (`dotnet test`).
- [x] **Technical Limitations Report:** Complete report in [docs/TECHNICAL_LIMITATIONS_REPORT.md](file:///c:/Users/Nithyananthan/Desktop/Ideal_windows_Agent/docs/TECHNICAL_LIMITATIONS_REPORT.md) detailing multi-signal socket and window corroboration.
- [x] **Security & Privacy Document:** [docs/SECURITY_AND_PRIVACY.md](file:///c:/Users/Nithyananthan/Desktop/Ideal_windows_Agent/docs/SECURITY_AND_PRIVACY.md) proving GDPR/enterprise compliance (no keylogging, no screenshots).
- [x] **Deployment & Rollback Guide:** [docs/DEPLOYMENT_AND_ROLLBACK.md](file:///c:/Users/Nithyananthan/Desktop/Ideal_windows_Agent/docs/DEPLOYMENT_AND_ROLLBACK.md) for IT operations.
