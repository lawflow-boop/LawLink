#!/bin/bash
# Build a clean LawLink source archive for review before GitHub publication.
# The archive includes tracked files and untracked non-ignored source files.
# Ignored local data such as .env, storage, backups, outputs, build caches, and node_modules are excluded.

set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

mkdir -p dist

STAMP="$(date +%Y%m%d_%H%M%S)"
ARCHIVE="dist/lawlink-public-source-${STAMP}.tar.gz"

# 只打包发布目录和明确列出的根文件。即便插件路径曾被跟踪也不随包发出。
export COPYFILE_DISABLE=1
git ls-files --cached --others --exclude-standard -z -- \
  .dockerignore .env.example .eslintrc.json .gitignore .gitattributes .github \
  LICENSE README.md CHANGELOG.md CONTRIBUTING.md CODE_OF_CONDUCT.md SECURITY.md \
  Dockerfile docker-compose.yml components.json eslint.config.mjs next-env.d.ts next.config.mjs \
  package.json package-lock.json postcss.config.js tailwind.config.ts tsconfig.json vitest.config.ts \
  prisma public src storage/.gitkeep scripts \
  docs/CLOUD-SERVER-INSTALLATION-GUIDE.md docs/ARTICLE-v3.0.md docs/RELEASE-*.md docs/PUBLIC_RELEASE_CHECKLIST.md docs/BUSINESS-WORKFLOW-FINANCE-MIGRATION-20260919.sql \
  ':!scripts/seed-demo.ts' ':!scripts/seed-workflow-demo.ts' ':!scripts/prepare-workflow-cutover.ts' \
  ':!scripts/inspect-demo-db.ts' ':!scripts/verify-oa-design.mjs' \
  | tar --null -czf "$ARCHIVE" --files-from -

echo "Created $ARCHIVE"
