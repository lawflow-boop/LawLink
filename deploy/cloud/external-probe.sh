#!/usr/bin/env bash
set -euo pipefail

CURL_BIN="${CURL_BIN:-curl}"

usage() {
  cat <<'EOF'
用法: ./external-probe.sh --domain DOMAIN

必须在腾讯云和 NAS 之外的外部网络主机运行。通过公网 IPv4/IPv6
访问 HTTP/HTTPS，并验证响应头 X-LawLink-Node: nas。
EOF
}

domain=""
while (($# > 0)); do
  case "$1" in
    --domain)
      if (($# < 2)) || [[ -z "${2:-}" ]]; then
        echo "--domain requires a hostname" >&2
        exit 2
      fi
      domain="$2"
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

if [[ -z "$domain" ]]; then
  echo "--domain is required" >&2
  usage >&2
  exit 2
fi

if ! command -v "$CURL_BIN" >/dev/null 2>&1; then
  echo "required command not found: $CURL_BIN" >&2
  exit 1
fi

extract_status() {
  awk '
    toupper($1) ~ /^HTTP\// {
      code = $2
      gsub(/\r/, "", code)
      print code
      exit
    }
  '
}

extract_header_value() {
  local header_name="$1"
  awk -v expected="$header_name" '
    BEGIN {
      expected = tolower(expected)
    }
    {
      line = tolower($0)
      if (index(line, expected ":") == 1) {
        value = substr($0, length(expected) + 2)
        sub(/^[[:space:]]+/, "", value)
        sub(/[[:space:]\r]+$/, "", value)
        print value
        exit
      }
    }
  '
}

probe() {
  local family="$1"
  local scheme="$2"
  local label="$3"
  local headers

  echo "外部网络探针：${label}..."
  if ! headers="$(
    "$CURL_BIN" \
      -"$family" \
      --noproxy '*' \
      --connect-timeout 8 \
      --max-time 25 \
      --silent \
      --show-error \
      --fail \
      --dump-header - \
      --output /dev/null \
      "${scheme}://${domain}/" 2>&1
  )"; then
    echo "外部网络探针失败：${label}" >&2
    exit 1
  fi

  if ! printf '%s\n' "$headers" |
    awk '
      tolower($0) ~ /^x-lawlink-node:[[:space:]]*nas[[:space:]\r]*$/ {
        found = 1
      }
      END {
        exit found ? 0 : 1
      }
    '; then
    echo "外部探针未返回 X-LawLink-Node: nas（${label}）" >&2
    exit 1
  fi

  status="$(printf '%s\n' "$headers" | extract_status)"
  if [[ "$scheme" == "http" ]]; then
    if [[ ! "$status" =~ ^3[0-9][0-9]$ ]]; then
      echo "外部探针 ${label} 必须返回 HTTP 3xx，实际为 ${status:-<none>}" >&2
      exit 1
    fi
    location="$(
      printf '%s\n' "$headers" | extract_header_value "Location"
    )"
    if [[ "$location" != "https://${domain}/" ]]; then
      echo "外部探针 ${label} 缺少正确 Location，实际为 ${location:-<none>}" >&2
      exit 1
    fi
  elif [[ "$status" != "200" ]]; then
    echo "外部探针 ${label} 必须返回 HTTP 200，实际为 ${status:-<none>}" >&2
    exit 1
  fi
}

probe 4 http "IPv4 HTTP"
probe 6 http "IPv6 HTTP"
probe 4 https "IPv4 HTTPS"
probe 6 https "IPv6 HTTPS"

echo "外部网络 IPv4/IPv6 HTTP/HTTPS 探针均到达 NAS。"
