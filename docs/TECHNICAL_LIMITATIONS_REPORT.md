# Technical Limitations Report: UltraViewer Session-State Detection

**Client:** Partum Solutions  
**Target Application:** UltraViewer (Tested against Version 6.06.0124 / 6.6.124 on Windows 10/11 x64)  
**Agent Engine:** NitechSpark Monitoring Agent  

---

## Executive Summary

Monitoring third-party remote administration software on Windows endpoints presents unique technical challenges. Applications like UltraViewer do not offer a public programmatic API, WMI namespace, or native event log channels. 

This report documents the architectural limitations of UltraViewer v6.6, details why process presence alone cannot indicate an active session, and explains the **Multi-Signal Corroboration Engine** implemented by the Partum Solutions Monitoring Agent to achieve reliable detection without false positives.

---

## 1. UltraViewer Architecture Breakdown

On a domain-joined Windows workstation, UltraViewer installs the following primary components:

| Binary / File | Location | Execution Context | Role & Behavior |
| :--- | :--- | :--- | :--- |
| `UltraViewer_Service.exe` | `C:\Program Files (x86)\UltraViewer` | Session 0 (SYSTEM) | Registered Windows Service (`UltraViewService`). Runs 24/7 regardless of user logon or remote session state. |
| `UltraViewer_Desktop.exe` | `C:\Program Files (x86)\UltraViewer` | Interactive User Session | VB6/.NET hybrid user-facing client. Can run dormant in the notification tray with 0 sessions active. |
| `uv_x64.exe` | `C:\Program Files (x86)\UltraViewer` | Interactive User Session | 64-bit helper spawned on-demand for display capture (`uvc.dll`) and input injection hooks (`uvh64.dll`). |
| `ConnectionLog.log` | `C:\Program Files (x86)\UltraViewer` | Local Disk | Appends session history records *only post-mortem* after a session terminates. |
| `Trace_Log.txt` / `Error_Log.txt` | `%APPDATA%\UltraViewer` | User Profile Disk | Records GUI form creation and socket events (`F1.Load`, `F1 Unload`, `VTCPNL: Connected`). |

---

## 2. Core Technical Limitations

### Limitation 1: Process Presence Does Not Indicate a Remote Session
- `UltraViewer_Service.exe` is configured with `start=auto`. Its execution in Session 0 indicates only that the service is running, not that a remote user is connected.
- `UltraViewer_Desktop.exe` frequently runs on startup to show the desktop tray icon and generate dynamic partner IDs/passwords. In this dormant state, it maintains a single keepalive TLS connection (Port 443) to UltraViewer's signaling server (`VTCPNL: Connected`).
- **Rule Enforced:** The agent never classifies a session as active based solely on the existence of `UltraViewer_Service.exe` or `UltraViewer_Desktop.exe`.

### Limitation 2: Absence of Public IPC or WMI Telemetry
- UltraViewer does not register a WMI provider, Windows Event Log source, or named pipe interface for real-time querying.
- Querying session state requires inspecting native OS artifacts (active sockets, helper processes, window handles, and log files).

### Limitation 3: Post-Mortem Logging vs Real-Time State
- `ConnectionLog.log` (`Date Time|Direction|Duration|PartnerID`) writes records strictly when a session is closed. It cannot be used as an authoritative real-time signal for *in-progress* sessions.

### Limitation 4: Session 0 Isolation
- Because the monitoring agent runs as a Windows Service in Session 0, standard Win32 GUI APIs (`GetForegroundWindow`, `EnumWindows`) inspect Session 0 windows rather than the interactive user desktop.
- The agent utilizes process table enumeration, Win32 IP Helper socket tables (`GetExtendedTcpTable`), and system-wide user input tracking (`GetLastInputInfo`) which function reliably across all terminal sessions.

---

## 3. Multi-Signal Corroboration Engine

To resolve these limitations without generating false positives, the agent evaluates four independent signals:

```
┌────────────────────────────────────────────────────────┐
│             Multi-Signal Corroboration Engine          │
├────────────────────────────────────────────────────────┤
│  Signal 1: Process Table                               │
│    - Desktop/Service running?                          │
│    - Helper process (uv_x64.exe) spawned?              │
├────────────────────────────────────────────────────────┤
│  Signal 2: IP Helper Sockets (GetExtendedTcpTable)     │
│    - Dormant state: 0 or 1 keepalive socket (port 443) │
│    - Active session: >= 2 streaming data/relay sockets │
├────────────────────────────────────────────────────────┤
│  Signal 3: Interactive Window Forms                    │
│    - Form F1 (Remote Control Viewport) active?         │
│    - Tray remote session status window active?         │
├────────────────────────────────────────────────────────┤
│  Signal 4: Real-time Profile Telemetry                 │
│    - Trace_Log: F1.Load active without F1 Unload?      │
└────────────────────────────────────────────────────────┘
```

### Telemetry State Mapping:
- **`SessionState = 1` (Confirmed Active):** Triggered when `uv_x64.exe` is running OR `UltraViewer_Desktop.exe` has 2 or more established data sockets OR Form `F1` remote viewport window is active.
- **`SessionState = 0` (Confirmed Inactive):** Processes may be running, but no data sockets, helper processes, or active viewport forms exist.
- **`SessionState = 2` (Unknown / Inconclusive):** Generated if telemetry sources return permission errors or OS tables cannot be read. Crucially, **unknown is never treated as confirmed inactive**, preventing false idle alarms.

---

## 4. Distinguishing User Idle vs Remote Operations

A lack of physical keyboard or mouse input at the endpoint (`GetLastInputInfo`) does not necessarily mean lack of work:
- In an **Inbound session**, a remote technician or administrator may be running batch jobs, software installations, or file backups without moving the mouse constantly.
- In an **Outbound session**, an operator may be waiting on a long-running remote query or reboot.

### Mitigations Implemented:
1. **Conservative Pilot Threshold:** Configurable default threshold of 300 seconds (5 minutes) with Prometheus alerting delay (`for: 2m`).
2. **State-Change Deduplication:** Alerts fire once per state transition and honor an administrator cooldown window (default: 120s).
3. **Audit Trail:** Metric `nitechspark_ultraviewer_session_duration_seconds` provides continuous context to distinguish brief disconnections from extended idle sessions.
