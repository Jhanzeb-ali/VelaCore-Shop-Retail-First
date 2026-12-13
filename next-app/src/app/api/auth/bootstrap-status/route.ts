import { ensureRuntimeSchemaReady } from '@velacore/db/runtime.ts';
import { getBootstrapStatus } from '@velacore/server/services/auth.service.ts';
import {
  handleNextAuthRouteError,
  safeJsonOk,
} from '../../../../lib/auth/request-meta.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await ensureRuntimeSchemaReady();
    const status = await getBootstrapStatus();
    const bootstrapConfigured = Boolean(process.env.OWNER_BOOTSTRAP_SECRET?.trim());
    return safeJsonOk({
      success: true,
      data: {
        ...status,
        bootstrapConfigured,
      },
      ...status,
      bootstrapConfigured,
    });
  } catch (error) {
    return handleNextAuthRouteError(
      'Next.js bootstrap status error:',
      error,
      'INTERNAL_ERROR',
      'Unable to check shop setup status'
    );
  }
}
