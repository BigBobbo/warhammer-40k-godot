#!/usr/bin/env bash
# Smoke check of a running relay server: the API and the four web apps are served (/game/ since 2026-12-25).
#
#   bash server/tests/smoke.sh BASE                  e.g. https://warhammer-40k-godot.fly.dev
#   EXPECT_VERSION=1.227.1 bash server/tests/smoke.sh BASE
#
# Used after every production deploy (.github/workflows/deploy-server.yml: a failure rolls the
# image back) and against a local relay in CI (.github/workflows/web-ci.yml, job "smoke").
# EXPECT_VERSION (optional) is the changelog head (40k/data/version_history.json releases[0]);
# when set, each app's service worker must carry exactly that cache name, which catches a stale
# image or a wrong static root. See .llm/phase0-workspace-design.md §5.6.
#
# Prints one "ok"/"FAIL" line per check and exits 1 if any check failed.
# S3 added the checks for HEAD, the 404 for a missing asset and the builder fallback for a missing
# route. From S6 (terrain; S7 adds calc) a moved app's sw.js must be the GENERATED one (its SHELL
# lists hashed './assets/' files; the hand-written legacy sw.js never does): proof that the server
# serves web/dist and not a leftover server/public copy (A13). From S8 the builder page (/) must load
# a hashed /assets/ entry script (the built Army Builder), and the legacy tree is gone.
set -u

BASE="${1:?usage: smoke.sh BASE_URL   (EXPECT_VERSION=x.y.z optional)}"
BASE="${BASE%/}"
EXPECT_VERSION="${EXPECT_VERSION:-}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fails=0
pass() { echo "ok   $*"; }
fail() { echo "FAIL $*"; fails=$((fails + 1)); }

# fetch PATH -> sets CODE, CTYPE, LOCATION; body in $tmp/body. Does not follow redirects.
# --retry covers a cold-starting machine (connection refused / 5xx from the proxy).
fetch() {
  : > "$tmp/body"; : > "$tmp/head"
  CODE="$(curl -sS --compressed --max-time 20 --retry 3 --retry-delay 3 --retry-connrefused \
    -o "$tmp/body" -D "$tmp/head" -w '%{http_code}' "$BASE$1" 2>"$tmp/err")" || CODE="000"
  CTYPE="$(grep -i '^content-type:' "$tmp/head" | tail -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//')"
  LOCATION="$(grep -i '^location:' "$tmp/head" | tail -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//')"
  if [ "$CODE" = "000" ]; then echo "     curl: $(head -c 300 "$tmp/err")"; fi
}

body_has() { grep -qF -- "$1" "$tmp/body"; }

# head_req PATH -> HEAD request (curl -I); sets CODE and CTYPE. That no body follows the headers is
# asserted on the raw socket by server/tests/static.test.mjs.
head_req() {
  : > "$tmp/body"; : > "$tmp/head"
  CODE="$(curl -sS -I --max-time 20 --retry 3 --retry-delay 3 --retry-connrefused \
    -o "$tmp/body" -D "$tmp/head" -w '%{http_code}' "$BASE$1" 2>"$tmp/err")" || CODE="000"
  CTYPE="$(grep -i '^content-type:' "$tmp/head" | tail -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//')"
  if [ "$CODE" = "000" ]; then echo "     curl: $(head -c 300 "$tmp/err")"; fi
}

echo "smoke: $BASE${EXPECT_VERSION:+ (expect version $EXPECT_VERSION)}"

# 1. API
fetch /api/health
if [ "$CODE" = 200 ] && body_has '"status":"ok"'; then pass "/api/health 200 status ok"
else
  fail "/api/health: HTTP $CODE, body: $(head -c 200 "$tmp/body")"
  # Not up: stop here instead of waiting out the retries of every other check (the deploy
  # workflow retries the whole script).
  echo "smoke: server not healthy at $BASE; other checks skipped"
  exit 1
fi

# 2. The three apps are HTML pages
for p in / /calc/ /terrain/ /game/; do
  fetch "$p"
  if [ "$CODE" = 200 ] && [[ "$CTYPE" == text/html* ]]; then pass "$p 200 $CTYPE"
  else fail "$p: HTTP $CODE, content-type '$CTYPE'"; fi
  if [ "$p" = / ]; then
    if body_has 'href="/calc/"' && body_has 'href="/terrain/"'; then pass "/ links /calc/ and /terrain/"
    else fail "/ does not link both /calc/ and /terrain/"; fi
    # Phase 0 S8: the Army Builder is built too; its page loads a hashed entry script from /assets/ (the legacy
    # page imported /js/builder/main.js): proof that / is served from web/dist.
    if body_has 'src="/assets/'; then pass "/ is the built Army Builder (hashed /assets/ entry script): served from web/dist"
    else fail "/ loads no /assets/ script: not the built Army Builder (a stale image or static root?)"; fi
  fi
  if [ "$p" = /game/ ]; then
    if body_has '<title>Warhammer 40,000 — Game</title>' && body_has 'src="/game/assets/'; then pass "/game/ is the built game app (hashed /game/assets/ entry script)"
    else fail "/game/ is not the built game app (the Army Builder fallback? the image left web/apps/game out)"; fi
    game_entry="$(grep -oE 'src="/game/assets/[^"]+\.js"' "$tmp/body" | head -1 | sed -e 's/^src="//' -e 's/"$//')"
  fi
done

# 2b. The game bundles the Godot army lists (40k/armies/*.json via import.meta.glob): an image built
# without them serves a game whose New game form has empty army lists (found 2026-12-25). The entry
# script must name the Orks and Custodes lists, and they must be served as JSON.
if [ -n "${game_entry:-}" ]; then
  fetch "$game_entry"
  armies="$(grep -oE '/game/assets/(orks|adeptus_custodes)-[A-Za-z0-9_-]+\.json' "$tmp/body" | sort -u)"
  for a in orks adeptus_custodes; do
    url="$(printf '%s\n' "$armies" | grep -m1 "/$a-" || true)"
    if [ -z "$url" ]; then fail "/game/ entry script names no $a army list (the image left 40k/armies out?)"; continue; fi
    fetch "$url"
    if [ "$CODE" = 200 ] && body_has '"units"'; then pass "$url 200 (the game's $a army list)"
    else fail "$url: HTTP $CODE, no \"units\" in the body"; fi
  done
else
  fail "/game/ has no hashed entry script to check for the army lists"
fi

# 3. The bare app paths redirect to the trailing-slash URL (the SW scope)
for app in calc terrain game; do
  fetch "/$app"
  if [ "$CODE" = 301 ] && [[ "$LOCATION" == */$app/ ]]; then pass "/$app 301 -> $LOCATION"
  else fail "/$app: HTTP $CODE, Location '$LOCATION' (want 301 -> /$app/)"; fi
done

# 4. Service workers: served as JavaScript, with this app's cache name (and the release, if given)
for app in calc terrain game; do
  fetch "/$app/sw.js"
  if [ "$CODE" = 200 ] && [[ "$CTYPE" == *javascript* ]]; then pass "/$app/sw.js 200 $CTYPE"
  else fail "/$app/sw.js: HTTP $CODE, content-type '$CTYPE'"; fi
  if body_has "w40k-$app-"; then pass "/$app/sw.js has cache prefix w40k-$app-"
  else fail "/$app/sw.js has no 'w40k-$app-' cache name"; fi
  if [ -n "$EXPECT_VERSION" ]; then
    if body_has "w40k-$app-$EXPECT_VERSION'"; then pass "/$app/sw.js cache is w40k-$app-$EXPECT_VERSION"
    else fail "/$app/sw.js cache is not w40k-$app-$EXPECT_VERSION (found: $(grep -o "w40k-$app-[0-9A-Za-z.+-]*'" "$tmp/body" | head -1))"; fi
  fi
done
# The moved apps (Phase 0: terrain from S6, calc from S7) serve the generated service worker.
for app in terrain calc game; do
  fetch "/$app/sw.js"
  if body_has "'./assets/"; then pass "/$app/sw.js is the generated one (SHELL lists ./assets/ files): served from web/dist"
  else fail "/$app/sw.js lists no './assets/' file: not the generated service worker (a stale image or static root?)"; fi
done

# 5. Other files the apps need
for p in /calc/manifest.webmanifest /js/parser.js /js/vendor/three-LICENSE.txt; do
  fetch "$p"
  if [ "$CODE" = 200 ] && [ -s "$tmp/body" ]; then pass "$p 200"
  else fail "$p: HTTP $CODE"; fi
done

# 6. Misses and HEAD (Phase 0 S3): a missing asset-like URL is a 404 (not the builder HTML, which a
#    service worker could cache under a .js URL); a missing route still gets the builder page; HEAD
#    answers like GET without a body (it was 405).
for p in /js/nope.mjs /calc/assets/nope-12345678.js; do
  fetch "$p"
  if [ "$CODE" = 404 ]; then pass "$p 404 ($CTYPE)"
  else fail "$p: HTTP $CODE, content-type '$CTYPE' (want 404 for a missing asset)"; fi
done
fetch /nope
if [ "$CODE" = 200 ] && [[ "$CTYPE" == text/html* ]] && body_has 'Army Builder'; then pass "/nope 200 builder page (route fallback)"
else fail "/nope: HTTP $CODE, content-type '$CTYPE' (want 200 with the Army Builder page)"; fi
for p in / /calc/sw.js; do
  head_req "$p"
  if [ "$CODE" = 200 ] && [ -n "$CTYPE" ]; then pass "HEAD $p 200 $CTYPE"
  else fail "HEAD $p: HTTP $CODE, content-type '$CTYPE' (want 200, as GET)"; fi
done
head_req /js/nope.mjs
if [ "$CODE" = 404 ]; then pass "HEAD /js/nope.mjs 404"
else fail "HEAD /js/nope.mjs: HTTP $CODE (want 404)"; fi

if [ "$fails" -gt 0 ]; then echo "smoke: $fails check(s) FAILED against $BASE"; exit 1; fi
echo "smoke: all checks passed against $BASE"
