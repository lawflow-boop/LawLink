# LawLink NAS Docker 部署

本目录面向绿联 DH4300 Plus（ARM64、8GB RAM）及 UGOS Pro Docker Compose Project。应用、PostgreSQL、附件和导入文件均保存在 NAS；腾讯云只作为 TCP TLS 透传入口。

## 部署边界

- Caddy 不默认绑定 `0.0.0.0`。宿主机只允许三类显式绑定：`NAS_WG_IP:9080->80`、`NAS_WG_IP:9443->443`、`NAS_LAN_BIND_IP:${NAS_LAN_HTTPS_PORT}->443`。UGOS 管理页使用局域网 `9443`，因此局域网 LawLink 端口默认使用 `9444`。
- `NAS_WG_IP` 必须是 WireGuard 接口上已存在的私有地址；`NAS_LAN_BIND_IP` 必须是独立的私有局域网 IPv4。两者都禁止通配地址、回环地址和公网 IP。
- PostgreSQL 和 LawLink 应用不发布宿主机端口。
- `backend` 是 `internal: true` 的隔离网络，只连接 app 与 db；db 没有互联网出口。`edge` 网络只连接 app 与 Caddy，app 通过 edge 访问外部服务，Caddy 不能直接访问 db。
- Caddy 通过内部 DNS 访问 `app:3000`。
- 当前是单机单盘部署，不构成高可用或灾难恢复方案。
- 当前阶段不启用自动备份，避免产生未加密的同机本地备份。

## 网络与启动顺序

| 服务 | 网络 | 对外端口 |
| --- | --- | --- |
| `db` | `backend` | 无 |
| `app` | `backend`、`edge` | 无 |
| `caddy` | `edge` | `${NAS_WG_IP}:9080->80`、`${NAS_WG_IP}:9443->443`、`${NAS_LAN_BIND_IP}:${NAS_LAN_HTTPS_PORT}->443` |

db 必须通过 `pg_isready` 健康检查后才启动 app。`/api/ready` 已被认证 proxy 放行，并执行数据库 `SELECT 1`；app healthcheck 使用 `redirect: "manual"`，只有 HTTP 200 才算健康，健康后 Caddy 才启动。

## 文件说明

| 文件 | 用途 |
| --- | --- |
| `compose.yaml` | 运行时服务编排 |
| `compose.init.yaml` | 一次性迁移与 seed 服务 |
| `.env.example` | 环境变量模板，不包含真实密钥 |
| `Caddyfile` | HTTPS、反向代理和基础安全响应头 |
| `scripts/init.sh` | 静默校验、迁移、seed 并启动 |
| `scripts/start-after-wg.sh` | 开机等待 WireGuard 地址后启动 Compose |
| `scripts/validate-nas-env.mjs` | 拒绝占位值、弱管理员密码和非法密钥 |
| `systemd/lawlink-stack@.service` | 按 WireGuard 实例等待地址、启动 Compose，并在失败时重试 |
| `systemd/lawlink-stack-alert@.service` | 达到启动重试上限后记录人工告警 |
| `README.md` | 部署与运维说明 |

## 持久化目录

启动前必须在 NAS 上创建以下目录，并核对容器用户的读写权限：

| NAS 目录 | 容器目录 | 用途 |
| --- | --- | --- |
| `/volume1/docker/lawlink/postgres` | `/var/lib/postgresql/data` | PostgreSQL 数据 |
| `/volume1/docker/lawlink/storage` | `/app/storage` | 案件附件及私有文件 |
| `/volume1/docker/lawlink/imports` | `/app/imports` | 企业档案导入文件 |
| `/volume1/docker/lawlink/caddy-data` | `/data` | Caddy 证书与运行数据 |
| `/volume1/docker/lawlink/caddy-config` | `/config` | Caddy 配置状态 |

应用镜像以 UID/GID `1001:1001` 运行，`postgres:16.9-alpine` 默认数据库用户通常为 `70:70`。应由 UGOS Pro 管理员按容器用户授予最小可写权限，不要将整个 `/volume1/docker` 设为全局可写。

不存在的 `/app/logs` 和 `/app/backups` 不再挂载。Docker 日志统一使用 `json-file` 驱动，单文件上限 `10m`，最多保留 `5` 个文件。

## 首次准备

1. 在 UGOS Pro 中创建 `/volume1/docker/lawlink` 及其持久化子目录。
2. 复制环境模板并限制权限：

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

3. 将 `LAWLINK_DOMAIN` 修改为正式域名。Caddy 与 `NEXTAUTH_URL` 都由这一个变量生成，不再分别维护。
4. 设置私有绑定地址：

   ```dotenv
   NAS_WG_IP=10.88.0.2
   NAS_WG_INTERFACE=wg0
   NAS_LAN_BIND_IP=192.168.1.10
   NAS_LAN_HTTPS_PORT=9444
   ```

   `192.168.1.10` 只是合法示例，必须替换为 NAS 实际拥有的局域网 IPv4。`NAS_WG_INTERFACE` 通常为 `wg0`；`NAS_WG_IP` 必须与该接口地址一致。`NAS_LAN_BIND_IP` 只用于局域网直连 HTTPS，禁止设置为 `0.0.0.0`、`::`、`127.0.0.1`、公网 IP 或第二个用途不明的接口。`NAS_LAN_HTTPS_PORT` 不得使用 UGOS 管理端口 `9443`。

   WireGuard 接口必须先存在：

   ```sh
   sudo ip link show wg0
   sudo ip -4 addr show dev wg0
   sudo wg show wg0
   ```

   如果 Docker/Caddy 在 `wg0` 创建前启动，绑定 `10.88.0.2:9080` 或 `10.88.0.2:9443` 会因地址不存在而失败。请继续安装下文的 systemd 开机恢复单元，确保重启后先等待 WireGuard 地址。
5. 将 `LAWLINK_IMAGE` 替换为已核验的 ARM64 镜像 `sha256` digest。生产应用镜像必须使用 digest；禁止使用 `latest`、`main`、`stable`、`production` 等浮动标签，也不能保留 `REPLACE` 占位值。
6. 数据库密码使用十六进制随机值：

   ```sh
   openssl rand -hex 32
   ```

7. `NEXTAUTH_SECRET`、`STORAGE_ENCRYPTION_KEY` 和 `SEED_ADMIN_PASSWORD` 必须分别生成，不得复用：

   ```sh
   openssl rand -base64 32
   ```

   `STORAGE_ENCRYPTION_KEY` 必须是 `openssl rand -base64 32` 产生的 base64 值，不能用十六进制替代。丢失该密钥会导致已加密材料无法恢复。

8. 设置真实的小写 `SEED_ADMIN_EMAIL`、`SEED_ADMIN_NAME` 和第 7 步生成的 `SEED_ADMIN_PASSWORD`。邮箱使用与 NextAuth 相同的 Zod email 校验；验证器拒绝含大写字母、首尾空白或无效域名的邮箱，也禁止使用 `admin@lawlink.local` 或 `ChangeMe!2026`。
9. 确认 `.env` 不进入 Git、不截图、不粘贴到工单或聊天记录。

`POSTGRES_PASSWORD`、`NEXTAUTH_SECRET`、`STORAGE_ENCRYPTION_KEY` 和 `SEED_ADMIN_PASSWORD` 必须彼此不同。验证器会把 base64 密钥解码后比较，避免不同 padding 绕过检查。

基础镜像固定为本轮核验时的版本：

- `postgres:16.9-alpine`
- `caddy:2.10.0-alpine`

升级或重新部署前必须重新核验对应 ARM64 标签和 digest；如条件允许，应将最终 digest 写回 Compose。

**NAS 验收门槛：** 当前环境没有 Docker CLI，未伪造基础镜像 digest。正式验收前必须在 NAS 或 CI 上使用 `docker buildx imagetools inspect` 核验两个标签的 `linux/arm64` 清单，并记录或固定实际 digest；未完成该项前不得宣称基础镜像可复现部署。

## 全新部署与初始化

首次启动必须执行数据库迁移和幂等 base seed，不能只执行 `docker compose up -d`。推荐使用：

```sh
sh scripts/init.sh
```

脚本依次执行：

1. 使用 `docker compose ... config --quiet` 静默校验配置，不输出展开后的环境变量。
2. 运行一次性 `init` 服务，执行 `node /app/deploy/validate-nas-env.mjs`。
3. 执行 `npx prisma migrate deploy`。
4. 执行 `npx prisma db seed`，创建初始超级管理员和 base 数据。
5. 执行 `docker compose ... up -d --wait` 启动并等待 db、app 与 Caddy 全部 healthy。

一次性 init 服务挂载与 app 相同的 NAS storage，base seed 生成的内置加密模板文件不会留在临时容器中。

运行镜像自身包含 `prisma/`、`src/`、`tsconfig.json`、`node_modules` 和 seed 命令，不依赖宿主机额外挂载源码。

迁移和 seed 都是幂等入口，但只有安全变量通过校验后才会接触数据库。`SEED_ADMIN_PASSWORD` 不会被 seed 日志打印；seed 后仍应妥善保管 `.env`，并在首次登录后按实际账号策略更新管理员密码。

如果手动排障，只允许使用静默校验：

```sh
docker compose --env-file .env -f compose.yaml -f compose.init.yaml --profile init config --quiet
```

禁止运行会展开并打印数据库 URL、密码或其他密钥的 `docker compose config` 输出，也不要将任何配置展开结果粘贴到工单、聊天或日志中。

`up --wait` 在 Docker Compose v2.15.0 已可用；UGOS Pro 必须提供该版本或更高版本，更旧版本需先升级 Docker Compose。

## 日常启动

初始化成功后，正常开机和重启应由 `lawlink-stack@wg0.service` 负责。仅在已经人工确认 `NAS_WG_IP` 位于 `NAS_WG_INTERFACE` 上时，才可手工执行：

```sh
docker compose --env-file .env -f compose.yaml up -d --wait
docker compose --env-file .env -f compose.yaml ps
```

应用镜像应在 CI 或其他构建主机上构建，不在 8GB NAS 上执行生产构建。

## 开机恢复与 systemd

`scripts/start-after-wg.sh` 会：

1. 从 `.env` 读取 `NAS_WG_IP`、`NAS_WG_INTERFACE`、`NAS_LAN_BIND_IP` 和 `NAS_LAN_HTTPS_PORT`。
2. 在有限时间内等待 `NAS_WG_IP` 真正分配到指定接口，并确认 `NAS_LAN_BIND_IP` 已分配到本机。
3. 任一条件超时或缺失时以非零状态退出，不执行 Compose。
4. 条件满足后先通过 init 镜像重新运行完整 `validate-nas-env.mjs`，包括 RFC1918、镜像 digest、密码和密钥校验。
5. 完整校验通过后才执行 `docker compose ... up -d --wait`，由 Compose 健康检查决定成功或失败。

`lawlink-stack@.service` 是 oneshot 模板服务，实例名必须与 `NAS_WG_INTERFACE` 一致，例如 `wg0` 对应：

- `lawlink-stack@wg0.service`
- `wg-quick@wg0.service`

服务使用 `PartOf=docker.service wg-quick@%i.service`，因此 Docker 或对应 WireGuard 服务停止、重启时会再次触发地址等待和 `compose up -d --wait`。Moby 因端口地址尚不存在而失败时不会永久停死。

启动重试有限制：`StartLimitIntervalSec=2h`、`StartLimitBurst=5`、`TimeoutStartSec=10min`、每次间隔 10 秒。2 小时窗口覆盖 5 次最长启动等待与重启间隔，达到上限后 `lawlink-stack-alert@%i.service` 通过 `logger` 写入需要人工处理的告警，避免无限刷 journal。

启动器在调用 Compose 前先用轻量检查拒绝非 RFC1918 地址和模板实例不一致，再运行完整校验：

```sh
docker compose --env-file .env -f compose.yaml -f compose.init.yaml \
  --profile init run --rm --no-deps -T init \
  node /app/deploy/validate-nas-env.mjs
```

因此开机流程既不能绕过回环、通配、公网地址检查，也不能绕过弱管理员密码、浮动镜像标签、密钥格式或秘密复用校验。

假设运行时部署目录是 `/volume1/docker/lawlink`，安装步骤如下：

```sh
sudo install -d -m 0755 /volume1/docker/lawlink/scripts /etc/systemd/system
sudo install -m 0644 compose.yaml compose.init.yaml Caddyfile \
  /volume1/docker/lawlink/
sudo install -m 0600 .env /volume1/docker/lawlink/.env
sudo install -m 0755 scripts/start-after-wg.sh \
  /volume1/docker/lawlink/scripts/start-after-wg.sh
sudo install -m 0755 scripts/validate-nas-env.mjs \
  /volume1/docker/lawlink/scripts/validate-nas-env.mjs
sudo install -m 0644 systemd/lawlink-stack@.service \
  systemd/lawlink-stack-alert@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now lawlink-stack@wg0.service
```

若 `NAS_WG_INTERFACE` 不是 `wg0`，必须使用同名实例，例如 `lawlink-stack@wg1.service`。不得启用与 .env 不一致的实例。

安装或修改后复核：

```sh
sudo systemctl restart lawlink-stack@wg0.service
sudo systemctl status lawlink-stack@wg0.service --no-pager
sudo journalctl -u lawlink-stack@wg0.service -n 100 --no-pager
sudo journalctl -u lawlink-stack-alert@wg0.service -n 100 --no-pager
```

后续 NAS 开机时 systemd 会自动运行固定实例。重启 `docker.service` 或 `wg-quick@wg0.service` 也会通过 `PartOf` 重新触发该实例。若 UGOS 版本不提供可用 systemd，应在 UGOS 的等价开机任务中调用 `scripts/start-after-wg.sh`，并保持实例一致性、超时、有限重试、失败退出、人工告警和日志要求；不能改为直接无条件启动 Compose。

## Caddy 与证书

Caddy 从 `LAWLINK_DOMAIN` 读取站点域名并使用内置自动 HTTPS/ACME 获取、续期证书，不依赖 NAS 管理端口。正式链路中，公网 DNS 指向腾讯云，腾讯云仅透传 TCP：

- 公网 `80` 只透传到 `NAS_WG_IP:9080`，显式 `http://` 路由设置 `X-LawLink-Node: nas` 后以 `308` 跳转到 HTTPS。
- 公网 `443` 只透传到 `NAS_WG_IP:9443`，显式 `https://` 路由承载 HTTPS 并保留同一标头，首选 TLS-ALPN-01 完成证书签发。
- 局域网 HTTPS 只使用 `NAS_LAN_BIND_IP:${NAS_LAN_HTTPS_PORT}`；局域网不直接开放 `9080`。

腾讯云不得终止 LawLink TLS，也不得开放 PostgreSQL、应用端口或 NAS 管理端口。

Caddy 对 HTTP 与 HTTPS 站点响应都增加 `X-LawLink-Node: nas`。该值仅是可到达性标记，用于确认探针经过 NAS Caddy，不是 TLS、身份认证或安全证明；HTTPS 仍须依赖标准证书校验。该值不包含版本、主机名、IP 或任何敏感信息。

Caddy 容器通过本地管理接口 `http://127.0.0.1:2019/config/` 做运行健康检查。该探针依赖官方 Alpine 镜像内置 `wget`，仍需在 NAS 实机确认。

不启用 PROXY protocol 时，Caddy 看到的所有公网请求来源都是腾讯云 WireGuard 地址 `10.88.0.1`，不是真实客户端公网 IP。因此不得按该地址做用户级 IP 限流，也不得把它当作真实访问者写入业务审计。需要真实来源 IP 时必须另行审查 PROXY protocol 信任链和伪造防护。

## 基础核验

```sh
docker compose --env-file .env -f compose.yaml ps
curl --fail --silent --show-error "https://<正式域名>"
docker compose --env-file .env -f compose.yaml logs --tail=100 caddy
ss -H -lntp | grep -E ':(9080|9443|9444)[[:space:]]'
```

预期 `lawlink-db`、`lawlink-app` 与 `lawlink-caddy` 为 healthy。监听表只能出现：

- `NAS_WG_IP:9080`
- `NAS_WG_IP:9443`
- `NAS_LAN_BIND_IP:${NAS_LAN_HTTPS_PORT}`

不得出现 `0.0.0.0:9080`、`0.0.0.0:9443`、`[::]:9080`、`[::]:9443` 或任何公网接口绑定。若缺少 WireGuard 监听，先检查 `ip -4 addr show dev wg0` 与 Compose 的 `NAS_WG_IP`。

## 备份与恢复风险

当前阶段不启用自动备份：Compose 将 `BACKUP_CRON_ENABLED` 固定为 `"false"`，并移除了 backups bind mount。这样不会生成未加密的本地备份，但代价是当前没有数据库或附件恢复能力。

本阶段不得宣称已完成备份、可恢复或高可用。启用备份前必须另行评审加密、密钥保管、目标介质、保留策略、恢复演练和异地副本；即使未来启用，也不能把与主数据位于同一 NAS 的副本视为灾难恢复方案。

## 安全要求

- `.env` 仅允许部署管理员读取。
- 不得把 PostgreSQL、LawLink 应用或 NAS 管理界面直接暴露到公网。
- 不得把 Caddy 端口绑定到 `0.0.0.0`、`::` 或公网 IP。
- 不得在仓库、日志、截图或故障报告中写入真实密码、会话密钥、存储密钥或数据库内容。
- `BACKUP_CRON_ENABLED` 不得在当前阶段改为启用状态。
