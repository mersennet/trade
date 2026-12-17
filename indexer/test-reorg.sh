#!/usr/bin/env bash
# Run the block-mode tests (test/*.test.js) against a throwaway Postgres in Docker.
set -euo pipefail
cd "$(dirname "$0")"
name=trade-indexer-reorg-test-pg-$$
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=test -e POSTGRES_USER=mersennet \
  -e POSTGRES_DB=trade_test -p "127.0.0.1:$port:5432" postgres:16-alpine >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
for _ in $(seq 1 60); do docker exec "$name" pg_isready -U mersennet -d trade_test >/dev/null 2>&1 && break; sleep 1; done
sleep 1
[ -d node_modules ] || npm ci --no-audit --no-fund >/dev/null
DATABASE_URL="postgresql://mersennet:test@127.0.0.1:$port/trade_test" node --test --test-concurrency=1 test/*.test.js
