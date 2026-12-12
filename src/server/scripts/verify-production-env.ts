import 'dotenv/config';
import { getApps } from 'firebase-admin/app';
import {
  isFirebaseAdminCredentialConfigured,
  normalizeFirebasePrivateKey,
} from '../firebase-admin.ts';
import { getTursoConfigStatus } from '../../db/turso.ts';
import { getMissingR2EnvVars, isR2Configured } from '../services/r2-storage.service.ts';
import firebaseConfig from '../../../firebase-applet-config.json' with { type: 'json' };

function evaluateSecret(name: string, minLength = 16, recommendedLength = 32) {
  const value = process.env[name] || '';
  const length = value.trim().length;
  const configured = length > 0;
  const meetsMinimum = length >= minLength;
  const meetsRecommended = length >= recommendedLength;
  const lengthBucket =
    length === 0
      ? 'unset'
      : length < minLength
        ? `too_short (<${minLength})`
        : length < recommendedLength
          ? `acceptable (${minLength}-${recommendedLength - 1})`
          : `strong (>=${recommendedLength})`;

  return {
    configured,
    meetsMinimum,
    meetsRecommended,
    lengthBucket,
  };
}

async function checkCloudRunAdcMetadata(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const strict = process.argv.includes('--strict');
  const turso = getTursoConfigStatus();
  const r2Configured = isR2Configured();
  const r2Missing = getMissingR2EnvVars();

  const cronSecret = evaluateSecret('CRON_SECRET', 16, 32);
  const backupEncryptionKey = evaluateSecret('BACKUP_ENCRYPTION_KEY', 16, 32);
  const ownerBootstrapSecret = evaluateSecret('OWNER_BOOTSTRAP_SECRET', 16, 32);

  const isCloudRunRuntime = Boolean(process.env.K_SERVICE || process.env.CLOUD_RUN_TIMEOUT_SECONDS);
  const isVercelRuntime = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
  const vercelEnv = process.env.VERCEL_ENV || null;
  const adcTokenAvailable = isVercelRuntime ? false : await checkCloudRunAdcMetadata();

  const rawClientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim() || '';
  const normalizedPrivateKey = normalizeFirebasePrivateKey(process.env.FIREBASE_PRIVATE_KEY);
  const privateKeyPemValid =
    normalizedPrivateKey.includes('-----BEGIN PRIVATE KEY-----') &&
    normalizedPrivateKey.includes('-----END PRIVATE KEY-----');
  const explicitServiceAccountEnv = Boolean(rawClientEmail && privateKeyPemValid);
  const adminCredentialConfigured = isFirebaseAdminCredentialConfigured();

  const clientConfigPresent = Boolean(
    firebaseConfig?.projectId?.trim() &&
      firebaseConfig?.apiKey?.trim() &&
      firebaseConfig?.authDomain?.trim()
  );

  const blockers: string[] = [];
  const isolationWarnings: string[] = [];

  if (!turso.configured) {
    blockers.push(`Turso not configured (${turso.error || 'TURSO_DATABASE_URL/TOKEN missing'})`);
  }
  if (!r2Configured) {
    blockers.push(`Cloudflare R2 not configured (missing: ${r2Missing.join(', ')})`);
  }
  if (!cronSecret.meetsMinimum) {
    blockers.push('CRON_SECRET missing or shorter than 16 characters');
  }
  if (!backupEncryptionKey.meetsMinimum) {
    blockers.push('BACKUP_ENCRYPTION_KEY missing or shorter than 16 characters (AES-256-GCM disabled)');
  }
  if (!ownerBootstrapSecret.meetsMinimum) {
    blockers.push('OWNER_BOOTSTRAP_SECRET missing or shorter than 16 characters');
  }
  if (!clientConfigPresent) {
    blockers.push('firebase-applet-config.json missing projectId/apiKey/authDomain');
  }
  if (rawClientEmail && !privateKeyPemValid) {
    blockers.push('FIREBASE_PRIVATE_KEY is missing a valid PEM private key header/footer');
  }
  if (!adcTokenAvailable && !adminCredentialConfigured) {
    blockers.push(
      'Firebase Admin ADC/service-account credentials unavailable (FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY required on Vercel)'
    );
  }

  const rawAppUrl = process.env.APP_URL?.trim() || '';
  let appUrlHost: string | null = null;
  if (rawAppUrl) {
    try {
      appUrlHost = new URL(rawAppUrl).host;
    } catch {
      blockers.push('APP_URL is not a valid URL');
    }
  }
  const appUrlIsHttps = /^https:\/\//i.test(rawAppUrl);
  if (process.env.NODE_ENV === 'production' && !appUrlIsHttps) {
    blockers.push('APP_URL must be configured with an https:// origin in production');
  }

  // Preview vs Production environment isolation checks (never inspect or print secret values)
  const tursoHostLower = (turso.targetHost || '').toLowerCase();
  const r2BucketName = process.env.R2_BUCKET_NAME?.trim() || '';
  const r2BucketLower = r2BucketName.toLowerCase();
  if (vercelEnv === 'preview') {
    if (/(^|[-_.])(prod|production)([-_.]|$)/.test(tursoHostLower)) {
      blockers.push(
        'Preview deployment appears pointed at a production-named Turso host; assign an isolated Preview Turso DB.'
      );
    }
    if (/(^|[-_.])(prod|production)([-_.]|$)/.test(r2BucketLower)) {
      blockers.push(
        'Preview deployment appears pointed at a production-named R2 bucket; assign an isolated Preview R2 bucket.'
      );
    }
  } else if (vercelEnv === 'production') {
    if (/(^|[-_.])(preview|staging|dev|test)([-_.]|$)/.test(tursoHostLower)) {
      blockers.push(
        'Production deployment appears pointed at a preview/staging Turso host; verify Production Turso credentials.'
      );
    }
    if (/(^|[-_.])(preview|staging|dev|test)([-_.]|$)/.test(r2BucketLower)) {
      blockers.push(
        'Production deployment appears pointed at a preview/staging R2 bucket; verify Production R2 bucket.'
      );
    }
  } else if (isVercelRuntime) {
    isolationWarnings.push(
      'VERCEL_ENV is unset; ensure Preview and Production environment variables in Vercel Project Settings use separate Turso DBs, R2 buckets, and secrets.'
    );
  }

  const report = {
    checkedAt: new Date().toISOString(),
    nodeVersion: process.version,
    databaseEngine: 'turso',
    storageEngine: 'cloudflare-r2',
    environment: {
      nodeEnv: process.env.NODE_ENV || 'development',
      port: Number(process.env.PORT || 3000),
      appUrlConfigured: Boolean(rawAppUrl),
      appUrlIsHttps,
      appUrlHost,
      isCloudRunRuntime,
      isVercelRuntime,
      vercelEnv,
    },
    turso: {
      configured: turso.configured,
      mode: turso.mode,
      targetHost: turso.targetHost,
      urlPresent: turso.urlPresent,
      authTokenPresent: turso.authTokenPresent,
    },
    r2: {
      configured: r2Configured,
      bucketName: r2BucketName || null,
      missingEnvVars: r2Missing,
      customEndpointConfigured: Boolean(process.env.R2_ENDPOINT?.trim()),
      publicUrlConfigured: Boolean(process.env.R2_PUBLIC_URL?.trim()),
    },
    secrets: {
      cronSecret,
      backupEncryptionKey,
      ownerBootstrapSecret,
    },
    firebase: {
      clientConfigPresent,
      adminInitializedApps: getApps().length,
      adminCredentialConfigured,
      adcTokenAvailable,
      explicitServiceAccountEnv,
      privateKeyPemValid,
    },
    optionalNotifications: {
      smtpConfigured: Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_FROM?.trim()),
      resendConfigured: Boolean(process.env.RESEND_API_KEY?.trim()),
    },
    isolationWarnings,
    cutoverBlockersCount: blockers.length,
    cutoverBlockers: blockers,
    readyForProduction: blockers.length === 0,
  };

  console.log(JSON.stringify(report, null, 2));

  if (strict && blockers.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Environment check failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
