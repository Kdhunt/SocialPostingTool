import type { PrismaClient } from '@ward-comms/database';
import type { EmailProviderAdapter, EmailSendRequest, ProviderSendResult } from '@ward-comms/domain';
import { appendEmailFooter } from '../communication-footer.js';
import type { LiveSendOptions } from '../live-provider-call.js';
import { sendLiveEmailMessage, type LiveEmailCredentials } from './live-email.adapter.js';
import { SimulatedEmailProviderAdapter } from './simulated-email.adapter.js';

/**
 * Campaign email for every ward goes through the site's own email account (the SYSTEM_EMAIL_* settings that
 * also send password resets), so a ward never has to set up an email service. The ward's name is shown as
 * the sender in front of the site's address, for example `"Maple Hollow Ward" <noreply@wardcomms.online>`.
 *
 * The campaign's Email destination still decides that email is sent at all (it is linked to the audience),
 * and must belong to a ward and not be archived. Outside live mode nothing is sent (simulated).
 */
export class SiteEmailProviderAdapter implements EmailProviderAdapter {
  private readonly simulated = new SimulatedEmailProviderAdapter();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly siteCredentials: LiveEmailCredentials | null,
    private readonly sendForReal: boolean,
    private readonly options: LiveSendOptions = {},
  ) {}

  async send(request: EmailSendRequest): Promise<ProviderSendResult> {
    const destination = await this.prisma.communicationDestination.findUnique({
      where: { id: request.destinationId },
      select: { archivedAt: true, ward: { select: { name: true } } },
    });
    if (!destination || destination.archivedAt) {
      return {
        success: false,
        errorCode: 'invalid_destination',
        errorMessage: 'Destination is missing or archived.',
      };
    }
    if (!this.sendForReal) {
      return this.simulated.send(request);
    }
    if (!this.siteCredentials) {
      return {
        success: false,
        errorCode: 'credentials_expired',
        errorMessage: 'The site’s email account is not set up (SYSTEM_EMAIL_MODE=live and the SYSTEM_EMAIL_* settings).',
      };
    }
    return sendLiveEmailMessage(
      {
        toAddress: request.toAddress,
        subject: request.subject,
        body: appendEmailFooter(request.body),
        fromName: destination.ward.name,
      },
      this.siteCredentials,
      this.options,
    );
  }
}
