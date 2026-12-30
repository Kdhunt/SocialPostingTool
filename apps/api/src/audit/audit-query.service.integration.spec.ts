import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditQueryService } from './audit-query.service.js';
import { AuditService } from './audit.service.js';

const prisma = new PrismaService();
const databaseAvailable = await prisma.client.ward.findFirst().then(
  () => true,
  () => false,
);

describe.skipIf(!databaseAvailable)('AuditQueryService — live PostgreSQL integration', () => {
  const service = new AuditQueryService(prisma);
  let wardId = '';

  beforeAll(async () => {
    const ward = await prisma.client.ward.create({
      data: {
        name: `Fictional Audit Ward ${randomUUID()}`,
        publicSlug: `w${randomUUID().replace(/-/g, '')}`,
      },
    });
    wardId = ward.id;
    const audit = new AuditService(prisma);
    for (const action of ['auth.login.succeeded', 'campaign.created', 'campaign.cancelled']) {
      await audit.record({
        wardId,
        actorUserId: null,
        action,
        entityType: 'Campaign',
        entityId: null,
        ipAddress: null,
        userAgent: null,
      });
    }
  });

  afterAll(async () => {
    if (wardId) {
      await prisma.client.auditEvent.deleteMany({ where: { wardId } });
      await prisma.client.ward.delete({ where: { id: wardId } });
    }
    await prisma.client.$disconnect();
  });

  it('finds every action that contains the text, whatever its case', async () => {
    const { events } = await service.list(wardId, { action: ' Campaign' });
    expect(events.map((event) => event.action).sort()).toEqual([
      'campaign.cancelled',
      'campaign.created',
    ]);
    expect((await service.list(wardId, { action: 'login' })).events).toHaveLength(1);
  });
});
