# Fotobuch

Fotobuch is a private, self-hosted web application for managing a family photo
library, mapping where photos were taken, and turning them into print-ready
photo albums. The UI is in German, while the project documentation is in English.
The design is minimalist editorial: Instrument Serif and Inter, navy ink on paper,
and a dark full-screen reader stage.

The app is intentionally small to operate: one Node.js process, one SQLite
database, local file storage, and no external services required at runtime. It
can be run locally with Docker Compose or deployed on Kubernetes behind a secret
path and a TLS-terminating tunnel.

> **Never commit real photos, databases, passwords, tokens, secret paths, or
> production URLs.** The repository contains no production data or credentials.

## Screenshots

Screenshots are intentionally not bundled yet. Add your own under
`docs/screenshots/` (without private photos or personal places) and reference
them here:

| Screen | Placeholder |
|---|---|
| Photo library and timeline | `docs/screenshots/library.png` |
| Album editor | `docs/screenshots/editor.png` |
| Reader | `docs/screenshots/reader.png` |
| Local globe | `docs/screenshots/globe.png` |

## Features

### Photo library

- Upload by file picker, drag and drop, or whole folder; optional Nextcloud
  WebDAV picker scoped to a configurable root folder (default `/photos`).
- **Exact duplicate detection** using SHA-256. Duplicates are skipped, never
  overwrite an existing photo, and are handled safely during concurrent uploads.
- **Resilient uploads**: up to three attempts for network errors, timeouts and
  HTTP 408/429/5xx responses, with clear final error messages.
- **Places**: photos with GPS are matched to the nearest city from the local
  GeoNames `cities1000` dump. Photos without GPS trigger a required place prompt
  and places can be changed later, individually or in bulk.
- Sorting by date (newest first) or place (A–Z, photos without a place last),
  plus filters for “No place” and “Recently uploaded” (the last upload run).
- Drag-selection across the gallery and the Nextcloud picker, a keyboard-friendly
  lightbox (previous/next buttons and arrow keys), AI scene tags, place editing,
  download and delete.
- Timeline grouped by month with a scrubber.
- A local 3D globe built with MapLibre GL and bundled country geometry: zoom up
  to level 12, adaptive zoom when selecting a place, label collision avoidance,
  loading state and fallback.

### Albums

- Create an empty album or let Fotobuch suggest one from the library (month
  chapters, page layouts, captions derived from date and place).
- **Editor v2**: 25 interior layouts and 4 cover/back-cover layouts, drag and drop,
  swap, crop/zoom/pan, undo, backgrounds, fonts, page spacing, and three formats
  (21×28, 21×21, 28×28 cm). Changes are saved with a debounce; preflight and DPI
  feedback are shown.
- The editor photo tray shows **only unused originals** by default; used photos
  can be revealed when needed.
- **Reader/preview**: page-turn animation including cover opening and back cover,
  fullscreen, auto mode and keyboard controls. The current spread and the next
  and previous two spreads are preloaded and decoded.
- Print view and PDF export for interior pages and cover, including bleed.

### Local AI tagging

- An optional batch worker (`ai-worker/`) runs as a short-lived Kubernetes
  CronJob every minute or as an optional Compose service.
- Recommended model: **Places365 ResNet18 ONNX** for 365 scene classes
  (approximately 44 MB, CPU-only, no network access at runtime).
- Writes `scene_tags`, `ai_status`, `ai_model` and `ai_updated_at` to SQLite.
- **No AI-generated captions**: captions come from date/place data or are written
  manually.

### UX and account features

- In-page login form compatible with password managers, with an eye button to
  show/hide passwords.
- First login forces a password change; changing the password revokes all other
  sessions of that user.
- Reload recovery: open dialogs/drafts (upload, place prompt, new album,
  Nextcloud picker, bulk dialogs), selections, lightbox and reader position are
  restored after an accidental reload in the same tab. Logout clears this state.
- Optional MCP endpoint (Streamable HTTP, bearer token) exposing 14 tools for
  compatible agent clients.
- Responsive layout; on narrow screens some editor panels are intentionally
  hidden.

## Quick start with Docker Compose

Prerequisites: Docker Engine with Compose v2. The first build downloads the base
images and npm packages.

```sh
git clone https://github.com/louwah04/Fotobuch.git
cd Fotobuch

# Recommended: configure your own initial password and optional settings.
cp .env.example .env
# edit .env and replace every placeholder, at least INITIAL_ADMIN_PASSWORD

docker compose up -d --build
```

Open `http://localhost:8080` and sign in with `INITIAL_ADMIN_USER` (default
`admin`). If you leave `INITIAL_ADMIN_PASSWORD` empty, Fotobuch generates a
one-time password on first start and prints it to the app log:

```sh
docker compose logs app | grep -i "one-time password"
```

You will be required to choose a new password on first login. The app UI is in
German; set `INITIAL_EDITOR_USER` and `INITIAL_EDITOR_PASSWORD` if you want a
second, non-admin account.

Data is stored in the bind-mounted `./data` directory:

- `fotobuch.sqlite` (+ WAL/SHM files)
- `originals/` — untouched original uploads
- `renders/`, `previews/`, `thumbs/` — derived, regenerable images
- `ai/` — optional model and labels
- `guard/` — runtime state such as the temporary IP ban list

Useful commands:

```sh
docker compose logs -f app     # follow logs
docker compose down            # stop; ./data is kept
docker compose up -d --build   # rebuild and start after code changes
```

### Optional AI worker with Compose

```sh
bash scripts/download-models.sh
docker compose --profile ai up -d --build
```

The worker runs in a loop, picks up pending photos and writes scene tags to the
shared database. It is optional; the app works without it. The model is about
44 MB and is not stored in Git.

> **Local testing only by default.** Docker Compose publishes the app directly on
> port 8080 without the guard and uses plain HTTP. Do not expose this port to the
> internet. For internet access, put a TLS-terminating reverse proxy or tunnel in
> front of the app, set `FOTOBUCH_COOKIE_SECURE=1`, and preferably use the guard
> setup described below.

## Configuration

Copy `.env.example` to `.env` and adjust values. Environment variables are grouped
by component.

| Variable | Default | Purpose |
|---|---|---|
| `APP_PORT` | `8080` | Host port published by Docker Compose. |
| `FOTOBUCH_COOKIE_SECURE` | `0` in Compose | Set to `1` when the app is served over HTTPS. |
| `FOTOBUCH_DATA_DIR` | `./data` locally, `/data` in images | Root directory for database, originals and derivatives. |
| `PORT` / `HOST` | `8080` / `0.0.0.0` in image | App listener. Bind to `127.0.0.1` behind a local proxy. |
| `INITIAL_ADMIN_USER` | `admin` | Admin username seeded only when the users table is empty. |
| `INITIAL_ADMIN_PASSWORD` | empty (auto-generated) | Admin seed password; minimum 8 characters, otherwise a one-time password is generated. |
| `INITIAL_ADMIN_DISPLAY_NAME` | `Administrator` | Display name for the seeded admin. |
| `INITIAL_EDITOR_USER` / `INITIAL_EDITOR_PASSWORD` | empty | Optional second, non-admin account; both must be set to seed it. |
| `INITIAL_EDITOR_DISPLAY_NAME` | `Editor` | Display name for the seeded editor. |
| `MCP_TOKEN` | empty | Bearer token for `/mcp`; empty disables MCP access. |
| `NEXTCLOUD_URL` | empty | Base URL of an optional Nextcloud instance. |
| `NEXTCLOUD_USER` | empty | Nextcloud username. |
| `NEXTCLOUD_APP_PASSWORD` | empty | Nextcloud app password. |
| `NEXTCLOUD_ROOT` | `/photos` | Folder exposed in the picker, relative to WebDAV root. |
| `NEXTCLOUD_TLS_INSECURE` | `0` | Set to `1` only for self-signed certificates in trusted networks. |
| `AI_MODEL_PATH` / `AI_LABELS_PATH` | `/data/ai/model.onnx`, `/data/ai/labels.txt` | Model and label files for the optional worker. |
| `AI_BATCH`, `AI_MAX_PHOTOS`, `AI_THREADS` | `20`, `200`, `1` | Worker batch size, per-run cap and thread count. |
| `SECRET_PATH` | — (required for guard) | Random URL prefix, at least 24 characters. |
| `GUARD_HOST` / `GUARD_PORT` | `127.0.0.1` / `9443` | Guard listener. |
| `APP_HOST` / `APP_PORT` | `127.0.0.1` / `8790` | Upstream app address used by the guard. |
| `GUARD_BANS_FILE` | `/data/guard/bans.json` | Persisted IP ban list. |
| `GUARD_FAIL_LIMIT` / `GUARD_BAN_HOURS` | `3` / `6` | Ban threshold (> limit failures) and ban duration. |

Seed accounts are only created while the `users` table is empty. After first
start, change passwords through the app. `deploy/set-basic-auth.sh` (despite its
legacy filename) is an explicit, `--force-reset`-guarded maintenance script for
overwriting existing page-login passwords; never run it casually.

## Kubernetes deployment

The manifests under `deploy/k8s/` describe the reference deployment: a single
pod with the app and guard on `hostNetwork` bound only to loopback, a static
local PersistentVolume, and an optional per-minute AI CronJob.

1. **Prepare the node and data directory.** Choose a Kubernetes node and update
   `YOUR_NODE_NAME` in `deploy/k8s/10-storage.yaml`, `20-app.yaml` and
   `30-ai-worker.yaml`. Adjust the host path in `10-storage.yaml` (example:
   `/var/lib/fotobuch/data`) and create it on that node.
2. **Build and make images available.** Build the app image and import it into
   the cluster runtime (or push to your registry and update the image references):

   ```sh
   docker build -t fotobuch:0.2.12 .
   docker save fotobuch:0.2.12 | sudo k3s ctr -n k8s.io images import -
   ```

   For the optional AI worker:

   ```sh
   docker build -t fotobuch-ai-worker:0.1.0 ./ai-worker
   docker save fotobuch-ai-worker:0.1.0 | sudo k3s ctr -n k8s.io images import -
   ```

3. **Create the namespace and Secret.** Do not apply
   `deploy/k8s/secret.example.yaml` with its placeholders. Create the Secret
   imperatively with your own values, for example:

   ```sh
   kubectl apply -f deploy/k8s/00-namespace.yaml

   kubectl -n fotobuch create secret generic fotobuch-secrets \
     --from-literal=SECRET_PATH="$(openssl rand -base64 32 | tr '+/' '-_')" \
     --from-literal=MCP_TOKEN="$(openssl rand -hex 32)" \
     --from-literal=INITIAL_ADMIN_USER=admin \
     --from-literal=INITIAL_ADMIN_PASSWORD='replace-with-a-strong-password' \
     --from-literal=INITIAL_EDITOR_USER=editor \
     --from-literal=INITIAL_EDITOR_PASSWORD='replace-with-a-strong-password'
   ```

   `NEXTCLOUD_URL`, `NEXTCLOUD_USER` and `NEXTCLOUD_APP_PASSWORD` are optional
   keys; add them only if you need Nextcloud import. The optional display-name
   keys can also be added.

4. **Apply storage and the app.**

   ```sh
   kubectl apply -f deploy/k8s/10-storage.yaml
   kubectl apply -f deploy/k8s/20-app.yaml
   kubectl -n fotobuch rollout status deploy/fotobuch
   ```

5. **Expose the guard through TLS.** The guard listens on `127.0.0.1:9443` and
   serves the app only under `/<SECRET_PATH>/`. For example, with Tailscale
   Funnel on the node:

   ```sh
   tailscale funnel --bg --https=10000 http://127.0.0.1:9443
   tailscale funnel status
   ```

   Any other TLS-terminating proxy/tunnel that forwards to `127.0.0.1:9443`
   works as well. Do not create a LAN-facing NodePort or LoadBalancer for the
   app; the guard trusts `X-Forwarded-For` only from a local socket.

6. **Optional AI worker.** Download the model into the data directory
   (`<PV path>/ai/model.onnx` and `labels.txt`), then apply
   `deploy/k8s/30-ai-worker.yaml`:

   ```sh
   FOTOBUCH_DATA_DIR=/var/lib/fotobuch/data bash scripts/download-models.sh
   kubectl apply -f deploy/k8s/30-ai-worker.yaml
   kubectl -n fotobuch create job --from=cronjob/fotobuch-ai-worker ai-worker-manual-1
   ```

   See [`ai-worker/README.md`](ai-worker/README.md) for model details.

The MCP endpoint is available at `https://<host>/<SECRET_PATH>/mcp` with
`Authorization: Bearer <MCP_TOKEN>`.

## Architecture

```text
Browser
  │ HTTPS (TLS-terminating tunnel/reverse proxy)
  ▼
┌──────────────── Pod "fotobuch" (loopback only; hostNetwork in reference K8s) ────────────────┐
│ guard (Node, 127.0.0.1:9443)                                                                 │
│  • secret-path check, empty 404 outside it, robots.txt, security headers/HSTS                │
│  • counts failed page logins and bans abusive IPs                                            │
│  • MCP route protected by a separate bearer token                                            │
│         │ reverse proxy to 127.0.0.1:8790                                                    │
│         ▼                                                                                    │
│ app (Node 24, Express 5, SQLite via node:sqlite)                                             │
│  • static frontend from web/ (vanilla JS, no build step)                                     │
│  • REST API /api/*, auth/sessions, book/page logic, PDF export (pdfkit)                      │
│  • image processing (sharp, exiftool-vendored, heic-convert), Nextcloud WebDAV               │
│         │                                                                                    │
│         ▼  /data (PV or Compose bind mount)                                                  │
│  fotobuch.sqlite (+ WAL/SHM), originals/, renders/, previews/, thumbs/, ai/, guard/          │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
         ▲
Optional CronJob "fotobuch-ai-worker" (every minute, Forbid concurrency)
         │ reads/writes /data/fotobuch.sqlite, model under /data/ai/
```

- **SQLite plus local files** instead of an external database or object store.
  Deploy with the `Recreate` strategy so two app pods never write the same SQLite
  database. The AI worker is the only other writer and uses SQLite busy timeouts.
- **No runtime internet dependency** for the app: fonts, MapLibre, GeoJSON and
  GeoNames data are bundled or local. Nextcloud is contacted only when configured.
- **Local assets are served by the app**, which keeps the Content Security Policy
  strict and avoids leaking photo metadata to third-party CDNs.

### Repository layout

```text
.
├─ web/                  Frontend: index.html, app.js, styles.css, assets/
│  └─ assets/            MapLibre GL, local fonts, cleaned country geometry
├─ shared/layouts.js     Shared album layout geometry (25 interior + 4 cover layouts, DPI math)
├─ server/               Express app: index.js, auth.js, db.js, photos.js, suggest.js, pdf.js, nextcloud.js, places.js
│  ├─ data/geonames/     Bundled GeoNames cities1000 data
│  └─ fonts/             Instrument Serif fonts used by PDF export
├─ guard/guard.js        Security reverse proxy in front of the app
├─ ai-worker/            Optional Python ONNX worker, Dockerfile and README
├─ scripts/              Helper scripts (model download)
├─ deploy/k8s/           Namespace, PV/PVC, app Deployment, AI CronJob, Secret template
├─ deploy/set-basic-auth.sh  Guarded maintenance script for resetting page-login passwords
├─ docker-compose.yml    Local/self-hosted Compose setup (app + optional AI worker)
├─ Dockerfile            App image (Node 24, Perl/ExifTool, production dependencies)
├─ .env.example          Documented configuration template
├─ SECURITY.md           Security model, reporting and hardening checklist
├─ THIRD_PARTY_NOTICES.md Third-party assets, data and licenses
└─ LICENSE               GNU Affero General Public License v3.0
```

### Data model (SQLite)

- `users`: username, display name, role (`admin`/`editor`), scrypt password hash,
  `must_change_password`.
- `sessions`: hashed session tokens with expiry.
- `photos`: unique SHA-256, file and EXIF metadata, GPS/coordinates, place city
  and country, dimensions, perceptual hash field (`phash`), `upload_batch`, AI
  fields (`ai_status`, `scene_tags`, `ai_model`), paths to original/render/preview/thumb.
- `books`: album metadata, format, status, cover/back-cover layouts and slots
  (JSON), font, background, page spacing.
- `pages`: pages per album with layout, title, caption, background and slots
  (photo IDs plus crop/zoom).

Migrations run automatically at startup via `ensureColumn` in `server/db.js`.
Photos without an `upload_batch` are grouped into legacy batches on first start.
The app uses exact SHA-256 duplicate detection only; no fuzzy image similarity
matching is implemented.

### API overview

- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`,
  `POST /api/auth/set-password`
- `GET /api/photos` (returns `photos` plus `last_upload_batch`), `POST /api/photos`,
  `GET /api/photos/:id/file?kind=original|render|preview|thumb`,
  `DELETE /api/photos/:id`, `POST /api/photos/assign-place`
- `GET /api/places/search?q=…`, `GET /api/home`, `GET /api/map`
- `GET/POST /api/books`, `GET/PATCH/DELETE /api/books/:id`,
  `POST /api/books/:id/rebuild|append`, `PUT /api/books/:id/pages`,
  `GET /api/books/:id/export/inside.pdf|cover.pdf`
- Nextcloud: `GET /api/nextcloud/status|list|thumb`, `POST /api/nextcloud/import`
- MCP: `POST /<SECRET_PATH>/mcp` with `Authorization: Bearer <MCP_TOKEN>`

All mutating `/api` requests require the `X-Fotobuch: 1` header as CSRF
protection (auth routes are handled separately).

## Security overview

Full details and a deployment checklist are in [`SECURITY.md`](SECURITY.md).

- **In-page login** with salted scrypt password hashes and
  `HttpOnly`/`SameSite=Lax`/`Secure` session cookies (enable
  `FOTOBUCH_COOKIE_SECURE=1` under HTTPS).
- First login forces a password change; a password change revokes all other
  sessions of the user.
- **Guard**: empty 404 outside the random secret path, `/robots.txt` with
  `Disallow: /`, browser icon requests answered with empty 404 without counting
  failures, CSP, `X-Robots-Tag`, `X-Frame-Options: DENY`, HSTS, and IP bans after
  repeated login or MCP failures. Limits are configurable.
- **No HTTP Basic Auth** anymore; the old basic-auth environment variables and
  user file logic have been removed. Authentication is handled by the app.
- **MCP** is protected separately by a bearer token. The secret path is not a
  substitute for authentication.
- The secret path and guard loopback binding reduce casual scanning but do not
  replace TLS or authentication. The guard assumes a trusted local TLS terminator
  and only trusts `X-Forwarded-For` from a loopback socket.
- Runtime containers run as non-root with dropped capabilities, a read-only root
  filesystem and `no-new-privileges` where supported.

## Local development

Requirements: **Node.js 24** (for built-in `node:sqlite`) and npm. `sharp`,
`exiftool-vendored` and the other dependencies are installed via npm.

```sh
npm ci

# Seed accounts only matter for a fresh database:
export INITIAL_ADMIN_USER=admin
export INITIAL_ADMIN_PASSWORD='choose-a-strong-password'
# optional: export INITIAL_EDITOR_USER=editor INITIAL_EDITOR_PASSWORD='...'
export PORT=8787
export HOST=127.0.0.1
# optional: export FOTOBUCH_DATA_DIR=/path/to/data

node server/index.js
```

Open `http://127.0.0.1:8787/`. Without the guard, the app serves its login form
directly. The first login asks for a new password; seed passwords are only used
for an empty database. Nextcloud variables are listed above. Migrations run at
startup, so back up the SQLite file before testing older databases.

### Running the guard locally

The guard is intended behind a TLS terminator and expects an app listening on
`127.0.0.1:8790`:

```sh
SECRET_PATH="$(openssl rand -base64 32 | tr '+/' '-_')" \
MCP_TOKEN="$(openssl rand -hex 32)" \
GUARD_BANS_FILE=/tmp/fotobuch-guard-bans.json \
node guard/guard.js
```

Then open `http://127.0.0.1:9443/<SECRET_PATH>/`. The guard does not require
HTTP Basic Auth or any user hashes; the app handles login and the guard counts
failed login responses.

## Data storage, backups and restore

All persistent data lives in the data directory:

- `fotobuch.sqlite` (+ `-wal`/`-shm`): accounts, sessions, photo metadata,
  albums, pages, upload batches, AI tags.
- `originals/`: untouched original files.
- `renders/`, `previews/`, `thumbs/`: derived images that can be regenerated.
- `ai/`: optional ONNX model, labels and any alternative models.
- `guard/`: guard runtime state such as `bans.json`.
- `tmp/`: temporary uploads (not worth backing up).

Backups are not automated. Recommended: a 3-2-1 backup with a consistent SQLite
snapshot (`sqlite3 … ".backup …"` or `VACUUM INTO`), `originals/`, `ai/` and
configuration, encrypted on a second medium and offsite (for example Restic or
Borg). Derived folders can be skipped and regenerated. Test restores into an
isolated instance regularly. The reference PV uses
`persistentVolumeReclaimPolicy: Retain`; deleting a PVC does not immediately
erase the data.

## Tests and quality checks

The repository does not yet ship a formal automated test suite. Development has
been checked with Playwright scripts (headless Chromium) and local server/guard
tests. Areas covered manually include:

- Login/first-run setup, wrong passwords, session revocation on password change,
  logout/refresh, password visibility toggle.
- Uploads: required place prompt (files and Nextcloud), later place assignment,
  sequential/concurrent duplicates, network retries, permanent failure handling.
- Library: date/place sorting, “Recently uploaded”, combined filters,
  drag-selection (gallery and Nextcloud), lightbox and timeline.
- Albums: new album from photos incl. direct `#books` start, editor layouts/undo/
  saving, photo tray defaults to unused originals, PDF export, reader page-turn
  animation with ±2 spread preloading, album deletion.
- Globe: pixel-level land visibility, loading state with delayed geometry, zoom,
  drag, reset and label collision handling.
- Reload recovery: upload dialog, place prompt, album draft, Nextcloud picker,
  bulk dialogs, lightbox, reader position and selection; logout clears state.
- Guard: empty 404 outside the secret path, `/robots.txt`, no Basic Auth
  challenge, login ban after failures.
- MCP: initialize, 14 tools, tool calls through the tunnel.
- Mobile smoke test at 390×844.

Before deploying, run `node --check` on changed JavaScript files and smoke-test
`/robots.txt`, the login page and a protected API. Contributions that add a
versioned test suite under `test/` are welcome; run tests against a temporary
database and never reset production accounts.

## Known limitations and ideas

- No automated backup/restore and no monitoring dashboard.
- No MFA/passkeys, no session/device management UI (only forced password change
  and logout).
- No trash/soft delete: deletion is permanent.
- Exact duplicate detection only (no fuzzy image similarity) and no face
  recognition.
- AI tags are English Places365 scene labels and can be coarse.
- The editor is limited on small screens (photo tray/inspector hidden).
- No conflict handling when two people edit an album simultaneously and no
  version history beyond undo in the current session.
- Automated backup, tests, search UI and collaborative editing are possible
  future improvements.

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). In short: keep private data and secrets
out of issues/commits, use temporary databases for tests, and do not reset
passwords or sessions unless explicitly intended.

## License

Fotobuch is released under the **GNU Affero General Public License v3.0**
(AGPL-3.0). See [`LICENSE`](LICENSE). Third-party assets and data are listed in
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) with their own licenses.
