# HD Deep Research — Backup & Restore Guide (`backup-2026-12-05`)

## 1. What Was Backed Up
- **Source & Config Snapshot**: `_backup_2026-12-05/`
  - Contains full source code (`src/`, `server/`, `server.ts`, `tests/`, `public/`, `data/` non-secret ledgers, `firestore.rules`, `firebase-blueprint.json`, `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`).
  - **Excluded intentionally (zero secrets & build artifacts)**: `node_modules/`, `dist/`, `.env`, `.env.*`, `.aistudio/`, `_backup_2026-12-05/`, `data/app-auth.json`, `*.key`, `*.pem`.
  - Excluded from `tsconfig.json` and `eslint.config.mjs` so it stays completely outside lint and production builds.
- **Runtime Data Snapshots**: `data/backups/` (managed via Owner Dashboard → **App Backup & Restore**).
- **Firestore Read-Only Export Script**: `scripts/export-firestore-readonly.mjs`
  - Standalone script (never imported by the app).
  - Strictly read-only (`GET` only). Requires `FIRESTORE_READONLY_TOKEN` in environment (not present in this sandbox by default).

## 2. How to Restore Source Code (Rollback to 2026-12-05 Baseline)
1. Stop the running server.
2. Copy backed-up source files from `_backup_2026-12-05/` back to the workspace root (never deleting your `.env` or `data/app-auth.json`):
   ```bash
   cp -R _backup_2026-12-05/src ./
   cp -R _backup_2026-12-05/server ./
   cp _backup_2026-12-05/server.ts ./server.ts
   cp _backup_2026-12-05/firestore.rules ./firestore.rules
   cp _backup_2026-12-05/firebase-blueprint.json ./firebase-blueprint.json
   ```
3. Verify build and types:
   ```bash
   npm run lint && npm run build
   ```
4. Restart the server (`npm run dev` or `npm start`).

## 3. How to Restore App Data (`locked-calls.json`, `app-config.json`, `news-v3-ledger.json`)
- **Recommended (In-App)**: Log in with Owner Password → **Overview** → **App Backup & Restore** → click **Restore** on the snapshot (creates a safety pre-restore backup automatically).
- **Manual**: Copy JSON files from `_backup_2026-12-05/data/` into `data/` (never overwrite `data/app-auth.json`).

## 4. How to Run Read-Only Firestore Export (When Credentials Are Available)
1. On a user-owned GCP/Firebase project (or after obtaining a read-only OAuth2 token via `gcloud auth print-access-token`):
   ```bash
   FIRESTORE_READONLY_TOKEN="$(gcloud auth print-access-token)" node scripts/export-firestore-readonly.mjs
   ```
2. JSON files will be written safely into `_backup_2026-12-05/firestore-export/`.
3. Never commit exported tokens or `.env` files to git or share them publicly.
