export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') {
    return;
  }
  if (process.env.NEXT_PHASE === 'phase-production-build') {
    return;
  }

  const { ensureTursoCompleteSchemaReady, getTursoConfigStatus } = await import(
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
    const ready = await ensureTursoCompleteSchemaReady();
    if (!ready.inspection.allReady) {
      console.error(
        `[VelaCore Next.js] Turso schema incomplete: missing foundation=${ready.inspection.missingFoundationTables.join(',') || 'none'}, business=${ready.inspection.missingBusinessTables.join(',') || 'none'}`
      );
    }
  } catch (error) {
    console.error('[VelaCore Next.js] Turso startup initialization warning:', error);
  }
}
