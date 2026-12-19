#!/bin/bash
# Explicit opt-in to a temporary internet link. The regular launcher is LAN only.
set -eu
cd "$(dirname "$0")"
exec /bin/bash ./Yuntu.command --share
