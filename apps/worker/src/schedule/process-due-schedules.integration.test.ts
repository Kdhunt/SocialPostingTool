/**
 * A scheduled campaign must reach the same people, with the same words, as one sent by hand. Runs against the
 * real database and skips when none is reachable. Fictional data only.
 */
import { randomUUID } from 'node:crypto';
import type { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '@ward-comms/database';
import type { DeliveryJobData, DeliveryJobResult } from '@ward-comms/domain';
import { processDueSchedules } from './process-due-schedules.js';

async function isDbAvailable(): Promise<boolean> {
  const prisma = createPrismaClient();
  try {
    await prisma.ward.findFirst();
    return true;
  } catch {
    return false;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

const databaseAvailable = await isDbAvailable();

describe.skipIf(!databaseAvailable)('processDueSchedules', () => {
  const prisma = createPrismaClient();
  const deliveryQueue = { add: async () => undefined } as unknown as Queue<
    DeliveryJobData,
    DeliveryJobResult
  >;
  let wardId = '';

  beforeAll(async () => {
    const ward = await prisma.ward.create({
      data: {
        name: `Fictional Schedule Ward ${randomUUID()}`,
        publicSlug: `s${randomUUID().replace(/-/g, '')}`,
      },
    });
    wardId = ward.id;
  });

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { wardId } });
    await prisma.deliveryRecipient.deleteMany({ where: { deliveryBatch: { wardId } } });
    await prisma.deliveryBatch.deleteMany({ where: { wardId } });
    await prisma.campaign.deleteMany({ where: { wardId } });
    await prisma.audienceGroup.deleteMany({ where: { wardId } });
    await prisma.communicationDestination.deleteMany({ where: { wardId } });
    await prisma.person.deleteMany({ where: { wardId } });
    await prisma.applicationUser.deleteMany({ where: { wardId } });
    await prisma.ward.delete({ where: { id: wardId } });
    await prisma.$disconnect();
  });

  it('follows the overlap strategy and leaves out people marked inactive', async () => {
    const user = await prisma.applicationUser.create({
      data: {
        wardId,
        username: `fictional.${randomUUID()}`,
        displayName: 'Fictional Actor',
        passwordHash: 'not-a-real-hash',
      },
    });
    const person = async (firstName: string, archivedAt: Date | null = null): Promise<string> =>
      (
        await prisma.person.create({
          data: {
            wardId,
            firstName,
            lastName: 'Fictional',
            archivedAt,
            contactMethods: {
              create: {
                type: 'Email',
                value: `${firstName.toLowerCase()}@example.test`,
                consent: { create: { status: 'Granted' } },
              },
            },
          },
        })
      ).id;
    const ada = await person('Ada');
    const moved = await person('Moved', new Date());
    const audience = async (name: string, personIds: string[]): Promise<string> =>
      (
        await prisma.audienceGroup.create({
          data: { wardId, name, members: { create: personIds.map((personId) => ({ personId })) } },
        })
      ).id;
    const everyone = await audience('Everyone', [ada, moved]);
    const choir = await audience('Choir', [ada]);
    const destination = await prisma.communicationDestination.create({
      data: { wardId, name: 'Email', channel: 'Email' },
    });
    const campaign = await prisma.campaign.create({
      data: {
        wardId,
        name: 'Scheduled',
        status: 'Scheduled',
        createdByUserId: user.id,
        schedules: {
          create: { scheduledFor: new Date(Date.now() - 60_000), createdByUserId: user.id },
        },
        versions: {
          create: {
            versionNumber: 1,
            baseMessage: 'Base message',
            overlapResolutionStrategy: 'PreferSpecificAudience',
            preferSpecificAudienceGroupId: choir,
            audiences: {
              create: [
                { audienceGroupId: everyone, overrideText: 'For everyone' },
                { audienceGroupId: choir, overrideText: 'For the choir' },
              ],
            },
            destinations: { create: { destinationId: destination.id } },
          },
        },
      },
    });

    await processDueSchedules({ prisma, deliveryQueue });

    const rows = await prisma.deliveryRecipient.findMany({
      where: { deliveryBatch: { campaignId: campaign.id } },
    });
    expect(rows.map((row) => [row.personId, row.resolvedText])).toEqual([[ada, 'For the choir']]);
  });
});
