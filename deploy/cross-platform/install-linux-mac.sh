#!/usr/bin/env bash
# SentriGrid™ Cross-Platform Agent Installer (Linux & macOS)
# Built by NSK Groups — NitechSpark Division

set -euo pipefail

INSTALL_DIR="${SPARKLOCK_DIR:-/opt/sparklock-agent}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PROJ_PATH="$REPO_ROOT/src/NitechSpark.MonitoringAgent/NitechSpark.MonitoringAgent.csproj"

echo "=== SentriGrid™ Cross-Platform Agent Installer (Linux / macOS) ==="
OS_NAME="$(uname -s)"
echo "Detected OS: $OS_NAME"

if ! command -v dotnet >/dev/null 2>&1; then
  echo "ERROR: .NET 8 SDK/Runtime (dotnet) is required on Linux/macOS."
  echo "Install from: https://dotnet.microsoft.com/download/dotnet/8.0"
  exit 1
fi

if [ "$OS_NAME" = "Linux" ] && ! command -v xprintidle >/dev/null 2>&1; then
  echo "Note: 'xprintidle' not found. Installing or adding xprintidle enables X11 idle time detection."
fi

echo "Publishing SentriGrid™ Agent (net8.0) to $INSTALL_DIR ..."
sudo mkdir -p "$INSTALL_DIR"
sudo chown -R "$(id -u):$(id -g)" "$INSTALL_DIR"

dotnet publish "$PROJ_PATH" -c Release -f net8.0 -o "$INSTALL_DIR"

if [ -f "$REPO_ROOT/deploy/standalone-installer/license.lic" ]; then
  cp "$REPO_ROOT/deploy/standalone-installer/license.lic" "$INSTALL_DIR/license.lic"
fi

echo ""
echo "Installed to: $INSTALL_DIR"
echo "Run manually to test:"
echo "  cd $INSTALL_DIR && dotnet NitechSpark.MonitoringAgent.dll"
echo ""
echo "Metrics & APIs:"
echo "  Core Telemetry : http://localhost:9182/metrics"
echo "  NetPulse       : http://localhost:9183/metrics"
echo "  DLP Guard      : http://localhost:9185/metrics"
echo "  Live Status    : http://localhost:9182/api/status"
