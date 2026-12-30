import { describe, expect, it } from 'vitest';
import type { CampaignDetailDto } from '@ward-comms/validation';
import { unsavedCampaignParts, unsavedCampaignMessage } from './campaign-drafts';

const version = {
  baseMessage: 'Potluck at 5.',
  baseImageAssetId: null,
  overlapResolutionStrategy: 'FirstAudienceWins',
  preferSpecificAudienceGroupId: null,
  channelVersions: [{ channel: 'Sms', text: 'Potluck 5pm' }],
} as unknown as CampaignDetailDto['currentVersion'];

const drafts = {
  baseMessage: 'Potluck at 5.',
  baseImageAssetId: '',
  channelTexts: { Email: '', Sms: 'Potluck 5pm', FacebookPage: '' },
  overlapStrategy: 'FirstAudienceWins' as const,
  preferAudienceGroupId: '',
};

describe('unsavedCampaignParts', () => {
  it('is empty when the page shows what is saved', () => {
    expect(unsavedCampaignParts(version, drafts)).toEqual([]);
  });

  it('names each part that was changed and not saved', () => {
    expect(
      unsavedCampaignParts(version, {
        ...drafts,
        baseMessage: 'Potluck at 6.',
        channelTexts: { ...drafts.channelTexts, Sms: 'Potluck 6pm' },
        overlapStrategy: 'PreferBase',
      }),
    ).toEqual(['the message', 'the SMS text', 'the overlap strategy']);
  });

  it('does not count the preferred audience unless that strategy is chosen', () => {
    expect(unsavedCampaignParts(version, { ...drafts, preferAudienceGroupId: 'choir' })).toEqual(
      [],
    );
  });
});

describe('unsavedCampaignMessage', () => {
  it('says what to save and where', () => {
    expect(unsavedCampaignMessage(['the message', 'the SMS text'])).toBe(
      'You changed the message and the SMS text but haven’t saved. Save on the Content tab first, or reload the page to undo.',
    );
  });
});
