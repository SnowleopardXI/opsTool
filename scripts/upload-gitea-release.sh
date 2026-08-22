#!/bin/sh

set -eu

: "${GITEA_TOKEN:?GITEA_TOKEN is empty}"
: "${GITEA_URL:?GITEA_URL is empty}"
: "${OWNER:?OWNER is empty}"
: "${REPO:?REPO is empty}"

RELEASE_DIR="${1:-/output/maintainTool}"

if [ ! -d "$RELEASE_DIR" ]; then
  echo "Release directory does not exist: $RELEASE_DIR" >&2
  exit 1
fi

cd "$RELEASE_DIR"

ZIP_FILE="$(ls -t -- *.zip 2>/dev/null | head -n 1 || true)"

if [ -z "$ZIP_FILE" ] || [ ! -s "$ZIP_FILE" ]; then
  echo "Release zip is missing or empty in: $RELEASE_DIR" >&2
  exit 1
fi

TAG_NAME="${ZIP_FILE%.zip}"
RELEASE_RESPONSE="$(mktemp)"
ASSET_RESPONSE="$(mktemp)"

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
  rm -f "$RELEASE_RESPONSE" "$ASSET_RESPONSE"
  echo "[release] upload script complete"
  exit 0
fi

ZIP_SIZE="$(wc -c < "$ZIP_FILE" | tr -d ' ')"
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
  -F "attachment=@$ZIP_FILE;type=application/zip")"

case "$ASSET_STATUS" in
  200|201)
    ASSET_ID="$(jq -er '.id' "$ASSET_RESPONSE")"
    echo "[release] uploaded successfully (asset id=$ASSET_ID)"
    rm -f "$RELEASE_RESPONSE" "$ASSET_RESPONSE"
    echo "[release] upload script complete"
    exit 0
    ;;
  *)
    echo "Asset upload failed with HTTP $ASSET_STATUS" >&2
    cat "$ASSET_RESPONSE" >&2
    exit 1
    ;;
esac
