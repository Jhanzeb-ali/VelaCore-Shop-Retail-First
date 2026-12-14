# VelaCore — Cosmetics & Beauty Retail Management System

**VelaCore** is a private, single-shop retail management system built for cosmetics and beauty stores operating in **PKR** (integer paisa precision) and **`Asia/Karachi` (`UTC+05:00`)** time.

## Architecture Overview

- **Application & API Runtime:** Next.js 16.5 App Router (`next-app/`) + React 19 + TypeScript + Tailwind CSS 4 + `lucide-react`, running on Node.js `22.x` (`export const runtime = 'nodejs'`).
- **Database (Exclusive):** **Turso (libSQL / SQLite)** via `@libsql/client` + Drizzle ORM (`src/db/sqlite-schema.ts`, `src/db/turso-schema.ts`, `src/db/runtime.ts`), using `PRAGMA foreign_keys = ON`, serialized `BEGIN IMMEDIATE` write transactions, atomic database-backed sequence counters (`sequence_counters`), lease locks (`distributed_lock_leases`), deployment-time versioned migrations (`turso:migrate`), and idempotency keys on financial and stock mutations.
- **File & Backup Storage (Exclusive):** **Cloudflare R2** S3v4 object storage (`R2_*`) for all product images, shop/PDF logos, expense receipts, uploaded documents, and persistent backups (`503 R2_NOT_CONFIGURED` if unconfigured; zero database binary fallback). Includes direct presigned `PUT`/`GET` transfers, strict magic-byte validation (`JPEG`, `PNG`, `WebP`, `PDF`), SHA-256 verification, and server-side RBAC enforcement on `/api/images/[storageKey]`.
- **Authentication & RBAC:** Firebase Authentication + Argon2id password hashing, DB-backed `HttpOnly` cookie sessions (`velacore_session`), CSRF/Origin validation, persistent Turso rate limiting, forced temporary-password change on onboarding, and strict Owner vs. Seller separation (`403` enforcement + complete cost/profit confidentiality for Sellers).

---

## Core Modules

1. **Authentication, Sessions & Team Control:** One-time Owner bootstrap (`OWNER_BOOTSTRAP_SECRET`), Argon2id login, Firebase Google Sign-In verification, rate limiting, Seller provisioning, deactivation/session revocation, and audit logging.
2. **Product & Category Catalog:** Normalized SKU/barcode/category uniqueness, retail cosmetics units, PKR price history tracking, and magic-byte verified Cloudflare R2 image uploads.
3. **Inventory & Stock Purchases:** Weighted Average Cost (WAC) valuation ledger, immutable `inventory_movements`, Draft/Received/Cancelled stock purchases, and Supplier payment tracking.
4. **Point of Sale (POS) & Sales:** Server-authoritative pricing, line/order discount policy, serialized atomic stock deduction, partial/unpaid sales, follow-up collections, and Owner order cancellation.
5. **Invoicing, Receipts & PDF Generation:** Immutable `invoices` & `payment_receipts` snapshots, in-memory `pdf-lib` binary PDF exports (`58mm`, `80mm`, `A4`), and `classic`/`compact`/`modern` thermal & A4 browser print views.
6. **Returns & Refunds:** 7 standardized return reasons, `restock` / `damaged` / `expired` dispositions, multi-payout `refunds` (`cash`, `bank_transfer`, `digital`, `store_credit`), and historical price fidelity.
7. **Dashboards & Analytics:** Server-side PKT aggregation dashboards for Owner (sales, COGS, profit, sellers, products, inventory) and Seller (personal sales counter metrics without cost/profit exposure).
8. **Double-Entry Accounting & Expenses:** 33-account Chart of Accounts, balanced `journal_entries` & `journal_entry_lines` across all operations, Operating Expenses with R2 receipt attachments & reversals, Cash/Bank management, Receivables Aging, Payables, P&L, Cash Flow, and Accounting Health checks.
9. **Customer & Supplier CRM:** Normalized Pakistan phone dedupe, duplicate Customer merge, private Owner notes vs. counter notes, purchase/order/return/payment timelines, and CRM CSV reports.
10. **Batch, FEFO & Expiry Management:** Batch/lot tracking, automatic FEFO POS allocation (with Owner-only batch override), quarantine split/release/write-offs, PKT expiry monitoring windows, reorder suggestions, and physical cycle stock counts.
11. **Notifications & Business Automation:** In-app notification bell/center, event-driven triggers, and 8 Vercel Cron / internal automation endpoints protected by `CRON_SECRET` and Turso distributed lock leases.
12. **Reports & Data Exports:** Unified Owner Reports Center spanning 18 report categories with CSV, Excel (`.xlsx`), Multi-Sheet Workbook, and PDF export formats.
13. **System Settings, Security & Backup:** 12-section Owner Settings Hub with persistent Cloudflare R2 gzip/AES-256-GCM backups, SHA-256 verification, `dry_run` + isolated in-memory SQLite restore verification, guarded `controlled_apply` (`409` runbook gate), and retention pruning.

---

## Documentation

- [`docs/VERCEL_DEPLOYMENT.md`](docs/VERCEL_DEPLOYMENT.md) — Vercel Root Directory, Next.js build settings, R2 presigned transfers, and 8 UTC Cron schedules
- [`docs/PRODUCTION_ENVIRONMENT_SETUP.md`](docs/PRODUCTION_ENVIRONMENT_SETUP.md) — Production environment variable checklist, Turso migrations & Cloudflare R2 setup
- [`docs/PRODUCTION_DEPLOYMENT_AND_ROLLBACK.md`](docs/PRODUCTION_DEPLOYMENT_AND_ROLLBACK.md) — Node.js deployment runbook, backup verification, and zero-data-loss rollback procedure
- [`docs/SECURITY_AND_OPERATIONS.md`](docs/SECURITY_AND_OPERATIONS.md) — Security architecture, backup/restore runbook, and R2 operations

---

## Environment Variables

Configure environment variables in your deployment environment (see `.env.example` for template keys):

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | Optional (`3000`) | HTTP port for `npm start` (`next start next-app -p ${PORT:-3000}`) |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | **Yes (Required in Production)** | Exclusive Turso (libSQL) application database connection |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | **Yes (Required for Uploads & Backups)** | Exclusive Cloudflare R2 S3v4 object storage (`R2_ENDPOINT` and `R2_PUBLIC_URL` optional) |
| `OWNER_BOOTSTRAP_SECRET` | **Yes (Production)** | Guards one-time `POST /api/auth/bootstrap-owner` setup |
| `CRON_SECRET` | **Yes (Scheduled Automation)** | Guards `GET`/`POST /api/internal/jobs/*` endpoints (`>= 16` chars) |
| `BACKUP_ENCRYPTION_KEY` | **Yes (Production)** | Enables AES-256-GCM encryption at rest for persistent R2 backups (`>= 16` chars) |
| `APP_URL` | **Yes (Production)** | Public HTTPS origin URL for origin checks, receipts, and Firebase domain alignment |
| `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | **Yes (Outside GCP ADC)** | Firebase Admin token verification on Vercel / Node.js hosts |
| `SMTP_HOST`, `RESEND_API_KEY`, `SMS_API_KEY`, `SMS_SENDER_ID`, `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | Optional | Optional external notification delivery adapters |

---

## Scripts

```bash
npm run dev                   # Run Next.js App Router development server on port 3000
npm run dev:next              # Run Next.js App Router development server on port 3001
npm run lint                  # Run root TypeScript type check (tsc --noEmit)
npm run build                 # Build Next.js production bundle (next build next-app)
npm run build:next            # Build Next.js production bundle (used by vercel.json)
npm start                     # Start Next.js production server on ${PORT:-3000}
npm run env:check -- --strict # Validate production env readiness (without printing secrets)
npm run turso:migrate         # Apply versioned idempotent Turso schema & index migrations
npm run turso:migrate:status  # Inspect applied Turso migration status
npm run turso:verify-parity   # Verify 48 business tables, 24 relations, and composite indexes
npm run turso:init-schema     # Initialize clean Turso schema (4 foundation + 48 business tables)
npm run r2:verify-live        # Verify live Cloudflare R2 connectivity & RBAC workflows
npm test                      # Run automated unit, security & Next.js HTTP integration suite
npm run test:browser          # Run Playwright Chromium E2E against Next.js production build
```
