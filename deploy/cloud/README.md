# 腾讯云 WireGuard + Nginx stream TLS 透传

## 目标与边界

腾讯云只承担 TCP 字节流转发，不运行 LawLink、PostgreSQL，也不保存请求正文、业务数据或 LawLink 的 TLS 私钥。

```text
互联网 IPv4/IPv6 :80  -> 腾讯云 Nginx stream -> WireGuard 10.88.0.2:9080 -> NAS Caddy
互联网 IPv4/IPv6 :443 -> 腾讯云 Nginx stream -> WireGuard 10.88.0.2:9443 -> NAS Caddy
```

- LawLink TLS 只在 NAS 上终止。腾讯云不配置 `ssl_certificate`，也不解析或改写 HTTP。
- Nginx stream 使用活动的 `access_log off;`，不记录请求正文或逐连接访问日志。
- WireGuard 示例只使用占位符，不包含真实私钥、公钥、公网地址、IP 白名单或密码。
- 当前是单 NAS、单实例部署。不要在腾讯云增加业务容器、数据库或持久化业务文件。

## 1. 腾讯云安全组

最终入站规则只保留以下三个 TCP 端口：

| 端口 | 来源 | 用途 |
|---|---|---|
| TCP 22 | `<ADMIN_PUBLIC_IP>/32` | 管理员 SSH |
| TCP 80 | `0.0.0.0/0`、`::/0` | IPv4/IPv6 HTTP 到 NAS 的 TCP 透传 |
| TCP 443 | `0.0.0.0/0`、`::/0` | IPv4/IPv6 HTTPS 到 NAS 的 TCP 透传 |

必须遵守：

- SSH 的 `22` 不得对公网开放，只允许管理员固定公网地址 `<ADMIN_PUBLIC_IP>/32`。
- 不开放 PostgreSQL 的 `5432`，不开放任何 NAS 管理端口，也不在腾讯云额外开放 WireGuard 入站端口。
- 腾讯云出站需允许访问 NAS 的公网 WireGuard 端点 UDP `51820`；NAS 侧防火墙应只允许腾讯云固定公网地址访问该 UDP 端口。
- 主机防火墙应与安全组一致。不要用一条宽松规则覆盖上述限制。
- 本部署固定要求双栈：DNS 必须有 AAAA 记录、主机必须有公网 IPv6，且 Nginx 必须实际监听 `[::]:80`/`[::]:443`。不提供仅 IPv4 的降级模式。

## 2. 配置 WireGuard

WireGuard 接口必须先存在，之后 NAS 的 Docker/Caddy 才能在 `NAS_WG_IP` 上绑定端口。

1. 在 NAS 与腾讯云分别生成独立密钥。私钥只保存在各自主机，权限设为 `0600`，不提交到 Git。
2. NAS 按 [wireguard-nas.example.conf](./wireguard-nas.example.conf) 配置 `/etc/wireguard/wg0.conf`：
   - 地址 `10.88.0.2/24`。
   - `ListenPort = 51820`。
   - 云端公钥使用 `<TENCENT_CLOUD_PUBLIC_KEY>` 占位。
   - 只允许云隧道地址 `AllowedIPs = 10.88.0.1/32`。
3. 腾讯云按 [wireguard.example.conf](./wireguard.example.conf) 创建 `/etc/wireguard/wg0.conf`：
   - 地址 `10.88.0.1/24`。
   - 只路由 NAS 隧道地址 `AllowedIPs = 10.88.0.2/32`。
   - 禁止使用 `0.0.0.0/0`。
4. 在 NAS 和腾讯云启动隧道，并在 NAS 上确认接口已经存在：

```bash
sudo wg-quick up wg0
sudo systemctl enable wg-quick@wg0
sudo ip link show wg0
sudo ip -4 addr show dev wg0
sudo wg show wg0
```

NAS 的 `NAS_WG_IP` 必须与 `wg0` 上的 `10.88.0.2` 一致，否则 Docker 会因地址不存在而无法绑定 `9080`/`9443`。如果 NAS 开机时 Docker 早于 WireGuard 启动，Caddy 可能因 bind 失败而退出；应先确认 `wg0` 已存在，再启动 Compose。

在腾讯云检查：

```bash
sudo wg show
nc -vz 10.88.0.2 9080
nc -vz 10.88.0.2 9443
```

## 3. 启用 Nginx stream 模块

先检查当前 Nginx 是否已编译 stream：

```bash
nginx -V 2>&1 | tr ' ' '\n' | grep '^--with-stream'
```

如果输出包含 `--with-stream`，模块已经可用。Debian/Ubuntu 的发行版 Nginx 也可能以动态模块提供：

```bash
sudo apt-get install libnginx-mod-stream
```

发行版包通常通过 `/etc/nginx/modules-enabled/*.conf` 自动加载模块。若 `nginx -V` 显示模块目录，但主配置没有自动加载，可在 `/etc/nginx/nginx.conf` 最顶部按发行版实际路径显式加载，例如：

```nginx
load_module /usr/lib/nginx/modules/ngx_stream_module.so;
```

不要同时保留重复的 `load_module`。完成后先运行 `nginx -t`，确认模块和动态库路径正确。

## 4. 安装 stream 配置并避免 80/443 冲突

[nginx-lawlink-stream.conf](./nginx-lawlink-stream.conf) 是一个顶层 `stream {}` 块，并为两个 server 同时配置 IPv4/IPv6：

```nginx
listen 80;
listen [::]:80;
listen 443;
listen [::]:443;
```

受管配置还使用 `LAWLINK_RELAY_STREAM` 注释标记。端口检查脚本会在 `nginx -T` 的完整展开输出中确认该标记位于真正的顶层 `stream` 上下文，而不是普通 HTTP server。

安装方式：

```bash
sudo install -d -m 0755 /etc/nginx/stream.d
sudo install -m 0644 deploy/cloud/nginx-lawlink-stream.conf /etc/nginx/stream.d/lawlink.conf
```

然后只在 `/etc/nginx/nginx.conf` 的顶层主上下文加入：

```nginx
include /etc/nginx/stream.d/*.conf;
```

不要放进 `http {}`。不要把 `/etc/nginx/conf.d/` 当作此文件的默认落点：Debian/Ubuntu 通常从 `http {}` 内包含 `/etc/nginx/conf.d/*.conf`，把顶层 `stream {}` 放进去会形成 `http` 内嵌 `stream` 的非法配置。

同一个 Nginx 实例不能同时在 `http` 和 `stream` 中监听 `80` 或 `443`。不能只用简单 grep 判断，因为监听可能写成 `80`、`*:80`、`0.0.0.0:443`、`[::]:80` 或指定地址。使用 [check-ports.sh](./check-ports.sh) 做结构化检查：

```bash
sudo ./deploy/cloud/check-ports.sh \
  --reload \
  --domain "<LAWLINK_DOMAIN>"
```

脚本会：

1. 执行 `nginx -t`，从 `nginx -T` 读取完整展开配置。
2. 在完整配置中提取顶层 `LAWLINK_RELAY_STREAM` 标记区间；缺失、重复、落在 `http` 内或跨出 `stream` 都会失败。
3. 校验标记区间内的活动 `access_log off`、双栈四条监听、两个精确 upstream、各自的 `proxy_pass`、`proxy_connect_timeout 5s` 和 `proxy_timeout 30m`。
4. 校验完整配置中所有 TCP `80`/`443` 监听仍恰好是四条，从而发现 HTTP/旧配置冲突；`*`、`0.0.0.0`、指定地址、重复项和额外参数都会失败。
5. `nginx -T` 只校验磁盘配置；reload 后不再读取第二次 `nginx -T`。运行态真相由 reload 命令成功、`ss` 实际 IPv4/IPv6 监听和非 Nginx 占用检查共同决定。
6. 用 `curl --connect-to` 将请求固定到本机 `127.0.0.1`/`::1`，只验证“云主机 -> WireGuard -> NAS Caddy”本地链路。请求路径固定为 `/api/health`：HTTP 必须返回 3xx 且 `Location` 精确指向 `https://<LAWLINK_DOMAIN>/api/health`，当前 Caddy 固定返回 308；HTTPS 必须返回 200，两者都必须带 `X-LawLink-Node: nas`。
7. 使用 `openssl s_client` 分别连接公网域名的 443 和 NAS WireGuard 的 `9443`，两边都使用正式域名作为 SNI，提取证书 SHA256 指纹并比较。脚本只输出指纹，不输出私钥、会话密钥或证书正文；指纹不等即失败。

relay 主机本机 curl 不能证明公网链路成功。必须再从腾讯云和 NAS 之外的外部网络主机运行 [external-probe.sh](./external-probe.sh)：

```bash
./deploy/cloud/external-probe.sh --domain "<LAWLINK_DOMAIN>"
```

外部探针分别访问公网 IPv4/IPv6 的 `/api/health`。HTTP 必须返回带正确 `Location` 的 308/3xx，HTTPS 必须返回 200，并验证响应头：

```text
X-LawLink-Node: nas
```

`X-LawLink-Node: nas` 仅表示响应经过 NAS Caddy 的可达性标记，不是 TLS 完整性、身份认证或安全证明。HTTPS 仍必须由 curl 的标准证书校验确认域名与证书有效。

外部探针还会通过 `openssl s_client` 提取公网 IPv4 与 IPv6 的证书 SHA256 指纹并比较；只报告指纹，不输出密钥或完整证书内容。

只有 `check-ports.sh` 的本地链路检查和外部主机上的 `external-probe.sh` 都通过，才能将公网链路标记为验收通过。不得用 relay 本机 curl 代替外部探针。

不得为了启动 relay 而关闭 TLS、把 `listen 443 ssl` 加到 stream 配置，或让腾讯云保存 NAS 证书私钥。

## 5. 切流与验证

1. 先在 NAS 启动 WireGuard，确认 `10.88.0.2` 已出现在 `wg0` 上，并启动 NAS Caddy。
2. 在腾讯云确认 WireGuard 可连通 NAS 的 `9080` 与 `9443`。
3. 停止腾讯云上的旧 LawLink 容器，确认其不再占用 `80/443`，并保留容器和业务数据作回滚，不要立即删除。
4. 停用腾讯云 Nginx 原有 `http` 的 `80/443` server，安装本 stream 配置。
5. 在 relay 主机运行 `check-ports.sh --reload --domain`，确认标记区间、完整磁盘配置、reload 命令成功、实际监听和到 NAS 的本地链路全部通过。
6. 在第三台外部网络主机运行 `external-probe.sh --domain`，确认公网 IPv4/IPv6 `/api/health` 的 HTTP 均为带 `Location` 的 `308`/3xx，HTTPS 均为 `200`，两者都返回 `X-LawLink-Node: nas`，且 IPv4/IPv6 证书 SHA256 相同。
7. 结合 relay 主机“公网域名证书 = NAS WireGuard:9443 证书”的 SHA256 比较结果，确认 HTTPS 由 NAS Caddy 终止。腾讯云不持有 LawLink 证书或私钥。
8. 若失败，恢复原反向代理配置并重新启动已停止的旧容器。只有在完成 NAS 与外部探针验收后，才能按需清理旧资源。

## 6. 客户端 IP、审计与限流边界

当前配置不启用 PROXY protocol，因此 NAS Caddy 看到的 TCP 客户端地址固定为腾讯云 WireGuard 地址 `10.88.0.1`，不是互联网用户的真实公网 IP。

- 不能基于 Caddy/Nginx 看到的来源 IP 做按终端用户的 IP 限流。
- 不能把 `10.88.0.1` 当作真实访问者写入业务审计或安全事件。
- 用户级限流、登录风控和业务审计应使用应用层身份、会话或显式可信转发机制。
- 如需恢复真实客户端 IP，必须单独设计并审查 PROXY protocol 的信任边界、NAS Caddy 支持和伪造防护；不得默认信任公网传入的 PROXY 头。

## 7. 超时、日志与审计

- 两个 stream server 的 `proxy_timeout 30m;` 是连接空闲超时，用于覆盖大附件上传/下载可能出现的较长停顿，不是请求正文日志或缓存机制。
- 本配置显式关闭 stream access log，不记录连接级请求信息，更不记录请求正文。
- 不要临时开启 Nginx debug 日志、`tcpdump` 持久化抓包或把 stream 内容转存到腾讯云。
- 宿主机系统日志只保留必要的连接失败、Nginx 启停和 WireGuard 状态信息，不记录请求载荷。
- 变更 WireGuard 或 Nginx 配置前保留可审计的配置副本；不要在副本或提交中包含真实私钥、公网 IP 白名单或密码。
