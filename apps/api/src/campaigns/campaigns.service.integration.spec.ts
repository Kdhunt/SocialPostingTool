// Live-database integration tests for the Phase 7 campaign drafting flow.
//
// Skips automatically (rather than failing) when no migrated PostgreSQL
// instance is reachable — see apps/api/src/auth/auth.service.integration.spec.ts
// for the same pattern and the commands to bring one up locally.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '@ward-comms/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AudienceGroupRepository } from '../audiences/repositories/audience-group.repository.js';
import { AudienceMemberRepository } from '../audiences/repositories/audience-member.repository.js';
import { SimulatedImageGenerationAdapter } from '../ai/simulated-image-generation.adapter.js';
import { ContactMethodRepository } from '../directory/repositories/contact-method.repository.js';
import { PersonRepository } from '../directory/repositories/person.repository.js';
import { DeliveryService } from '../delivery/delivery.service.js';
import { DeliveryBatchRepository } from '../delivery/repositories/delivery-batch.repository.js';
import { DeliveryRecipientRepository } from '../delivery/repositories/delivery-recipient.repository.js';
import { CampaignApprovalRepository } from './repositories/campaign-approval.repository.js';
import { CampaignAssetRepository } from './repositories/campaign-asset.repository.js';
import { CampaignAudienceRepository } from './repositories/campaign-audience.repository.js';
import { CampaignChannelVersionRepository } from './repositories/campaign-channel-version.repository.js';
import { CampaignDestinationRepository } from './repositories/campaign-destination.repository.js';
import { CampaignRepository } from './repositories/campaign.repository.js';
import { CampaignScheduleRepository } from './repositories/campaign-schedule.repository.js';
import { CampaignVersionRepository } from './repositories/campaign-version.repository.js';
import { CampaignsService, type CampaignActionContext } from './campaigns.service.js';

/** No-op queue so integration tests do not require Redis. Immediate kick still sends. */
class StubDeliveryQueueService {
  async enqueue(_deliveryRecipientId: string): Promise<void> {
    return;
  }

  async enqueueRetry(_deliveryRecipientId: string, _delayMs: number): Promise<void> {
    return;
  }
}

const simulatedProviderConfig = {
  providerMode: 'simulated',
  providerCredentialsEncryptionKey: 'dev-only-provider-credentials-key!!',
  systemEmail: {
    mode: 'simulated',
    provider: 'resend',
    fromAddress: 'noreply@example.test',
    sendgridApiKey: undefined,
    resendApiKey: undefined,
    smtp: undefined,
  },
} as AppConfig;

async function isMigratedDatabaseAvailable(prisma: PrismaService): Promise<boolean> {
  try {
    await prisma.client.ward.findFirst();
    return true;
  } catch {
    return false;
  }
}

const prisma = new PrismaService();
const databaseAvailable = await isMigratedDatabaseAvailable(prisma);

describe.skipIf(!databaseAvailable)('CampaignsService — live PostgreSQL integration', () => {
  const audit = new AuditService(prisma);
  const audienceGroups = new AudienceGroupRepository(prisma);
  const audienceMembers = new AudienceMemberRepository(prisma);
  const contactMethods = new ContactMethodRepository(prisma);
  const campaigns = new CampaignRepository(prisma);
  const versions = new CampaignVersionRepository(prisma);
  const assets = new CampaignAssetRepository(prisma);
  const campaignAudiences = new CampaignAudienceRepository(prisma);
  const channelVersions = new CampaignChannelVersionRepository(prisma);
  const campaignDestinations = new CampaignDestinationRepository(prisma);
  const approvals = new CampaignApprovalRepository(prisma);
  const schedules = new CampaignScheduleRepository(prisma);
  const batches = new DeliveryBatchRepository(prisma);
  const recipients = new DeliveryRecipientRepository(prisma);
  const queue = new StubDeliveryQueueService() as never;
  const people = new PersonRepository(prisma);
  const delivery = new DeliveryService(
    campaigns,
    versions,
    audienceMembers,
    contactMethods,
    batches,
    recipients,
    queue,
    audit,
    prisma,
    people,
    simulatedProviderConfig,
  );

  const imageGeneration = new SimulatedImageGenerationAdapter();

  const service = new CampaignsService(
    campaigns,
    versions,
    assets,
    campaignAudiences,
    channelVersions,
    campaignDestinations,
    approvals,
    schedules,
    audienceGroups,
    audienceMembers,
    people,
    delivery,
    audit,
    imageGeneration,
  );

  let wardId: string;
  let actorUserId: string;

  function ctx(): CampaignActionContext {
    return { actorUserId, ipAddress: '203.0.113.40', userAgent: 'vitest' };
  }

  beforeAll(async () => {
    await prisma.onModuleInit();
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  async function setupWard(): Promise<void> {
    const ward = await prisma.client.ward.create({
      data: { name: `Fictional Campaign Ward ${randomUUID()}`, publicSlug: `w${randomUUID().replace(/-/g, '')}` },
    });
    wardId = ward.id;
    const user = await prisma.client.applicationUser.create({
      data: {
        wardId,
        username: `fictional.campaign.actor.${randomUUID()}`,
        displayName: 'Fictional Campaign Actor',
        passwordHash: 'not-a-real-hash',
      },
    });
    actorUserId = user.id;
  }

  async function createFictionalPerson(firstName: string): Promise<string> {
    const person = await prisma.client.person.create({
      data: { wardId, firstName, lastName: 'Fictional', dateOfBirth: new Date('1980-01-01') },
    });
    return person.id;
  }

  async function createAudienceWithMembersAndDestination(
    name: string,
    personIds: string[],
    channel: 'Email' | 'Sms' | 'FacebookPage' = 'Email',
  ): Promise<{ audienceGroupId: string; destinationId: string }> {
    const group = await prisma.client.audienceGroup.create({ data: { wardId, name } });
    for (const personId of personIds) {
      await prisma.client.audienceGroupMember.create({ data: { audienceGroupId: group.id, personId } });
    }
    const destination = await prisma.client.communicationDestination.create({
      data: { wardId, name: `${name} destination`, channel },
    });
    await prisma.client.audienceDestination.create({
      data: { audienceGroupId: group.id, destinationId: destination.id },
    });
    return { audienceGroupId: group.id, destinationId: destination.id };
  }

  afterEach(async () => {
    if (!wardId) return;
    await prisma.client.auditEvent.deleteMany({ where: { wardId } });
    await prisma.client.deliveryAttempt.deleteMany({
      where: { deliveryRecipient: { deliveryBatch: { wardId } } },
    });
    await prisma.client.deliveryRecipient.deleteMany({ where: { deliveryBatch: { wardId } } });
    await prisma.client.deliveryBatch.deleteMany({ where: { wardId } });
    await prisma.client.campaignSchedule.deleteMany({ where: { campaign: { wardId } } });
    await prisma.client.campaignApproval.deleteMany({ where: { campaign: { wardId } } });
    await prisma.client.campaignDestination.deleteMany({ where: { campaignVersion: { campaign: { wardId } } } });
    await prisma.client.campaignAudience.deleteMany({ where: { campaignVersion: { campaign: { wardId } } } });
    await prisma.client.campaignChannelVersion.deleteMany({ where: { campaignVersion: { campaign: { wardId } } } });
    await prisma.client.campaignAsset.deleteMany({ where: { campaign: { wardId } } });
    await prisma.client.campaignVersion.deleteMany({ where: { campaign: { wardId } } });
    await prisma.client.campaign.deleteMany({ where: { wardId } });
    await prisma.client.audienceDestination.deleteMany({ where: { audienceGroup: { wardId } } });
    await prisma.client.audienceGroupMember.deleteMany({ where: { audienceGroup: { wardId } } });
    await prisma.client.audienceGroup.deleteMany({ where: { wardId } });
    await prisma.client.communicationDestination.deleteMany({ where: { wardId } });
    await prisma.client.person.deleteMany({ where: { wardId } });
    await prisma.client.applicationUser.deleteMany({ where: { wardId } });
    await prisma.client.ward.deleteMany({ where: { id: wardId } });
    wardId = '';
  });

  it('drafts a campaign, adds an audience, and recomputes destinations from that audience', async () => {
    await setupWard();
    const { audienceGroupId, destinationId } = await createAudienceWithMembersAndDestination('Draft Audience', []);
    const created = await service.create(wardId, { name: 'Fictional Draft Campaign', baseMessage: 'Hello ward!' }, ctx());
    expect(created.status).toBe('Draft');

    const withAudience = await service.addAudience(wardId, created.id, { audienceGroupId }, ctx());
    expect(withAudience.currentVersion.audiences).toHaveLength(1);
    expect(withAudience.currentVersion.destinations.map((d) => d.destinationId)).toEqual([destinationId]);
  });

  it('rejects submission for approval when the campaign has no content and no audiences', async () => {
    await setupWard();
    const created = await service.create(wardId, { name: 'Empty Campaign' }, ctx());
    const validation = await service.validateForSubmission(wardId, created.id);
    expect(validation.valid).toBe(false);
    expect(validation.errors.length).toBeGreaterThan(0);

    await expect(service.submitForApproval(wardId, created.id, ctx())).rejects.toThrow();
  });

  it('rejects submission when the only selected audience has no linked, active destination', async () => {
    await setupWard();
    const group = await prisma.client.audienceGroup.create({ data: { wardId, name: 'Destination-less Audience' } });
    const created = await service.create(wardId, { name: 'No Destination Campaign', baseMessage: 'Body text' }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId: group.id }, ctx());

    const validation = await service.validateForSubmission(wardId, created.id);
    expect(validation.valid).toBe(false);
    await expect(service.submitForApproval(wardId, created.id, ctx())).rejects.toThrow();
  });

  it('rejects submission when a linked destination has since been archived', async () => {
    await setupWard();
    const { audienceGroupId, destinationId } = await createAudienceWithMembersAndDestination('Archived Destination Audience', []);
    const created = await service.create(wardId, { name: 'Archived Destination Campaign', baseMessage: 'Body text' }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId }, ctx());

    await prisma.client.communicationDestination.update({ where: { id: destinationId }, data: { archivedAt: new Date() } });

    const validation = await service.validateForSubmission(wardId, created.id);
    expect(validation.valid).toBe(false);
    expect(validation.errors.join(' ')).toMatch(/archived/i);
    await expect(service.submitForApproval(wardId, created.id, ctx())).rejects.toThrow();
  });

  it('previews deduplicated recipients across overlapping audiences without double-counting a shared member', async () => {
    await setupWard();
    const sharedPersonId = await createFictionalPerson('Shared');
    const onlyInAPersonId = await createFictionalPerson('OnlyInA');
    const { audienceGroupId: audienceAId } = await createAudienceWithMembersAndDestination('Overlap A', [sharedPersonId, onlyInAPersonId]);
    const { audienceGroupId: audienceBId } = await createAudienceWithMembersAndDestination('Overlap B', [sharedPersonId]);

    const created = await service.create(wardId, { name: 'Overlap Campaign', baseMessage: 'Body text' }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId: audienceAId }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId: audienceBId }, ctx());

    const preview = await service.preview(wardId, created.id);
    expect(preview.totalUniqueRecipients).toBe(2);
    expect(preview.overlapCount).toBe(1);
    expect(preview.audiences.flatMap((audience) => audience.recipients.map((r) => r.displayName))).toEqual(
      expect.arrayContaining(['Shared Fictional', 'OnlyInA Fictional']),
    );
    expect(preview.overlapConflicts?.[0]?.displayName).toBe('Shared Fictional');
  });

  it('keeps a revised version independent from the version an approval decision was recorded against', async () => {
    await setupWard();
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Version Independence Audience', []);
    const created = await service.create(wardId, { name: 'Revision Campaign', baseMessage: 'Original body' }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId }, ctx());

    await service.submitForApproval(wardId, created.id, ctx());
    const rejected = await service.decideApproval(wardId, created.id, 'Rejected', 'Needs a rewrite', ctx());
    expect(rejected.status).toBe('Rejected');
    const rejectedVersionNumber = rejected.currentVersion.versionNumber;
    expect(rejected.approvals).toHaveLength(1);
    expect(rejected.approvals[0]?.decision).toBe('Rejected');

    const revised = await service.revise(wardId, created.id, ctx());
    expect(revised.status).toBe('Draft');
    expect(revised.currentVersion.versionNumber).toBe(rejectedVersionNumber + 1);
    // Editing the new draft version must never mutate the prior version's
    // content, since the rejected version's text is what the approval
    // decision above was recorded against.
    await service.updateVersionContent(wardId, created.id, { baseMessage: 'Rewritten body' }, ctx());
    const afterEdit = await service.get(wardId, created.id);
    expect(afterEdit.currentVersion.baseMessage).toBe('Rewritten body');
    expect(afterEdit.approvals[0]?.decision).toBe('Rejected');
    expect(afterEdit.currentVersion.versionNumber).toBe(rejectedVersionNumber + 1);
  });

  it('carries audiences, overrides, channel text and overlap into a revised version, skipping archived audiences', async () => {
    await setupWard();
    const first = await createAudienceWithMembersAndDestination('Revise Keep A', [], 'Email');
    const second = await createAudienceWithMembersAndDestination('Revise Keep B', [], 'Sms');
    const archived = await createAudienceWithMembersAndDestination('Revise Archived', [], 'Email');
    const created = await service.create(
      wardId,
      { name: 'Fictional Revise Campaign', baseMessage: 'Original' },
      ctx(),
    );
    await service.addAudience(
      wardId,
      created.id,
      { audienceGroupId: first.audienceGroupId, overrideText: 'Override A' },
      ctx(),
    );
    await service.addAudience(
      wardId,
      created.id,
      { audienceGroupId: second.audienceGroupId },
      ctx(),
    );
    await service.addAudience(
      wardId,
      created.id,
      { audienceGroupId: archived.audienceGroupId },
      ctx(),
    );
    await service.setChannelText(wardId, created.id, { channel: 'Sms', text: 'Short text' }, ctx());
    await service.setOverlapResolution(
      wardId,
      created.id,
      {
        overlapResolutionStrategy: 'PreferSpecificAudience',
        preferSpecificAudienceGroupId: second.audienceGroupId,
      },
      ctx(),
    );
    await service.submitForApproval(wardId, created.id, ctx());
    const rejected = await service.decideApproval(
      wardId,
      created.id,
      'Rejected',
      'Shorten it',
      ctx(),
    );
    await prisma.client.audienceGroup.update({
      where: { id: archived.audienceGroupId },
      data: { archivedAt: new Date() },
    });

    const revised = await service.revise(wardId, created.id, ctx());
    const version = revised.currentVersion;
    expect(version.versionNumber).toBe(rejected.currentVersion.versionNumber + 1);
    expect(version.audiences.map((a) => a.audienceGroupId).sort()).toEqual(
      [first.audienceGroupId, second.audienceGroupId].sort(),
    );
    expect(
      version.audiences.find((a) => a.audienceGroupId === first.audienceGroupId)?.overrideText,
    ).toBe('Override A');
    expect(version.destinations.map((d) => d.destinationId).sort()).toEqual(
      [first.destinationId, second.destinationId].sort(),
    );
    expect(version.channelVersions).toEqual([
      expect.objectContaining({ channel: 'Sms', text: 'Short text' }),
    ]);
    expect(version.overlapResolutionStrategy).toBe('PreferSpecificAudience');
    expect(version.preferSpecificAudienceGroupId).toBe(second.audienceGroupId);

    // Resubmitting works without re-adding anything.
    const resubmitted = await service.submitForApproval(wardId, created.id, ctx());
    expect(resubmitted.status).toBe('PendingApproval');
    // The rejected version is untouched.
    const rejectedVersion = await prisma.client.campaignVersion.findFirstOrThrow({
      where: { campaignId: created.id, versionNumber: rejected.currentVersion.versionNumber },
      include: { audiences: true },
    });
    expect(rejectedVersion.audiences).toHaveLength(3);
  });

  it('rejects invalid status transitions, such as approving a campaign that is still a Draft', async () => {
    await setupWard();
    const created = await service.create(wardId, { name: 'Invalid Transition Campaign', baseMessage: 'Body text' }, ctx());
    await expect(service.decideApproval(wardId, created.id, 'Approved', undefined, ctx())).rejects.toThrow();
    await expect(service.sendNow(wardId, created.id, ctx())).rejects.toThrow();
    await expect(service.schedule(wardId, created.id, new Date(Date.now() + 60_000), ctx())).rejects.toThrow();
  });

  it('drafts, submits, approves, and starts delivery for a fully valid campaign end to end', async () => {
    await setupWard();
    const personId = await createFictionalPerson('Recipient');
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Happy Path Audience', [personId]);
    const created = await service.create(wardId, { name: 'Happy Path Campaign', baseMessage: 'Hello!' }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId }, ctx());

    const submitted = await service.submitForApproval(wardId, created.id, ctx());
    expect(submitted.status).toBe('PendingApproval');

    const approved = await service.decideApproval(wardId, created.id, 'Approved', undefined, ctx());
    expect(approved.status).toBe('Approved');

    // No granted consent on the person → expansion skips everyone and the
    // batch completes immediately (no Redis worker required for this case).
    const sent = await service.sendNow(wardId, created.id, ctx());
    expect(sent.status).toBe('Sent');
    const batches = await delivery.listForCampaign(wardId, created.id);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.skippedCount).toBeGreaterThan(0);
    const skippedBatch = await delivery.getBatch(wardId, created.id, batches[0]!.id);
    expect(skippedBatch.recipients[0]?.displayName).toBe('Recipient Fictional');
    expect(skippedBatch.recipients[0]?.status).toBe('Skipped');
  });

  it('sends a granted-consent email recipient immediately without waiting for Redis or cron', async () => {
    await setupWard();
    const personId = await createFictionalPerson('Consented');
    await prisma.client.contactMethod.create({
      data: {
        personId,
        type: 'Email',
        value: 'fictional-consented@example.test',
        consent: { create: { status: 'Granted', grantedAt: new Date(), source: 'test' } },
      },
    });
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Live Kick Audience', [personId]);
    const created = await service.create(wardId, { name: 'Immediate Kick Campaign', baseMessage: 'Hello!' }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId }, ctx());
    await service.submitForApproval(wardId, created.id, ctx());
    await service.decideApproval(wardId, created.id, 'Approved', undefined, ctx());

    const sent = await service.sendNow(wardId, created.id, ctx());
    expect(sent.status).toBe('Sent');
    const batches = await delivery.listForCampaign(wardId, created.id);
    expect(batches[0]?.status).toBe('Completed');
    expect(batches[0]?.sentCount).toBe(1);
    const detail = await delivery.getBatch(wardId, created.id, batches[0]!.id);
    expect(detail.recipients).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          displayName: 'Consented Fictional',
          channel: 'Email',
          status: 'Sent',
        }),
      ]),
    );
  });

  async function addEmail(personId: string, value: string): Promise<void> {
    await prisma.client.contactMethod.create({
      data: { personId, type: 'Email', value, normalizedValue: value, consent: { create: { status: 'Granted' } } },
    });
  }

  async function approved(name: string, audienceGroupIds: string[], baseMessage = 'Base message'): Promise<string> {
    const created = await service.create(wardId, { name, baseMessage }, ctx());
    for (const audienceGroupId of audienceGroupIds) {
      await service.addAudience(wardId, created.id, { audienceGroupId, overrideText: `For ${audienceGroupId}` }, ctx());
    }
    return created.id;
  }

  async function approveAndSend(campaignId: string): Promise<{ personId: string | null; status: string; resolvedText: string | null; skipReason: string | null }[]> {
    await service.submitForApproval(wardId, campaignId, ctx());
    await service.decideApproval(wardId, campaignId, 'Approved', undefined, ctx());
    await service.sendNow(wardId, campaignId, ctx());
    return prisma.client.deliveryRecipient.findMany({ where: { deliveryBatch: { campaignId } } });
  }

  it('sends someone in two audiences the version the overlap strategy promises', async () => {
    await setupWard();
    const ada = await createFictionalPerson('Ada');
    await addEmail(ada, 'ada@example.test');
    const everyone = await createAudienceWithMembersAndDestination('Everyone', [ada]);
    const choir = await createAudienceWithMembersAndDestination('Choir', [ada]);
    const id = await approved('Overlap', [everyone.audienceGroupId, choir.audienceGroupId]);
    await service.updateVersionContent(
      wardId,
      id,
      { overlapResolutionStrategy: 'PreferSpecificAudience', preferSpecificAudienceGroupId: choir.audienceGroupId },
      ctx(),
    );
    const rows = await approveAndSend(id);
    expect(rows.map((row) => row.resolvedText)).toEqual([`For ${choir.audienceGroupId}`]);
  });

  it('never sends to people marked inactive, and leaves them out of the preview', async () => {
    await setupWard();
    const here = await createFictionalPerson('Here');
    const moved = await createFictionalPerson('Moved');
    await addEmail(here, 'here@example.test');
    await addEmail(moved, 'moved@example.test');
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Everyone', [here, moved]);
    await prisma.client.person.update({ where: { id: moved }, data: { archivedAt: new Date() } });
    const id = await approved('After the move', [audienceGroupId]);
    expect((await service.preview(wardId, id)).totalUniqueRecipients).toBe(1);
    expect((await approveAndSend(id)).map((row) => row.personId)).toEqual([here]);
  });

  it('sends one copy to an email address a couple shares', async () => {
    await setupWard();
    const olive = await createFictionalPerson('Olive');
    const otto = await createFictionalPerson('Otto');
    await addEmail(olive, 'couple@example.test');
    await addEmail(otto, 'couple@example.test');
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Everyone', [olive, otto]);
    const rows = await approveAndSend(await approved('Couple', [audienceGroupId]));
    expect(rows.map((row) => row.skipReason).sort()).toEqual(['shared_contact', null].sort());
    expect(rows.filter((row) => row.status === 'Sent')).toHaveLength(1);
  });

  it('tries only the undelivered again, and leaves out anyone who may no longer be contacted', async () => {
    await setupWard();
    const [fine, corrected, withdrew] = await Promise.all(['Fine', 'Corrected', 'Withdrew'].map(createFictionalPerson));
    await addEmail(fine as string, 'fine@example.test');
    await addEmail(corrected as string, 'simulate-permanent-failure-1@example.test');
    await addEmail(withdrew as string, 'simulate-permanent-failure-2@example.test');
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Everyone', [
      fine as string,
      corrected as string,
      withdrew as string,
    ]);
    const id = await approved('Second try', [audienceGroupId]);
    await approveAndSend(id);
    const batchId = (await delivery.listForCampaign(wardId, id))[0]?.id ?? '';
    const statuses = async (): Promise<Record<string, string>> =>
      Object.fromEntries(
        (await delivery.getBatch(wardId, id, batchId)).recipients.map((r) => [r.displayName.split(' ')[0], r.status]),
      );
    expect(await statuses()).toEqual({ Fine: 'Sent', Corrected: 'DeadLettered', Withdrew: 'DeadLettered' });

    await prisma.client.contactMethod.updateMany({
      where: { personId: corrected },
      data: { value: 'corrected@example.test' },
    });
    await prisma.client.contactConsent.updateMany({
      where: { contactMethod: { personId: withdrew } },
      data: { status: 'Denied' },
    });
    const after = await delivery.retryFailed(wardId, id, batchId, ctx());

    expect(await statuses()).toEqual({ Fine: 'Sent', Corrected: 'Sent', Withdrew: 'DeadLettered' });
    expect(after).toMatchObject({ status: 'PartialFailure', sentCount: 2, deadLetteredCount: 1 });
    expect(after.recipients.map((r) => [r.displayName.split(' ')[0], r.attemptCount]).sort()).toEqual([
      ['Corrected', 2],
      ['Fine', 1],
      ['Withdrew', 1],
    ]);
    await expect(delivery.retryFailed(wardId, id, batchId, ctx())).rejects.toThrow(/nobody left/);
    await expect(delivery.retryFailed(randomUUID(), id, batchId, ctx())).rejects.toThrow(/not found/i);
  });

  it('moves a scheduled campaign to Sent when it is sent early', async () => {
    await setupWard();
    const ada = await createFictionalPerson('Ada');
    await addEmail(ada, 'ada@example.test');
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Everyone', [ada]);
    const id = await approved('Early', [audienceGroupId]);
    await service.submitForApproval(wardId, id, ctx());
    await service.decideApproval(wardId, id, 'Approved', undefined, ctx());
    await service.schedule(wardId, id, new Date(Date.now() + 3_600_000), ctx());
    expect((await service.sendNow(wardId, id, ctx())).status).toBe('Sent');
  });

  it('moves a scheduled campaign to another time, keeping the old time in its history', async () => {
    await setupWard();
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Everyone', []);
    const id = await approved('Moved', [audienceGroupId]);
    await service.submitForApproval(wardId, id, ctx());
    await service.decideApproval(wardId, id, 'Approved', undefined, ctx());
    const first = new Date(Date.now() + 3_600_000);
    const second = new Date(Date.now() + 7_200_000);
    await service.schedule(wardId, id, first, ctx());
    const moved = await service.schedule(wardId, id, second, ctx());

    expect(moved.status).toBe('Scheduled');
    expect(moved.schedules.filter((schedule) => schedule.cancelledAt === null).map((s) => s.scheduledFor)).toEqual([
      second.toISOString(),
    ]);
    expect(moved.schedules).toHaveLength(2);
    await expect(service.schedule(wardId, id, new Date(Date.now() - 1000), ctx())).rejects.toThrow(/in the future/);
  });

  it('marks the schedule cancelled when a scheduled campaign is cancelled', async () => {
    await setupWard();
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Everyone', []);
    const id = await approved('Called off', [audienceGroupId]);
    await service.submitForApproval(wardId, id, ctx());
    await service.decideApproval(wardId, id, 'Approved', undefined, ctx());
    await service.schedule(wardId, id, new Date(Date.now() + 3_600_000), ctx());
    const cancelled = await service.cancel(wardId, id, ctx());
    expect(cancelled.schedules.map((schedule) => schedule.cancelledAt)).toEqual([expect.any(String)]);
  });

  it('rejects a text message over the SMS limit until a shorter SMS version is added', async () => {
    await setupWard();
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Texts', [], 'Sms');
    const created = await service.create(wardId, { name: 'Long text', baseMessage: 'x'.repeat(200) }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId }, ctx());
    expect((await service.validateForSubmission(wardId, created.id)).errors[0]).toMatch(/200 characters/);
    await expect(service.submitForApproval(wardId, created.id, ctx())).rejects.toThrow(/200 characters/);
    await service.setChannelText(wardId, created.id, { channel: 'Sms', text: 'Short' }, ctx());
    expect((await service.validateForSubmission(wardId, created.id)).valid).toBe(true);
  });

  it('never lets an already-sent campaign be edited', async () => {
    await setupWard();
    const { audienceGroupId } = await createAudienceWithMembersAndDestination('Locked Audience', []);
    const created = await service.create(wardId, { name: 'Locked Campaign', baseMessage: 'Body text' }, ctx());
    await service.addAudience(wardId, created.id, { audienceGroupId }, ctx());
    await service.submitForApproval(wardId, created.id, ctx());
    await service.decideApproval(wardId, created.id, 'Approved', undefined, ctx());
    await service.sendNow(wardId, created.id, ctx());

    await expect(service.updateVersionContent(wardId, created.id, { baseMessage: 'Too late' }, ctx())).rejects.toThrow();
  });

  it('requires AI-generated assets to be confirmed before attaching to campaign content', async () => {
    await setupWard();
    const created = await service.create(wardId, { name: 'AI Asset Campaign', baseMessage: 'Body text' }, ctx());
    const draft = await service.generateImageDraft(
      wardId,
      created.id,
      { prompt: 'A fictional ward newsletter banner', altText: 'Newsletter banner illustration' },
      ctx(),
    );
    expect(draft.confirmationStatus).toBe('Pending');

    await expect(
      service.updateVersionContent(wardId, created.id, { baseImageAssetId: draft.id }, ctx()),
    ).rejects.toThrow(/confirmed/i);

    const confirmed = await service.confirmGeneratedAsset(wardId, created.id, draft.id, ctx());
    expect(confirmed.confirmationStatus).toBe('Confirmed');

    const updated = await service.updateVersionContent(wardId, created.id, { baseImageAssetId: draft.id }, ctx());
    expect(updated.currentVersion.baseImageAssetId).toBe(draft.id);
  });
});
