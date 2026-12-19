#!/bin/bash
# Double-click for a temporary LAN link. Explicit --domain/--cert/--key retain HTTPS.
set -eu
umask 077

fail() {
    printf '%s\n' "$1" >&2
    if [ -t 0 ]; then
        read -r -p '按回车键退出。' _ || true
    fi
    exit 1
}

[ "$(uname -s)" = Darwin ] || fail '请在 Mac 上运行 Yuntu.command。'
SSH_CONNECTION="${SSH_CONNECTION:-}"
[ -t 0 ] && [ -t 1 ] && [ -t 2 ] && [ -z "$SSH_CONNECTION${SSH_CLIENT:-}${SSH_TTY:-}" ] ||
    fail '请使用 Mac 本机终端。'
# Keep relative --cert and --key arguments relative to the caller's directory.
caller="$PWD"
cd "$(dirname "$0")" || fail '无法进入项目目录。'
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
unset PYTHONHOME PYTHONPATH
python=".venv/bin/python"
if [ ! -x "$python" ]; then
    [ ! -e .venv ] || fail '已有的 .venv 无法使用，请先检查 Python 环境。'
    for installer in python3 python3.14 python3.13 python3.12 python3.11; do
        if command -v "$installer" >/dev/null && "$installer" -I -c 'import sys; sys.exit(sys.version_info < (3, 11))'; then
            "$installer" -I -m venv .venv || fail '创建项目 Python 环境失败。'
            break
        fi
    done
fi
[ -x "$python" ] && "$python" -I -c 'import sys; sys.exit(sys.version_info < (3, 11) or sys.prefix == sys.base_prefix)' ||
    fail '需要 Python 3.11 或更新版本，并使用项目内的 .venv。'

if ! "$python" -I -c 'import cryptography, dotenv, fastapi, httpx, multipart, pydantic, uvicorn
from cryptography.hazmat.primitives.ciphers.aead import AESSIV' 2>/dev/null; then
    printf '%s\n' '正在为云途安装项目依赖，首次运行可能需要联网。'
    "$python" -I -m pip install --disable-pip-version-check --quiet -r requirements.txt ||
        fail '依赖安装失败，请检查网络和 Python 环境。'
fi
if ! "$python" -I -c 'from qrcode.image.svg import SvgPathFillImage
from importlib.metadata import version
raise SystemExit(version("qrcode") != "8.2")' 2>/dev/null; then
    "$python" -I -m pip install --disable-pip-version-check --quiet --retries 1 --timeout 5 \
        -r deploy/requirements-mac.txt 2>/dev/null ||
        printf '%s\n' '二维码组件暂时无法安装，可在手机上手动输入终端显示的网址。'
fi
YUNTU_LAUNCH_DIR="$caller" "$python" -B -m deploy.mac "$@" || fail '云途未能启动，请检查上方提示。'
