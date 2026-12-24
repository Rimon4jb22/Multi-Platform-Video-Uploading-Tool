#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DIST_DIR="$(cd "$SCRIPT_DIR/../.." && pwd -P)"
COMPOSE_FILE="$DIST_DIR/compose.yaml"
PROJECT_NAME="mpvut-distribution"
LAN_CIDRS=("192.168.0.0/16" "10.0.0.0/8" "172.16.0.0/12")

check_docker() {
  command -v docker >/dev/null 2>&1 || { echo '[ERROR] Docker is required.'; exit 1; }
  docker info >/dev/null 2>&1 || { echo '[ERROR] Docker is not running. Start Docker first.'; exit 1; }
}

run_priv() {
  if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "[WARNING] Root/sudo unavailable; skipping: $*"
    return 1
  fi
}

configure_firewall() {
  local os_name
  os_name="$(uname -s)"
  if [[ "$os_name" == "Darwin" ]]; then
    if [[ -x /usr/libexec/ApplicationFirewall/socketfilterfw ]]; then
      local fw_state
      fw_state="$(/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null || true)"
      if echo "$fw_state" | grep -qi "enabled"; then
        echo "[INFO] macOS Application Firewall is enabled. Ensure Docker Desktop is allowed for incoming connections."
      fi
    fi
    return 0
  fi

  if command -v ufw >/dev/null 2>&1 && run_priv ufw status 2>/dev/null | grep -q "Status: active"; then
    echo "[INFO] Configuring UFW LAN rules for TCP 1028..."
    for cidr in "${LAN_CIDRS[@]}"; do
      run_priv ufw allow from "$cidr" to any port 1028 proto tcp comment "MPVUT LAN 1028" >/dev/null || true
    done
    run_priv ufw reload >/dev/null 2>&1 || true
  elif command -v firewall-cmd >/dev/null 2>&1 && run_priv firewall-cmd --state >/dev/null 2>&1; then
    echo "[INFO] Configuring firewalld LAN rules for TCP 1028..."
    for cidr in "${LAN_CIDRS[@]}"; do
      run_priv firewall-cmd --permanent --add-rich-rule="rule family='ipv4' source address='$cidr' port protocol='tcp' port='1028' accept" >/dev/null || true
    done
    run_priv firewall-cmd --reload >/dev/null || true
  elif command -v iptables >/dev/null 2>&1; then
    if run_priv iptables -S INPUT 2>/dev/null | grep -qE "^-P INPUT (DROP|REJECT)|-j (DROP|REJECT)"; then
      echo "[INFO] Configuring iptables LAN rules for TCP 1028..."
      for cidr in "${LAN_CIDRS[@]}"; do
        if ! run_priv iptables -C INPUT -s "$cidr" -p tcp --dport 1028 -j ACCEPT >/dev/null 2>&1; then
          run_priv iptables -I INPUT 1 -s "$cidr" -p tcp --dport 1028 -m comment --comment "MPVUT LAN 1028" -j ACCEPT >/dev/null || true
        fi
      done
    fi
  fi
}

remove_firewall() {
  if command -v ufw >/dev/null 2>&1 && run_priv ufw status 2>/dev/null | grep -q "Status: active"; then
    for cidr in "${LAN_CIDRS[@]}"; do
      run_priv ufw delete allow from "$cidr" to any port 1028 proto tcp >/dev/null 2>&1 || true
    done
    run_priv ufw reload >/dev/null 2>&1 || true
  elif command -v firewall-cmd >/dev/null 2>&1 && run_priv firewall-cmd --state >/dev/null 2>&1; then
    for cidr in "${LAN_CIDRS[@]}"; do
      run_priv firewall-cmd --permanent --remove-rich-rule="rule family='ipv4' source address='$cidr' port protocol='tcp' port='1028' accept" >/dev/null 2>&1 || true
    done
    run_priv firewall-cmd --reload >/dev/null || true
  elif command -v iptables >/dev/null 2>&1; then
    for cidr in "${LAN_CIDRS[@]}"; do
      while run_priv iptables -C INPUT -s "$cidr" -p tcp --dport 1028 -j ACCEPT >/dev/null 2>&1; do
        run_priv iptables -D INPUT -s "$cidr" -p tcp --dport 1028 -j ACCEPT >/dev/null 2>&1 || break
      done
    done
  fi
}

detect_lan_ip() {
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')"
    if [[ -z "$ip" ]]; then
      ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
    fi
  elif command -v ipconfig >/dev/null 2>&1; then
    ip="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
  fi
  echo "$ip"
}

do_install() {
  check_docker
  configure_firewall
  echo "[INFO] Building and starting MPVUT containers..."
  docker compose --project-name "$PROJECT_NAME" --file "$COMPOSE_FILE" up -d --build
  echo ""
  echo "[SUCCESS] MPVUT is installed and running."
  echo "  - Local: http://localhost:1028"
  local lan_ip
  lan_ip="$(detect_lan_ip)"
  if [[ -n "$lan_ip" ]]; then
    echo "  - LAN:   http://${lan_ip}:1028"
  fi
}

do_uninstall() {
  check_docker
  local running
  running="$(docker ps --filter "label=com.docker.compose.project=$PROJECT_NAME" --filter 'label=smpmt.product=SMPMT' --filter 'label=smpmt.mode=docker' -q)"
  [[ -z "$running" ]] || { echo '[WARNING] MPVUT containers are still running. Stop them in Docker Desktop or run "docker compose stop" first, then retry uninstall.'; exit 1; }

  echo "[1/3] Removing stopped containers and local Docker image..."
  docker compose --project-name "$PROJECT_NAME" --file "$COMPOSE_FILE" down --rmi local --remove-orphans

  echo "[2/3] Removing LAN firewall rules if present..."
  remove_firewall

  echo "[3/3] Removing Support data and .env..."
  for rel in Support .env; do
    target="$DIST_DIR/$rel"
    [[ ! -L "$target" ]] || { echo "[ERROR] Refusing to remove a symlink: $rel"; exit 1; }
    if [[ -e "$target" ]]; then
      case "$target/" in "$DIST_DIR/"*) ;; *) echo "[ERROR] Unsafe cleanup path: $rel"; exit 1 ;; esac
      rm -rf -- "$target" 2>/dev/null || run_priv rm -rf -- "$target"
      [[ ! -e "$target" ]] || { echo "[ERROR] Could not remove: $rel"; exit 1; }
    fi
  done
  echo '[SUCCESS] MPVUT was uninstalled. Containers, local image, firewall rules, and Support data were removed; only Core and Docker setup files remain.'
}

case "${1:-}" in
  install) do_install ;;
  uninstall) do_uninstall ;;
  "")
    echo "=========================================="
    echo "  MPVUT Load & Uninstall (LNU)"
    echo "=========================================="
    echo "  [1] Load / Install MPVUT (Firewall + Docker)"
    echo "  [2] Uninstall MPVUT (Clean Reset)"
    echo "  [0] Exit"
    echo ""
    read -r -p "Select an option (1, 2, or 0): " choice
    case "$choice" in
      1) do_install ;;
      2) do_uninstall ;;
      0) exit 0 ;;
      *) echo "[ERROR] Invalid selection."; exit 1 ;;
    esac
    ;;
  *)
    echo "Usage: $(basename "$0") [install|uninstall]"
    exit 1
    ;;
esac
