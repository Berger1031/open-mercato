#!/bin/sh
set -e

# Railway entrypoint script
# Runs as omuser (non-root). Initializes only the storage mount directory.
# Uses /app/apps/mercato/storage (mounted volume) for both
# file attachments and the init marker to avoid needing two volumes.

STORAGE_DIR="/app/apps/mercato/storage"
MARKER_FILE="${STORAGE_DIR}/.initialized"
RESEED_MARKER_FILE="${STORAGE_DIR}/.demo-reseed-token"
INIT_COMMAND="yarn mercato init"

sudo -n /usr/local/sbin/om-init-storage

# One-time demo data reload: set OM_RESEED_DEMO_TOKEN to any new value to drop the
# database and re-run initialization with example data. It runs once per value.
RESEED_TOKEN="${OM_RESEED_DEMO_TOKEN:-}"
if [ -n "${RESEED_TOKEN}" ] && [ "$(cat "${RESEED_MARKER_FILE}" 2>/dev/null)" != "${RESEED_TOKEN}" ]; then
  echo "Demo data reload requested: reinstalling database with example data..."
  rm -f "${MARKER_FILE}"
  INIT_COMMAND="yarn mercato init --reinstall"
fi

INIT_MARKER_FILE="${MARKER_FILE}" INIT_COMMAND="${INIT_COMMAND}" sh /app/docker/scripts/init-or-migrate.sh

if [ -n "${RESEED_TOKEN}" ]; then
  printf '%s' "${RESEED_TOKEN}" > "${RESEED_MARKER_FILE}"
fi

exec yarn start
