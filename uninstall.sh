#!/usr/bin/env bash
set -euo pipefail

PLUGIN_ID="agy-powertools-mods-hy-memory"
TARGET_DIR="${HOME}/.gemini/config/plugins/${PLUGIN_ID}"
DATA_DIR="${HOME}/.gemini/antigravity/plugin_data/${PLUGIN_ID}"

if [ -d "${TARGET_DIR}" ]; then
  rm -rf "${TARGET_DIR}"
  echo "Removed plugin directory: ${TARGET_DIR}"
else
  echo "Plugin directory not found: ${TARGET_DIR}"
fi

if [ "${1:-}" = "--purge-data" ]; then
  if [ -d "${DATA_DIR}" ]; then
    rm -rf "${DATA_DIR}"
    echo "Purged plugin data directory: ${DATA_DIR}"
  fi
else
  echo "Plugin data preserved at: ${DATA_DIR} (pass --purge-data to remove it)."
fi
