#!/usr/bin/env bash
# Runs this project against local builds of the node-openxr-* packages, to
# try platform fixes before they are released:
#
#   scripts/platform-local.sh use [dir]   build each package in the workspace
#                                         (default /code/sources/node-openxr, or
#                                         NODE_OPENXR_DIR) and copy its dist/ over
#                                         node_modules/@kirknock/<package>/dist/; and
#                                         node-openxr-dawn's dawn.node, as built (its
#                                         build takes long: npm run build there first)
#   scripts/platform-local.sh restore     put the installed files back
#   scripts/platform-local.sh status      which packages are local builds
#
# Only dist/ is copied, not linked: a linked package would resolve
# @babylonjs/core from the workspace, a second copy of Babylon that the
# platform's patches would not reach. The originals are kept in
# .cache/platform-installed/ until `restore` (or `npm ci`) replaces them.
# dawn.node is used only when the workspace's differs from the installed one.
set -euo pipefail
cd "$(dirname "$0")/.."

packages=(node-openxr-core node-openxr-webgl node-openxr-webgpu node-openxr-babylonjs)
backup=.cache/platform-installed
action="${1:-status}"
workspace="${2:-${NODE_OPENXR_DIR:-/code/sources/node-openxr}}"

case "$action" in
  use)
    for p in "${packages[@]}"; do
      [[ -d "$workspace/$p" ]] || { echo "platform-local: no $workspace/$p" >&2; exit 2; }
      (cd "$workspace/$p" && npm run build >/dev/null)
      installed="node_modules/@kirknock/$p"
      if [[ ! -d "$backup/$p" ]]; then
        mkdir -p "$backup/$p"
        cp -a "$installed/dist" "$backup/$p/dist"
      fi
      rm -rf "$installed/dist"
      cp -a "$workspace/$p/dist" "$installed/dist"
      echo "platform-local: $p <- $workspace/$p ($(git -C "$workspace/$p" rev-parse --short HEAD)$(git -C "$workspace/$p" diff --quiet || echo "+changes"))"
    done
    dawn="$workspace/node-openxr-dawn/dawn.node"
    installed=node_modules/@kirknock/node-openxr-dawn/dawn.node
    if [[ -f "$dawn" ]] && ! cmp -s "$dawn" "$installed" && ! cmp -s "$dawn" "$backup/node-openxr-dawn/dawn.node"; then
      if [[ ! -f "$backup/node-openxr-dawn/dawn.node" ]]; then
        mkdir -p "$backup/node-openxr-dawn"
        cp -a "$installed" "$backup/node-openxr-dawn/dawn.node"
      fi
      cp -a "$dawn" "$installed"
      echo "platform-local: node-openxr-dawn <- $dawn ($(git -C "$workspace/node-openxr-dawn" rev-parse --short HEAD)$(git -C "$workspace/node-openxr-dawn" diff --quiet || echo "+changes"))"
    fi
    ;;
  restore)
    for p in "${packages[@]}"; do
      if [[ -d "$backup/$p/dist" ]]; then
        rm -rf "node_modules/@kirknock/$p/dist"
        cp -a "$backup/$p/dist" "node_modules/@kirknock/$p/dist"
        rm -rf "${backup:?}/$p"
        echo "platform-local: $p restored"
      fi
    done
    if [[ -f "$backup/node-openxr-dawn/dawn.node" ]]; then
      cp -a "$backup/node-openxr-dawn/dawn.node" node_modules/@kirknock/node-openxr-dawn/dawn.node
      rm -rf "${backup:?}/node-openxr-dawn"
      echo "platform-local: node-openxr-dawn restored"
    fi
    ;;
  status)
    for p in "${packages[@]}" node-openxr-dawn; do
      if [[ -d "$backup/$p" ]]; then echo "$p: local build"; else echo "$p: installed $(node -p "require('./node_modules/@kirknock/$p/package.json').version")"; fi
    done
    ;;
  *)
    echo "usage: scripts/platform-local.sh use [workspace] | restore | status" >&2
    exit 2
    ;;
esac
