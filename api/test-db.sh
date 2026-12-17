#!/usr/bin/env bash
# Run the database tests (test/db/*.dbtest.js) against a throwaway Postgres in
# Docker: the indexer's schema, a few thousand synthetic fills, and every
# aggregate query of the analytics, large-trades and competitions endpoints
# checked against the same figures computed in plain JavaScript.
# Not part of `npm test` (which needs no database).
set -euo pipefail
cd "$(dirname "$0")"
name=trade-api-db-test-pg-$$
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=test -e POSTGRES_USER=mersennet \
  -e POSTGRES_DB=trade_test -p "127.0.0.1:$port:5432" postgres:16-alpine >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
for _ in $(seq 1 60); do docker exec "$name" pg_isready -U mersennet -d trade_test >/dev/null 2>&1 && break; sleep 1; done
sleep 1
DATABASE_URL="postgresql://mersennet:test@127.0.0.1:$port/trade_test" node --test --test-concurrency=1 test/db/*.dbtest.js
