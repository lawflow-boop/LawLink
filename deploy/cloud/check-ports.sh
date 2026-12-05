#!/usr/bin/env bash
set -euo pipefail

NGINX_BIN="${NGINX_BIN:-nginx}"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-systemctl}"
SS_BIN="${SS_BIN:-ss}"
CURL_BIN="${CURL_BIN:-curl}"
OPENSSL_BIN="${OPENSSL_BIN:-openssl}"
SLEEP_BIN="${SLEEP_BIN:-sleep}"

usage() {
  cat <<'EOF'
用法: sudo ./check-ports.sh --domain DOMAIN [--nas-wg-ip IP] [--reload]

先用 nginx -T 校验磁盘配置中的顶层 stream 标记区间、双栈监听、
upstream、proxy_pass 与超时。--reload 只执行一次 reload，随后以
reload 结果、实际监听、/api/health 和证书 SHA256 指纹为准，不再
读取 reload 后的 nginx -T。本机探针只验证“云主机 -> WireGuard -> NAS”。
EOF
}

reload=0
domain=""
nas_wg_ip="${NAS_WG_IP:-10.88.0.2}"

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
    --nas-wg-ip)
      if (($# < 2)) || [[ -z "${2:-}" ]]; then
        echo "--nas-wg-ip requires an address" >&2
        exit 2
      fi
      nas_wg_ip="$2"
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

for command_name in \
  "$NGINX_BIN" \
  "$SYSTEMCTL_BIN" \
  "$SS_BIN" \
  "$CURL_BIN" \
  "$OPENSSL_BIN" \
  "$SLEEP_BIN" \
  awk \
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

parse_nginx_tokens() {
  awk '
    function reset_tokens(i) {
      for (i = 1; i <= token_count; i++) delete token[i]
      token_count = 0
    }

    function flush_token() {
      if (token_buffer != "") {
        token[++token_count] = token_buffer
        token_buffer = ""
      }
    }

    function join_tokens(start, end, separator, result, i) {
      result = ""
      for (i = start; i <= end; i++) {
        result = result (result == "" ? "" : separator) token[i]
      }
      return result
    }

    function context_path(result, i, part) {
      result = ""
      for (i = 1; i <= depth; i++) {
        part = block_type[i]
        if (block_name[i] != "") part = part ":" block_name[i]
        result = result (result == "" ? "" : ">") part
      }
      return result
    }

    function emit_directive(name, context, sid, value, field, i) {
      if (token_count == 0) return
      name = token[1]
      context = context_path()

      if (name == "listen") {
        print "listen|" context "|" join_tokens(2, token_count, " ")
        if (managed_active) {
          print "managed_listen|" context "|" \
            join_tokens(2, token_count, " ")
        }
      }

      if (managed_active &&
          depth > 0 && block_type[depth] == "upstream" &&
          name == "server") {
        print "managed_upstream_server|" block_name[depth] "|" \
          join_tokens(2, token_count, " ")
      }

      if (depth > 0 && block_type[depth] == "server") {
        sid = block_server_id[depth]
        value = join_tokens(2, token_count, " ")
        if (name == "listen") {
          server_listen[sid] = server_listen[sid] \
            (server_listen[sid] == "" ? "" : ",") value
        } else if (name == "proxy_pass") {
          server_proxy[sid] = value
        } else if (name == "proxy_connect_timeout") {
          server_connect[sid] = value
        } else if (name == "proxy_timeout") {
          server_timeout[sid] = value
        }
      }

      if (managed_active &&
          depth == 1 && block_type[1] == "stream" &&
          name == "access_log") {
        print "managed_access_log|" join_tokens(2, token_count, " ")
      }

      reset_tokens()
    }

    function push_block(type, name, head) {
      if (token_count == 0) {
        type = "block"
        name = ""
      } else {
        head = token[1]
        if (head == "stream") {
          type = "stream"
          name = ""
        } else if (head == "http") {
          type = "http"
          name = ""
        } else if (head == "upstream" && token_count >= 2) {
          type = "upstream"
          name = token[2]
        } else if (head == "server" && token_count == 1) {
          type = "server"
          name = ""
          server_sequence++
          active_server_id = server_sequence
        } else {
          type = "block"
          name = head
        }
      }

      depth++
      block_type[depth] = type
      block_name[depth] = name
      block_managed[depth] = managed_active
      if (type == "server") block_server_id[depth] = active_server_id
      reset_tokens()
    }

    function pop_block(sid) {
      if (depth <= 0) {
        bad = 1
        return
      }
      if (block_type[depth] == "server") {
        sid = block_server_id[depth]
        if (block_managed[depth]) {
          print "managed_server|" server_listen[sid] "|" \
            server_proxy[sid] "|" server_connect[sid] "|" \
            server_timeout[sid]
        }
      }
      depth--
      reset_tokens()
    }

    BEGIN {
      depth = 0
      token_count = 0
      token_buffer = ""
      quote = ""
      escaped = 0
      server_sequence = 0
      active_server_id = 0
      managed_active = 0
      begin_count = 0
      end_count = 0
      marker_bad = 0
      bad = 0
    }

    {
      in_comment = 0
      for (char_index = 1; char_index <= length($0); char_index++) {
        char = substr($0, char_index, 1)

        if (in_comment) break
        if (escaped) {
          token_buffer = token_buffer char
          escaped = 0
          continue
        }
        if (quote != "") {
          token_buffer = token_buffer char
          if (char == "\\") {
            escaped = 1
          } else if (char == quote) {
            quote = ""
          }
          continue
        }
        if (char == "#") {
          comment = substr($0, char_index)
          if (comment ~ /^#[ \t]*BEGIN LAWLINK_RELAY_STREAM/) {
            begin_count++
            if (begin_count != 1 || managed_active ||
                context_path() != "stream") {
              marker_bad = 1
            }
            managed_active = 1
          } else if (comment ~ /^#[ \t]*END LAWLINK_RELAY_STREAM/) {
            end_count++
            if (end_count != 1 || !managed_active ||
                context_path() != "stream") {
              marker_bad = 1
            }
            managed_active = 0
          }
          in_comment = 1
          break
        }
        if (char == "\"" || char == "\047") {
          quote = char
          token_buffer = token_buffer char
          continue
        }
        if (char ~ /[[:space:]]/) {
          flush_token()
          continue
        }
        if (char == "{" || char == "}" || char == ";") {
          flush_token()
          if (char == ";") {
            emit_directive()
          } else if (char == "{") {
            push_block()
          } else {
            pop_block()
          }
          continue
        }
        token_buffer = token_buffer char
      }
      flush_token()
    }

    END {
      if (depth != 0 || quote != "") bad = 1
      if (managed_active || marker_bad ||
          begin_count != 1 || end_count != 1) bad = 1
      if (bad) exit 11
    }
  '
}

verify_nginx_disk_config() {
  local complete_config
  local parsed
  local actual_listeners
  local expected_listeners
  local access_logs
  local upstream_servers
  local expected_upstreams
  local server_summaries
  local expected_servers
  local global_listeners
  local expected_global_listeners

  echo "校验磁盘 Nginx 配置（nginx -T；不代表 reload 后运行态）..."
  if ! "$NGINX_BIN" -t; then
    fail "nginx -t failed"
  fi
  if ! complete_config="$("$NGINX_BIN" -T 2>&1)"; then
    fail "nginx -T failed"
  fi

  if ! parsed="$(
    printf '%s\n' "$complete_config" | parse_nginx_tokens
  )"; then
    fail "token parser rejected configuration or LAWLINK_RELAY_STREAM is missing, duplicated, or outside stream context"
  fi

  actual_listeners="$(
    printf '%s\n' "$parsed" |
      awk -F'|' '$1 == "managed_listen" &&
        $2 == "stream>server" { print $3 }' |
      sort
  )"
  expected_listeners="$(
    printf '%s\n' '80' '[::]:80' '443' '[::]:443' | sort
  )"
  if [[ "$actual_listeners" != "$expected_listeners" ]]; then
    echo "expected managed listeners:" >&2
    printf '%s\n' "$expected_listeners" >&2
    echo "actual managed listeners:" >&2
    printf '%s\n' "${actual_listeners:-<none>}" >&2
    fail "stream listen directives must be exactly IPv4/IPv6 80 and 443"
  fi

  access_logs="$(
    printf '%s\n' "$parsed" |
      awk -F'|' '$1 == "managed_access_log" { print $2 }'
  )"
  if [[ "$access_logs" != "off" ]]; then
    fail "managed stream access_log must be exactly off"
  fi

  upstream_servers="$(
    printf '%s\n' "$parsed" |
      awk -F'|' '$1 == "managed_upstream_server" {
        print $2 "=" $3
      }' |
      sort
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
    fail "stream upstream targets are invalid"
  fi

  server_summaries="$(
    printf '%s\n' "$parsed" |
      awk -F'|' '$1 == "managed_server" {
        print "listen=" $2 ";proxy=" $3 ";connect=" $4 ";timeout=" $5
      }'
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
    fail "stream listen/proxy_pass/timeout blocks are invalid"
  fi

  global_listeners="$(
    printf '%s\n' "$parsed" |
      awk -F'|' '
        $1 == "listen" {
          split($3, parts, " ")
          target = parts[1]
          port = target
          sub(/^.*:/, "", port)
          if (target == "80" || target == "443" ||
              port == "80" || port == "443") {
            print $2 "|" target
          }
        }' |
      sort
  )"
  expected_global_listeners="$(
    printf '%s\n' \
      'stream>server|80' \
      'stream>server|[::]:80' \
      'stream>server|443' \
      'stream>server|[::]:443' |
      sort
  )"
  if [[ "$global_listeners" != "$expected_global_listeners" ]]; then
    echo "expected complete-config listeners:" >&2
    printf '%s\n' "$expected_global_listeners" >&2
    echo "actual complete-config listeners:" >&2
    printf '%s\n' "${global_listeners:-<none>}" >&2
    fail "complete nginx config has conflicting 80/443 listen directives"
  fi

  echo "磁盘 Nginx stream 配置校验通过。"
}

verify_nginx_disk_config

if ((reload == 1)); then
  echo "Reloading Nginx..."
  if ! "$SYSTEMCTL_BIN" reload nginx; then
    fail "nginx reload failed; runtime state was not probed"
  fi
  "$SLEEP_BIN" 2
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

certificate_fingerprint() {
  local connect_target="$1"
  local certificate_pem
  local fingerprint

  if ! certificate_pem="$(
    "$OPENSSL_BIN" s_client \
      -connect "$connect_target" \
      -servername "$domain" \
      </dev/null 2>/dev/null
  )"; then
    return 1
  fi
  if ! fingerprint="$(
    printf '%s\n' "$certificate_pem" |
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

echo "比较公网入口与 NAS WireGuard 直连的 TLS 证书 SHA256..."
if ! public_fingerprint="$(certificate_fingerprint "${domain}:443")"; then
  fail "无法从公网域名提取 TLS 证书 SHA256"
fi
if ! nas_fingerprint="$(certificate_fingerprint "${nas_wg_ip}:9443")"; then
  fail "无法从 NAS WireGuard 地址提取 TLS 证书 SHA256"
fi
echo "证书 SHA256：public=${public_fingerprint} nas=${nas_fingerprint}"
if [[ "$public_fingerprint" != "$nas_fingerprint" ]]; then
  fail "证书 SHA256 不一致：公网入口未由该 NAS Caddy 终止"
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

assert_nas_header() {
  local headers="$1"
  local label="$2"
  local node
  node="$(printf '%s\n' "$headers" | extract_header_value "X-LawLink-Node")"
  if [[ "$node" != "nas" ]]; then
    fail "${label} 未返回 X-LawLink-Node: nas"
  fi
}

assert_http_redirect() {
  local headers="$1"
  local label="$2"
  local status
  local location

  status="$(printf '%s\n' "$headers" | extract_status)"
  if [[ ! "$status" =~ ^3[0-9][0-9]$ ]]; then
    fail "${label} 必须返回 HTTP 3xx，实际为 ${status:-<none>}"
  fi
  location="$(printf '%s\n' "$headers" | extract_header_value "Location")"
  if [[ "$location" != "https://${domain}/api/health" ]]; then
    fail "${label} 缺少正确 Location，实际为 ${location:-<none>}"
  fi
}

assert_https_success() {
  local headers="$1"
  local label="$2"
  local status

  status="$(printf '%s\n' "$headers" | extract_status)"
  if [[ "$status" != "200" ]]; then
    fail "${label} 必须返回 HTTP 200，实际为 ${status:-<none>}"
  fi
}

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
      --dump-header - \
      --output /dev/null \
      --connect-to "${domain}:${port}:${connect_host}:${port}" \
      "${scheme}://${domain}/api/health" 2>&1
  )"; then
    fail "本地 relay 链路失败：${label}"
  fi

  assert_nas_header "$headers" "$label"
  if [[ "$scheme" == "http" ]]; then
    assert_http_redirect "$headers" "$label"
  else
    assert_https_success "$headers" "$label"
  fi
}

check_local_probe 4 http 80 127.0.0.1 "IPv4 HTTP"
check_local_probe 6 http 80 '[::1]' "IPv6 HTTP"
check_local_probe 4 https 443 127.0.0.1 "IPv4 HTTPS"
check_local_probe 6 https 443 '[::1]' "IPv6 HTTPS"

echo "本地 relay 链路仅证明 云主机 -> WireGuard -> NAS Caddy 可达。"
echo "外部网络探针必须从第三台主机运行 external-probe.sh；本脚本不宣称公网链路成功。"
echo "Cloud relay local checks passed; external network probe is still required."
