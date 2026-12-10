# Prometheus Dynamic HTTP Service Discovery (Auto-Registration)

## Overview
This architecture solves the **dynamic IP / DHCP address problem** permanently for all client workstations and laptops:
1. When an agent starts or when Windows detects an IP address change (e.g. Wi-Fi reconnection, DHCP renewal, moving between subnets), the agent immediately notifies the **Discovery Hub** via `POST /api/register`.
2. Prometheus polls the Discovery Hub via native `http_sd_configs` every 15 seconds.
3. If an IP changes, Prometheus automatically starts scraping the new IP within 15 seconds without requiring any manual configuration edits or restarts.

---

## 1. Quick Start on Monitoring Server (`10.200.100.189`)

### Option A: Using Docker Compose (Recommended)
On your monitoring server (`10.200.100.189`):
```bash
mkdir -p /opt/discovery-hub
cd /opt/discovery-hub
# Copy discovery_hub.py and docker-compose.yml here
docker compose up -d
```

### Option B: Running directly with Python 3 / Systemd
```bash
mkdir -p /opt/discovery-hub
cd /opt/discovery-hub
# Copy discovery_hub.py here
sudo python3 discovery_hub.py &
```
Or install as a systemd service:
```bash
sudo cp systemd/discovery-hub.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now discovery-hub
```

---

## 2. Configure Prometheus (`prometheus.yml`)

Update your `/etc/prometheus/prometheus.yml` on `10.200.100.189`:

Replace static IP configurations with:

```yaml
scrape_configs:
  # Static local targets
  - job_name: 'prometheus'
    static_configs:
      - targets: ['127.0.0.1:9090']

  - job_name: 'node'
    static_configs:
      - targets: ['127.0.0.1:9100']

  # Dynamic HTTP Service Discovery for Client Fleet
  - job_name: 'partum_windows_fleet'
    metrics_path: '/metrics'
    http_sd_configs:
      - url: 'http://127.0.0.1:8088/api/targets'
        refresh_interval: 15s
```

Then reload Prometheus:
```bash
curl -X POST http://localhost:9090/-/reload
# Or: docker restart <prometheus_container_name>
```

---

## 3. Client Agent Configuration (`appsettings.json`)

On client laptops, enable auto-registration in `appsettings.json`:
```json
{
  "MonitoringAgent": {
    "Port": 9182,
    "AutoRegistrationEnabled": true,
    "DiscoveryServerUrl": "http://10.200.100.189:8088/api/register",
    "DiscoveryJobName": "partum_windows_laptop",
    "HeartbeatIntervalSeconds": 60
  }
}
```

---

## 4. Live Discovery Web Dashboard
Open your browser and navigate to:
```
http://10.200.100.189:8088/
```
You will see a live dashboard displaying every registered client laptop, their active IP address, and when the last heartbeat was received.
