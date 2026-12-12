import type { NextRequest } from 'next/server';
import {
  automationJobParamSchema,
  runAutomationJobBodySchema,
} from '@velacore/server/lib/validations/notifications.ts';
import { runScheduledJob } from '@velacore/server/services/automation.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
} from '../../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ jobName: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'automation:run',
    });
    if (!auth.ok) return auth.response;

    const { jobName } = await params;
    const jobParsed = automationJobParamSchema.safeParse(jobName);
    if (!jobParsed.success) {
      return apiError(400, 'INVALID_JOB_NAME', 'Unsupported automation job name');
    }

    const bodyParsed = await parseJsonWithSchema(req, runAutomationJobBodySchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid job options',
    });
    if (!bodyParsed.ok) return bodyParsed.response;

    const result = await runScheduledJob(jobParsed.data, {
      triggeredBy: 'manual',
      triggeredByUserId: auth.auth.user.id,
      ipAddress: getClientIp(req),
      force: bodyParsed.data.force,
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

    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/automation/jobs/[jobName]/run error:', error, {
      fallbackMessage: 'Failed to run automation job',
    });
  }
}
