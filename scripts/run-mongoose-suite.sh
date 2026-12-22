#!/usr/bin/env bash
# Usage: run-suite.sh <mongoose checkout> <label>
# Runs Mongoose's own mocha suite (single-instance mode, like upstream `npm test`) with a JSON report.
set -u
dir=$1; label=$2
out=${WORK:-.}/results/$label
mkdir -p "$out"
cd "$dir"
{ echo "mongodb=$(node -p "require('./node_modules/mongodb/package.json').version")"
  echo "bson(root)=$(grep -m1 '"version"' node_modules/bson/package.json | tr -dc '0-9.')"
  echo "node=$(node -v) mongod=8.3.16 started=$(date -Is)"; } > "$out/env.txt"
[ -n "${RS:-}" ] && export START_REPLICA_SET=1
MONGOMS_SYSTEM_BINARY=${WORK:-.}/bin/mongod-8.3.16 MONGOMS_VERSION=8.3.16 \
  timeout 3000 npx mocha --exit --reporter json --reporter-option output="$out/report.json" ./test/*.test.js > "$out/stdout.log" 2>&1
echo "exit=$? finished=$(date -Is)" >> "$out/env.txt"
