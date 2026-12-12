import { getRuntimeDb, getRuntimeTables, type RuntimeDb, type RuntimeTables } from '../../db/runtime.ts';

export type DeliveryChannel = 'in_app' | 'email' | 'sms' | 'whatsapp';

export interface OptionalChannelsConfig {
  emailEnabled: boolean;
  smsEnabled: boolean;
  whatsappEnabled: boolean;
}

export interface ChannelDispatchPayload {
  notificationId: number;
  recipientUserId: number;
  title: string;
  message: string;
  severity: string;
  actionUrl?: string | null;
}

export function getConfiguredExternalProviders() {
  return {
    emailConfigured: Boolean(process.env.SMTP_HOST?.trim() || process.env.RESEND_API_KEY?.trim()),
    smsConfigured: Boolean(process.env.SMS_API_KEY?.trim() && process.env.SMS_SENDER_ID?.trim()),
    whatsappConfigured: Boolean(
      process.env.WHATSAPP_API_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim()
    ),
  };
}

/**
 * Dispatches real delivery logs for in-app persistence and optionally records
 * unconfigured status for external channels when toggled without provider credentials.
 * Never fabricates external email/SMS/WhatsApp delivery success.
 */
export async function dispatchNotificationChannels(
  payload: ChannelDispatchPayload,
  optionalChannels: OptionalChannelsConfig,
  executor?: Pick<RuntimeDb, 'insert'>
): Promise<void> {
  const db = executor ?? getRuntimeDb();
  const { notificationDeliveryLogs } = getRuntimeTables();
  const attemptedAt = new Date();
  const rows: Array<RuntimeTables['notificationDeliveryLogs']['$inferInsert']> = [
    {
      notificationId: payload.notificationId,
      channel: 'in_app',
      status: 'delivered',
      provider: 'velacore_internal',
      errorMessage: null,
      attemptedAt,
    },
  ];

  const providers = getConfiguredExternalProviders();

  if (optionalChannels.emailEnabled) {
    rows.push({
      notificationId: payload.notificationId,
      channel: 'email',
      status: providers.emailConfigured ? 'queued_adapter_pending' : 'skipped_unconfigured',
      provider: providers.emailConfigured ? 'configured_smtp_or_api' : 'none',
      errorMessage: providers.emailConfigured
        ? null
        : 'Email provider credentials are not configured on the server',
      attemptedAt,
    });
  }

  if (optionalChannels.smsEnabled) {
    rows.push({
      notificationId: payload.notificationId,
      channel: 'sms',
      status: providers.smsConfigured ? 'queued_adapter_pending' : 'skipped_unconfigured',
      provider: providers.smsConfigured ? 'configured_sms_gateway' : 'none',
      errorMessage: providers.smsConfigured
        ? null
        : 'SMS gateway credentials are not configured on the server',
      attemptedAt,
    });
  }

  if (optionalChannels.whatsappEnabled) {
    rows.push({
      notificationId: payload.notificationId,
      channel: 'whatsapp',
      status: providers.whatsappConfigured ? 'queued_adapter_pending' : 'skipped_unconfigured',
      provider: providers.whatsappConfigured ? 'configured_whatsapp_cloud' : 'none',
      errorMessage: providers.whatsappConfigured
        ? null
        : 'WhatsApp Business API credentials are not configured on the server',
      attemptedAt,
    });
  }

  await db.insert(notificationDeliveryLogs).values(rows);
}
