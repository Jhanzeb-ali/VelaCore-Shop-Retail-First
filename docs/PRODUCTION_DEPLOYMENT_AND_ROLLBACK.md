# VelaCore Production Deployment, Backup Recovery & Rollback Runbook

This guide covers provider-neutral Next.js deployment requirements, compatible Node.js hosting options, live verification steps, encrypted R2 backup recovery, and zero-data-loss rollback procedures.

---

## 1. Critical Workspace & Runtime Requirements

VelaCore uses a **root-shared Next.js workspace layout**:
- Next.js application root: `next-app/`
- Shared business logic, database schema (`52` tables), Turso/R2/Firebase services, and UI components: `src/` + `firebase-applet-config.json` + root `package.json`
- Therefore, **deploy the entire repository root** (do not deploy `next-app/` isolated without `src/`, `package.json`, and `firebase-applet-config.json`).

Required runtime capabilities:
- **Runtime:** Node.js `v22+` (`export const runtime = 'nodejs'` across API routes & SSR pages; Edge runtime is **incompatible** with `@libsql/client`, `@node-rs/argon2`, `firebase-admin`, `pdf-lib`, and `exceljs`).
- **Build command (Next.js primary + fallback build):**
  ```bash
  npm ci && npm run build:next
  ```
- **Start command (Next.js primary production target):**
  ```bash
  NODE_ENV=production npx next start next-app -p ${PORT:-3000} -H 0.0.0.0
  ```
  *(Or `npm run start:next` if port `3001` is expected by an upstream proxy.)*
- **Memory & Timeouts:** Allocate at least **512 MB–1 GB RAM** and **60s HTTP timeout** for PDF invoice generation, Excel report workbooks, and encrypted R2 backup streaming.

---

## 2. Compatible Hosting Options (Confirm Target Before Provisioning)

| Platform | Compatibility | Notes for VelaCore |
| :--- | :--- | :--- |
| **Google Cloud Run** *(Recommended if already on GCP)* | Full Node.js 22 support | Native Cloud Run ADC verifies Firebase Admin tokens automatically without exporting a JSON key; pairs cleanly with Cloud Scheduler for `/api/internal/jobs/*`. |
| **Railway / Render / Fly.io** | Full Node.js 22 support | Run directly from root repo with `npm run build:next` and `npx next start next-app -p $PORT -H 0.0.0.0`. Set `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`. Use platform cron or Cloudflare/GitHub scheduler for `/api/internal/jobs/*`. |
| **Self-Hosted VPS (Docker / systemd / PM2 + Nginx/Caddy)** | Full Node.js 22 support | Reverse proxy HTTPS (`443`) to `127.0.0.1:3000` forwarding `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto: https`, and `X-Forwarded-For`. Configure systemd timer or crontab for `/api/internal/jobs/*`. |
| **Vercel** | Supported via root `vercel.json` | Leave **Root Directory blank (repository root)**, `Install Command = bun install --frozen-lockfile`, `Build Command = npm run build:next`, `Output Directory = next-app/.next`, and `Node.js = 22.x`. Pro plan is recommended for all 8 Vercel Cron jobs (`GET`) and 30s–60s durations (with presigned R2 direct transfers & streaming backup exports). See `docs/VERCEL_DEPLOYMENT.md`. |

---

## 3. Reverse Proxy & HTTPS Cookie Requirements

Because VelaCore sets `HttpOnly; Secure; SameSite=None; Partitioned` session cookies in production (`NODE_ENV=production`) and validates CSRF origin headers:
1. Terminate TLS at the load balancer / reverse proxy and serve the site strictly over `https://`.
2. Forward `Host` (or `X-Forwarded-Host`) matching the browser's `Origin` / `Referer` host.
3. Set `APP_URL` to the exact canonical `https://...` domain.
4. Never weaken `HttpOnly`, `Secure`, `SameSite`, or origin checks to bypass proxy misconfiguration.

---

## 4. Backup Verification & Incident Recovery Procedure

VelaCore stores **AES-256-GCM encrypted** JSON snapshots of all tables in **Cloudflare R2** (`vc_bkp_*`), with SHA-256 checksums recorded in `database_backups`.

### Routine Non-Destructive Verification (Safe on Live Production)
1. Sign in as Owner -> **System Settings -> Backups** (`/owner/settings/backups`).
2. Click **Verify** on the latest backup (`POST /api/owner/backups/:id/verify`) to confirm R2 download, decryption, and SHA-256 integrity.
3. Click **Dry Run Restore** (`mode: "dry_run"`) or **Isolated Schema Test** (`mode: "isolated_schema_verify"`) to verify schema load parity in an isolated `:memory:` SQLite database without touching live Turso data.

### Disaster Recovery Procedure (Maintenance Window)
1. **Pause Traffic:** Enable maintenance mode or scale traffic down so no POS sales or stock updates happen during recovery.
2. **Preserve Current State:** Capture a point-in-time Turso snapshot / branch (`turso db branches create ...`) before modifying any live table.
3. **Download & Verify Snapshot:** Download the target verified backup from `/owner/settings/backups` (or fetch from R2 and decrypt using `BACKUP_ENCRYPTION_KEY` + verify `X-Backup-SHA256`).
4. **Restore into Staging Turso DB First:** Provision a fresh Turso database, run `npm run turso:init-schema`, load the verified snapshot tables in dependency order, and run `npm run turso:verify-parity` + accounting reconciliation checks (`/owner/accounting/health`).
5. **Cut Over Connection:** Update `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` secrets to point to the verified restored database, restart the Next.js service, confirm `/api/health`, and verify login + dashboard totals before reopening the shop.

---

## 5. Application Rollback Plan (Zero Data Loss)

Application rollbacks **must never wipe, drop, or reset Turso tables or R2 objects**.

1. **Detecting a Bad Deployment:**
   - Monitor `GET /api/health` (`status: "ok"`), HTTP `5xx` error rates, `/owner/settings/system-health`, and login/POS checkout smoke checks immediately after deploy.
2. **Immediate Code Rollback (Platform Revision):**
   - Revert the active container/release to the previous known-good Next.js deployment revision, or redeploy the previous tagged Git commit using the existing production environment secrets.
3. **Emergency Fallback to Express + Vite Runtime (Pre-Phase 7):**
   - While Phase 6 preserves Express + Vite fallback files (`server.ts`, `src/App.tsx`, `src/pages/*`), switching the start command back to:
     ```bash
     npm run build && npm start
     ```
     immediately restores the verified Express 4 + Vite 8 runtime against the exact same Turso database and Cloudflare R2 bucket.
4. **Schema Safety During Rollback:**
   - Because Phase 6 introduces **zero** breaking database schema changes, older application revisions remain 100% schema-compatible with the 52-table Turso database.
5. **Post-Rollback Verification:**
   - Verify `GET /api/health` -> `200 ok`.
   - Sign in as Owner, confirm `/owner/dashboard` loads, verify `/owner/accounting/health`, and confirm no errors in server logs.
