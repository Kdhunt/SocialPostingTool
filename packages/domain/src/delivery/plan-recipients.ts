import type { CommunicationChannel } from '../enums.js';
import {
  resolveOverlapForPerson,
  type OverlapResolutionStrategy,
} from '../campaigns/overlap-resolution.js';
import {
  resolveEffectiveImageAssetId,
  resolveEffectiveText,
} from '../campaigns/content-resolution.js';
import { computeSkippedRecipientIdempotencyKey } from './idempotency.js';
import {
  expandDeliveryRecipients,
  type ExpansionContactMethod,
  type ExpansionDestination,
  type SkipReason,
} from './recipient-expansion.js';

export interface DeliveryPlanAudience {
  audienceGroupId: string;
  overrideText: string | null;
  overrideImageAssetId: string | null;
  personIds: string[];
}

export interface DeliveryPlanInput {
  baseMessage: string | null;
  baseImageAssetId: string | null;
  overlapResolutionStrategy: OverlapResolutionStrategy;
  preferSpecificAudienceGroupId: string | null;
  /** In the order they were added to the campaign. */
  audiences: DeliveryPlanAudience[];
  channelTexts: { channel: string; text: string }[];
  destinations: ExpansionDestination[];
  contactMethods: (ExpansionContactMethod & { value: string })[];
}

/** One DeliveryRecipient row, apart from its id and batch. */
export interface PlannedRecipient {
  personId: string | null;
  channel: CommunicationChannel;
  destinationId: string | null;
  contactMethodId: string | null;
  sourceAudienceGroupId: string | null;
  idempotencyKey: string;
  status: 'Pending' | 'Skipped';
  skipReason: SkipReason | 'shared_contact' | null;
  resolvedText: string | null;
  resolvedImageAssetId: string | null;
}

/**
 * Decides who gets what when a campaign version is sent. "Send now" and the
 * schedule poller both use this, so a scheduled campaign and one sent by hand
 * reach the same people with the same words, and both match the preview:
 * people in several audiences get the version the overlap strategy picks.
 *
 * An address or number that several people share gets one copy of the same
 * message. The others are kept as skipped rows with the reason.
 */
export function planDeliveryRecipients(input: DeliveryPlanInput): PlannedRecipient[] {
  const { recipients, skipped } = expandDeliveryRecipients({
    audienceMemberships: input.audiences,
    destinations: input.destinations,
    contactMethods: input.contactMethods,
  });
  const audienceById = new Map(
    input.audiences.map((audience) => [audience.audienceGroupId, audience]),
  );
  const audienceGroupIdsInOrder = input.audiences.map((audience) => audience.audienceGroupId);
  const channelText = new Map(input.channelTexts.map((entry) => [entry.channel, entry.text]));
  const contactValue = new Map(
    input.contactMethods.map((method) => [method.contactMethodId, method.value]),
  );
  const alreadyGetting = new Set<string>();

  const planned = recipients.map((recipient): PlannedRecipient => {
    if (recipient.kind === 'page') {
      return {
        personId: null,
        channel: recipient.channel,
        destinationId: recipient.destinationId,
        contactMethodId: null,
        sourceAudienceGroupId: null,
        idempotencyKey: recipient.idempotencyKey,
        status: 'Pending',
        skipReason: null,
        resolvedText: resolveEffectiveText({
          baseMessage: input.baseMessage,
          channelText: channelText.get(recipient.channel) ?? null,
          audienceOverrideText: null,
        }),
        resolvedImageAssetId: input.baseImageAssetId,
      };
    }

    const { winningAudienceGroupId } = resolveOverlapForPerson({
      audienceGroupIdsInOrder,
      personAudienceGroupIds: recipient.sourceAudienceGroupIds,
      strategy: input.overlapResolutionStrategy,
      preferSpecificAudienceGroupId: input.preferSpecificAudienceGroupId,
    });
    const winner = winningAudienceGroupId ? audienceById.get(winningAudienceGroupId) : undefined;
    const resolvedText = resolveEffectiveText({
      baseMessage: input.baseMessage,
      channelText: channelText.get(recipient.channel) ?? null,
      audienceOverrideText: winner?.overrideText ?? null,
    });
    const row = {
      personId: recipient.personId,
      channel: recipient.channel,
      sourceAudienceGroupId: winningAudienceGroupId ?? recipient.sourceAudienceGroupIds[0] ?? null,
    };

    const address =
      contactValue.get(recipient.contactMethodId)?.toLowerCase() ?? recipient.contactMethodId;
    const copy = JSON.stringify([recipient.channel, address, resolvedText]);
    if (alreadyGetting.has(copy)) {
      return {
        ...row,
        destinationId: null,
        contactMethodId: null,
        idempotencyKey: computeSkippedRecipientIdempotencyKey({
          channel: recipient.channel,
          personId: recipient.personId,
        }),
        status: 'Skipped',
        skipReason: 'shared_contact',
        resolvedText: null,
        resolvedImageAssetId: null,
      };
    }
    alreadyGetting.add(copy);

    return {
      ...row,
      destinationId: recipient.destinationId,
      contactMethodId: recipient.contactMethodId,
      idempotencyKey: recipient.idempotencyKey,
      status: 'Pending',
      skipReason: null,
      resolvedText,
      resolvedImageAssetId: resolveEffectiveImageAssetId({
        baseImageAssetId: input.baseImageAssetId,
        audienceOverrideImageAssetId: winner?.overrideImageAssetId ?? null,
      }),
    };
  });

  return [
    ...planned,
    ...skipped.map((skip): PlannedRecipient => ({
      personId: skip.personId,
      channel: skip.channel,
      destinationId: null,
      contactMethodId: null,
      sourceAudienceGroupId: skip.sourceAudienceGroupIds[0] ?? null,
      idempotencyKey: computeSkippedRecipientIdempotencyKey({
        channel: skip.channel,
        personId: skip.personId,
      }),
      status: 'Skipped',
      skipReason: skip.reason,
      resolvedText: null,
      resolvedImageAssetId: null,
    })),
  ];
}
