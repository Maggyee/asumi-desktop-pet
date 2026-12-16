#!/usr/bin/env bash
# Explicit, one-time local registration. The pet itself never runs this script.
set -euo pipefail
client="${1:-}"
if [[ "$client" != codex && "$client" != agy ]]; then
  echo '用法  bash scripts/setup-pet-mcp.sh codex 或 bash scripts/setup-pet-mcp.sh agy' >&2
  exit 2
fi
entry="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/pet-mcp.mjs"
node_bin="$(command -v node || mise which node || true)"
if [[ ! -x "$node_bin" || ! -f "$entry" ]]; then
  echo '请先安装 Node.js 并确认项目文件完整。' >&2
  exit 1
fi
if [[ "$client" == codex ]]; then
  codex mcp add asumi-pet -- "$node_bin" "$entry"
else
  agy mcp add --type stdio asumi-pet "$node_bin" "$entry"
fi
echo "已为 $client 登记桌宠工具。请在桌宠设置的隐私页开启联动，然后重新打开助手。"
