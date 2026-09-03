#!/bin/sh

# Generate maintainTool-compatible version metadata from a Git checkout.
#
# Usage:
#   generate-version.sh [OUTPUT_FILE] [GIT_DIRECTORY]
#
# Examples:
#   sh scripts/generate-version.sh version.json .
#   sh /path/to/generate-version.sh build/version.json /path/to/repository
#   sh scripts/generate-version.sh - .

set -eu

if [ "$#" -gt 2 ]; then
  echo "Usage: $0 [OUTPUT_FILE] [GIT_DIRECTORY]" >&2
  exit 2
fi

OUTPUT_FILE="${1:-version.json}"
GIT_DIRECTORY="${2:-.}"

COMMIT_SHA="$(git -C "$GIT_DIRECTORY" rev-parse --short HEAD)"
CLOCK="$(date '+%Y%m%d_%H%M%S|%Y-%m-%dT%H:%M:%S%z')"
VERSION_TIMESTAMP="${CLOCK%%|*}"
BUILD_TIME="${CLOCK#*|}"
VERSION="${VERSION_TIMESTAMP}-${COMMIT_SHA}"

write_version_json() {
  cat <<EOF
{
  "version": "${VERSION}",
  "frontend_hash": "${COMMIT_SHA}",
  "backend_hash": "${COMMIT_SHA}",
  "build_time": "${BUILD_TIME}"
}
EOF
}

if [ "$OUTPUT_FILE" = "-" ]; then
  write_version_json
  exit 0
fi

OUTPUT_DIRECTORY="$(dirname "$OUTPUT_FILE")"
mkdir -p "$OUTPUT_DIRECTORY"
TEMP_FILE="${OUTPUT_FILE}.tmp.$$"
cleanup() {
  rm -f "$TEMP_FILE"
}
trap cleanup 0 1 2 15

write_version_json > "$TEMP_FILE"
mv "$TEMP_FILE" "$OUTPUT_FILE"
trap - 0 1 2 15

echo "Generated ${VERSION} at ${OUTPUT_FILE}"
