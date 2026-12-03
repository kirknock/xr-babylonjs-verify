#!/usr/bin/env bash
# Extracts Babylon.js's visualization test data from a local Babylon.js
# checkout into .cache/babylon-tests/<ref>/ (tests/babylon/ runs it):
#
#   packages/tools/tests/test/visualization/   config.json, webxr.json, ReferenceImages/
#   packages/tools/tests/test/playwright/visualizationPlaywright.utils.ts
#                                              the browser harness tests/babylon/ ports
#   packages/tools/babylonServer/public/        the decoders (Draco, KTX2, Basis, meshopt),
#                                              glslang/twgsl and Havok, as the test server serves them
#   packages/tools/playground/public/textures/JbvoYlB.png
#                                              Babylon's copy of an imgur image a test loads
#                                              (tests/babylon/stand-ins.ts)
#
# Which data: --ref (or BABYLON_REF), a tag, branch or commit of the checkout's
# origin, or "worktree" for the checkout's files as they are (local edits
# included). The default is the tag of the @babylonjs/core version this project
# pins (9.33.2), so the tests match the code that runs. A ref the checkout
# doesn't have is fetched alone (depth 1), which works in a shallow clone and
# adds that one ref. Nothing is built, and the checkout's working tree is not touched.
#
# Usage: scripts/babylon-tests-fetch.sh [--checkout DIR] [--ref REF]
#   --checkout  the Babylon.js checkout (BABYLON_CHECKOUT, default /code/playground/Babylon.js)
#   --ref       what to extract (BABYLON_REF, default the pinned version's tag)
# The runner reads .cache/babylon-tests/<BABYLON_REF or the version>/: set the
# same BABYLON_REF when running a ref other than the default.
set -euo pipefail
cd "$(dirname "$0")/.."

checkout="${BABYLON_CHECKOUT:-/code/playground/Babylon.js}"
version="$(node -p 'require("./node_modules/@babylonjs/core/package.json").version')"
ref="${BABYLON_REF:-$version}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --checkout) checkout="$2"; shift 2 ;;
    --ref) ref="$2"; shift 2 ;;
    -h|--help) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "babylon-tests-fetch: unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done
[[ -d "$checkout/.git" ]] || { echo "babylon-tests-fetch: $checkout is not a git checkout of Babylon.js" >&2; exit 2; }

dest=".cache/babylon-tests/${ref//\//_}"
paths=(
  packages/tools/tests/test/visualization
  packages/tools/tests/test/playwright/visualizationPlaywright.utils.ts
  packages/tools/babylonServer/public
  packages/tools/playground/public/textures/JbvoYlB.png
)
rm -rf "$dest"
mkdir -p "$dest"

if [[ "$ref" == "worktree" ]]; then
  for p in "${paths[@]}"; do
    mkdir -p "$dest/$(dirname "$p")"
    cp -r "$checkout/$p" "$dest/$p"
  done
  commit="$(git -C "$checkout" rev-parse HEAD) + working tree"
else
  if ! commit="$(git -C "$checkout" rev-parse -q --verify "$ref^{commit}")"; then
    if [[ -n "$(git -C "$checkout" ls-remote --tags origin "refs/tags/$ref")" ]]; then
      echo "babylon-tests-fetch: fetching tag $ref into $checkout (depth 1)"
      git -C "$checkout" fetch --depth=1 --no-tags origin "refs/tags/$ref:refs/tags/$ref"
      commit="$(git -C "$checkout" rev-parse "$ref^{commit}")"
    else
      echo "babylon-tests-fetch: fetching $ref from origin into $checkout (depth 1)"
      git -C "$checkout" fetch --depth=1 --no-tags origin "$ref"
      commit="$(git -C "$checkout" rev-parse FETCH_HEAD)"
    fi
  fi
  git -C "$checkout" archive --format=tar "$commit" "${paths[@]}" | tar -x -C "$dest"
fi

echo "$commit" >"$dest/COMMIT"
babylon_version="$(node -p "require('$checkout/packages/public/@babylonjs/core/package.json').version" 2>/dev/null || true)"
[[ "$ref" == "worktree" ]] || babylon_version="$(git -C "$checkout" show "${commit}:packages/public/@babylonjs/core/package.json" | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).version')"
echo "babylon-tests-fetch: $dest ($commit, Babylon.js $babylon_version)," \
  "$(find "$dest/packages/tools/tests/test/visualization/ReferenceImages" -name '*.png' | wc -l) reference images"
if [[ "$babylon_version" != "$version" ]]; then
  echo "babylon-tests-fetch: NOTE the tests are Babylon.js $babylon_version's, the code that runs is @babylonjs/core $version (npm)"
fi
if [[ "$ref" != "$version" ]]; then
  echo "babylon-tests-fetch: run with BABYLON_REF=$ref npm run test:babylon-vis ..."
fi
