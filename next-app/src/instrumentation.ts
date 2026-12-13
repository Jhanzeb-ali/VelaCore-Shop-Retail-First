export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') {
    return;
  }
  if (process.env.NEXT_PHASE === 'phase-production-build') {
    return;
  }

  const { getTursoConfigStatus, verifyTursoStartupReadiness } = await import(
    '../../src/db/turso.ts'
  );

  const tursoStatus = getTursoConfigStatus();
  if (!tursoStatus.configured) {
    console.warn(
      `[VelaCore Next.js] Turso database not configured (${tursoStatus.error || 'missing TURSO_DATABASE_URL / TURSO_AUTH_TOKEN'}).`
    );
    return;
  }

  try {
    const readiness = await verifyTursoStartupReadiness();
    if (!readiness.ready) {
      console.error(
        `[VelaCore Next.js] Turso schema readiness failed (fail-closed): ${readiness.reason || 'Schema version or required tables missing.'}`
      );
    }
  } catch (error) {
    console.error('[VelaCore Next.js] Turso startup readiness check failed:', error);
  }
}
