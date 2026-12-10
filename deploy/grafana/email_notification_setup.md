# Grafana Email Notification & Alerting Setup Guide

This guide details how to configure administrator email notifications in Grafana for the **Partum Solutions Windows Monitoring Agent**.

---

## 1. Configure SMTP in Grafana (`grafana.ini`)

Ensure Grafana has an active SMTP relay configured to send notification emails. Edit `/etc/grafana/grafana.ini` (Linux) or `C:\Program Files\GrafanaLabs\grafana\conf\custom.ini` (Windows):

```ini
[smtp]
enabled = true
host = smtp.office365.com:587
user = alerts@partumsolutions.com
# App password or SMTP credential
password = """YourSecureSmtpPassword"""
from_address = alerts@partumsolutions.com
from_name = Partum Endpoint Monitoring
skip_verify = false
ehlo_identity = monitoring.partumsolutions.com
startTLS_policy = OpportunisticStartTLS
```

Restart Grafana after editing:
```powershell
Restart-Service Grafana
```

---

## 2. Configure Contact Point in Grafana Web UI

1. Open Grafana: `http://<grafana-host>:3000`.
2. Navigate to **Alerting** → **Contact points**.
3. Click **Add contact point**.
4. Configure the contact point:
   - **Name:** `Partum IT Administrators`
   - **Integration:** `Email`
   - **Addresses:** `it-alerts@partumsolutions.com`, `soc@partumsolutions.com`
   - **Single email of all recipients:** `Checked`
5. Click **Test** to send a test email and verify delivery.
6. Click **Save contact point**.

---

## 3. Configure Notification Policies

1. Navigate to **Alerting** → **Notification policies**.
2. Click **Edit** on the Root policy (or click **New nested policy**).
3. Set **Default contact point** to `Partum IT Administrators`.
4. Configure timing parameters:
   - **Group wait:** `30s` (buffers alerts to group related events)
   - **Group interval:** `5m` (minimum interval between updates for the same group)
   - **Repeat interval:** `4h` (re-notifies if alert remains firing without resolution)
5. (Optional) Create a specific policy route for high-priority idle alerts:
   - Matcher: `alertname = UltraViewerActiveSessionIdleExceeded`
   - Contact point: `Partum IT Administrators`
   - Repeat interval: `1h`
6. Click **Save policy**.

---

## 4. Alert Email Content Template

When an alert triggers, Grafana generates an email with the following structured payload:

- **Alert Name:** `UltraViewerActiveSessionIdleExceeded`
- **Host:** `DESKTOP-WIN01`
- **Severity:** `Warning`
- **Idle Duration:** 5m 12s
- **Remediation Action:**
  1. Check endpoint in Grafana dashboard (`/d/partum-ultraviewer-monitor`).
  2. Verify if the session corresponds to an approved scheduled maintenance window.
  3. If unapproved or unattended, contact the workstation user or initiate session termination.
