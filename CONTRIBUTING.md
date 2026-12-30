# Contributing to Fotobuch

Thanks for your interest! Fotobuch is a small, maintainable self-hosted app.
Contributions are welcome as issues or focused pull requests.

## Ground rules

- **No private data or secrets in commits, issues or screenshots.** Never include
  real photos, databases, `.env` files, tokens, secret paths, passwords, private
  hostnames/IPs, or personal names. `data/`, `*.sqlite*`, `.env`, models and logs
  are gitignored for this reason.
- **Do not reset production accounts.** Tests and scripts must not overwrite
  passwords, sessions or `must_change_password` unless a maintainer explicitly
  asks for that reset. Use temporary databases and throwaway accounts.
- Keep the UI in German (the app is designed for German-speaking families), while
  code comments, documentation and commit messages are in English unless a
  change is specifically about German copy.
- By contributing, you agree that your contributions are licensed under the
  project's AGPL-3.0 license (see `LICENSE`).

## Development setup

```sh
npm ci
export INITIAL_ADMIN_USER=admin
export INITIAL_ADMIN_PASSWORD='choose-a-strong-password'
export PORT=8787 HOST=127.0.0.1
node server/index.js
```

- Node.js 24 is required (`node:sqlite`).
- The default data directory is `./data`; override with `FOTOBUCH_DATA_DIR`.
- Copy `.env.example` to `.env` for Compose (`docker compose up -d --build`), but
  never commit the real `.env`.

## Before opening a pull request

1. Run syntax checks on changed JavaScript files:

   ```sh
   node --check server/*.js guard/guard.js web/app.js shared/*.js
   ```

2. Test the change against a temporary data directory or a copy of the database.
   For upload/auth/album changes, include the manual scenario in the PR
   description. If you add automated tests, place them under `test/` and document
   how to run them.
3. Smoke-test the guard if you touch `guard/guard.js` (empty 404 outside the
   secret path, `/robots.txt`, no Basic Auth challenge, login failure ban).
4. Update `README.md`, `SECURITY.md` or `.env.example` if you add configuration
   or change behavior. New third-party assets need an entry in
   `THIRD_PARTY_NOTICES.md` and compatible licensing.

## Code conventions

- Vanilla JavaScript/ES modules; no frontend build step. Keep the frontend
  dependency-free and self-hosted (no CDNs that would break CSP/offline use).
- Match the existing style and Minimalist Editorial design: Instrument Serif and
  Inter, navy ink on paper, dark reader stage, no marketing copy or eyebrow
  labels above titles.
- Keep migrations additive and safe in `server/db.js`; preserve SQLite
  single-writer assumptions (the app uses the `Recreate` deployment strategy).
- Do not add fuzzy/perceptual duplicate detection or AI-generated captions unless
  explicitly requested; duplicate handling is exact SHA-256.
- All mutating `/api` requests should keep the `X-Fotobuch: 1` CSRF header check
  and authentication middleware.

## Issues

For bugs, include the version, deployment method (Compose/Kubernetes), expected
and actual behavior, and sanitized logs or screenshots. Do not paste credentials
or private URLs. For security problems, follow `SECURITY.md` instead of opening a
public issue.
