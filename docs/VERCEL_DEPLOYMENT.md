# VelaCore Phase 6: Vercel Deployment Guide

**Architecture Preserved:**
- **Hosting:** Vercel (`Root Directory` left **blank/repository root**; root `vercel.json` builds `next-app` into `next-app/.next`)
- **Application:** Next.js 16.5.1 App Router + React 19 + TypeScript + Tailwind CSS 4
- **Runtime:** Node.js (`22.x` via root `package.json`; all API route handlers and SSR pages run on `nodejs`, zero Edge runtime)
- **Database & ORM:** Turso (libSQL / SQLite) + Drizzle ORM 0.45.4 (**ONLY**)
- **Object Storage:** Cloudflare R2 (**ONLY** — direct presigned PUT/GET URLs + Range magic-byte inspection + streaming backup exports; zero Vercel Blob)
- **Authentication & Sessions:** Firebase Authentication + opaque HttpOnly server sessions stored in Turso (`velacore_session`, SHA-256 hashed)
- **Legacy Fallback (Preserved for Phase 7):** Express 4 + Vite 8 (`server.ts`, `src/App.tsx`, `src/pages/*`, `src/server/routes/*`, `vite.config.ts`)

---

## 1. Repository Layout & Root Directory Compatibility

VelaCore uses a **single-package root-shared layout**:
- Root `/`: `package.json` (`engines.node: "22.x"`, declares `next`), `bun.lock` (sole lockfile), `vercel.json` (authoritative Vercel config), `firebase-applet-config.json`, `src/db/*`, `src/server/*`, `src/shared/*`.
- Next.js app `/next-app`: `next.config.ts`, `tsconfig.json`, `postcss.config.mjs`, `public/*`, `src/*`.
- No duplicate `next-app/package.json`, `next-app/node_modules`, or secondary lockfiles exist.

Because `next-app/` intentionally has no `package.json`, setting Vercel **Root Directory = `next-app`** with `cd ..` commands fails Vercel's Next.js detection (`No Next.js version detected` / Root Directory boundary restrictions). Keeping Vercel **Root Directory blank (repository root)** resolves `package.json`, `bun.lock`, `src/*`, and `next-app/` natively with zero duplication or `cd ..` traversal.

In `next-app/next.config.ts`:
- `experimental.externalDir: true` compiles TypeScript modules from `../src/*` (`@velacore/*`, `@root/*`).
- `turbopack.root` and `outputFileTracingRoot` both resolve to the repository root (`path.resolve(import.meta.dirname, '..')`), ensuring Next.js NFT traces `@libsql/client`, `@node-rs/argon2` (`@node-rs/argon2-linux-x64-gnu`), `firebase-admin`, `exceljs`, `pdf-lib`, and shared `../src/*` files into Vercel Serverless Functions.

---

## 2. Exact Vercel Project Settings

Configure the Vercel project (**Project Settings -> Build & Deployment**):

| Setting | Exact Value |
| :--- | :--- |
| **Framework Preset** | `Next.js` |
| **Root Directory** | *(blank / repository root — do NOT set `next-app`)* |
| **Include source files outside of the Root Directory** | N/A when Root Directory is repository root |
| **Install Command** | `bun install --frozen-lockfile` |
| **Build Command** | `npm run build:next` *(runs `NODE_ENV=production next build next-app` — never root Vite `npm run build`)* |
| **Output Directory** | `next-app/.next` |
| **Node.js Version** | `22.x` *(pinned via root `package.json` `engines.node`)* |

These settings are codified in root `/vercel.json`.

---

## 3. Environment Variables (Preview vs Production Separation)

Never use production Turso or production R2 credentials in **Preview** deployments. Configure **separate** Preview and Production values in **Vercel Project Settings -> Environment Variables**:

### Required Server-Only Variables (Preview & Production isolated)
| Variable | Production | Preview | Purpose |
| :--- | :--- | :--- | :--- |
| `TURSO_DATABASE_URL` | Production `libsql://...` | Separate staging/preview `libsql://...` | Exclusive Turso database URL |
| `TURSO_AUTH_TOKEN` | Production read/write token | Separate preview token | Turso auth token |
| `R2_ACCOUNT_ID` | Cloudflare Account ID | Cloudflare Account ID | R2 account identifier |
| `R2_ACCESS_KEY_ID` | Scoped prod R2 token | Scoped preview R2 token | R2 S3 API access key |
| `R2_SECRET_ACCESS_KEY` | Prod R2 secret | Preview R2 secret | R2 S3 API secret |
| `R2_BUCKET_NAME` | Dedicated prod bucket | Dedicated preview/staging bucket | Prevents preview tests overwriting prod objects |
| `APP_URL` | `https://<prod-domain>` | `https://<preview-domain>` (or branch alias) | Canonical origin & notification links |
| `OWNER_BOOTSTRAP_SECRET` | Prod CSPRNG (>=32 chars) | Separate Preview CSPRNG (>=32 chars) | Guards `/api/auth/bootstrap-owner` |
| `CRON_SECRET` | Prod CSPRNG (>=32 chars) | Separate Preview CSPRNG (>=32 chars) | Vercel Cron `Authorization: Bearer <CRON_SECRET>` |
| `BACKUP_ENCRYPTION_KEY` | Prod CSPRNG (>=32 chars) | Separate Preview CSPRNG (>=32 chars) | AES-256-GCM encryption for R2 backups |
| `FIREBASE_CLIENT_EMAIL` | Service account `client_email` | Service account `client_email` | Firebase Admin token verification on Vercel |
| `FIREBASE_PRIVATE_KEY` | Service account `private_key` | Service account `private_key` | Firebase Admin private key (escaped `\n` and quotes normalized) |

### Optional Variables
- `R2_ENDPOINT`, `R2_PUBLIC_URL`
- `SMTP_HOST`, `SMTP_FROM`, `RESEND_API_KEY`, `SMS_API_KEY`, `SMS_SENDER_ID`, `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`

**Note:** `velacore_session` cookies use 32-byte CSPRNG opaque tokens hashed with SHA-256 in Turso, and CSRF validation checks `Origin` / `Referer` against `X-Forwarded-Host` / `Host` — no extra `SESSION_SECRET` or `CSRF_SECRET` environment variable exists.

---

## 4. Large File Handling (Cloudflare R2 + Vercel 4.5 MB Limit)

Vercel Serverless Functions enforce a 4.5 MB non-streaming request and buffered response cap:
- **Direct-to-R2 Uploads:** `POST /api/uploads/presign` issues short-lived (180s) SigV4 presigned `PUT` URLs bound to `content-type`, `content-length`, RBAC, rate limits, and size caps (2 MB images/expense attachments, 5 MB documents). `POST /api/uploads/complete` verifies size via R2 `HEAD` and reads only the first **64 bytes** via HTTP `Range: bytes=0-63` to enforce JPEG/PNG/WebP/PDF magic bytes (deleting spoofed objects on mismatch) before registering `uploaded_assets` and auditing.
- **CSP Direct-Transfer Allowance:** `next-app/next.config.ts` includes `https://*.r2.cloudflarestorage.com` (plus configured `R2_ENDPOINT`/`R2_PUBLIC_URL` origins) in `connect-src`.
- **Signed Asset Downloads:** `GET /api/images/[storageKey]` checks auth/ownership/RBAC metadata first, then issues a 60s presigned R2 `GET` redirect (`Referrer-Policy: no-referrer`, `Cache-Control: no-store`) whenever `sizeBytes > 3.5 MB` or `?mode=signed` / `?format=json` is requested.
- **Streaming Backup Exports:** `GET /api/owner/backups/[id]/download` and `GET /api/backup/export` stream via `ReadableStream` (`streamTextResponse`), keeping `BACKUP_ENCRYPTION_KEY` server-only while bypassing Vercel's 4.5 MB buffered response cap.

---

## 5. Function Region & Duration Configuration

### Database-Matched Function Region (Do Not Guess)
Inspect your actual Turso database primary region first:
```bash
turso db show <your-turso-db-name>
```
Then set **Project Settings -> Functions -> Function Region** (or `"regions": ["<code>"]` in root `vercel.json`) to the closest Vercel region:

| Turso Primary Location | Recommended Vercel Region |
| :--- | :--- |
| `ap-south-1` (Mumbai) | `bom1` (Mumbai) — lowest latency for Pakistan (`Asia/Karachi`) |
| `ap-southeast-1` (Singapore) | `sin1` (Singapore) |
| `me-central-1` / Middle East | `dxb1` (Dubai) |
| `eu-central-1` (Frankfurt) | `fra1` (Frankfurt) |
| `us-east-1` (N. Virginia) | `iad1` (Washington, D.C.) |

### Targeted `maxDuration` Settings
Only heavy routes define explicit `maxDuration` (`30`–`60`s); standard POS/CRUD routes use the default duration:
- **60s:** `/api/reports/export`, `/api/backup/export`, `/api/owner/backups`, `/api/owner/backups/[id]/restore`, `/api/accounting/backfill`, `/api/accounting/maintenance/backfill`, `/api/owner/automation/jobs/[jobName]/run`, `/api/internal/jobs/{daily-scan,daily-backup,weekly-backup,backup-cleanup}`
- **45s:** `/api/accounting/reports/[type]/pdf`, `/api/exports/[type]`, `/api/accounting/export/[type]`, `/api/owner/backups/[id]/{verify,download}`, `/api/owner/backups/cleanup-expired`, `/api/owner/storage/cleanup-orphans`, `/api/internal/jobs/{expiry-scan,outstanding-balances,weekly-summary,notification-cleanup}`
- **30s:** `/api/invoices/[id]/pdf`, `/api/payment-receipts/[id]/pdf`, `/api/uploads/{presign,complete,image,logo,document}`, `/api/products/upload-image`, `/api/expenses/attachments`, `/api/dashboard/owner`, `/api/accounting/{profit-loss,cash-flow,summary}`, and 17 analytical `/api/reports/*` routes.

---

## 6. Vercel Cron Jobs (`Asia/Karachi` -> UTC)

Vercel Cron executes `GET` requests in **UTC** with `Authorization: Bearer <CRON_SECRET>`. All 8 routes under `/api/internal/jobs/*` export both `GET` (Vercel Cron) and `POST` (manual/legacy callers), preserving constant-time SHA-256 `CRON_SECRET` checks and Turso `withLockLease` idempotency.

Because `Asia/Karachi` (`PKT`) is permanently `UTC+05:00` (no DST):

| Endpoint | Original PKT Schedule | Vercel UTC Cron |
| :--- | :--- | :--- |
| `/api/internal/jobs/daily-scan` | Daily `09:00 PKT` | `0 4 * * *` |
| `/api/internal/jobs/expiry-scan` | Daily `09:15 PKT` | `15 4 * * *` |
| `/api/internal/jobs/outstanding-balances` | Daily `18:00 PKT` | `0 13 * * *` |
| `/api/internal/jobs/weekly-summary` | Mon `09:30 PKT` | `30 4 * * 1` |
| `/api/internal/jobs/notification-cleanup` | Sun `02:00 PKT` | `0 21 * * 6` *(Sat 21:00 UTC)* |
| `/api/internal/jobs/daily-backup` | Daily `23:30 PKT` | `30 18 * * *` |
| `/api/internal/jobs/weekly-backup` | Sun `23:45 PKT` | `45 18 * * 0` |
| `/api/internal/jobs/backup-cleanup` | Sun `03:00 PKT` | `0 22 * * 6` *(Sat 22:00 UTC)* |

> **Vercel Plan Note:** Vercel **Pro** is required for 8 scheduled daily/hourly-capable cron jobs (Hobby plans restrict cron count and frequency).

---

## 7. Local Vercel-Compatible Verification & Production Checklist

Run locally before connecting/deploying to Vercel:
```bash
# 1. Run frozen lockfile install & production Next.js build from root
bun install --frozen-lockfile
npm run build:next

# 2. Verify Vercel workspace structure, lockfiles, runtime='nodejs', crons, and Next traces
npx tsx src/server/scripts/verify-vercel-readiness.ts

# 3. Verify strict environment variables (with target env loaded)
NODE_ENV=production npm run env:check -- --strict

# 4. Initialize/verify Turso schema non-destructively (against preview DB first, then prod DB)
npm run turso:verify-parity
npm run turso:init-schema
```

Before promoting Production:
1. Link GitHub repository in Vercel with **Root Directory left blank** (uses root `vercel.json`).
2. Set isolated **Preview** and **Production** environment variables + match Function Region to `turso db show`.
3. Add Vercel Preview & Production hostnames to **Firebase Console -> Authentication -> Authorized domains** and **Cloudflare R2 -> Bucket Settings -> CORS Policy** `AllowedOrigins` (`PUT`, `GET`, `HEAD`, headers `Content-Type`).
4. Deploy **Preview** first, verify `/api/health`, login, POS checkout, PDF invoice, R2 direct presign upload + signed download, and `GET /api/internal/jobs/daily-scan` with Preview `CRON_SECRET`.
5. Only after Preview verification passes and you explicitly approve cutover, deploy **Production** and verify `https://<prod-domain>/api/health`.
