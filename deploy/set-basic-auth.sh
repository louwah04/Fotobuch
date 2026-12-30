#!/usr/bin/env bash
# Set initial page-login passwords for the seeded accounts (scrypt hashes).
# There is no HTTP Basic Auth prompt: the app serves its own login form.
# New users are seeded on first start from INITIAL_ADMIN_* and optional INITIAL_EDITOR_*.
# This script is for existing deployments and requires --force-reset because it
# overwrites passwords, revokes all sessions and clears the first-login state.
set -euo pipefail

NS="${NAMESPACE:-fotobuch}"
DEPLOYMENT="${DEPLOYMENT:-fotobuch}"
APP_CONTAINER="${APP_CONTAINER:-app}"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"

if [ "${1:-}" != "--force-reset" ]; then
  STATE="$(kubectl -n "$NS" exec "deploy/$DEPLOYMENT" -c "$APP_CONTAINER" -- node --input-type=module -e "import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync('/data/fotobuch.sqlite'); console.log(db.prepare('SELECT username,must_change_password FROM users ORDER BY id').all().map(r=>r.username+':'+r.must_change_password).join(', ')); db.close();" 2>/dev/null || true)"
  echo "Aborted: this script would overwrite passwords, revoke sessions and reset first-login state." >&2
  echo "Current users: ${STATE:-unknown}" >&2
  echo "If you really want this, invoke it explicitly with --force-reset:" >&2
  echo "  bash $0 --force-reset" >&2
  exit 1
fi

ADMIN_USER="${INITIAL_ADMIN_USER:-admin}"
EDITOR_USER="${INITIAL_EDITOR_USER:-}"

validate_pw() {
  local label="$1" p="$2"
  if [ "${#p}" -lt 12 ] || [[ ! "$p" =~ [a-z] ]] || [[ ! "$p" =~ [A-Z] ]] || [[ ! "$p" =~ [0-9] ]] || [[ ! "$p" =~ [^A-Za-z0-9] ]]; then
    echo "Password for ${label} is too weak: use at least 12 characters with upper- and lowercase letters, a digit and a symbol." >&2
    return 1
  fi
  if [[ "$p" == *$'\n'* || "$p" == *$'\t'* ]]; then
    echo "Password for ${label} must not contain tabs or newlines." >&2
    return 1
  fi
}

readpw() {
  local user="$1" env_name="$2" p1 p2
  if [ -n "${!env_name:-}" ]; then
    p1="${!env_name}"
    validate_pw "$user" "$p1"
    printf '%s' "$p1"
    return 0
  fi
  while true; do
    read -r -s -p "Initial password for ${user} (min. 12 chars, upper/lower/digit/symbol): " p1 >&2; echo >&2
    read -r -s -p "Repeat password: " p2 >&2; echo >&2
    if [ "$p1" != "$p2" ]; then echo "Passwords do not match." >&2; continue; fi
    if validate_pw "$user" "$p1"; then printf '%s' "$p1"; return 0; fi
  done
}

# Usernames are restricted to the same characters the app accepts when seeding.
ADMIN_USER="$(printf '%s' "$ADMIN_USER" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9._-')"
if [ -z "$ADMIN_USER" ]; then echo "INITIAL_ADMIN_USER is empty or invalid." >&2; exit 1; fi
if [ -n "$EDITOR_USER" ]; then
  EDITOR_USER="$(printf '%s' "$EDITOR_USER" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9._-')"
  if [ -z "$EDITOR_USER" ] || [ "$EDITOR_USER" = "$ADMIN_USER" ]; then
    echo "INITIAL_EDITOR_USER is invalid or equals INITIAL_ADMIN_USER." >&2; exit 1
  fi
fi

ADMIN_PW="$(readpw "$ADMIN_USER" INITIAL_ADMIN_PASSWORD)"
if [ -n "$EDITOR_USER" ]; then
  EDITOR_PW="$(readpw "$EDITOR_USER" INITIAL_EDITOR_PASSWORD)"
else
  EDITOR_PW=""
fi

{
  printf 'admin\t%s\t%s\n' "$ADMIN_USER" "$ADMIN_PW"
  if [ -n "$EDITOR_USER" ]; then printf 'editor\t%s\t%s\n' "$EDITOR_USER" "$EDITOR_PW"; fi
} | kubectl -n "$NS" exec -i "deploy/$DEPLOYMENT" -c "$APP_CONTAINER" -- node --input-type=module -e '
import fs from "node:fs";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const rows = fs.readFileSync(0, "utf8").split(/\r?\n/).filter(Boolean).map((line) => {
  const [role, username, ...rest] = line.split("\t");
  return { role, username, password: rest.join("\t") };
});
const hash = (p) => {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(p), salt, 64, { N: 16384, r: 8, p: 1 });
  return "scrypt$" + salt.toString("hex") + "$" + h.toString("hex");
};
const db = new DatabaseSync("/data/fotobuch.sqlite");
db.exec("PRAGMA busy_timeout=8000");
const insert = db.prepare("INSERT INTO users (username, display_name, role, password_hash, must_change_password, created_at) VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash, must_change_password = 1");
const now = new Date().toISOString();
for (const r of rows) insert.run(r.username, r.username, r.role, hash(r.password), now);
db.prepare("DELETE FROM sessions").run();
db.close();
' >/dev/null
unset ADMIN_PW EDITOR_PW

kubectl -n "$NS" exec "deploy/$DEPLOYMENT" -c "$APP_CONTAINER" -- rm -f /data/guard/bans.json /data/guard/bans.json.tmp >/dev/null 2>&1 || true
kubectl -n "$NS" rollout restart "deploy/$DEPLOYMENT" >/dev/null
kubectl -n "$NS" rollout status "deploy/$DEPLOYMENT" --timeout=90s >/dev/null
echo "Page-login passwords updated. A new password must be chosen on first login."
