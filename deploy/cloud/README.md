# 腾讯云 WireGuard + Nginx stream TLS 透传

## 目标与边界

腾讯云只承担 TCP 字节流转发，不运行 LawLink、PostgreSQL，也不保存请求正文、业务数据或 LawLink 的 TLS 私钥。

```text
互联网 :80  -> 腾讯云 Nginx stream -> WireGuard 10.88.0.2:9080 -> NAS Caddy
互联网 :443 -> 腾讯云 Nginx stream -> WireGuard 10.88.0.2:9443 -> NAS Caddy
```

- LawLink TLS 只在 NAS 上终止。腾讯云不配置 `ssl_certificate`，也不解析或改写 HTTP。
- Nginx stream 使用 `access_log off;`，不记录请求正文或逐连接访问日志。
- WireGuard 示例只使用占位符，不包含真实私钥、公钥、公网地址、IP 白名单或密码。
- 当前是单 NAS、单实例部署。不要在腾讯云增加业务容器、数据库或持久化业务文件。

## 1. 腾讯云安全组

最终入站规则只保留以下三个 TCP 端口：

| 端口 | 来源 | 用途 |
|---|---|---|
| TCP 22 | `<ADMIN_PUBLIC_IP>/32` | 管理员 SSH |
| TCP 80 | `0.0.0.0/0`、`::/0` | HTTP 到 NAS 的 TCP 透传 |
| TCP 443 | `0.0.0.0/0`、`::/0` | HTTPS 到 NAS 的 TCP 透传 |

必须遵守：

- SSH 的 `22` 不得对公网开放，只允许管理员固定公网地址 `<ADMIN_PUBLIC_IP>/32`。
- 不开放 PostgreSQL 的 `5432`，不开放任何 NAS 管理端口，也不在腾讯云额外开放 WireGuard 入站端口。
- 腾讯云出站需允许访问 NAS 的公网 WireGuard 端点 UDP `51820`；NAS 侧防火墙应只允许腾讯云固定公网地址访问该 UDP 端口。
- 主机防火墙应与安全组一致。不要用一条宽松规则覆盖上述限制。

## 2. 配置 WireGuard

1. 在 NAS 与腾讯云分别生成独立的 WireGuard 密钥。私钥只保存在各自主机，权限设为 `0600`，不提交到 Git。
2. 按 [wireguard.example.conf](./wireguard.example.conf) 在腾讯云创建 `/etc/wireguard/wg0.conf`，替换所有 `<...>` 占位符。
3. NAS 的 WireGuard 地址必须是 `10.88.0.2/24`；腾讯云客户端使用 `10.88.0.1/24`。腾讯云的 `AllowedIPs` 只保留 `10.88.0.2/32`。
4. 启动并检查隧道：

```bash
sudo wg-quick up wg0
sudo systemctl enable wg-quick@wg0
sudo wg show
nc -vz 10.88.0.2 9080
nc -vz 10.88.0.2 9443
```

两个 `nc` 连接都应成功。不要将 NAS 所在局域网或默认路由整体写入 `AllowedIPs`。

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

[nginx-lawlink-stream.conf](./nginx-lawlink-stream.conf) 是一个顶层 `stream {}` 块。可将其安装到独立目录：

```bash
sudo install -d -m 0755 /etc/nginx/stream.d
sudo install -m 0644 deploy/cloud/nginx-lawlink-stream.conf /etc/nginx/stream.d/lawlink.conf
```

然后只在 `/etc/nginx/nginx.conf` 的顶层主上下文加入：

```nginx
include /etc/nginx/stream.d/*.conf;
```

不要放进 `http {}`。不要把 `/etc/nginx/conf.d/` 当作此文件的默认落点：Debian/Ubuntu 通常从 `http {}` 内包含 `/etc/nginx/conf.d/*.conf`，把顶层 `stream {}` 放进去会形成 `http` 内嵌 `stream` 的非法配置。

同一个 Nginx 实例不能同时在 `http` 和 `stream` 中监听 `80` 或 `443`。上线前检查：

```bash
sudo nginx -T 2>&1 | grep -nE 'listen (80|443)([[:space:]]|;)'
```

除本文件的两个 stream server 外，所有 `http` 的 `80/443` 监听都必须先停用或迁移。若 80/443 仍由旧容器或其他反向代理占用，必须先停止旧 LawLink 容器及冲突进程；确认 `ss -lntp | grep -E ':(80|443)[[:space:]]'` 只显示预期的 Nginx 后，再执行：

```bash
sudo nginx -t
sudo systemctl reload nginx
```

不得为了启动 relay 而关闭 TLS、把 `listen 443 ssl` 加到 stream 配置，或让腾讯云保存 NAS 证书私钥。

## 5. 切流与验证

1. 先确认 WireGuard 可连通 NAS 的 `9080` 与 `9443`。
2. 停止腾讯云上的旧 LawLink 容器，确认其不再占用 `80/443`，并保留容器和业务数据作回滚，不要立即删除。
3. 停用腾讯云 Nginx 原有 `http` 的 `80/443` server，安装本 stream 配置并 reload。
4. 从外部验证 HTTP：请求应到达 NAS；验证 HTTPS：证书与 TLS 会话也应由 NAS 提供。腾讯云不持有 LawLink 证书或私钥。
5. 若失败，恢复原反向代理配置并重新启动已停止的旧容器。只有在完成 NAS 与外部访问验收后，才能按需清理旧资源。

## 6. 日志与审计

- 本配置显式关闭 stream access log，不记录连接级请求信息，更不记录请求正文。
- 不要临时开启 Nginx debug 日志、`tcpdump` 持久化抓包或把 stream 内容转存到腾讯云。
- 宿主机系统日志只保留必要的连接失败、Nginx 启停和 WireGuard 状态信息，不记录请求载荷。
- 变更 WireGuard 或 Nginx 配置前保留可审计的配置副本；不要在副本或提交中包含真实私钥、公网 IP 白名单或密码。
