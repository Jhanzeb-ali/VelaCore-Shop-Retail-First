# VelaCore Production Environment Setup & Verification Guide

**Permanent Production Architecture:**
- **Application Framework:** Next.js 16.5.1 App Router + React 19 + TypeScript + Tailwind CSS 4 (`next-app/`)
- **Database & ORM:** Turso (libSQL / SQLite) + Drizzle ORM 0.45.4 (**ONLY** — 52 tables: 4 foundation + 48 business)
- **File & Object Storage:** Cloudflare R2 (**ONLY** — product images, shop logos, expense receipts/documents, encrypted backups)
- **Authentication:** Firebase Authentication + VelaCore HttpOnly (`Secure; SameSite=None; Partitioned` in production) server sessions
- **Runtime:** Node.js (`v22+` recommended; Edge runtime is NOT supported)
- **Fallback (Preserved for Phase 7):** Express 4 + React 19 + Vite 8 (`server.ts`, `src/App.tsx`)

---

## 1. Environment Variable Inventory (Exact Source-Code Names)

### A. Public Browser Configuration
VelaCore does **not** embed private secrets in `NEXT_PUBLIC_*` or `VITE_*` variables. Public Firebase Web SDK parameters are loaded from `firebase-applet-config.json` (`projectId`, `appId`, `apiKey`, `authDomain`, `storageBucket`, `messagingSenderId`, `oAuthClientId`).

### B. Server-Only Secrets (Must Never Be Exposed Client-Side)

| Variable | Required | Purpose & Format |
| :--- | :--- | :--- |
| `TURSO_DATABASE_URL` | **Yes** | Remote Turso libSQL URL (`libsql://<db>-<org>.turso.io` or `https://...`). Never use `file:` or `:memory:` in cloud production. |
| `TURSO_AUTH_TOKEN` | **Yes** | Read/write Turso database auth token (`turso db tokens create`). |
| `R2_ACCOUNT_ID` | **Yes** | 32-character Cloudflare Account ID. |
| `R2_ACCESS_KEY_ID` | **Yes** | S3-compatible R2 API token Access Key ID scoped to the VelaCore bucket. |
| `R2_SECRET_ACCESS_KEY` | **Yes** | S3-compatible R2 API token Secret Access Key. |
| `R2_BUCKET_NAME` | **Yes** | Dedicated private Cloudflare R2 bucket name. |
| `OWNER_BOOTSTRAP_SECRET` | **Yes** | Random secret (`>= 16` chars, `>= 32` recommended). Guards `POST /api/auth/bootstrap-owner` until the Owner account is initialized. |
| `BACKUP_ENCRYPTION_KEY` | **Yes** | Random secret (`>= 16` chars, `>= 32` recommended). Enables **AES-256-GCM** encryption at rest for R2 backup archives. |
| `CRON_SECRET` | **Yes** | Random secret (`>= 16` chars, `>= 32` recommended). Guards all 8 `/api/internal/jobs/*` endpoints using timing-safe SHA-256 comparison (`Authorization: Bearer <CRON_SECRET>` or `x-cron-secret`). |
| `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` | Outside GCP | Firebase Admin service-account credentials for non-GCP hosts (Render, Railway, Fly.io, Vercel, VPS). Alternatively set `GOOGLE_APPLICATION_CREDENTIALS` pointing to a service-account JSON file, or rely on automatic Cloud Run ADC on GCP. |

Generate independent cryptographic secrets with:
```bash
openssl rand -base64 32
```

### C. Deployment-Platform & Domain Variables

| Variable | Required | Notes |
| :--- | :--- | :--- |
| `NODE_ENV` | **Yes** | Must be `production`. |
| `APP_URL` | **Yes** | Canonical `https://...` production origin URL (used for CORS/origin checks, receipt links, and notifications). |
| `PORT` | **Platform** | HTTP listen port (`3000` or platform-injected `$PORT` passed to `next start next-app -p $PORT`). |

### D. Optional Configuration

| Variable | Required | Notes |
| :--- | :--- | :--- |
| `R2_ENDPOINT` | Optional | Explicit S3 endpoint (`https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`). Auto-derived from `R2_ACCOUNT_ID` when unset. |
| `R2_PUBLIC_URL` | Optional | Optional HTTPS custom domain / public URL for R2. Private documents, expense attachments, and backups always stream through server-authorized API routes. |
| `SMTP_HOST`, `SMTP_FROM` | Optional | Optional transactional SMTP email alerts (`SMTP_FROM` required with `SMTP_HOST`). |
| `RESEND_API_KEY` | Optional | Optional Resend email API key. |
| `SMS_API_KEY`, `SMS_SENDER_ID` | Optional | Optional SMS notification gateway credentials. |
| `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | Optional | Optional WhatsApp Cloud API notification credentials. |

### E. Development & Test-Only Variables (Never Set in Production)
- `PLAYWRIGHT_OWNER_BOOTSTRAP_SECRET`, `PLAYWRIGHT_BASE_URL`, `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, `NEXT_PLAYWRIGHT_PORT`
- `RUN_LIVE_TURSO_TESTS`, `REQUIRE_INITIALIZED_TURSO_SCHEMA`, `CONFIRM_CLEAN_TURSO_TARGET`
- `DISABLE_HMR`

---

## 2. External Service Provisioning & Configuration

### Step 1: Initialize & Verify Turso Production Schema (Non-Destructive)
With `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` set in your shell/CI environment:

```bash
# 1. Verify zero schema drift in code definitions
npm run turso:verify-parity

# 2. Read-only inspection of remote database tables & indexes
npx tsx src/server/scripts/init-turso-schema.ts --inspect

# 3. Idempotently create missing tables/indexes (NEVER drops or wipes existing rows)
npm run turso:init-schema
```

Only on a **brand-new empty** database where zero business rows exist:
```bash
npm run turso:init-schema -- --clean --confirm-clean-target
```

### Step 2: Configure Cloudflare R2 Bucket CORS Policy
In **Cloudflare Dashboard -> R2 Object Storage -> `<bucket>` -> Settings -> CORS Policy**, restrict `AllowedOrigins` to your exact production `APP_URL`:

```json
[
  {
    "AllowedOrigins": [
      "https://your-production-domain.example.com"
    ],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": [
      "Authorization",
      "Content-Type",
      "Content-Length",
      "x-amz-date",
      "x-amz-content-sha256"
    ],
    "ExposeHeaders": ["ETag", "Content-Length", "Content-Type"],
    "MaxAgeSeconds": 3600
  }
]
```

### Step 3: Configure Firebase Authentication Authorized Domains
In **Firebase Console -> Authentication -> Settings -> Authorized domains** for project `responsive-nation-sf900`:
- Add your production hostname (e.g. `shop.yourdomain.com` or `*.run.app`).
- Verify Google sign-in provider is enabled and `authDomain` (`responsive-nation-sf900.firebaseapp.com`) matches `firebase-applet-config.json`.
- Never enable public self-registration; only Owner-provisioned users and the one-time bootstrapped Owner can sign in.

### Step 4: Configure Scheduled Cron Jobs (Asia/Karachi)
All 8 Next.js cron endpoints require `POST` with `Authorization: Bearer <CRON_SECRET>` (or `x-cron-secret: <CRON_SECRET>`):

| Endpoint (`POST`) | Recommended Schedule (`Asia/Karachi`) | Purpose |
| :--- | :--- | :--- |
| `/api/internal/jobs/daily-scan` | Daily `09:00 PKT` | Low stock, out-of-stock, expiry, pending refund & receivable scan |
| `/api/internal/jobs/expiry-scan` | Daily `09:15 PKT` | Batch expiry alerts & quarantine checks |
| `/api/internal/jobs/outstanding-balances` | Daily `18:00 PKT` | Overdue receivables & supplier payables reminders |
| `/api/internal/jobs/weekly-summary` | Weekly Mon `09:30 PKT` | Weekly owner sales/profit/stock summary notification |
| `/api/internal/jobs/notification-cleanup` | Weekly Sun `02:00 PKT` | Prunes expired read notifications |
| `/api/internal/jobs/daily-backup` | Daily `23:30 PKT` | Encrypted R2 daily snapshot (honors `autoBackupEnabled`) |
| `/api/internal/jobs/weekly-backup` | Weekly Sun `23:45 PKT` | Encrypted R2 weekly snapshot |
| `/api/internal/jobs/backup-cleanup` | Weekly Sun `03:00 PKT` | Retention pruning (always preserves newest 3 completed backups) |

---

## 3. Live Production Verification Checklist

```bash
# 1. Strict environment check (zero secrets printed)
NODE_ENV=production npm run env:check -- --strict

# 2. Verify TypeScript, Vite fallback, and Next.js production builds
npm run lint
npx tsc --noEmit -p next-app/tsconfig.json
npm run build
npm run build:next

# 3. Verify Turso schema parity & remote Turso health
npm run turso:verify-parity
RUN_LIVE_TURSO_TESTS=true REQUIRE_INITIALIZED_TURSO_SCHEMA=true npx tsx --test tests/turso-foundation.test.ts

# 4. Verify live Cloudflare R2 uploads, RBAC reads, PDF logos & encrypted backups (cleans up all temporary test keys)
npm run r2:verify-live

# 5. Verify live Next.js /api/health endpoint
curl -fsS https://your-production-domain.example.com/api/health
```
