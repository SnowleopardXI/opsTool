#!/bin/sh

set -eu

: "${GITEA_TOKEN:?GITEA_TOKEN is empty}"
: "${GITEA_URL:?GITEA_URL is empty}"
: "${OWNER:?OWNER is empty}"
: "${REPO:?REPO is empty}"

REPO_URL="${REPO_URL:-$GITEA_URL/$OWNER/$REPO}"
DEPS_CACHE_ROOT="${DEPS_CACHE_ROOT:-/output/maintainTool-cache/npm}"
CI_WORK_ROOT="${CI_WORK_ROOT:-/tmp}"
mkdir -p "$CI_WORK_ROOT"
PROJECT_DIR="$(mktemp -d "$CI_WORK_ROOT/maintainTool-ci.XXXXXX")"
PACKAGE_ROOT="$(mktemp -d "$CI_WORK_ROOT/maintainTool-package.XXXXXX")"
PACKAGE_DIR="$PACKAGE_ROOT/maintainTool"
RELEASE_RESPONSE="$(mktemp)"
ASSET_RESPONSE="$(mktemp)"
CI_STARTED_AT="$(date +%s)"

on_exit() {
  exit_status=$?
  trap - 0

  # Only remove small metadata files here. The mounted work directories can
  # contain thousands of node_modules files and are cleaned by the host.
  rm -f "$RELEASE_RESPONSE" "$ASSET_RESPONSE" || true
  echo "[cleanup] deferred to host: $PROJECT_DIR $PACKAGE_ROOT"
  exit "$exit_status"
}

trap on_exit 0

echo "[setup] configuring Alpine repositories"
sed -i 's#https\?://dl-cdn.alpinelinux.org/alpine#https://mirrors.aliyun.com/alpine#g' /etc/apk/repositories
apk update
apk add --no-cache git curl wget busybox nodejs npm python3 py3-pip jq zip

echo "[checkout] repository: $REPO_URL"
echo "[checkout] GITHUB_REF=${GITHUB_REF:-}"
echo "[checkout] GITHUB_REF_NAME=${GITHUB_REF_NAME:-}"
echo "[checkout] GITHUB_SHA=${GITHUB_SHA:-}"

git init "$PROJECT_DIR"
git -C "$PROJECT_DIR" remote add origin "$REPO_URL"

if [ -n "${GITHUB_REF:-}" ]; then
  git -C "$PROJECT_DIR" fetch --depth=1 origin "$GITHUB_REF"
elif [ -n "${GITHUB_REF_NAME:-}" ]; then
  git -C "$PROJECT_DIR" fetch --depth=1 origin "$GITHUB_REF_NAME"
else
  git -C "$PROJECT_DIR" fetch --depth=1 origin main
fi

git -C "$PROJECT_DIR" checkout --force FETCH_HEAD
git -C "$PROJECT_DIR" log -1 --oneline

echo "[frontend] installing dependencies"
cd "$PROJECT_DIR"
npm config set registry https://registry.npmmirror.com
export https_proxy="${https_proxy:-http://172.18.0.1:19132}"

LOCK_HASH="$(sha256sum package-lock.json | awk '{print $1}')"
DEPS_CACHE_DIR="$DEPS_CACHE_ROOT/$LOCK_HASH"

if [ ! -f "$DEPS_CACHE_DIR/.complete" ]; then
  echo "[frontend] dependency cache miss: $LOCK_HASH"
  mkdir -p "$DEPS_CACHE_DIR"
  cp package.json package-lock.json "$DEPS_CACHE_DIR/"
  (
    cd "$DEPS_CACHE_DIR"
    npm ci
    touch .complete
  )
else
  echo "[frontend] dependency cache hit: $LOCK_HASH"
fi

ln -s "$DEPS_CACHE_DIR/node_modules" node_modules

echo "[build] generating version metadata"
COMMIT_SHA="$(git rev-parse --short HEAD)"
BUILD_TIME="$(date '+%Y-%m-%dT%H:%M:%S%z')"
VERSION="$(date '+%Y%m%d_%H%M%S')-${COMMIT_SHA}"
cat > version.json <<EOF
{
  "version": "${VERSION}",
  "frontend_hash": "${COMMIT_SHA}",
  "backend_hash": "${COMMIT_SHA}",
  "build_time": "${BUILD_TIME}"
}
EOF

echo "[build] building frontend"
export VITE_APP_VERSION="$(jq -r .version version.json)"
export VITE_FRONTEND_HASH="$(jq -r .frontend_hash version.json)"
export VITE_BUILD_TIME="$(jq -r .build_time version.json)"
npm run build:web

echo "[build] compiling Python source"
find . -path "./node_modules" -prune -o -path "./dist" -prune -o -name "*.py" -print0 |
  xargs -0 python3 -m py_compile

echo "[package] assembling release"
mkdir -p "$PACKAGE_DIR/configs"
cp -r dist "$PACKAGE_DIR/"
cp README.md requirements.txt version.json run.py "$PACKAGE_DIR/"
cp -r server "$PACKAGE_DIR/"
cp configs/postgres.example.json "$PACKAGE_DIR/configs/"

find "$PACKAGE_DIR" -type d -name "__pycache__" -prune -exec rm -rf {} +
find "$PACKAGE_DIR" -type f \( -name "*.pyc" -o -name "*.pyo" \) -delete

ZIP_FILE="${VERSION}.zip"
ZIP_PATH="$PACKAGE_ROOT/$ZIP_FILE"
(
  cd "$PACKAGE_ROOT"
  zip -r "$ZIP_PATH" maintainTool
)

if [ ! -s "$ZIP_PATH" ]; then
  echo "Release zip is missing or empty: $ZIP_PATH" >&2
  exit 1
fi

TAG_NAME="${ZIP_FILE%.zip}"
RELEASE_PAYLOAD="$(jq -n \
  --arg tag "$TAG_NAME" \
  --arg name "$TAG_NAME" \
  '{
    tag_name: $tag,
    target_commitish: "main",
    name: $name,
    body: "Auto release from CI",
    draft: false,
    prerelease: false
  }')"

echo "[release] creating tag $TAG_NAME"
RELEASE_STATUS="$(curl -sS \
  --connect-timeout 10 \
  --max-time 30 \
  --output "$RELEASE_RESPONSE" \
  --write-out '%{http_code}' \
  -X POST "$GITEA_URL/api/v1/repos/$OWNER/$REPO/releases" \
  -H "Authorization: token $GITEA_TOKEN" \
  -H "Content-Type: application/json" \
  --data "$RELEASE_PAYLOAD")"

case "$RELEASE_STATUS" in
  200|201)
    echo "[release] created"
    ;;
  *)
    echo "[release] create returned HTTP $RELEASE_STATUS; checking for an existing release"
    RELEASE_STATUS="$(curl -sS \
      --connect-timeout 10 \
      --max-time 30 \
      --output "$RELEASE_RESPONSE" \
      --write-out '%{http_code}' \
      "$GITEA_URL/api/v1/repos/$OWNER/$REPO/releases/tags/$TAG_NAME" \
      -H "Authorization: token $GITEA_TOKEN")"
    if [ "$RELEASE_STATUS" != "200" ]; then
      echo "Unable to create or find release $TAG_NAME (HTTP $RELEASE_STATUS)" >&2
      cat "$RELEASE_RESPONSE" >&2
      exit 1
    fi
    echo "[release] reusing existing release"
    ;;
esac

RELEASE_ID="$(jq -er '.id' "$RELEASE_RESPONSE")"
EXISTING_ASSET_ID="$(jq -r --arg name "$ZIP_FILE" \
  '.assets[]? | select(.name == $name) | .id' "$RELEASE_RESPONSE" | head -n 1)"

if [ -n "$EXISTING_ASSET_ID" ]; then
  echo "[release] asset already exists: $ZIP_FILE (id=$EXISTING_ASSET_ID)"
else
  ZIP_SIZE="$(wc -c < "$ZIP_PATH" | tr -d ' ')"
  echo "[release] uploading $ZIP_FILE ($ZIP_SIZE bytes)"
  ASSET_STATUS="$(curl --show-error \
    --connect-timeout 10 \
    --max-time 300 \
    --speed-limit 1024 \
    --speed-time 30 \
    --output "$ASSET_RESPONSE" \
    --write-out '%{http_code}' \
    -X POST \
    "$GITEA_URL/api/v1/repos/$OWNER/$REPO/releases/$RELEASE_ID/assets?name=$ZIP_FILE" \
    -H "Authorization: token $GITEA_TOKEN" \
    -H "Expect:" \
    -F "attachment=@$ZIP_PATH;type=application/zip")"

  case "$ASSET_STATUS" in
    200|201)
      ASSET_ID="$(jq -er '.id' "$ASSET_RESPONSE")"
      echo "[release] uploaded successfully (asset id=$ASSET_ID)"
      ;;
    *)
      echo "Asset upload failed with HTTP $ASSET_STATUS" >&2
      cat "$ASSET_RESPONSE" >&2
      exit 1
      ;;
  esac
fi

CI_FINISHED_AT="$(date +%s)"
echo "[ci] complete in $((CI_FINISHED_AT - CI_STARTED_AT))s"
exit 0
