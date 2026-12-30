import { describe, expect, it } from 'vitest';
import { planDeliveryRecipients, type DeliveryPlanInput } from './plan-recipients.js';

const EVERYONE = 'audience-everyone';
const CHOIR = 'audience-choir';

function plan(change: Partial<DeliveryPlanInput> = {}): ReturnType<typeof planDeliveryRecipients> {
  return planDeliveryRecipients({
    baseMessage: 'Base message',
    baseImageAssetId: null,
    overlapResolutionStrategy: 'FirstAudienceWins',
    preferSpecificAudienceGroupId: null,
    audiences: [
      {
        audienceGroupId: EVERYONE,
        overrideText: 'For everyone',
        overrideImageAssetId: null,
        personIds: ['ada', 'bea'],
      },
      {
        audienceGroupId: CHOIR,
        overrideText: 'For the choir',
        overrideImageAssetId: 'choir-image',
        personIds: ['ada'],
      },
    ],
    channelTexts: [],
    destinations: [{ destinationId: 'email', channel: 'Email' }],
    contactMethods: ['ada', 'bea'].map((personId) => ({
      contactMethodId: `${personId}-email`,
      personId,
      type: 'Email' as const,
      value: `${personId}@example.test`,
      consentStatus: 'Granted' as const,
      archivedAt: null,
    })),
    ...change,
  });
}

const textFor = (rows: ReturnType<typeof plan>, personId: string): string | null | undefined =>
  rows.find((row) => row.personId === personId)?.resolvedText;

describe('planDeliveryRecipients', () => {
  it('gives someone in two audiences the first audience’s version by default', () => {
    expect(textFor(plan(), 'ada')).toBe('For everyone');
  });

  it('gives someone in two audiences the preferred audience’s version and image', () => {
    const rows = plan({
      overlapResolutionStrategy: 'PreferSpecificAudience',
      preferSpecificAudienceGroupId: CHOIR,
    });
    expect(rows.find((row) => row.personId === 'ada')).toMatchObject({
      resolvedText: 'For the choir',
      resolvedImageAssetId: 'choir-image',
      sourceAudienceGroupId: CHOIR,
    });
    expect(textFor(rows, 'bea')).toBe('For everyone');
  });

  it('gives someone in two audiences the base message when that is the strategy, and still records where they came from', () => {
    const rows = plan({ overlapResolutionStrategy: 'PreferBase' });
    expect(rows.find((row) => row.personId === 'ada')).toMatchObject({
      resolvedText: 'Base message',
      sourceAudienceGroupId: EVERYONE,
    });
    expect(textFor(rows, 'bea')).toBe('For everyone');
  });

  it('sends one copy to an address two people share, and says why the other was skipped', () => {
    const rows = plan({
      contactMethods: ['ada', 'bea'].map((personId) => ({
        contactMethodId: `${personId}-email`,
        personId,
        type: 'Email' as const,
        value: personId === 'ada' ? 'Shared@example.test' : 'shared@example.test',
        consentStatus: 'Granted' as const,
        archivedAt: null,
      })),
    });
    expect(rows.map((row) => [row.personId, row.status, row.skipReason])).toEqual([
      ['ada', 'Pending', null],
      ['bea', 'Skipped', 'shared_contact'],
    ]);
  });

  it('sends both versions to a shared address when the two people are owed different messages', () => {
    const rows = plan({
      overlapResolutionStrategy: 'PreferSpecificAudience',
      preferSpecificAudienceGroupId: CHOIR,
      contactMethods: ['ada', 'bea'].map((personId) => ({
        contactMethodId: `${personId}-email`,
        personId,
        type: 'Email' as const,
        value: 'shared@example.test',
        consentStatus: 'Granted' as const,
        archivedAt: null,
      })),
    });
    expect(rows.map((row) => row.status)).toEqual(['Pending', 'Pending']);
  });

  it('keeps people without consent as skipped rows', () => {
    const rows = plan({ contactMethods: [] });
    expect(rows.map((row) => row.skipReason)).toEqual(['no_contact_method', 'no_contact_method']);
    expect(rows.every((row) => row.status === 'Skipped' && row.resolvedText === null)).toBe(true);
  });

  it('posts once per Facebook Page with the channel’s own text', () => {
    const rows = plan({
      destinations: [
        { destinationId: 'page', channel: 'FacebookPage' },
        { destinationId: 'page', channel: 'FacebookPage' },
      ],
      channelTexts: [{ channel: 'FacebookPage', text: 'For Facebook' }],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      personId: null,
      channel: 'FacebookPage',
      resolvedText: 'For Facebook',
    });
  });
});
