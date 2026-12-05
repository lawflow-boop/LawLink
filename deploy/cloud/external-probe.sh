#!/usr/bin/env bash
set -euo pipefail

CURL_BIN="${CURL_BIN:-curl}"
OPENSSL_BIN="${OPENSSL_BIN:-openssl}"

usage() {
  cat <<'EOF'
用法: ./external-probe.sh --domain DOMAIN

必须在腾讯云和 NAS 之外的外部网络主机运行。通过公网 IPv4/IPv6
访问 /api/health，验证 3xx/200、响应头和证书 SHA256 指纹。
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

for command_name in "$CURL_BIN" "$OPENSSL_BIN" awk; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "required command not found: $command_name" >&2
    exit 1
  fi
done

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
      "${scheme}://${domain}/api/health" 2>&1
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
    if [[ "$location" != "https://${domain}/api/health" ]]; then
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

certificate_fingerprint() {
  local family="$1"
  local fingerprint

  if ! fingerprint="$(
    "$OPENSSL_BIN" s_client \
      -"$family" \
      -connect "${domain}:443" \
      -servername "$domain" \
      </dev/null 2>/dev/null |
      "$OPENSSL_BIN" x509 -noout -fingerprint -sha256 2>/dev/null |
      awk -F'Fingerprint=' '
        NF > 1 {
          value = tolower($2)
          gsub(/[[:space:]]/, "", value)
          print value
          exit
        }
      '
  )"; then
    return 1
  fi
  [[ -n "$fingerprint" ]] || return 1
  printf '%s' "$fingerprint"
}

if ! ipv4_fingerprint="$(certificate_fingerprint 4)"; then
  echo "无法从公网 IPv4 提取 TLS 证书 SHA256" >&2
  exit 1
fi
if ! ipv6_fingerprint="$(certificate_fingerprint 6)"; then
  echo "无法从公网 IPv6 提取 TLS 证书 SHA256" >&2
  exit 1
fi

echo "外部证书 SHA256：IPv4=${ipv4_fingerprint} IPv6=${ipv6_fingerprint}"
if [[ "$ipv4_fingerprint" != "$ipv6_fingerprint" ]]; then
  echo "证书 SHA256 不一致：公网 IPv4/IPv6 未命中同一 TLS 终止点" >&2
  exit 1
fi

echo "外部网络 IPv4/IPv6 HTTP/HTTPS 探针均到达 NAS。"
