# Fotobuch AI mini-worker: short-lived batch job, no permanent service.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FOTOBUCH_DATA_DIR=/data \
    AI_MODEL_PATH=/data/ai/model.onnx \
    AI_LABELS_PATH=/data/ai/labels.txt \
    AI_BATCH=20 \
    AI_MAX_PHOTOS=200 \
    AI_THREADS=1

RUN pip install --no-cache-dir \
    onnxruntime==1.20.1 \
    pillow==11.1.0 \
    numpy==2.2.3

WORKDIR /worker
COPY worker.py /worker/worker.py

RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin worker \
 && chown -R 1000:1000 /worker
USER 1000:1000

ENTRYPOINT ["python", "/worker/worker.py"]
