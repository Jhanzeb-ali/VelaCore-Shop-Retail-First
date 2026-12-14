# VelaCore Security, Backup & Operations Runbook

**Application:** VelaCore Single-Shop Cosmetics & Beauty Retail System  
**Architecture:** Next.js 16.5 App Router (`next-app/`) + React 19 + Tailwind CSS 4 + **Turso (libSQL)** + **Cloudflare R2 (`S3v4`)** + Firebase Auth  
**Currency & Timezone:** `PKR` (integer paisa) · `Asia/Karachi` (`UTC+05:00`)

---

## 1. Security Audit & Hardening Summary

### Authentication & Sessions
- **Password Hashing:** `@node-rs/argon2` (`Argon2id`, `memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`), enforcing minimum 8-character strength rules and mandatory temporary password replacement (`mustChangePassword`) on newly provisioned Seller accounts.
- **Session Storage & Cookies:** 32-byte cryptographically random bearer tokens stored strictly as SHA-256 digests (`sessions.token_hash`). Issued via `HttpOnly`, `Path=/`, `Secure; SameSite=None; Partitioned` cookies (`velacore_session`) over HTTPS/proxy (`SameSite=Lax` on plain local HTTP).
- **Configurable Session & Lockout Controls:** Owner settings (`shop_settings.session_timeout_minutes` `15`–`43200`, `shop_settings.max_login_attempts` `3`–`10`) govern new session expiry and Turso-backed rate limiting (`auth_rate_limits`).
- **Owner Session Control:** Active sessions are visible (without raw tokens or hashes) and revocable individually (`POST /api/owner/security/revoke-session`) or shop-wide (`POST /api/owner/security/logout-all`, preserving the current Owner session). Password changes, resets, and Seller deactivation revoke target active sessions immediately.

### Request & Transport Hardening
- **Security Headers (`next-app/next.config.ts`):** `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Content-Security-Policy` restricting `object-src 'none'`, `frame-src 'self' https://*.firebaseapp.com https://accounts.google.com`, `base-uri 'self'`, and `Cache-Control: no-store, no-cache, must-revalidate, private` on all `/api/*` routes.
- **CSRF Protection:** Cookie-authenticated mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) verify `Origin`/`Referer` host against `Host` / `X-Forwarded-Host` (or `X-Requested-With`).
- **RBAC & Data Confidentiality:** Every administrative endpoint checks `requireAuth`, `requireOwner`, and fine-grained permissions (`settings:manage`, `backups:export`, `accounting:manage`, etc.). Sellers receive HTTP `403` on Owner routes and never receive `purchasePricePaisa`, Weighted Average Cost (WAC), COGS, profit margins, or secret keys.
- **Upload & Export Protection:** Uploaded product images, shop logos, documents, and expense attachments undergo strict server-side binary magic-byte inspection (`JPEG`, `PNG`, `WebP`, and `PDF` where permitted), blocking spoofed SVG/HTML/executable uploads (`400`). CSV and Excel exports neutralize spreadsheet formula prefixes.

---

## 2. Backup & Restore Runbook

### Snapshot Pipeline & Encryption
- **Snapshot Format:** Full logical export serialized as JSON with explicit row counts, schema manifest version, and `Asia/Karachi` metadata (`database_backups`), compressed with `gzip`.
- **Encryption at Rest:** When `BACKUP_ENCRYPTION_KEY` (`>= 16` characters) is configured in server environment secrets, compressed snapshots are encrypted using **AES-256-GCM** (random 12-byte IV + 16-byte authentication tag stored on `database_backups`). When `BACKUP_ENCRYPTION_KEY` is unset, backups are stored as unencrypted `gzip` and clearly marked `isEncrypted: false` in UI/health readouts.
- **Dual Integrity Checksums:** Records both stored artifact `checksum_sha256` and decompressed JSON `payload_checksum_sha256`. Any byte tampering causes `POST /api/owner/backups/:id/verify` and downloads to fail explicitly.
- **Storage Backend (Exclusive):** All backups are uploaded as verified v1 envelopes to **Cloudflare R2** (`vc_bkp_*.enc` / `.gz`). Backup creation fails explicitly (`503 R2_NOT_CONFIGURED`) if `R2_*` credentials are missing; binary payloads are never stored in Turso.

### Verification & Safe Restore Modes (`POST /api/owner/backups/:id/restore`)
1. **`dry_run`:** Downloads, decrypts/decompresses, validates SHA-256 hashes, verifies all expected entity arrays, and compares snapshot counts against the live Turso database without modifying any tables.
2. **`isolated_schema_verify`:** Requires exact confirmation phrase `VERIFY RESTORE <backupNumber>`. Initializes a full 48-table schema inside an ephemeral `:memory:` libSQL database, loads and verifies snapshot record parity, and discards the in-memory instance with zero side effects on live tables.
3. **`controlled_apply` (Maintenance Guard):** Live in-flight database overwrite via web request is intentionally blocked (`409 MAINTENANCE_RUNBOOK_REQUIRED`) to prevent partial ledger corruption during active POS requests. Log attempts are audited in `database_restore_logs`.

### Offline Maintenance Restore Procedure (Production Recovery)
1. Announce maintenance window and pause incoming traffic to the Next.js deployment.
2. Capture a pre-restore safety Turso backup/branch point via Turso CLI (`turso db branches` or snapshot).
3. Download the verified target backup artifact via `GET /api/owner/backups/:id/download` (or verify its `X-Backup-SHA256` header).
4. Initialize a clean Turso database target via `npm run turso:init-schema` and replay validated table inserts in FK dependency order inside serialized `BEGIN IMMEDIATE` transactions.
5. Bring the server back online, verify `/api/health`, `/api/accounting/health` (`overallStatus === 'healthy'`), and Owner dashboard totals before re-opening POS counters.

### Automated Backup Scheduling (`CRON_SECRET`)
Schedule HTTP `POST` jobs in `Asia/Karachi` with `Authorization: Bearer <CRON_SECRET>`:
- `POST /api/internal/jobs/daily-backup` — Recommended daily at `02:00` PKT (respects `autoBackupEnabled` & `autoBackupFrequency === 'daily'`).
- `POST /api/internal/jobs/weekly-backup` — Recommended Sundays at `02:30` PKT (respects `autoBackupEnabled`).
- `POST /api/internal/jobs/backup-cleanup` — Recommended daily at `03:30` PKT (prunes snapshots past `backupRetentionDays` while always preserving at least the **3 newest** completed backups).

---

## 3. Cloudflare R2 Storage Management & Access Control

- **Environment Configuration:** Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET_NAME` (plus optional `R2_ENDPOINT` and `R2_PUBLIC_URL`) in server environment secrets. Credentials are never exposed to client code or public health endpoints.
- **Exclusive R2 Writes:** Product images (`POST /api/uploads/image`, `/api/products/upload-image`), shop/PDF logos (`POST /api/uploads/logo`), expense receipts (`POST /api/expenses/attachments`), private documents (`POST /api/uploads/document`), and persistent backups (`POST /api/owner/backups`) fail explicitly (`503 R2_NOT_CONFIGURED` or `502` on verified upload failure) without writing binary data to Turso.
- **Public vs. Private Asset RBAC (`GET /api/images/:storageKey`):**
  - Linked product images and shop/invoice logos are served publicly with `Cache-Control: public, max-age=31536000, immutable`.
  - Expense receipts (`vc_exp_*`), private documents (`vc_doc_*`), and unlinked drafts require valid authentication (`401`) and strict authorization (`403` for unauthorized Sellers or non-uploaders; Owner allowed) with `Cache-Control: no-store, no-cache, must-revalidate, private`.
  - Backup object keys (`vc_bkp_*`) are blocked completely on asset routes; backup downloads require Owner authentication via `GET /api/owner/backups/:id/download`.
- **Orphaned Asset Cleanup (`POST /api/owner/storage/cleanup-orphans`):** Scans `uploaded_assets` and deletes unreferenced files from R2/metadata **only** if their `storageKey` is absent from:
  - `products.image_storage_key`
  - `shop_settings.shop_logo_url`
  - `invoices.shop_logo_url_snapshot` (protects logos on historical issued invoices)
  - `expenses.attachment_storage_key`

---

## 4. Database Maintenance & Concurrency Safety

- **Indexed PKT & Operational Queries:** Analytics, reporting, batch FEFO allocation, and alert scans use indexed `sold_at`, `received_at`, `created_at`, `refunded_at`, `expense_date`, and `(source_type, source_id, source_event)` columns with `Asia/Karachi` time bounds.
- **Concurrency Safety:** Stock checkout (`lockProductAndBalance`), FEFO batch deduction, order/return settlements, atomic document codes (`sequence_counters`), and cron/backup locking (`distributed_lock_leases`) serialize safely under Turso `BEGIN IMMEDIATE` transactions with idempotency keys.
- **Retention Hygiene:** Expired notifications (`notification-cleanup`), expired sessions (`expires_at`), stale rate-limit windows (`auth_rate_limits`), and aged backups beyond `backupRetentionDays` (`backup-cleanup`, minimum 3 retained) keep database size bounded.
