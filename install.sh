#!/usr/bin/env bash
set -euo pipefail

PLUGIN_ID="agy-powertools-mods-hy-memory"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/${PLUGIN_ID}"

mkdir -p "${TARGET_DIR}"

for item in plugin.json package.json mcp_config.json hooks.json LICENSE README.md assets bridge lib rules scripts sidecars skills; do
  if [ -e "${SRC_DIR}/${item}" ]; then
    rm -rf "${TARGET_DIR:?}/${item}"
    cp -R "${SRC_DIR}/${item}" "${TARGET_DIR}/${item}"
  fi
done

chmod +x "${TARGET_DIR}/scripts/hook-runner.mjs" "${TARGET_DIR}/scripts/mcp-server.mjs" 2>/dev/null || true

echo "Installed ${PLUGIN_ID} to ${TARGET_DIR}"
echo "Open Antigravity -> Plugins -> Hy-Memory for Antigravity to enable it."
