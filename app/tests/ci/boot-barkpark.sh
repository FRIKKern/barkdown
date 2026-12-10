#!/usr/bin/env bash
# Boot a local Barkpark for the parity rows, from a checkout, on a CI runner (plan #4).
#
#   app/tests/ci/boot-barkpark.sh <barkpark checkout dir>
#
# Expects Postgres on localhost:5432 (postgres/postgres — what api/config/dev.exs reads), Elixir + OTP
# and Go on PATH. Builds the Barkpark CLI from the checkout, points it at the server with the demo seed's
# dev token (the live rows run through that CLI), records it as this run's own server, runs the migrations
# and the demo seed, starts Phoenix on :4000 in the background and waits for /status.json.
# Both repos' workflows call this one script, so the boot sequence has one home.
set -euo pipefail
dir="$(cd "${1:?barkpark checkout dir}" && pwd)"
port="${PORT:-4000}"
export PORT="$port"
export BARKPARK_SEED_PROFILE="${BARKPARK_SEED_PROFILE:-demo}"
export MIX_ENV=dev

echo "::group::Barkpark history"
# The gaps row refuses a Barkpark it cannot show descends from the owner-ruled quote contract
# (app/tests/lib/quote-backspace-contract.mjs). A CI checkout is shallow, so fetch its commit graph only
# (tree:0: commits, no trees or files; seconds, not the full repository). A failure here only warns:
# the other rows still run, and the quote row refuses with its own message.
barkpark_commit="$(git -C "$dir" rev-parse HEAD 2>/dev/null || true)"
if [ "$(git -C "$dir" rev-parse --is-shallow-repository 2>/dev/null || true)" = true ]; then
  git -C "$dir" fetch --quiet --no-tags --filter=tree:0 --unshallow origin "$barkpark_commit" \
    || echo "::warning::Could not fetch Barkpark history; the gaps row will refuse to run"
fi
echo "Barkpark ${barkpark_commit:-(no git commit)}, $(git -C "$dir" rev-list --count HEAD 2>/dev/null || echo 0) commits of history"
echo "::endgroup::"

echo "::group::Barkpark CLI"
( cd "$dir" && go build -o "${BP_BIN_DIR:-/usr/local/bin}/bp" ./cmd/barkpark )
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/barkpark"
cat > "${XDG_CONFIG_HOME:-$HOME/.config}/barkpark/config.json" <<EOF
{ "server": "http://localhost:${port}", "token": "barkpark-dev-token", "workspace": "default", "project": "default", "dataset": "production",
  "known_servers": [ { "name": "local", "server": "http://localhost:${port}", "token": "barkpark-dev-token", "workspace": "default", "project": "default", "dataset": "production", "tier": "admin" } ] }
EOF
echo "::endgroup::"

echo "::group::Barkpark: deps, database, seed"
cd "$dir/api"
mix local.hex --force >/dev/null
mix local.rebar --force >/dev/null
mix deps.get
mix compile
mix ecto.setup
echo "::endgroup::"

echo "::group::Phoenix on :${port}"
log="${BARKPARK_LOG:-/tmp/barkpark-phx.log}"
nohup mix phx.server > "$log" 2>&1 &
phx_pid=$!
echo $phx_pid > /tmp/barkpark-phx.pid
# The runtime record app/tests/lib/bp-runner.mjs requires before any CLI call: this server, its token and
# its process. Later steps find it through BARKDOWN_OWNED_RUNTIME; a server this script did not start has none.
record="${RUNNER_TEMP:-/tmp}/barkdown-owned-runtime.json"
# JSON-escape the checkout path: a backslash or a quote in it would otherwise make the record unreadable.
json_dir=$(printf '%s' "$dir" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
printf '{"server":"http://localhost:%s","token":"barkpark-dev-token","dataset":"production","pid":%s,"barkpark":{"source":"%s","commit":"%s"}}\n' "$port" "$phx_pid" "$json_dir" "$barkpark_commit" > "$record"
if [ -n "${GITHUB_ENV:-}" ]; then echo "BARKDOWN_OWNED_RUNTIME=$record" >> "$GITHUB_ENV"; fi
for i in $(seq 1 120); do
  if curl -fsS "http://localhost:${port}/status.json" >/dev/null 2>&1; then
    echo "Phoenix answered after ${i}s"
    curl -fsS "http://localhost:${port}/status.json" | head -c 300; echo
    echo "::endgroup::"
    exit 0
  fi
  sleep 1
done
echo "::error::Phoenix did not answer on :${port} within 120s"
tail -n 80 "$log"
exit 1
