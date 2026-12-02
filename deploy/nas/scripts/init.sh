#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd)
cd "$DEPLOY_DIR"

ENV_FILE="${ENV_FILE:-.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing $ENV_FILE. Copy .env.example and replace every placeholder." >&2
  exit 1
fi

docker compose --env-file "$ENV_FILE" -f compose.yaml -f compose.init.yaml \
  --profile init config --quiet

docker compose --env-file "$ENV_FILE" -f compose.yaml -f compose.init.yaml \
  --profile init run --rm -T init

docker compose --env-file "$ENV_FILE" -f compose.yaml up -d --wait
