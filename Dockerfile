# LawLink 应用容器
# 多阶段构建：deps → builder → runner

FROM node:22-alpine AS deps
WORKDIR /app
# openssl 必须显式安装（2026-09-21 Docker 部署验证暴露）：node:22-alpine 只带
# libssl3，不带 openssl 命令行；Prisma 在安装/生成时用它探测 OpenSSL 版本，探测
# 失败会回退选择 openssl-1.1.x 的引擎二进制，而运行环境只有 libssl3 —— 引擎加载
# 失败，容器内 migrate/seed 与应用查询全部不可用。见 AGENTS §五 6.2。
RUN apk add --no-cache libc6-compat openssl
COPY package*.json ./
COPY prisma ./prisma
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
# 同 deps：prisma generate 同样按探测到的 OpenSSL 版本选引擎
RUN apk add --no-cache openssl
COPY --from=deps /app/node_modules ./node_modules
# 仅复制构建所需的文件，避免将本地依赖副本、历史文档及私有资料带入编译范围。
COPY package.json tsconfig.json next-env.d.ts next.config.mjs postcss.config.js tailwind.config.ts vitest.config.ts ./
COPY prisma ./prisma
COPY public ./public
COPY src ./src
COPY scripts ./scripts
RUN npx prisma generate
RUN NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=4096 npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# 自动备份链依赖（2026-09-20 第六轮体检 P1-1）：backup.sh 以 bash 运行并调用
# pg_dump。postgresql16-client 对齐 db 服务的 postgres:16（pg_dump 客户端主版本
# 须等于或高于服务器）。缺了这两样，镜像里备份每天失败。
# openssl：运行时 Prisma Client 加载 query engine 需要（同 deps 阶段说明）
RUN apk add --no-cache bash postgresql16-client openssl

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next-build ./.next-build
COPY --from=builder --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/package.json ./package.json
# next.config.mjs 必须进镜像（2026-09-21 Docker 部署验证暴露）：其中 distDir 读
# NEXT_DIST_DIR（构建产物在 .next-build 而非默认 .next），缺了它 next start 会去
# 找 .next 并报 "Could not find a production build"，容器无限重启。该文件还带着
# serverExternalPackages（缺则 /matters 等路由 500）、serverActions 25MB 上传上限
# 与全站安全响应头——即便能启动，缺配置同样是错的。见 AGENTS §五 6.3。
COPY --from=builder --chown=nextjs:nodejs /app/next.config.mjs ./next.config.mjs
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
# 初始化模板与旧库审批转换脚本使用 @/ 路径。只复制运行时需要的模块，不挂载宿主机源码。
COPY --from=builder --chown=nextjs:nodejs /app/tsconfig.json ./tsconfig.json
COPY --from=builder --chown=nextjs:nodejs /app/src/lib/action-error.ts /app/src/lib/template-builder.ts /app/src/lib/template-builder-v1.ts /app/src/lib/template-categories.ts ./src/lib/
COPY --from=builder --chown=nextjs:nodejs /app/src/lib/storage/local.ts /app/src/lib/storage/crypto.ts /app/src/lib/storage/provider.ts ./src/lib/storage/
COPY --from=builder --chown=nextjs:nodejs /app/src/lib/approvals/unified-types.ts /app/src/lib/approvals/rules.ts ./src/lib/approvals/
ENV PATH="/app/node_modules/.bin:${PATH}"
# 备份脚本必须进镜像：cron job 通过 process.cwd()/scripts/backup.sh 调用
COPY --from=builder --chown=nextjs:nodejs /app/scripts ./scripts

# backups 目录预先建好并授权：命名卷首次挂载会继承镜像内目录属主，
# 运行用户 nextjs 才能写入（BACKUP_DIR 默认 /app/backups）
RUN mkdir -p /app/storage /app/backups && chown -R nextjs:nodejs /app/storage /app/backups

# 只由一次性 init 服务调用。密码从只读 secret 文件传给种子子进程。
COPY --chown=nextjs:nodejs <<'INIT' /app/scripts/init-admin.cjs
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { PrismaClient } = require('@prisma/client');
const { z } = require('zod');
const email = (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
const password = fs.readFileSync('/run/secrets/seed_admin_password', 'utf8');
const key = process.env.STORAGE_ENCRYPTION_KEY;
if (!z.string().email().max(254).safeParse(email).success) {
  console.error('请设置有效的初始管理员邮箱。');
  process.exit(1);
}
if (password.trim().length < 8 || Buffer.byteLength(password) > 72 || password.trim() === 'ChangeMe!2026') {
  console.error('请设置独立强密码，至少 8 位、最多 72 字节，不能使用示例密码。');
  process.exit(1);
}
if (!key || Buffer.from(key, 'base64').length !== 32) {
  console.error('请先设置有效的存储加密密钥。');
  process.exit(1);
}
const db = new PrismaClient();
// 事务只保留互斥锁。seed 使用独立连接，失败时不能假定所有写入已回滚。
db.$transaction(async tx => {
  const [lock] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(1280067918, 300) AS acquired`;
  if (!lock.acquired) throw new Error('已有初始化任务正在运行。');
  const users = await tx.user.count();
  if (users > 1 || await tx.matter.count() || await tx.intake.count() || await tx.client.count()) {
    throw new Error('已有用户或业务数据，停止初始化。升级请按升级指南操作。');
  }
  if (users === 1) {
    const admin = await tx.user.findUnique({ where: { email }, select: { active: true, systemRole: true } });
    if (!admin?.active || admin.systemRole !== 'SUPER_ADMIN') {
      throw new Error('已存在其他账号，停止初始化。');
    }
    // 默认路由是 seed 的最后一步。重跑不得还原已经调整的用章配置。
    const routes = await tx.approvalRoute.findMany({ where: { isDefault: true }, distinct: ['action'], select: { action: true } });
    if (routes.length < 7) throw new Error('初始化记录不完整，请核对日志和数据库，勿重复写入。');
    console.log('该管理员已存在，跳过初始化，保留原密码和配置。');
    return;
  }
  const result = spawnSync('tsx', ['prisma/seed.ts'], {
    env: { ...process.env, SEED_ADMIN_PASSWORD: password }, stdio: 'inherit'
  });
  if (result.status !== 0) throw new Error('初始化未完成，请检查上方错误。');
}, { timeout: 300000 }).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => db.$disconnect());
INIT

USER nextjs
EXPOSE 3000
CMD ["npm", "run", "start"]
