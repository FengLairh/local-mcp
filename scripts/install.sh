#!/usr/bin/env bash
# LocalMCP macOS Installer (Desktop bundles Electron 45.6 / Node 24.23; CLI requires Node.js >= 24)
set -euo pipefail

REPO="ssesweb/local-mcp"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "[LocalMCP] This installer is for macOS only." >&2
  exit 1
fi

ARCH="$(uname -m)"
if [ "$ARCH" != "arm64" ]; then
  echo "[LocalMCP] Currently only Apple Silicon (arm64) desktop builds are published (detected: ${ARCH})." >&2
  echo "[LocalMCP] You can run the cross-platform CLI via: npx localmcp-cli" >&2
  exit 1
fi

echo "[LocalMCP] Resolving latest release version..."
FINAL_URL="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest" || true)"
TAG="$(printf '%s' "$FINAL_URL" | sed -nE 's#.*/releases/tag/(v[0-9]+\.[0-9]+\.[0-9]+).*#\1#p')"
if [ -z "$TAG" ]; then
  VER_FALLBACK="$(curl -fsSL "https://raw.githubusercontent.com/${REPO}/main/version.json" | sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' | head -n 1)"
  if [ -n "$VER_FALLBACK" ]; then
    TAG="v${VER_FALLBACK}"
  fi
fi
if [ -z "$TAG" ]; then
  echo "[LocalMCP] Failed to resolve latest release tag." >&2
  exit 1
fi
VER="${TAG#v}"

ZIP_NAME="LocalMCP-${VER}-mac-arm64.zip"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
ZIP_URL="${BASE_URL}/${ZIP_NAME}"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/localmcp-install.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

ZIP_PATH="${TMP_DIR}/${ZIP_NAME}"
SUMS_PATH="${TMP_DIR}/SHA256SUMS.txt"

echo "[LocalMCP] Downloading ${ZIP_NAME} (${TAG})..."
curl -fSL -C - --retry 5 --retry-delay 2 --connect-timeout 15 -o "$ZIP_PATH" "$ZIP_URL"

EXPECTED_HASH=""
if curl -fsSL -o "$SUMS_PATH" "${BASE_URL}/SHA256SUMS.txt" 2>/dev/null; then
  EXPECTED_HASH="$(awk -v target="$ZIP_NAME" '$2 == target || $2 == ("*" target) { print tolower($1); exit }' "$SUMS_PATH" || true)"
fi
if [ -z "$EXPECTED_HASH" ] && curl -fsSL -o "$SUMS_PATH" "${BASE_URL}/SHA256SUMS-mac.txt" 2>/dev/null; then
  EXPECTED_HASH="$(awk -v target="$ZIP_NAME" '$2 == target || $2 == ("*" target) { print tolower($1); exit }' "$SUMS_PATH" || true)"
fi

if [ -n "$EXPECTED_HASH" ]; then
  echo "[LocalMCP] Verifying SHA-256..."
  ACTUAL_HASH="$(shasum -a 256 "$ZIP_PATH" | awk '{ print tolower($1) }')"
  if [ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]; then
    echo "[LocalMCP] SHA-256 verification failed! Expected ${EXPECTED_HASH}, got ${ACTUAL_HASH}." >&2
    exit 1
  fi
else
  echo "[LocalMCP] Warning: SHA-256 entry for ${ZIP_NAME} not found in release checksums; continuing." >&2
fi

EXTRACT_DIR="${TMP_DIR}/extract"
mkdir -p "$EXTRACT_DIR"
echo "[LocalMCP] Extracting app bundle..."
/usr/bin/ditto -x -k "$ZIP_PATH" "$EXTRACT_DIR"

SRC_APP="$(find "$EXTRACT_DIR" -maxdepth 2 -name '*.app' -type d | head -n 1)"
if [ -z "$SRC_APP" ]; then
  echo "[LocalMCP] No .app bundle found inside ${ZIP_NAME}." >&2
  exit 1
fi
APP_BASENAME="$(basename "$SRC_APP")"
TARGET_APP="/Applications/${APP_BASENAME}"

osascript -e 'tell application "本地智控" to quit' >/dev/null 2>&1 || true
osascript -e 'tell application "LocalMCP" to quit' >/dev/null 2>&1 || true
sleep 1

echo "[LocalMCP] Installing to ${TARGET_APP}..."
if [ -w "/Applications" ]; then
  rm -rf "$TARGET_APP"
  /usr/bin/ditto "$SRC_APP" "$TARGET_APP"
  /usr/bin/xattr -cr "$TARGET_APP" || true
else
  sudo rm -rf "$TARGET_APP"
  sudo /usr/bin/ditto "$SRC_APP" "$TARGET_APP"
  sudo /usr/bin/xattr -cr "$TARGET_APP" || true
fi

for vol in /Volumes/本地智控* /Volumes/LocalMCP*; do
  if [ -d "$vol" ]; then
    /usr/bin/hdiutil detach "$vol" -quiet 2>/dev/null || true
  fi
done

echo "[LocalMCP] Launching ${TARGET_APP}..."
open "$TARGET_APP"
echo "[LocalMCP] Installed successfully (v${VER})."
