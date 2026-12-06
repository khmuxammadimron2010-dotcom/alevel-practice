#!/usr/bin/env bash
# Nightly backup of the LIVE database into one private file, keeping only the newest 14.
#
# It uses scripts/db-export.mjs, which ONLY READS the database (nothing in it is ever changed).
# It never reads .env and never prints the database address (only db-export's host name line).
# Nothing here is run by the app or by the tests; you start it yourself (see README, "Nightly backups").
#
# Settings (environment variables, set in the cron line or in your shell, never in a file in the repo):
#   SOURCE_DATABASE_URL     required. The database to copy FROM (for Railway: the PUBLIC address).
#   SOURCE_DATABASE_SSL     set to 1 for Railway's public address.
#   BACKUP_DIR              where the files go. Default: backups/ inside this project (git- and railway-ignored).
#   BACKUP_KEEP             how many backups to keep. Default 14.
#   BACKUP_GPG_RECIPIENT    optional. If set, each backup is encrypted for that gpg key and the plain file is deleted.
#
# WARNING: a backup holds students' names, emails, password hashes and answers (personal data).
# Keep it private, store it encrypted, never commit it, never upload it, never email it.
set -euo pipefail
umask 077 # new files and folders are readable by you only

cd "$(dirname "$0")/.." # the project folder, so "node scripts/db-export.mjs" always works

if [ -z "${SOURCE_DATABASE_URL:-}" ]; then
  echo "backup: SOURCE_DATABASE_URL is not set. Nothing was done." >&2
  exit 1
fi

DIR="${BACKUP_DIR:-backups}"
KEEP="${BACKUP_KEEP:-14}"
case "$KEEP" in '' | *[!0-9]* | 0) echo "backup: BACKUP_KEEP must be a whole number of 1 or more." >&2; exit 1 ;; esac

mkdir -p "$DIR"
chmod 700 "$DIR"

STAMP="$(date -u +%Y-%m-%dT%H-%M-%S)"
FILE="$DIR/alevel-all-$STAMP.json"

# 1. Export (read-only). If it fails, remove any half-written file so a broken backup is never kept.
if ! node scripts/db-export.mjs all "$FILE"; then
  rm -f "$FILE"
  echo "backup: the export FAILED. Older backups were left untouched." >&2
  exit 1
fi
[ -s "$FILE" ] || { rm -f "$FILE"; echo "backup: the file is empty, so it was removed." >&2; exit 1; }

# 2. Optional encryption (public-key, so no password sits in the cron line).
if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
  gpg --batch --yes --trust-model always --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output "$FILE.gpg" "$FILE"
  rm -f "$FILE"
  FILE="$FILE.gpg"
fi
echo "backup: saved $FILE"

# 3. Retention: keep the newest $KEEP of OUR files (alevel-all-*), delete the older ones. Nothing else is touched.
{ ls -1t "$DIR"/alevel-all-*.json "$DIR"/alevel-all-*.json.gpg 2>/dev/null || true; } | tail -n +"$((KEEP + 1))" | while IFS= read -r old; do
  rm -f -- "$old"
  echo "backup: removed old backup $old"
done
