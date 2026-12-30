# Security Policy

Fotobuch is a private family photo library, not a hardened multi-tenant SaaS
platform. This document describes its security model, deployment requirements
and known limits so operators can make informed decisions.

## Supported versions

Security fixes are applied to the current `0.2.x` line. Older versions and forks
are not supported.

## Reporting a vulnerability

Please do **not** open a public issue for a suspected vulnerability. Use the
GitHub repository's **Security → Report a vulnerability** (private security
advisory) feature instead. Include:

- affected version and component (guard, app, AI worker, deployment manifest),
- a short description and reproduction steps or proof of concept,
- impact and any suggested mitigation.

Avoid including real family photos, production URLs, passwords, session cookies
or tokens in reports. You will receive a response as soon as practical; please
allow time for a fix before public disclosure.

## Security model

### Trust boundaries

- **Guard** (`guard/guard.js`): a small Node.js reverse proxy intended to be the
  only listener exposed by a TLS terminator. It validates a random secret path,
  adds security headers, protects the MCP route with a bearer token, and bans
  IPs after repeated login or MCP failures.
- **App** (`server/`): Node.js 24 + Express 5 + SQLite. Handles login, sessions,
  uploads, image processing, album/PDF generation and the UI. It is intended to
  listen on loopback only when the guard is used.
- **TLS terminator**: required for HTTPS. Examples include Tailscale Funnel, a
  reverse proxy, or an ingress controller. The project does not include a
  built-in TLS server.
- **Data directory** (`/data` or `./data`): contains all originals, the SQLite
  database and guard state. Anyone with filesystem access has full access to the
  library and can modify accounts; protect it at the host level and in backups.
- **Optional AI worker**: reads the shared SQLite database and model files. It
  makes no outbound network calls at runtime.

### Authentication and sessions

- Authentication uses the app's **in-page login form**, compatible with password
  managers. There is **no HTTP Basic Auth prompt** and no legacy basic-auth user
  file or environment variables.
- Passwords are stored as salted **scrypt** hashes (`N=16384, r=8, p=1`).
- Sessions use random 256-bit tokens; only a SHA-256 hash of the token is stored
  in SQLite. Cookies are `HttpOnly`, `Path=/`, `SameSite=Lax` and `Secure` when
  `FOTOBUCH_COOKIE_SECURE=1` is set (required under HTTPS in production; Compose
  defaults to `0` for local HTTP testing).
- The first login forces a password change (`must_change_password`). Changing a
  password revokes all sessions of that user and issues a fresh one.
- Initial accounts are seeded only while the `users` table is empty, from
  `INITIAL_ADMIN_*` and optional `INITIAL_EDITOR_*`. Passwords shorter than 8
  characters are replaced by a generated one-time password printed to the app
  log; choose strong passwords and never reuse the placeholders from examples.
- Mutating `/api` requests require the custom `X-Fotobuch: 1` header for CSRF
  protection. Session cookies are `SameSite=Lax` as an additional layer.
- The app keeps an in-memory login-failure counter per source/username and
  refuses further attempts after repeated failures. The guard additionally bans
  abusive IPs (see below).

### Guard behavior

When deployed as designed (`deploy/k8s/20-app.yaml` or a manual loopback setup):

- Requests outside `/<SECRET_PATH>` and its subpaths get an empty `404` with no
  identifying headers or hints. Known browser icon paths return empty `404`
  without counting toward an IP ban.
- `SECRET_PATH` must be at least 24 characters; use a long random value.
- `/robots.txt` is public and disallows all crawling.
- Adds `Strict-Transport-Security`, `X-Robots-Tag: noindex, nofollow, noarchive,
  nosnippet, noimageindex`, `Referrer-Policy: no-referrer`,
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, a restrictive
  `Permissions-Policy` and `Content-Security-Policy` (self-hosted scripts/assets;
  inline styles/scripts as required by the UI). `Server` and `X-Powered-By` are
  stripped.
- Counts `401` responses on `POST /api/auth/login` and failed MCP bearer attempts
  per client IP. After more than `GUARD_FAIL_LIMIT` failures (default `3`), the
  IP is banned for `GUARD_BAN_HOURS` (default `6` hours). Bans persist in
  `GUARD_BANS_FILE` (default `/data/guard/bans.json`).
- `X-Forwarded-For` is trusted **only** when the socket peer is loopback, because
  the guard is meant to sit behind a local TLS tunnel/proxy. Never expose the
  guard port directly to untrusted networks; otherwise clients could spoof the
  header.
- MCP requests must carry `Authorization: Bearer <MCP_TOKEN>`; an empty token
  disables MCP. The secret path alone is not authentication.

### Runtime hardening

- The reference images run as non-root (`node`, uid/gid 1000; AI worker uid
  1000), drop Linux capabilities, use `allowPrivilegeEscalation: false`, a
  read-only root filesystem and `RuntimeDefault` seccomp in Kubernetes.
- The Kubernetes pod uses `hostNetwork` but binds app and guard explicitly to
  `127.0.0.1`; no NodePort or LAN listener is needed.
- Docker Compose mounts only `./data` and sets `no-new-privileges:true`; the app
  container runs as the non-root `node` user.
- The app makes no required outbound network calls at runtime. MapLibre, fonts,
  country geometry and GeoNames data are local. Nextcloud WebDAV is contacted
  only when configured; set `NEXTCLOUD_TLS_INSECURE=1` only for trusted
  self-signed setups.

## Deployment hardening checklist

- [ ] Use a unique random `SECRET_PATH` (at least 24 characters) and a separate
      random `MCP_TOKEN`.
- [ ] Replace all initial passwords in `.env` / Secret templates; never reuse
      example values. Let the first-login password change take effect.
- [ ] Terminate TLS in front of the guard/app and set `FOTOBUCH_COOKIE_SECURE=1`.
- [ ] Do not publish the app port (8080) or guard port (9443) directly to the
      internet. Put the guard behind TLS and keep app/guard on loopback.
- [ ] Restrict SSH, Kubernetes and host filesystem access to the data directory.
- [ ] Back up SQLite consistently plus `originals/` and configuration; encrypt
      offsite backups. Test a restore.
- [ ] Review Nextcloud permissions (use a dedicated app password scoped to the
      configured folder) and leave `NEXTCLOUD_TLS_INSECURE=0` where possible.
- [ ] Keep the base images, Node dependencies and Python worker dependencies
      updated; rebuild and redeploy after updates.
- [ ] Do not load real photos into public demos, shared test instances or
      screenshots without consent.

## Known limitations

- No MFA/passkeys, no admin UI for user management, and no session/device list in
  the UI.
- No built-in TLS and no built-in WAF/DDoS protection. TLS termination and edge
  protection are deployment responsibilities.
- The guard's ban list and the app's in-memory failure counter are local to one
  instance; there is no distributed rate limiting. Running the app directly
  with Docker Compose bypasses guard IP bans (the app still has its own failure
  throttle).
- The guard is designed for a single trusted loopback proxy. Header-based client
  identification is not suitable for direct internet exposure.
- No encryption at rest in the app; use full-disk/volume encryption and encrypted
  backups if required.
- Uploaded files are decoded with `sharp`/`exiftool`/HEIC conversion, but there is
  no antivirus scanning or content moderation service. Only trusted users should
  upload files.
- No trash/soft delete: deleting a photo or album is permanent.
- SQLite is single-writer. Do not run two app pods against the same database.
- No audit log, collaboration conflict handling, or session management beyond
  forced password change and logout.
- AI tags are local classifier output, not ground truth, and no AI captions are
  generated.

## Legacy HTTP Basic Auth cleanup

Earlier private versions combined HTTP Basic Auth with a home-server and
Tailscale setup. The old Basic Auth variables, guard user-file logic, proxy-auth
shared secret and hardcoded user seeding were removed from this public codebase.
`deploy/set-basic-auth.sh` keeps its historical filename for compatibility but
only updates page-login passwords in the app database and requires
`--force-reset` to prevent accidental password/session overwrites.
