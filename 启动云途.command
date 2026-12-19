#!/bin/zsh
set -eu
cd "${0:A:h}"
export RBCC_OFFLINE=1 RBCC_AGENT_ENABLED=0 PYTHONDONTWRITEBYTECODE=1
export PIP_DISABLE_PIP_VERSION_CHECK=1
# Keep the full app on loopback. The standalone replay has no Python requirement.
function yuntu_open_replay() {
  echo "未找到适配的本地 Python 环境。请直接打开 frontend/dist/show.html 观看终评演示。"
  if [[ "${1:-}" != "--no-browser" ]]; then
    open "$PWD/frontend/dist/show.html"
  fi
  exit 1
}
if [[ ! -x .venv/bin/python ]] || ! .venv/bin/python -c 'import fastapi, shapely, uvicorn, cryptography, python_multipart, qrcode' 2>/dev/null; then
  python_path="/Library/Frameworks/Python.framework/Versions/3.13/bin/python3"
  if [[ ! -x "$python_path" ]]; then
    python_path="$(command -v python3.13 || command -v python3 || true)"
  fi
  if [[ -z "$python_path" ]]; then yuntu_open_replay "$@"; fi
  echo '正在从本地安装云途运行环境，首次启动可能需要几秒。'
  "$python_path" -m venv .venv || yuntu_open_replay "$@"
  .venv/bin/python -m pip install --quiet --no-index --find-links "$PWD/wheels" -r tools/requirements-mac-py313.txt || yuntu_open_replay "$@"
fi
echo '已启用本机离线模式。请保留此窗口，结束时按 Control + C。'
exec .venv/bin/python -m backend --port 38478 "$@"
