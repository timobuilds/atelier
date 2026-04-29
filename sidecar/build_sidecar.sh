#!/usr/bin/env bash
# Build a self-contained sidecar bundle at sidecar/dist/.
# This produces a relocatable Python 3.12 venv with every runtime dep installed
# plus the atelier_sidecar package, so the Electron app can ship it inside
# Contents/Resources/sidecar/ and spawn it without requiring Python on the host.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DIST="$SCRIPT_DIR/dist"
VENV="$DIST/venv"

echo "==> Cleaning $DIST"
rm -rf "$DIST"
mkdir -p "$DIST"

echo "==> Creating relocatable Python 3.12 venv"
uv venv --python 3.12 --relocatable --seed "$VENV"

echo "==> Exporting runtime deps from project lock"
REQS="$DIST/requirements.txt"
( cd "$SCRIPT_DIR" && uv export --frozen --no-hashes --no-emit-project --format requirements-txt -o "$REQS" )

echo "==> Installing runtime deps into bundled venv"
uv pip install --python "$VENV/bin/python" --requirement "$REQS"

echo "==> Installing atelier_sidecar package itself"
uv pip install --python "$VENV/bin/python" --no-deps "$SCRIPT_DIR"

echo "==> Smoke test: bundled python imports atelier_sidecar"
"$VENV/bin/python" -c "import atelier_sidecar; print('atelier_sidecar', atelier_sidecar.__version__)"

echo "==> Smoke test: --help"
"$VENV/bin/python" -m atelier_sidecar --help >/dev/null

echo "==> Bundle size"
du -sh "$VENV"

echo "==> Done. Bundle at $VENV"
