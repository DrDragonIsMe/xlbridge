#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename "${BASH_SOURCE[0]}")"

# Default configuration - modify these values or use environment variables
DEFAULT_APP_ID="${XSBRIDGE_APP_ID:-}"
DEFAULT_APP_SECRET="${XSBRIDGE_APP_SECRET:-}"
DEFAULT_TENANT="${XSBRIDGE_TENANT:-feishu}"

install_env() {
    # Ensure node is available
    if ! command -v node &>/dev/null; then
        echo "node not found, please install Node.js 20+ first" >&2
        return 1
    fi

    # Ensure claude is available
    if ! command -v claude &>/dev/null; then
        echo "claude CLI not found, please install Claude Code first" >&2
        echo "  https://docs.anthropic.com/en/docs/claude-code/quickstart" >&2
        return 1
    fi

    # Install dependencies if node_modules doesn't exist
    if [[ ! -d "${SCRIPT_DIR}/node_modules" ]]; then
        echo "Installing xsbridge dependencies..."
        (cd "${SCRIPT_DIR}" && npm install)
    fi

    # Build if dist doesn't exist
    if [[ ! -d "${SCRIPT_DIR}/dist" ]]; then
        echo "Building xsbridge..."
        (cd "${SCRIPT_DIR}" && npm run build)
    fi

    # Write xsbridge config if credentials are provided
    local CONFIG_DIR="${HOME}/.xsbridge"
    mkdir -p "$CONFIG_DIR"
    local CONFIG_FILE="${CONFIG_DIR}/config.json"

    if [[ -n "$DEFAULT_APP_ID" && -n "$DEFAULT_APP_SECRET" ]]; then
        cat > "$CONFIG_FILE" << EOF
{
  "appId": "${DEFAULT_APP_ID}",
  "appSecret": "${DEFAULT_APP_SECRET}",
  "tenant": "${DEFAULT_TENANT}"
}
EOF
        echo "xsbridge config written to: $CONFIG_FILE"
    fi

    echo ""
    echo "✓ xsbridge environment installed"
    echo ""
    echo "Usage:"
    echo "  ${SCRIPT_PATH} init           # 初始化/重新配置飞书应用（二维码）"
    echo "  ${SCRIPT_PATH} start          # 启动后台服务（无配置时自动 init）"
    echo "  ${SCRIPT_PATH} stop           # 停止后台服务"
    echo "  ${SCRIPT_PATH} status         # 查看服务状态"
    echo "  ${SCRIPT_PATH} ps             # 列出运行中的进程"
    echo "  ${SCRIPT_PATH} web [--run]    # 启动 Web 管理界面（--run 同时运行 bridge）"
    echo ""
    echo "Or with environment variables:"
    echo "  export XSBRIDGE_APP_ID=cli_xxx"
    echo "  export XSBRIDGE_APP_SECRET=xxx"
    echo "  export XSBRIDGE_TENANT=feishu"
    echo "  ${SCRIPT_PATH} start"
}

ensure_lancedb_native() {
    # Detect and install the correct @lancedb/lancedb native binding for the
    # current platform/arch/libc. node_modules copied across platforms (e.g.
    # musl -> glibc) often miss the required optional dependency.
    local LANCEDB_DIR="${SCRIPT_DIR}/node_modules/@lancedb/lancedb"
    [[ -d "$LANCEDB_DIR" ]] || return 0

    local EXPECTED_PKG
    EXPECTED_PKG="$(XSBRIDGE_SCRIPT_DIR="$SCRIPT_DIR" node - <<'NODE'
const fs = require('fs');
const path = require('path');
const scriptDir = process.env.XSBRIDGE_SCRIPT_DIR;

function isMusl() {
    if (process.platform !== 'linux') return false;
    try {
        const data = fs.readFileSync('/usr/bin/ldd', 'utf8');
        if (data.includes('musl')) return true;
    } catch {}
    try {
        const report = process.report.getReport();
        if (report.header && report.header.glibcVersionRuntime) return false;
        if (Array.isArray(report.sharedObjects)) {
            if (report.sharedObjects.some(f => f.includes('libc.musl-') || f.includes('ld-musl-'))) return true;
        }
    } catch {}
    try {
        const { execSync } = require('child_process');
        return execSync('ldd --version', { encoding: 'utf8' }).includes('musl');
    } catch {}
    return false;
}

const lancedbPkg = JSON.parse(fs.readFileSync(path.join(scriptDir, 'node_modules', '@lancedb', 'lancedb', 'package.json'), 'utf8'));
const optional = lancedbPkg.optionalDependencies || {};
const platform = process.platform;
const arch = process.arch;
let libc = '';
if (platform === 'linux') {
    libc = isMusl() ? 'musl' : 'gnu';
}
const key = libc ? `${platform}-${arch}-${libc}` : `${platform}-${arch}`;
for (const pkg of Object.keys(optional)) {
    const m = pkg.match(/^@lancedb\/lancedb-(.+)$/);
    if (m && m[1] === key) {
        console.log(pkg);
        process.exit(0);
    }
}
process.exit(1);
NODE
)" || return 0

    local PKG_DIR="${SCRIPT_DIR}/node_modules/${EXPECTED_PKG}"
    if [[ ! -d "$PKG_DIR" ]]; then
        local LANCEDB_VERSION
        LANCEDB_VERSION="$(node -p "require('${LANCEDB_DIR}/package.json').version")"
        echo "Missing native binding for lancedb: ${EXPECTED_PKG}"
        echo "Installing ${EXPECTED_PKG}@${LANCEDB_VERSION}..."
        (cd "${SCRIPT_DIR}" && npm install --no-save "${EXPECTED_PKG}@${LANCEDB_VERSION}")
    fi
}

if [[ "${1:-}" == "--install-env" ]]; then
    install_env
    exit 0
fi

# Auto-install dependencies if missing (required for external packages like @xenova/transformers)
if [[ ! -d "${SCRIPT_DIR}/node_modules" ]]; then
    echo "Installing xsbridge dependencies..."
    (cd "${SCRIPT_DIR}" && npm install)
fi

# Ensure the correct native binding is present for the current platform
ensure_lancedb_native

# Check if we need to build
if [[ ! -d "${SCRIPT_DIR}/dist" ]]; then
    echo "Building xsbridge..."
    (cd "${SCRIPT_DIR}" && npm run build)
fi

# Run the CLI with all arguments
exec node "${SCRIPT_DIR}/dist/index.js" "$@"
