#!/usr/bin/env bash
# Download the optional Places365 ResNet18 ONNX scene classifier and its labels.
# The model is not committed to Git; it is saved under <data>/ai/.
#
# Usage:
#   scripts/download-models.sh                 # writes ./data/ai/model.onnx and labels.txt
#   FOTOBUCH_DATA_DIR=/var/lib/fotobuch/data scripts/download-models.sh
#
# Sources:
#   Model:  https://storage.googleapis.com/ailia-models/places365/resnet18_places365.onnx
#   Labels: https://github.com/CSAILVision/places365/blob/master/categories_places365.txt
# See THIRD_PARTY_NOTICES.md for attribution and licensing.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${FOTOBUCH_DATA_DIR:-$ROOT/data}"
OUT_DIR="$DATA_DIR/ai"
MODEL_URL="${AI_MODEL_URL:-https://storage.googleapis.com/ailia-models/places365/resnet18_places365.onnx}"
LABELS_URL="${AI_LABELS_URL:-https://raw.githubusercontent.com/CSAILVision/places365/master/categories_places365.txt}"

fetch() {
  local url="$1" dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl --fail --location --retry 3 --output "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget --tries=3 --output-document="$dest" "$url"
  else
    echo "Error: curl or wget is required to download the model." >&2
    exit 1
  fi
}

mkdir -p "$OUT_DIR"

if [ -s "$OUT_DIR/model.onnx" ]; then
  echo "Model already present: $OUT_DIR/model.onnx"
else
  echo "Downloading Places365 ResNet18 ONNX model (~44 MB)..."
  fetch "$MODEL_URL" "$OUT_DIR/model.onnx.part"
  mv "$OUT_DIR/model.onnx.part" "$OUT_DIR/model.onnx"
fi

if [ -s "$OUT_DIR/labels.txt" ]; then
  echo "Labels already present: $OUT_DIR/labels.txt"
else
  echo "Downloading and converting Places365 labels..."
  TMP_LABELS="$(mktemp)"
  trap 'rm -f "$TMP_LABELS" "$TMP_LABELS.clean"' EXIT
  fetch "$LABELS_URL" "$TMP_LABELS"
  # Categories look like "/a/airfield 0"; the worker expects one plain label per line.
  sed -e '1s/^\xEF\xBB\xBF//' \
      -e 's#^/[^/]*/##' \
      -e 's/[[:space:]][0-9][0-9]*$//' \
      -e 's/_/ /g' \
      "$TMP_LABELS" > "$OUT_DIR/labels.txt.part"
  LINES="$(wc -l < "$OUT_DIR/labels.txt.part" | tr -d ' ')"
  if [ "$LINES" -lt 300 ]; then
    echo "Error: unexpected labels file ($LINES lines)." >&2
    rm -f "$OUT_DIR/labels.txt.part"
    exit 1
  fi
  head -n 365 "$OUT_DIR/labels.txt.part" > "$OUT_DIR/labels.txt"
  rm -f "$OUT_DIR/labels.txt.part"
fi

echo "Done. Model: $OUT_DIR/model.onnx  Labels: $OUT_DIR/labels.txt"
echo "For Docker Compose, make sure the files are owned by uid 1000 (the init-data service handles ./data)."
