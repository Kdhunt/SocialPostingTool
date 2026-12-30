import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@ward-comms/database';
import type { CommunicationChannel } from '@ward-comms/domain';
import {
  computeBatchIdempotencyKey,
  isValidCampaignStatusTransition,
  planDeliveryRecipients,
  type OverlapResolutionStrategy,
} from '@ward-comms/domain';
import type { Queue } from 'bullmq';
import type { DeliveryJobData, DeliveryJobResult } from '@ward-comms/domain';
import { logger } from '../logger.js';

export interface SchedulePollerDeps {
  prisma: PrismaClient;
  deliveryQueue: Queue<DeliveryJobData, DeliveryJobResult>;
}

/**
 * Finds CampaignSchedule rows that are due and starts delivery for each
 * associated campaign. Idempotent — reuses an existing DeliveryBatch when
 * send was already started for the current campaign version.
 */
export async function processDueSchedules(deps: SchedulePollerDeps): Promise<number> {
  const now = new Date();
  const dueSchedules = await deps.prisma.campaignSchedule.findMany({
    where: {
      scheduledFor: { lte: now },
      cancelledAt: null,
      campaign: { status: 'Scheduled', archivedAt: null },
    },
    include: {
      campaign: { select: { id: true, wardId: true, status: true } },
      createdBy: { select: { id: true } },
    },
    orderBy: { scheduledFor: 'asc' },
    take: 20,
  });

  let started = 0;
  for (const schedule of dueSchedules) {
    try {
      const didStart = await startScheduledCampaignDelivery(deps, {
        wardId: schedule.campaign.wardId,
        campaignId: schedule.campaign.id,
        actorUserId: schedule.createdByUserId ?? schedule.createdBy?.id ?? null,
      });
      if (didStart) started += 1;
    } catch (error) {
      logger.error(
        { scheduleId: schedule.id, campaignId: schedule.campaignId, error },
        'Failed to process due campaign schedule',
      );
    }
  }
  return started;
}

async function startScheduledCampaignDelivery(
  deps: SchedulePollerDeps,
  input: { wardId: string; campaignId: string; actorUserId: string | null },
): Promise<boolean> {
  const campaign = await deps.prisma.campaign.findFirst({
    where: { id: input.campaignId, wardId: input.wardId, archivedAt: null },
  });
  if (!campaign || campaign.status !== 'Scheduled') return false;

  const version = await deps.prisma.campaignVersion.findFirst({
    where: { campaignId: input.campaignId },
    orderBy: { versionNumber: 'desc' },
    include: {
      channelVersions: { select: { channel: true, text: true } },
      audiences: { orderBy: { createdAt: 'asc' } },
      destinations: {
        select: {
          destinationId: true,
          destination: { select: { id: true, channel: true, archivedAt: true } },
        },
      },
    },
  });
  if (!version) return false;

  const idempotencyKey = computeBatchIdempotencyKey(input.campaignId, version.id);
  const existing = await deps.prisma.deliveryBatch.findUnique({
    where: { wardId_idempotencyKey: { wardId: input.wardId, idempotencyKey } },
  });
  if (existing) return false;

  const actorUserId = input.actorUserId ?? campaign.createdByUserId;
  if (!actorUserId) {
    logger.warn({ campaignId: input.campaignId }, 'Skipping scheduled send — no actor user id');
    return false;
  }

  let batch;
  try {
    batch = await deps.prisma.deliveryBatch.create({
      data: {
        wardId: input.wardId,
        campaignId: input.campaignId,
        campaignVersionId: version.id,
        idempotencyKey,
        createdByUserId: actorUserId,
      },
    });
  } catch {
    return false;
  }

  if (isValidCampaignStatusTransition(campaign.status, 'Sending')) {
    await deps.prisma.campaign.update({ where: { id: input.campaignId }, data: { status: 'Sending' } });
    await deps.prisma.auditEvent.create({
      data: {
        wardId: input.wardId,
        actorUserId,
        action: 'campaign.status_changed',
        entityType: 'Campaign',
        entityId: input.campaignId,
        metadata: { from: 'Scheduled', to: 'Sending', trigger: 'schedule_poller' },
      },
    });
  }

  await expandAndPersistRecipients(deps.prisma, batch.id, version);
  await recomputeBatchCounts(deps.prisma, batch.id);

  const pending = await deps.prisma.deliveryRecipient.findMany({
    where: { deliveryBatchId: batch.id, status: 'Pending' },
    select: { id: true },
  });
  await Promise.all(
    pending.map((recipient) =>
      deps.deliveryQueue.add('deliver', { deliveryRecipientId: recipient.id }, { jobId: recipient.id }),
    ),
  );

  if (pending.length === 0) {
    await deps.prisma.deliveryBatch.update({
      where: { id: batch.id },
      data: { status: 'Completed', completedAt: new Date() },
    });
    await deps.prisma.campaign.update({ where: { id: input.campaignId }, data: { status: 'Sent' } });
  }

  await deps.prisma.auditEvent.create({
    data: {
      wardId: input.wardId,
      actorUserId,
      action: 'delivery.batch.started',
      entityType: 'DeliveryBatch',
      entityId: batch.id,
      metadata: {
        campaignId: input.campaignId,
        campaignVersionId: version.id,
        pendingCount: pending.length,
        trigger: 'schedule_poller',
      },
    },
  });

  return true;
}

async function expandAndPersistRecipients(
  prisma: PrismaClient,
  deliveryBatchId: string,
  version: {
    baseMessage: string | null;
    baseImageAssetId: string | null;
    overlapResolutionStrategy: OverlapResolutionStrategy;
    preferSpecificAudienceGroupId: string | null;
    channelVersions: { channel: string; text: string }[];
    audiences: {
      audienceGroupId: string;
      overrideText: string | null;
      overrideImageAssetId: string | null;
    }[];
    destinations: {
      destinationId: string;
      destination: { id: string; channel: string; archivedAt: Date | null };
    }[];
  },
): Promise<void> {
  const audiences = await Promise.all(
    version.audiences.map(async (audience) => ({
      audienceGroupId: audience.audienceGroupId,
      overrideText: audience.overrideText,
      overrideImageAssetId: audience.overrideImageAssetId,
      personIds: (
        await prisma.audienceGroupMember.findMany({
          where: { audienceGroupId: audience.audienceGroupId, person: { archivedAt: null } },
          select: { personId: true },
          orderBy: { createdAt: 'asc' },
        })
      ).map((member) => member.personId),
    })),
  );

  const contactMethodRows = await prisma.contactMethod.findMany({
    where: { personId: { in: [...new Set(audiences.flatMap((audience) => audience.personIds))] }, archivedAt: null },
    include: { consent: true },
    orderBy: { createdAt: 'asc' },
  });

  const rows = planDeliveryRecipients({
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
  }).map((recipient) => ({ id: randomUUID(), deliveryBatchId, ...recipient }));

  if (rows.length > 0) {
    await prisma.deliveryRecipient.createMany({ data: rows });
  }
}

async function recomputeBatchCounts(prisma: PrismaClient, batchId: string): Promise<void> {
  const [totalRecipients, sentCount, deadLetteredCount, skippedCount] = await Promise.all([
    prisma.deliveryRecipient.count({ where: { deliveryBatchId: batchId } }),
    prisma.deliveryRecipient.count({ where: { deliveryBatchId: batchId, status: 'Sent' } }),
    prisma.deliveryRecipient.count({ where: { deliveryBatchId: batchId, status: 'DeadLettered' } }),
    prisma.deliveryRecipient.count({ where: { deliveryBatchId: batchId, status: 'Skipped' } }),
  ]);
  await prisma.deliveryBatch.update({
    where: { id: batchId },
    data: { totalRecipients, sentCount, deadLetteredCount, skippedCount },
  });
}

export function startSchedulePoller(deps: SchedulePollerDeps, intervalMs: number): NodeJS.Timeout {
  const tick = (): void => {
    void processDueSchedules(deps).then((count) => {
      if (count > 0) {
        logger.info({ count }, 'Started scheduled campaign deliveries');
      }
    });
  };
  tick();
  return setInterval(tick, intervalMs);
}
