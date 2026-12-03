#!/usr/bin/env bash
# Runs every test group, then writes TESTS.md (and updates TESTS-DETAILS.md)
# and the galleries of all runs:
#
#   1. config.json on WebGL2 and on WebGPU
#   2. webxr.json in an OpenXR session on WebGL2 and on WebGPU (needs the
#      runtime's service running, Monado by default; skipped otherwise)
#   3. npm run babylon:tests-md
#   4. npm run babylon:gallery -- --no-open: out/babylon-vis/<run>/gallery.html
#      and out/babylon-vis/index.html, static files nothing has to serve
#
# Usage: scripts/test-all.sh [--local] [--online] [--no-xr]   (npm run test:all -- ...)
#   --local    run on local builds of the node-openxr packages
#              (scripts/platform-local.sh use), and put the installed ones back after
#   --online   XR_NET=auto: fetch what the mirror lacks (default offline, from the
#              mirror and ../xr-babylonjs-verify-assets)
#   --no-xr    skip the two XR groups
#   WORKERS_GL, WORKERS_GPU: worker processes (default 6 and 4)
#
# A group whose tests fail doesn't stop the others; the exit code is 1 if any
# group had an unexpected failure (see tests/babylon/known-failures.json).
set -uo pipefail
cd "$(dirname "$0")/.."

local_builds=0
xr=1
export XR_NET="${XR_NET:-offline}"
for arg in "$@"; do
  case "$arg" in
    --local) local_builds=1 ;;
    --online) XR_NET=auto ;;
    --no-xr) xr=0 ;;
    *) echo "usage: scripts/test-all.sh [--local] [--online] [--no-xr]" >&2; exit 2 ;;
  esac
done

if [[ $local_builds == 1 ]]; then
  scripts/platform-local.sh use || exit 2
  trap 'scripts/platform-local.sh restore' EXIT
fi

status=0
group() {
  local name="$1"; shift
  echo "== $name"
  npm run --silent test:babylon-vis -- "$@" || status=1
}

group WebGL2 --workers "${WORKERS_GL:-6}"
group WebGPU --engine webgpu --workers "${WORKERS_GPU:-4}"
if [[ $xr == 1 ]]; then
  if pgrep -x monado-service >/dev/null || [[ -n "${XR_RUNTIME_JSON:-}" ]]; then
    group WebGL2XR --list webxr --xr --timeout 180
    group WebGPUXR --engine webgpu --list webxr --xr --timeout 180
  else
    echo "== XR groups skipped: no monado-service running and no XR_RUNTIME_JSON (start Monado, or pass --no-xr)"
  fi
fi

echo "== TESTS.md"
npm run --silent babylon:tests-md || status=1
echo "== galleries"
npm run --silent babylon:gallery -- --no-open || status=1
exit $status
