#!/usr/bin/env bash
# First deploy and redeploy for Cloudflare Workers + D1. Safe to run again: every step checks before it changes anything.
# It never prints a secret value. It refuses to run when wrangler is not logged in.
# Usage: bash scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=granttrack
W="npx --no-install wrangler"

say() { printf '\n== %s\n' "$1"; }
die() { printf 'deploy: %s\n' "$1" >&2; exit 1; }

command -v node >/dev/null || die "node is required"
[ -d node_modules ] || die "run npm ci first"

say "Checking the Cloudflare login"
WHO=$($W whoami 2>&1 || true)
if printf '%s' "$WHO" | grep -qiE "not authenticated|not logged in|wrangler login"; then
  die "wrangler is not logged in. Run: npx wrangler login"
fi
printf '%s' "$WHO" | grep -qiE "logged in|account" || die "could not confirm a Cloudflare login from 'wrangler whoami'"
echo "logged in"

say "Finding or creating the D1 database '$NAME'"
db_id() { $W d1 list --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{const r=JSON.parse(s).find((d)=>d.name===process.argv[1]);process.stdout.write(r?(r.uuid||r.database_id||""):"")}catch{}})' "$NAME"; }
DB_ID=$(db_id)
if [ -z "$DB_ID" ]; then
  $W d1 create "$NAME" >/dev/null
  DB_ID=$(db_id)
  [ -n "$DB_ID" ] || die "the database was not found after creating it"
  echo "created"
else
  echo "exists"
fi
# Write the ID into wrangler.jsonc if it is not already there (first deploy replaces the all-zero placeholder).
if ! grep -q "\"database_id\": \"$DB_ID\"" wrangler.jsonc; then
  node -e 'const fs=require("fs"),f="wrangler.jsonc",s=fs.readFileSync(f,"utf8"),n=s.replace(/("database_id":\s*")[0-9a-f-]{36}(")/,`$1${process.argv[1]}$2`);if(n===s)process.exit(1);fs.writeFileSync(f,n)' "$DB_ID" \
    || die "could not write database_id into wrangler.jsonc"
  echo "wrangler.jsonc updated with the database id. Commit that change."
fi

say "Building"
npm run build

say "Applying migrations to the remote database"
$W d1 migrations apply "$NAME" --remote

say "Deploying the Worker"
OUT=$($W deploy 2>&1) || { printf '%s\n' "$OUT"; die "wrangler deploy failed"; }
URL=$(printf '%s' "$OUT" | grep -oE 'https://[A-Za-z0-9.-]+\.workers\.dev' | head -1)
[ -n "$URL" ] || { printf '%s\n' "$OUT"; die "deployed, but no workers.dev URL was found in the output"; }
echo "deployed to $URL"

say "Session secret"
if $W secret list 2>/dev/null | grep -q '"SESSION_SECRET"'; then
  echo "SESSION_SECRET is already set; left alone"
else
  # Generated here and piped straight to wrangler: the value is never echoed, stored in a file or passed as an argument.
  node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))' | $W secret put SESSION_SECRET >/dev/null
  sleep 30 # a new secret is a new version: let it reach every edge before the route checks
  echo "SESSION_SECRET was absent; a new random one is set"
fi
echo "ANTHROPIC_API_KEY is not touched by this script. Without it the app stays in recorded mode."

say "Checking the deployment"
FAIL=0
check() { # path, expected status
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$URL$1" || echo 000)
  printf '%-28s %s (expected %s)\n' "$1" "$code" "$2"
  [ "$code" = "$2" ] || FAIL=1
}
sleep 3
check "/" 200
check "/season" 200
check "/no-such-page-$(date +%s)" 404
check "/api/session" 401
[ "$FAIL" = 0 ] || die "one or more checks did not return the expected status"
echo
echo "Done. Next, by hand: run the demo journey at $URL on a phone, download the CSV and ICS, and record the URL."
