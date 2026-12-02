#!/usr/bin/env bash
set -euo pipefail
umask 077

IP_BIN="${IP_BIN:-ip}"
SLEEP_BIN="${SLEEP_BIN:-sleep}"
DOCKER_BIN="${DOCKER_BIN:-docker}"

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
DEPLOY_DIR="${LAWLINK_DEPLOY_DIR:-$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd)}"
ENV_FILE="${LAWLINK_ENV_FILE:-$DEPLOY_DIR/.env}"
WAIT_TIMEOUT="${LAWLINK_WG_WAIT_TIMEOUT_SECONDS:-180}"
POLL_INTERVAL="${LAWLINK_WG_POLL_INTERVAL_SECONDS:-2}"

log() {
  printf '%s\n' "lawlink-stack: $*" >&2
}

fail() {
  log "$*"
  exit 1
}

is_rfc1918_ipv4() {
  local address="$1"
  local first
  local second
  local third
  local fourth

  [[ "$address" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  IFS=. read -r first second third fourth <<< "$address"
  for octet in "$first" "$second" "$third" "$fourth"; do
    ((octet >= 0 && octet <= 255)) || return 1
  done

  ((first == 10)) && return 0
  ((first == 172 && second >= 16 && second <= 31)) && return 0
  ((first == 192 && second == 168)) && return 0
  return 1
}

read_env_value() {
  local key="$1"
  local value
  value="$(
    awk -v key="$key" '
      index($0, key "=") == 1 {
        print substr($0, length(key) + 2)
      }
    ' "$ENV_FILE" |
      tail -n 1
  )"
  value="${value%$'\r'}"
  if [[ "$value" == \"*\" ]]; then
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "$value"
}

address_is_assigned() {
  local interface="$1"
  local address="$2"
  "$IP_BIN" -4 -o addr show dev "$interface" 2>/dev/null |
    awk -v expected="$address" '
      {
        actual = $4
        sub(/\/.*/, "", actual)
        if (actual == expected) found = 1
      }
      END {
        exit found ? 0 : 1
      }
    '
}

lan_address_is_assigned() {
  local address="$1"
  "$IP_BIN" -4 -o addr show 2>/dev/null |
    awk -v expected="$address" '
      {
        actual = $4
        sub(/\/.*/, "", actual)
        if (actual == expected) found = 1
      }
      END {
        exit found ? 0 : 1
      }
    '
}

if [[ ! -f "$ENV_FILE" ]]; then
  fail "missing environment file: $ENV_FILE"
fi
if [[ ! -f "$DEPLOY_DIR/compose.yaml" ]]; then
  fail "missing compose.yaml in $DEPLOY_DIR"
fi
if [[ ! -f "$DEPLOY_DIR/compose.init.yaml" ]]; then
  fail "missing compose.init.yaml in $DEPLOY_DIR"
fi
if [[ ! -f "$DEPLOY_DIR/scripts/validate-nas-env.mjs" ]]; then
  fail "missing scripts/validate-nas-env.mjs in $DEPLOY_DIR"
fi

wg_ip="$(read_env_value NAS_WG_IP)"
wg_interface="$(read_env_value NAS_WG_INTERFACE)"
lan_ip="$(read_env_value NAS_LAN_BIND_IP)"
expected_wg_interface="${LAWLINK_EXPECTED_WG_INTERFACE:-}"

[[ -n "$wg_ip" ]] || fail "NAS_WG_IP is required"
[[ -n "$wg_interface" ]] || fail "NAS_WG_INTERFACE is required"
[[ -n "$lan_ip" ]] || fail "NAS_LAN_BIND_IP is required"
if ! is_rfc1918_ipv4 "$wg_ip"; then
  fail "NAS_WG_IP=${wg_ip} must be an RFC1918 private IPv4; wildcard, loopback, and public addresses are forbidden"
fi
if ! is_rfc1918_ipv4 "$lan_ip"; then
  fail "NAS_LAN_BIND_IP=${lan_ip} must be an RFC1918 private IPv4; wildcard, loopback, and public addresses are forbidden"
fi
[[ "$wg_interface" =~ ^[A-Za-z0-9_.:-]+$ ]] ||
  fail "NAS_WG_INTERFACE contains unsupported characters"
if [[ -n "$expected_wg_interface" &&
      "$wg_interface" != "$expected_wg_interface" ]]; then
  fail "systemd 模板实例 wg-quick@${expected_wg_interface}.service 与 NAS_WG_INTERFACE=${wg_interface} 不一致"
fi
[[ "$WAIT_TIMEOUT" =~ ^[1-9][0-9]*$ ]] ||
  fail "LAWLINK_WG_WAIT_TIMEOUT_SECONDS must be a positive integer"
[[ "$POLL_INTERVAL" =~ ^[1-9][0-9]*$ ]] ||
  fail "LAWLINK_WG_POLL_INTERVAL_SECONDS must be a positive integer"

for command_name in "$IP_BIN" "$SLEEP_BIN" "$DOCKER_BIN" awk tail; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    fail "required command not found: $command_name"
  fi
done

max_attempts=$(((WAIT_TIMEOUT + POLL_INTERVAL - 1) / POLL_INTERVAL))
attempt=1

while ! address_is_assigned "$wg_interface" "$wg_ip"; do
  if ((attempt >= max_attempts)); then
    fail "等待 NAS_WG_IP=${wg_ip} 在 ${wg_interface} 上分配超时（${WAIT_TIMEOUT}s），拒绝启动 Compose"
  fi
  log "等待 NAS_WG_IP=${wg_ip} 分配到 ${wg_interface}（${attempt}/${max_attempts}）"
  "$SLEEP_BIN" "$POLL_INTERVAL"
  attempt=$((attempt + 1))
done

log "NAS_WG_IP=${wg_ip} 已分配到 ${wg_interface}"

if ! lan_address_is_assigned "$lan_ip"; then
  fail "NAS_LAN_BIND_IP=${lan_ip} 未分配到 NAS 接口，拒绝启动 Compose；请按实际局域网地址替换 .env 示例"
fi
log "NAS_LAN_BIND_IP=${lan_ip} 已在 NAS 接口上分配"

cd "$DEPLOY_DIR"
log "运行完整 NAS 环境校验（validate-nas-env.mjs）"
if ! "$DOCKER_BIN" compose \
  --env-file "$ENV_FILE" \
  -f compose.yaml \
  -f compose.init.yaml \
  --profile init \
  run --rm --no-deps -T init \
  node /app/deploy/validate-nas-env.mjs; then
  fail "full NAS environment validation failed; Compose startup aborted"
fi

log "WireGuard 前置条件满足，启动 LawLink Compose 并等待健康"
if ! "$DOCKER_BIN" compose \
  --env-file "$ENV_FILE" \
  -f compose.yaml \
  up -d --wait; then
  fail "docker compose up -d --wait failed; systemd will retry"
fi
