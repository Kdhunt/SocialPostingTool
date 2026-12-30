import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Campaign, CommunicationChannel } from '@prisma/client';
import type { AppConfig } from '@ward-comms/config';
import {
  computeBatchIdempotencyKey,
  isValidCampaignStatusTransition,
  planDeliveryRecipients,
} from '@ward-comms/domain';
import type { DeliveryBatchDetailDto, DeliveryBatchSummaryDto } from '@ward-comms/validation';
import { processDeliveryRecipient } from '@ward-comms/worker/delivery';
import { createDeliveryProviders } from '@ward-comms/worker/providers';
import { systemEmailCredentialsFromConfig } from '@ward-comms/worker/system-email';
import { AuditService } from '../audit/audit.service.js';
import { AudienceMemberRepository } from '../audiences/repositories/audience-member.repository.js';
import { CampaignRepository } from '../campaigns/repositories/campaign.repository.js';
import {
  CampaignVersionRepository,
  type CampaignVersionWithDetails,
} from '../campaigns/repositories/campaign-version.repository.js';
import { APP_CONFIG } from '../config/app-config.module.js';
import { ContactMethodRepository } from '../directory/repositories/contact-method.repository.js';
import { PersonRepository } from '../directory/repositories/person.repository.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DeliveryQueueService } from './delivery-queue.service.js';
import { DeliveryBatchRepository } from './repositories/delivery-batch.repository.js';
import { DeliveryRecipientRepository } from './repositories/delivery-recipient.repository.js';

export interface DeliveryActionContext {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

const IMMEDIATE_DELIVERY_KICK_LIMIT = 25;

/**
 * Orchestrates Phase 8 delivery: expand recipients (overlap + consent),
 * persist idempotently, enqueue BullMQ jobs, and kick the first batch
 * immediately so serverless deploys do not wait solely on cron.
 */
@Injectable()
export class DeliveryService {
  constructor(
    @Inject(CampaignRepository) private readonly campaigns: CampaignRepository,
    @Inject(CampaignVersionRepository) private readonly versions: CampaignVersionRepository,
    @Inject(AudienceMemberRepository) private readonly audienceMembers: AudienceMemberRepository,
    @Inject(ContactMethodRepository) private readonly contactMethods: ContactMethodRepository,
    @Inject(DeliveryBatchRepository) private readonly batches: DeliveryBatchRepository,
    @Inject(DeliveryRecipientRepository) private readonly recipients: DeliveryRecipientRepository,
    @Inject(DeliveryQueueService) private readonly queue: DeliveryQueueService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonRepository) private readonly people: PersonRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async listForCampaign(wardId: string, campaignId: string): Promise<DeliveryBatchSummaryDto[]> {
    await this.assertCampaignInWard(wardId, campaignId);
    const batches = await this.batches.listForCampaign(campaignId);
    return batches.map((batch) => this.toSummary(batch));
  }

  async getBatch(wardId: string, campaignId: string, batchId: string): Promise<DeliveryBatchDetailDto> {
    await this.assertCampaignInWard(wardId, campaignId);
    const batch = await this.batches.findByIdForWard(wardId, batchId);
    if (!batch || batch.campaignId !== campaignId) {
      throw new NotFoundException('Delivery batch not found.');
    }
    const recipientRows = await this.recipients.listForBatch(batch.id);
    const displayNames = await this.people.listDisplayNamesForWard(
      wardId,
      recipientRows.flatMap((recipient) => (recipient.personId ? [recipient.personId] : [])),
    );
    return {
      ...this.toSummary(batch),
      recipients: recipientRows.map((recipient) => ({
        id: recipient.id,
        personId: recipient.personId,
        displayName: recipient.personId
          ? (displayNames.get(recipient.personId) ?? 'Unknown person')
          : 'Facebook page destination',
        channel: recipient.channel as CommunicationChannel,
        destinationId: recipient.destinationId,
        status: recipient.status,
        skipReason: recipient.skipReason,
        attemptCount: recipient.attemptCount,
        attempts: recipient.attempts.map((attempt) => ({
          id: attempt.id,
          attemptNumber: attempt.attemptNumber,
          status: attempt.status,
          providerMessageId: attempt.providerMessageId,
          errorCode: attempt.errorCode,
          errorMessage: attempt.errorMessage,
          attemptedAt: attempt.attemptedAt.toISOString(),
        })),
      })),
    };
  }

  async startDelivery(
    wardId: string,
    campaignId: string,
    context: DeliveryActionContext,
  ): Promise<DeliveryBatchDetailDto> {
    const campaign = await this.assertCampaignInWard(wardId, campaignId);
    const version = await this.requireCurrentVersion(campaignId);

    if (campaign.status !== 'Approved' && campaign.status !== 'Sending') {
      if (!isValidCampaignStatusTransition(campaign.status, 'Sending')) {
        throw new BadRequestException(`Cannot start delivery for a campaign in status ${campaign.status}.`);
      }
    }

    const idempotencyKey = computeBatchIdempotencyKey(campaignId, version.id);
    const { batch, wasCreated } = await this.batches.findOrCreate({
      wardId,
      campaignId,
      campaignVersionId: version.id,
      idempotencyKey,
      createdByUserId: context.actorUserId,
    });

    if (wasCreated) {
      if (campaign.status !== 'Sending') {
        await this.campaigns.updateStatus(campaignId, 'Sending');
        await this.audit.record({
          wardId,
          actorUserId: context.actorUserId,
          action: 'campaign.status_changed',
          entityType: 'Campaign',
          entityId: campaignId,
          metadata: { from: campaign.status, to: 'Sending' },
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        });
      }

      await this.expandAndPersistRecipients(batch.id, version);
      await this.batches.recomputeCounts(batch.id);
      await this.audit.record({
        wardId,
        actorUserId: context.actorUserId,
        action: 'delivery.batch.started',
        entityType: 'DeliveryBatch',
        entityId: batch.id,
        metadata: { campaignId, campaignVersionId: version.id },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
    }

    const allRecipients = await this.recipients.listForBatch(batch.id);
    const pending = allRecipients.filter((recipient) =>
      recipient.status === 'Pending' || recipient.status === 'Queued' || recipient.status === 'Retrying',
    );
    await Promise.allSettled(pending.map((recipient) => this.queue.enqueue(recipient.id)));
    await this.kickPendingRecipients(pending.map((recipient) => recipient.id));

    if (wasCreated && pending.length === 0) {
      // Expansion produced only Skipped rows (or nothing) — no worker jobs
      // will run, so finalize the batch and campaign here.
      await this.batches.setStatus(batch.id, 'Completed', new Date());
      await this.campaigns.updateStatus(campaignId, 'Sent');
      await this.audit.record({
        wardId,
        actorUserId: context.actorUserId,
        action: 'campaign.status_changed',
        entityType: 'Campaign',
        entityId: campaignId,
        metadata: { from: 'Sending', to: 'Sent', reason: 'no_pending_recipients' },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
    }

    return this.getBatch(wardId, campaignId, batch.id);
  }

  /**
   * Tries the recipients that were not delivered once more, for example after
   * a Facebook Page has been connected again or a wrong address corrected.
   * Only rows that failed for good are touched, so nobody who already has the
   * message gets it twice. People who have since withdrawn consent, removed
   * the address or been marked inactive stay as they are. Earlier attempts
   * remain in the record.
   */
  async retryFailed(
    wardId: string,
    campaignId: string,
    batchId: string,
    context: DeliveryActionContext,
  ): Promise<DeliveryBatchDetailDto> {
    await this.getBatch(wardId, campaignId, batchId);
    const reopened = await this.recipients.reopenFailed(batchId);
    if (reopened.length === 0) {
      throw new BadRequestException('There is nobody left to try again.');
    }
    await this.batches.setStatus(batchId, 'Running', null);
    await this.batches.recomputeCounts(batchId);
    await this.audit.record({
      wardId,
      actorUserId: context.actorUserId,
      action: 'delivery.batch.retried',
      entityType: 'DeliveryBatch',
      entityId: batchId,
      metadata: { campaignId, recipients: reopened.length },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    await Promise.allSettled(reopened.map((id) => this.queue.enqueueRetry(id, 0)));
    await this.kickPendingRecipients(reopened);
    return this.getBatch(wardId, campaignId, batchId);
  }

  /**
   * Process a bounded set of pending recipients in this request so Send now
   * does not wait solely for Vercel Cron / the worker. Remaining jobs stay
   * on Redis for `/api/cron/process-delivery-queue`. Claim guards prevent
   * duplicate sends if cron overlaps.
   */
  private async kickPendingRecipients(deliveryRecipientIds: string[]): Promise<void> {
    const ids = deliveryRecipientIds.slice(0, IMMEDIATE_DELIVERY_KICK_LIMIT);
    if (ids.length === 0) {
      return;
    }

    const providers = createDeliveryProviders({
      mode: this.config.providerMode,
      prisma: this.prisma.client,
      encryptionKey: this.config.providerCredentialsEncryptionKey,
      siteEmail: systemEmailCredentialsFromConfig(this.config.systemEmail),
    });

    for (const deliveryRecipientId of ids) {
      try {
        await processDeliveryRecipient(
          {
            prisma: this.prisma.client,
            providers,
            enqueueRetry: async (retryRecipientId, delayMs) => {
              await this.queue.enqueueRetry(retryRecipientId, delayMs);
            },
          },
          deliveryRecipientId,
        );
      } catch {
        // Queue/cron retries the Pending or Retrying row.
      }
    }
  }

  private async expandAndPersistRecipients(
    deliveryBatchId: string,
    version: CampaignVersionWithDetails,
  ): Promise<void> {
    const audiences = await Promise.all(
      version.audiences.map(async (audience) => ({
        audienceGroupId: audience.audienceGroupId,
        overrideText: audience.overrideText,
        overrideImageAssetId: audience.overrideImageAssetId,
        personIds: await this.audienceMembers.listActivePersonIds(audience.audienceGroupId),
      })),
    );

    const contactMethodRows = await this.contactMethods.listForPersons([
      ...new Set(audiences.flatMap((audience) => audience.personIds)),
    ]);
    const planned = planDeliveryRecipients({
      baseMessage: version.baseMessage,
      baseImageAssetId: version.baseImageAssetId,
      overlapResolutionStrategy: version.overlapResolutionStrategy,
      preferSpecificAudienceGroupId: version.preferSpecificAudienceGroupId,
      audiences,
      channelTexts: version.channelVersions,
      destinations: version.destinations
        .filter((link) => link.destination.archivedAt === null)
        .map((link) => ({
          destinationId: link.destinationId,
          channel: link.destination.channel as CommunicationChannel,
        })),
      contactMethods: contactMethodRows.map((method) => ({
        contactMethodId: method.id,
        personId: method.personId,
        type: method.type,
        value: method.value,
        consentStatus: method.consent?.status ?? 'Unknown',
        archivedAt: method.archivedAt,
      })),
    });
    await this.recipients.createMany(
      planned.map((recipient) => ({ id: randomUUID(), deliveryBatchId, ...recipient })),
    );
  }

  private async assertCampaignInWard(wardId: string, campaignId: string): Promise<Campaign> {
    const campaign = await this.campaigns.findByIdForWard(wardId, campaignId);
    if (!campaign) throw new NotFoundException('Campaign not found.');
    return campaign;
  }

  private async requireCurrentVersion(campaignId: string): Promise<CampaignVersionWithDetails> {
    const version = await this.versions.findCurrentForCampaign(campaignId);
    if (!version) throw new NotFoundException('Campaign version not found.');
    return version;
  }

  private toSummary(batch: {
    id: string;
    campaignId: string;
    campaignVersionId: string;
    status: string;
    totalRecipients: number;
    sentCount: number;
    deadLetteredCount: number;
    skippedCount: number;
    createdAt: Date;
    completedAt: Date | null;
  }): DeliveryBatchSummaryDto {
    return {
      id: batch.id,
      campaignId: batch.campaignId,
      campaignVersionId: batch.campaignVersionId,
      status: batch.status as DeliveryBatchSummaryDto['status'],
      totalRecipients: batch.totalRecipients,
      sentCount: batch.sentCount,
      deadLetteredCount: batch.deadLetteredCount,
      skippedCount: batch.skippedCount,
      createdAt: batch.createdAt.toISOString(),
      completedAt: batch.completedAt?.toISOString() ?? null,
    };
  }
}
