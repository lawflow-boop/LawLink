#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
用法: sudo ./check-ports.sh [--reload] [--public-host DOMAIN]

检查 Nginx 完整配置中 80/443 的全部活动 listen 指令，并在 reload 后
检查实际监听及 IPv4/IPv6 公网握手。--public-host 省略时跳过公网握手。
EOF
}

reload=0
public_host=""

while (($# > 0)); do
  case "$1" in
    --reload)
      reload=1
      shift
      ;;
    --public-host)
      if (($# < 2)) || [[ -z "${2:-}" ]]; then
        echo "--public-host requires a domain" >&2
        exit 2
      fi
      public_host="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if ((EUID != 0)); then
  echo "run as root so nginx, ss, and systemctl can be inspected" >&2
  exit 1
fi

for command_name in nginx systemctl ss awk sed sort curl; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "required command not found: $command_name" >&2
    exit 1
  fi
done

echo "Validating complete Nginx configuration..."
nginx -t
complete_config="$(nginx -T 2>&1)"
active_config="$(printf '%s\n' "$complete_config" | sed 's/#.*//')"

actual_listeners="$(
  printf '%s\n' "$active_config" |
    awk '
      /^[[:space:]]*listen[[:space:]]+/ {
        line = $0
        sub(/^[[:space:]]*listen[[:space:]]+/, "", line)
        sub(/;.*/, "", line)
        gsub(/[[:space:]]+/, " ", line)
        sub(/^ /, "", line)
        sub(/ $/, "", line)

        split(line, fields, " ")
        target = fields[1]
        port = target
        sub(/^.*:/, "", port)
        if (target == "80" || target == "443" ||
            port == "80" || port == "443") {
          print line
        }
      }
    ' |
    sort
)"

expected_listeners="$(
  printf '%s\n' '80' '[::]:80' '443' '[::]:443' |
    sort
)"

if [[ "$actual_listeners" != "$expected_listeners" ]]; then
  echo "unexpected active Nginx 80/443 listen directives" >&2
  echo "expected:" >&2
  printf '%s\n' "$expected_listeners" >&2
  echo "actual:" >&2
  printf '%s\n' "${actual_listeners:-<none>}" >&2
  exit 1
fi

echo "Active Nginx configuration has exactly the four expected dual-stack listeners."

if ((reload == 1)); then
  echo "Reloading Nginx..."
  systemctl reload nginx
  sleep 2
fi

listener_table="$(ss -H -lntp)"
unexpected_owner="$(
  printf '%s\n' "$listener_table" |
    awk '
      {
        port = $4
        sub(/^.*:/, "", port)
        if ((port == "80" || port == "443") &&
            $0 !~ /users:\(\("nginx"/) {
          print
        }
      }
    '
)"
if [[ -n "$unexpected_owner" ]]; then
  echo "port 80/443 is also held by a non-Nginx process:" >&2
  printf '%s\n' "$unexpected_owner" >&2
  exit 1
fi

check_family_listener() {
  local family="$1"
  local port="$2"
  if ! ss -H -"$family" -lnt |
    awk -v port="$port" '
      {
        actual_port = $4
        sub(/^.*:/, "", actual_port)
        if (actual_port == port) found = 1
      }
      END {
        exit found ? 0 : 1
      }
    '; then
    echo "missing IPv${family} listener on TCP ${port}" >&2
    exit 1
  fi
}

check_family_listener 4 80
check_family_listener 6 80
check_family_listener 4 443
check_family_listener 6 443

echo "Actual TCP listeners are present on IPv4 and IPv6 for ports 80 and 443."

check_public_url() {
  local label="$1"
  shift
  echo "Checking ${label}..."
  if ! curl "$@" \
    --noproxy '*' \
    --connect-timeout 5 \
    --max-time 20 \
    --silent \
    --show-error \
    --fail \
    --output /dev/null; then
    echo "public handshake failed: ${label}" >&2
    exit 1
  fi
}

if [[ -n "$public_host" ]]; then
  check_public_url \
    "IPv4 HTTP ${public_host}" \
    -4 "http://${public_host}/"
  check_public_url \
    "IPv4 HTTPS ${public_host}" \
    -4 "https://${public_host}/"
  check_public_url \
    "IPv6 HTTP ${public_host}" \
    -6 "http://${public_host}/"
  check_public_url \
    "IPv6 HTTPS ${public_host}" \
    -6 "https://${public_host}/"
else
  echo "WARNING: skipped public IPv4/IPv6 handshakes; pass --public-host to test them." >&2
fi

echo "Cloud relay port checks passed."
