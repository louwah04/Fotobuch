# Fotobuch AI mini-worker

Short-lived batch job that runs a small ONNX image classifier on pending photos and
stores the top scene tags in the shared SQLite database. It is **not** a permanent
service, makes no external requests at runtime, and fits in a 512–768 MiB container.

## What it writes

| Column | Content |
|---|---|
| `photos.ai_status` | `pending` → `processing` → `done` / `error` |
| `photos.scene_tags` | JSON array, e.g. `[{"label":"lakeside","score":0.42}, …]` |
| `photos.ai_model` | model filename (or `error:<Type>` on failure) |
| `photos.ai_updated_at` | UTC timestamp |

Rows claimed by a crashed job (`processing` older than 30 min) are reset to `pending`
on the next run. The app continues to work without the worker; the columns are optional.

## Model

Place any small image classification ONNX model on the shared data volume:

- `/data/ai/model.onnx` — ONNX classifier with a single 4-D float32 input (NCHW,
  224×224; standard ImageNet normalisation) and a class-score output.
- `/data/ai/labels.txt` — optional, one label per line matching the output classes.

The recommended model is **Places365 ResNet18** (`resnet18_places365.onnx`, about 44 MB,
365 scene classes) with labels derived from the Places365 categories list. It gives
scene tags such as `corral`, `pasture`, `castle` or `ruin` instead of ImageNet object
labels. If no labels file is present, class indices are stored as `class_<n>`.

Download the model and labels (not committed to Git):

```sh
bash scripts/download-models.sh
# writes ./data/ai/model.onnx and ./data/ai/labels.txt
# for a K3s local PV, point FOTOBUCH_DATA_DIR at the host data directory:
# FOTOBUCH_DATA_DIR=/var/lib/fotobuch/data bash scripts/download-models.sh
```

The files must be readable by uid/gid 1000. See `THIRD_PARTY_NOTICES.md` for the
Places365 / ailia-models attribution and license notes.

## Docker Compose

The optional `ai-worker` service is behind the `ai` Compose profile:

```sh
docker compose --profile ai up -d --build
# or run one batch manually:
docker compose --profile ai run --rm ai-worker python /worker/worker.py
```

## Run manually

```sh
docker build -t fotobuch-ai-worker:0.1.0 ./ai-worker
docker run --rm \
  -v "$PWD/data:/data" \
  --memory=768m --cpus=1 \
  fotobuch-ai-worker:0.1.0
```

In Kubernetes the CronJob in `deploy/k8s/30-ai-worker.yaml` runs every minute
(`schedule: "* * * * *"`, `concurrencyPolicy: Forbid`). After importing the image and
placing the model on the PV, apply the manifest; for an immediate run:

```sh
kubectl -n fotobuch create job --from=cronjob/fotobuch-ai-worker ai-worker-manual-1
```

Useful environment variables: `AI_BATCH` (20), `AI_MAX_PHOTOS` (200, `0` = all pending),
`AI_THREADS` (1), `AI_MODEL_PATH`, `AI_LABELS_PATH`.
