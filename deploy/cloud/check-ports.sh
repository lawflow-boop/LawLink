#!/usr/bin/env bash
set -euo pipefail

NGINX_BIN="${NGINX_BIN:-nginx}"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-systemctl}"
SS_BIN="${SS_BIN:-ss}"
CURL_BIN="${CURL_BIN:-curl}"
SLEEP_BIN="${SLEEP_BIN:-sleep}"

usage() {
  cat <<'EOF'
用法: sudo ./check-ports.sh --domain DOMAIN [--reload]

校验完整 nginx -T 展开配置中的顶层 stream 标记区间、双栈监听、
upstream、proxy_pass 与超时；reload 后重复同一校验。随后只验证
“云主机 -> WireGuard -> NAS Caddy”本地链路，不代替外部网络探针。
EOF
}

reload=0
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
    --reload)
      reload=1
      shift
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

for command_name in \
  "$NGINX_BIN" \
  "$SYSTEMCTL_BIN" \
  "$SS_BIN" \
  "$CURL_BIN" \
  "$SLEEP_BIN" \
  awk \
  sed \
  sort; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "required command not found: $command_name" >&2
    exit 1
  fi
done

fail() {
  echo "$*" >&2
  exit 1
}

extract_managed_stream() {
  awk '
    function brace_delta(line, copy, opens, closes) {
      copy = line
      opens = gsub(/\{/, "", copy)
      copy = line
      closes = gsub(/\}/, "", copy)
      return opens - closes
    }

    BEGIN {
      global_depth = 0
      in_stream = 0
      stream_depth = 0
      printing = 0
      begin_count = 0
      end_count = 0
      bad = 0
    }

    {
      original = $0
      code = original
      sub(/#.*/, "", code)

      if (!in_stream) {
        delta = brace_delta(code)
        if (global_depth == 0 &&
            code ~ /^[[:space:]]*stream[[:space:]]*\{/) {
          in_stream = 1
          stream_depth = delta
          if (stream_depth <= 0) bad = 1
          next
        }
        global_depth += delta
        if (global_depth < 0) bad = 1
        next
      }

      if (original ~ /# BEGIN LAWLINK_RELAY_STREAM/) {
        begin_count++
        if (begin_count != 1 || end_count > 0 || printing) bad = 1
        printing = 1
      }

      if (printing &&
          original !~ /# BEGIN LAWLINK_RELAY_STREAM/ &&
          original !~ /# END LAWLINK_RELAY_STREAM/) {
        print original
      }

      if (original ~ /# END LAWLINK_RELAY_STREAM/) {
        end_count++
        printing = 0
      }

      stream_depth += brace_delta(code)
      if (stream_depth < 0) bad = 1
      if (stream_depth == 0) {
        if (printing || begin_count != end_count) bad = 1
        in_stream = 0
        global_depth = 0
      }
    }

    END {
      if (bad || begin_count != 1 || end_count != 1) exit 10
    }
  '
}

list_listeners() {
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
  ' | sort
}

list_upstream_servers() {
  awk '
    /^[[:space:]]*upstream[[:space:]]+/ {
      upstream_name = $2
      sub(/\{.*/, "", upstream_name)
      current_upstream = upstream_name
      next
    }
    current_upstream && /^[[:space:]]*server[[:space:]]+/ {
      line = $0
      sub(/^[[:space:]]*server[[:space:]]+/, "", line)
      sub(/;.*/, "", line)
      print current_upstream "=" line
      next
    }
    current_upstream && /^[[:space:]]*}/ {
      current_upstream = ""
    }
  ' | sort
}

list_server_summaries() {
  awk '
    /^[[:space:]]*server[[:space:]]*\{/ {
      in_server = 1
      listen_values = ""
      proxy_pass_value = ""
      connect_timeout = ""
      proxy_timeout_value = ""
      next
    }
    in_server && /^[[:space:]]*listen[[:space:]]+/ {
      value = $0
      sub(/^[[:space:]]*listen[[:space:]]+/, "", value)
      sub(/;.*/, "", value)
      gsub(/[[:space:]]+/, " ", value)
      listen_values = listen_values (listen_values == "" ? "" : ",") value
      next
    }
    in_server && /^[[:space:]]*proxy_pass[[:space:]]+/ {
      proxy_pass_value = $0
      sub(/^[[:space:]]*proxy_pass[[:space:]]+/, "", proxy_pass_value)
      sub(/;.*/, "", proxy_pass_value)
      next
    }
    in_server && /^[[:space:]]*proxy_connect_timeout[[:space:]]+/ {
      connect_timeout = $0
      sub(/^[[:space:]]*proxy_connect_timeout[[:space:]]+/, "", connect_timeout)
      sub(/;.*/, "", connect_timeout)
      next
    }
    in_server && /^[[:space:]]*proxy_timeout[[:space:]]+/ {
      proxy_timeout_value = $0
      sub(/^[[:space:]]*proxy_timeout[[:space:]]+/, "", proxy_timeout_value)
      sub(/;.*/, "", proxy_timeout_value)
      next
    }
    in_server && /^[[:space:]]*}/ {
      print "listen=" listen_values \
        ";proxy=" proxy_pass_value \
        ";connect=" connect_timeout \
        ";timeout=" proxy_timeout_value
      in_server = 0
    }
  '
}

verify_nginx_config() {
  local stage="$1"
  local complete_config
  local active_config
  local managed_region
  local active_managed
  local actual_listeners
  local expected_listeners
  local upstream_servers
  local expected_upstreams
  local server_summaries
  local expected_servers
  local access_logs

  echo "校验 ${stage} Nginx 配置..."
  if ! "$NGINX_BIN" -t; then
    fail "${stage}: nginx -t failed"
  fi
  if ! complete_config="$("$NGINX_BIN" -T 2>&1)"; then
    fail "${stage}: nginx -T failed"
  fi
  active_config="$(printf '%s\n' "$complete_config" | sed 's/#.*//')"

  if ! managed_region="$(
    printf '%s\n' "$complete_config" | extract_managed_stream
  )"; then
    fail "${stage}: top-level stream marker LAWLINK_RELAY_STREAM is missing, duplicated, or outside stream context"
  fi
  if [[ -z "$managed_region" ]]; then
    fail "${stage}: LAWLINK_RELAY_STREAM marker interval is empty"
  fi

  active_managed="$(printf '%s\n' "$managed_region" | sed 's/#.*//')"
  actual_listeners="$(printf '%s\n' "$active_managed" | list_listeners)"
  expected_listeners="$(
    printf '%s\n' '80' '[::]:80' '443' '[::]:443' | sort
  )"
  if [[ "$actual_listeners" != "$expected_listeners" ]]; then
    echo "expected managed listeners:" >&2
    printf '%s\n' "$expected_listeners" >&2
    echo "actual managed listeners:" >&2
    printf '%s\n' "${actual_listeners:-<none>}" >&2
    fail "${stage}: stream listen directives must be exactly IPv4/IPv6 80 and 443"
  fi

  access_logs="$(
    printf '%s\n' "$active_managed" |
      awk '
        /^[[:space:]]*access_log[[:space:]]+/ {
          value = $0
          sub(/^[[:space:]]*access_log[[:space:]]+/, "", value)
          sub(/;.*/, "", value)
          print value
        }
      '
  )"
  if [[ "$access_logs" != "off" ]]; then
    fail "${stage}: managed stream access_log must be exactly off"
  fi

  upstream_servers="$(
    printf '%s\n' "$active_managed" | list_upstream_servers
  )"
  expected_upstreams="$(
    printf '%s\n' \
      'lawlink_http=10.88.0.2:9080' \
      'lawlink_https=10.88.0.2:9443' |
      sort
  )"
  if [[ "$upstream_servers" != "$expected_upstreams" ]]; then
    echo "expected upstreams:" >&2
    printf '%s\n' "$expected_upstreams" >&2
    echo "actual upstreams:" >&2
    printf '%s\n' "${upstream_servers:-<none>}" >&2
    fail "${stage}: stream upstream targets are invalid"
  fi

  server_summaries="$(
    printf '%s\n' "$active_managed" | list_server_summaries
  )"
  expected_servers="$(
    printf '%s\n' \
      'listen=80,[::]:80;proxy=lawlink_http;connect=5s;timeout=30m' \
      'listen=443,[::]:443;proxy=lawlink_https;connect=5s;timeout=30m'
  )"
  if [[ "$server_summaries" != "$expected_servers" ]]; then
    echo "expected stream servers:" >&2
    printf '%s\n' "$expected_servers" >&2
    echo "actual stream servers:" >&2
    printf '%s\n' "${server_summaries:-<none>}" >&2
    fail "${stage}: stream listen/proxy_pass/timeout blocks are invalid"
  fi

  actual_listeners="$(printf '%s\n' "$active_config" | list_listeners)"
  if [[ "$actual_listeners" != "$expected_listeners" ]]; then
    echo "expected complete-config listeners:" >&2
    printf '%s\n' "$expected_listeners" >&2
    echo "actual complete-config listeners:" >&2
    printf '%s\n' "${actual_listeners:-<none>}" >&2
    fail "${stage}: complete nginx config has conflicting 80/443 listen directives"
  fi

  echo "${stage} Nginx stream 配置校验通过。"
}

verify_nginx_config "reload 前"

if ((reload == 1)); then
  echo "Reloading Nginx..."
  "$SYSTEMCTL_BIN" reload nginx
  "$SLEEP_BIN" 2
  verify_nginx_config "reload 后"
fi

listener_table="$("$SS_BIN" -H -lntp)"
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
  if ! "$SS_BIN" -H -"$family" -lnt |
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
    fail "missing IPv${family} listener on TCP ${port}"
  fi
}

check_family_listener 4 80
check_family_listener 6 80
check_family_listener 4 443
check_family_listener 6 443

echo "实际 TCP 监听已同时存在 IPv4 与 IPv6：80/443。"

check_local_probe() {
  local family="$1"
  local scheme="$2"
  local port="$3"
  local connect_host="$4"
  local label="$5"
  local headers

  echo "检查本地 relay 链路：${label}..."
  if ! headers="$(
    "$CURL_BIN" \
      -"$family" \
      --noproxy '*' \
      --connect-timeout 5 \
      --max-time 20 \
      --silent \
      --show-error \
      --fail \
      --dump-header - \
      --output /dev/null \
      --connect-to "${domain}:${port}:${connect_host}:${port}" \
      "${scheme}://${domain}/" 2>&1
  )"; then
    fail "本地 relay 链路失败：${label}"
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
    fail "本地 relay 链路未返回 X-LawLink-Node: nas（${label}）"
  fi
}

check_local_probe 4 http 80 127.0.0.1 "IPv4 HTTP"
check_local_probe 6 http 80 '[::1]' "IPv6 HTTP"
check_local_probe 4 https 443 127.0.0.1 "IPv4 HTTPS"
check_local_probe 6 https 443 '[::1]' "IPv6 HTTPS"

echo "本地 relay 链路仅证明 云主机 -> WireGuard -> NAS Caddy 可达。"
echo "外部网络探针必须从第三台主机运行 external-probe.sh；本脚本不宣称公网链路成功。"
echo "Cloud relay local checks passed; external network probe is still required."
