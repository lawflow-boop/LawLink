# LawLink NAS Docker 部署

本目录面向绿联 DH4300 Plus（ARM64、8GB RAM）及 UGOS Pro Docker Compose Project。数据库、应用、附件和导入文件均保存在 NAS；腾讯云只作为 TCP TLS 透传入口，不运行 LawLink 或 PostgreSQL。

## 部署边界

- 宿主机只发布 `9080:80` 和 `9443:443`，两者均属于 Caddy。
- PostgreSQL 和 LawLink 应用不发布宿主机端口。
- Caddy 通过 Compose 内部网络访问 `app:3000`。
- 所有关键持久化目录都使用 `/volume1/docker/lawlink/...` 下的绝对路径 bind mount，不能改成命名卷或项目相对路径。
- 当前是单机单盘部署，不构成高可用或完整备份方案。

## 文件说明

| 文件 | 用途 |
| --- | --- |
| `compose.yaml` | PostgreSQL、LawLink 和 Caddy 的 NAS 编排 |
| `.env.example` | 环境变量模板，不包含真实密钥 |
| `Caddyfile` | HTTPS、反向代理和基础安全响应头 |
| `README.md` | 部署与运维说明 |

## 持久化目录

启动前必须在 NAS 上创建以下目录，并核对容器用户的读写权限：

| NAS 目录 | 容器目录 | 用途 |
| --- | --- | --- |
| `/volume1/docker/lawlink/postgres` | `/var/lib/postgresql/data` | PostgreSQL 数据 |
| `/volume1/docker/lawlink/storage` | `/app/storage` | 案件附件及私有文件 |
| `/volume1/docker/lawlink/imports` | `/app/imports` | 企业档案导入文件 |
| `/volume1/docker/lawlink/logs` | `/app/logs` | 应用日志目录 |
| `/volume1/docker/lawlink/backups` | `/app/backups` | 应用现有备份目录契约 |
| `/volume1/docker/lawlink/caddy-data` | `/data` | Caddy 证书与运行数据 |
| `/volume1/docker/lawlink/caddy-config` | `/config` | Caddy 配置状态 |

应用镜像以 UID/GID `1001:1001` 运行，`postgres:16-alpine` 默认数据库用户通常为 `70:70`。在 UGOS Pro 中应结合实际容器用户授予最小可写权限；不要将整个 `/volume1/docker` 设为全局可写。

当前阶段不建设、验证或宣称自动备份与灾难恢复能力。`backups` 目录只是遵循应用现有目录契约，不能视为已完成的备份方案。

## 首次准备

1. 在 UGOS Pro 中创建 `/volume1/docker/lawlink` 及其全部数据子目录。
2. 复制环境模板：

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

3. 将 `LAWLINK_IMAGE` 替换为已通过 NAS 验证的 ARM64 镜像摘要。不要使用可变的 `latest` 标签。
4. 为 `POSTGRES_PASSWORD`、`NEXTAUTH_SECRET` 和 `STORAGE_ENCRYPTION_KEY` 分别生成不同的随机值。推荐使用只含十六进制字符的 32 字节随机值，避免数据库连接 URL 转义问题：

   ```sh
   openssl rand -hex 32
   ```

5. 保持 `NEXTAUTH_URL=https://lawlink.hlhlawyer.cn`，或在正式域名变更时同步修改 Caddyfile 与 DNS。
6. 确认 `.env` 不进入 Git、不截图、不粘贴到工单或聊天记录。

## 启动

在 UGOS Pro 的 Compose Project 中选择本目录的 `compose.yaml`，或通过 SSH 执行：

```sh
docker compose --env-file .env config
docker compose --env-file .env pull
docker compose --env-file .env up -d
docker compose --env-file .env ps
```

`docker compose config` 必须通过后再启动。应用镜像应在 CI 或其他构建主机上构建，不在 8GB NAS 上执行生产构建。

## Caddy 与证书

Caddy 使用内置自动 HTTPS/ACME 获取并续期证书，不依赖 NAS 管理端口。正式链路中，公网 DNS 指向腾讯云，腾讯云仅透传 TCP：

- 公网 `80` 透传到 NAS `9080`，Caddy 容器内对应 `80`，用于 HTTPS 跳转及 HTTP-01 回退。
- 公网 `443` 透传到 NAS `9443`，Caddy 容器内对应 `443`，首选 TLS-ALPN-01 完成证书签发并承载 HTTPS。

腾讯云不得终止 LawLink TLS，也不得开放 PostgreSQL、应用端口或 NAS 管理端口。DNS、腾讯云透传和 NAS WireGuard 地址就绪前，公网证书签发不会成功。

## 基础核验

```sh
docker compose --env-file .env ps
curl --fail --silent --show-error https://lawlink.hlhlawyer.cn
docker compose --env-file .env logs --tail=100 caddy
```

预期 `lawlink-db` 为 healthy，`lawlink-app` 和 `lawlink-caddy` 为 running。`docker compose ps` 中只有 `lawlink-caddy` 显示 `9080` 与 `9443` 宿主机端口。

## 安全要求

- `.env` 仅允许部署管理员读取。
- 不得把 PostgreSQL、LawLink 应用或 NAS 管理界面直接暴露到公网。
- 不得在仓库、日志、截图或故障报告中写入真实密码、会话密钥、存储密钥或数据库内容。
- 恢复、快照、异地备份和正式迁移另行实施与验收，本目录不对此作出完成声明。
