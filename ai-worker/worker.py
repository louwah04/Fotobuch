#!/usr/bin/env python3
"""Fotobuch AI mini-worker (batch job, no permanent service).

Picks up photos with ai_status='pending' from the shared SQLite database, runs a small
ONNX image classifier with onnxruntime on CPU, and writes scene_tags / ai_model /
ai_status back. Memory footprint is bounded for a 512–768 MiB container limit.

Environment:
  FOTOBUCH_DATA_DIR   data directory (default /data)
  FOTOBUCH_DB_PATH    optional explicit sqlite path (default $FOTOBUCH_DATA_DIR/fotobuch.sqlite)
  AI_MODEL_PATH       ONNX classifier (default /data/ai/model.onnx)
  AI_LABELS_PATH      optional labels file, one label per line (default /data/ai/labels.txt)
  AI_BATCH            photos claimed per DB transaction (default 20)
  AI_MAX_PHOTOS       max photos per job run, 0 = unlimited (default 200)
  AI_THREADS          onnxruntime intra-op threads (default 1)
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

try:
    import onnxruntime as ort
except Exception as exc:  # pragma: no cover - image build issue
    print(f"[ai-worker] onnxruntime missing: {exc}", file=sys.stderr)
    raise SystemExit(2)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def data_dir() -> Path:
    return Path(os.environ.get("FOTOBUCH_DATA_DIR", "/data")).resolve()


def db_path() -> Path:
    raw = os.environ.get("FOTOBUCH_DB_PATH")
    return Path(raw).resolve() if raw else data_dir() / "fotobuch.sqlite"


def get_conn() -> sqlite3.Connection:
    path = db_path()
    if not path.exists():
        print(f"[ai-worker] database not found: {path}", file=sys.stderr)
        raise SystemExit(1)
    conn = sqlite3.connect(str(path), timeout=30, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 15000")
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def load_labels(path: Path) -> list[str]:
    if not path.exists():
        return []
    labels = [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return labels


def resolve_image(row: sqlite3.Row, base: Path) -> Path | None:
    for key in ("preview_path", "render_path", "thumb_path", "original_path"):
        rel = row[key] if key in row.keys() else None
        if not rel:
            continue
        p = Path(rel)
        if not p.is_absolute():
            p = base / p
        if p.exists():
            return p
    return None


def preprocess(path: Path, input_shape) -> np.ndarray:
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        # Standard 256 -> 224 center crop for MobileNet/ResNet style classifiers.
        im = ImageOps.fit(im, (224, 224), method=Image.Resampling.BICUBIC, centering=(0.5, 0.5))
        arr = np.asarray(im, dtype=np.float32) / 255.0
    mean = np.asarray([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.asarray([0.229, 0.224, 0.225], dtype=np.float32)
    arr = (arr - mean) / std
    # ONNX classifiers are almost always NCHW; fall back to NHWC if the model says so.
    nchw = True
    if len(input_shape) == 4:
        try:
            dim1 = input_shape[1]
            if isinstance(dim1, int) and dim1 not in (1, 3):
                nchw = False
        except Exception:
            pass
    if nchw:
        arr = np.transpose(arr, (2, 0, 1))
    return np.expand_dims(arr, axis=0).astype(np.float32, copy=False)


def softmax(x: np.ndarray) -> np.ndarray:
    x = x.astype(np.float64)
    x = x - np.max(x)
    e = np.exp(x)
    return e / np.sum(e)


def claim_batch(conn: sqlite3.Connection, limit: int) -> list[sqlite3.Row]:
    conn.execute("BEGIN IMMEDIATE")
    try:
        rows = conn.execute(
            "SELECT id, preview_path, render_path, thumb_path, original_path, created_at "
            "FROM photos WHERE ai_status = 'pending' ORDER BY created_at ASC LIMIT ?",
            (limit,),
        ).fetchall()
        if rows:
            stamp = now_iso()
            ids = [r["id"] for r in rows]
            marks = ",".join("?" for _ in ids)
            conn.execute(
                f"UPDATE photos SET ai_status = 'processing', ai_updated_at = ? WHERE id IN ({marks})",
                [stamp, *ids],
            )
        conn.execute("COMMIT")
        return rows
    except Exception:
        conn.execute("ROLLBACK")
        raise


def reset_stale(conn: sqlite3.Connection) -> int:
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=30)).isoformat().replace("+00:00", "Z")
    conn.execute(
        "UPDATE photos SET ai_status = 'pending' WHERE ai_status = 'processing' "
        "AND (ai_updated_at IS NULL OR ai_updated_at < ?)",
        (cutoff,),
    )
    return 0


def main() -> int:
    base = data_dir()
    model_path = Path(os.environ.get("AI_MODEL_PATH", str(base / "ai" / "model.onnx"))).resolve()
    labels_path = Path(os.environ.get("AI_LABELS_PATH", str(base / "ai" / "labels.txt"))).resolve()
    batch_size = max(1, min(200, int(os.environ.get("AI_BATCH", "20") or "20")))
    max_photos = max(0, int(os.environ.get("AI_MAX_PHOTOS", "200") or "0"))
    threads = max(1, min(4, int(os.environ.get("AI_THREADS", "1") or "1")))

    if not model_path.exists():
        print(f"[ai-worker] model not found: {model_path}", file=sys.stderr)
        print("[ai-worker] place a small ONNX classifier at this path (see ai-worker/README.md).", file=sys.stderr)
        return 2

    labels = load_labels(labels_path)
    if not labels:
        print(f"[ai-worker] labels file not found/empty: {labels_path} (using class indices)", file=sys.stderr)

    conn = get_conn()
    reset_stale(conn)

    so = ort.SessionOptions()
    so.intra_op_num_threads = threads
    so.inter_op_num_threads = 1
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    session = ort.InferenceSession(str(model_path), sess_options=so, providers=["CPUExecutionProvider"])
    input_meta = session.get_inputs()[0]
    input_name = input_meta.name
    output_name = session.get_outputs()[0].name
    model_name = model_path.name

    processed = 0
    failed = 0
    started = time.time()

    while max_photos == 0 or processed + failed < max_photos:
        rows = claim_batch(conn, batch_size)
        if not rows:
            break
        for row in rows:
            if max_photos and processed + failed >= max_photos:
                # Give unclaimed rows back if we hit the per-run cap mid-batch.
                conn.execute("UPDATE photos SET ai_status = 'pending', ai_updated_at = NULL WHERE id = ?", (row["id"],))
                continue
            photo_id = row["id"]
            try:
                img_path = resolve_image(row, base)
                if img_path is None:
                    raise FileNotFoundError("no image variant found")
                tensor = preprocess(img_path, input_meta.shape)
                outputs = session.run([output_name], {input_name: tensor})
                logits = np.asarray(outputs[0]).reshape(-1)
                if logits.size > 1:
                    probs = softmax(logits)
                    top = np.argsort(-probs)[:5]
                else:
                    probs = np.asarray([float(logits[0])], dtype=np.float64)
                    top = np.asarray([0])
                tags = []
                for idx in top:
                    i = int(idx)
                    raw_label = labels[i] if 0 <= i < len(labels) else f"class_{i}"
                    label = re.sub(r"^\d+\s+", "", raw_label.split(",")[0]).strip().lower() or f"class_{i}"
                    tags.append({"label": label, "score": round(float(probs[i]), 4)})
                conn.execute(
                    "UPDATE photos SET ai_status = 'done', scene_tags = ?, ai_model = ?, ai_updated_at = ? WHERE id = ?",
                    (json.dumps(tags, ensure_ascii=False), model_name, now_iso(), photo_id),
                )
                processed += 1
            except Exception as exc:
                failed += 1
                print(f"[ai-worker] {photo_id}: {exc}", file=sys.stderr)
                try:
                    conn.execute(
                        "UPDATE photos SET ai_status = 'error', scene_tags = NULL, ai_model = ?, ai_updated_at = ? WHERE id = ?",
                        (f"error:{type(exc).__name__}", now_iso(), photo_id),
                    )
                except Exception as e2:
                    print(f"[ai-worker] could not mark {photo_id} as error: {e2}", file=sys.stderr)

    elapsed = round(time.time() - started, 2)
    print(f"[ai-worker] done: processed={processed} failed={failed} elapsed={elapsed}s model={model_name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
