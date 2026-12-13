import type { NextRequest } from 'next/server';
import { ensureRuntimeSchemaReady } from '@velacore/db/runtime.ts';
import { runScheduledJob } from '@velacore/server/services/automation.service.ts';
import type { AutomationJobName } from '@velacore/shared/catalog.ts';
import {
  authenticateCronSecret,
  getClientIp,
  handleApiError,
  jsonOk,
} from '../index.ts';

export async function handleCronJobRequest(req: NextRequest, jobName: AutomationJobName) {
  const cronAuth = authenticateCronSecret(req);
  if (!cronAuth.ok) return cronAuth.response;

  try {
    await ensureRuntimeSchemaReady();
    const result = await runScheduledJob(jobName, {
      triggeredBy: 'cron',
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return jsonOk(
        {
          success: false,
          error: { code: result.code, message: result.error },
          message: result.error,
          jobRun: result.jobRun,
        },
        result.status
      );
    }

    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError(`Next.js cron job ${jobName} error:`, error, {
      fallbackMessage: `Failed to execute cron job ${jobName}`,
    });
  }
}

export const handleCronJobPost = handleCronJobRequest;

