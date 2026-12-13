import { NextResponse } from 'next/server';
import { getApps } from 'firebase-admin/app';
import { isFirebaseAdminCredentialConfigured } from '@velacore/server/firebase-admin.ts';
import { isR2Configured } from '@velacore/server/services/r2-storage.service.ts';
import { checkTursoHealth } from '@velacore/server/services/turso-health.service.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const tursoHealth = await checkTursoHealth({ ensureSchema: false });
    const r2Configured = isR2Configured();
    const firebaseAdminReady = getApps().length > 0;
    const firebaseCredentialConfigured = isFirebaseAdminCredentialConfigured();

    const dbReady = !tursoHealth.configured || (tursoHealth.healthy && tursoHealth.schemaReady);
    const status = !tursoHealth.configured
      ? 'unconfigured'
      : !tursoHealth.healthy
        ? 'unhealthy'
        : !tursoHealth.schemaReady
          ? 'schema_not_ready'
          : 'ok';

    return NextResponse.json(
      {
        status,
        app: 'VelaCore',
        runtime: 'nodejs',
        timezone: 'Asia/Karachi',
        currency: 'PKR',
        database: {
          engine: tursoHealth.engine,
          configured: tursoHealth.configured,
          mode: tursoHealth.mode,
          connected: tursoHealth.connected,
          healthy: tursoHealth.healthy,
          foreignKeysEnabled: tursoHealth.foreignKeysEnabled,
          transactionCheckPassed: tursoHealth.transactionCheckPassed,
          foundationSchemaReady: tursoHealth.foundationSchemaReady,
          schemaReady: tursoHealth.schemaReady,
          schemaVersion: tursoHealth.schemaVersion,
          expectedSchemaVersion: tursoHealth.expectedSchemaVersion,
          schemaStatus: tursoHealth.schemaStatus,
        },
        storage: {
          provider: 'Cloudflare R2',
          configured: r2Configured,
        },
        auth: {
          provider: 'Firebase Authentication',
          adminInitialized: firebaseAdminReady,
          credentialConfigured: firebaseCredentialConfigured,
        },
      },
      { status: dbReady ? 200 : 503 }
    );
  } catch (error) {
    console.error('Next.js /api/health error:', error);
    return NextResponse.json(
      {
        status: 'unhealthy',
        app: 'VelaCore',
        runtime: 'nodejs',
        error: { code: 'HEALTH_CHECK_FAILED', message: 'Health verification failed' },
      },
      { status: 503 }
    );
  }
}
