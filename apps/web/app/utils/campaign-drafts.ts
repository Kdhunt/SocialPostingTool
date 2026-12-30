import type {
  CampaignDetailDto,
  CommunicationChannel,
  OverlapResolutionStrategyDto,
} from '@ward-comms/validation';
import { channelLabel } from './display-labels';

/** What the Content tab's fields hold right now, saved or not. */
export interface CampaignDrafts {
  baseMessage: string;
  baseImageAssetId: string;
  channelTexts: Record<CommunicationChannel, string>;
  overlapStrategy: OverlapResolutionStrategyDto;
  preferAudienceGroupId: string;
}

/**
 * The parts of a campaign's content that were changed on the page but not
 * saved. Submitting sends what is saved, so these would silently be left out.
 */
export function unsavedCampaignParts(
  saved: CampaignDetailDto['currentVersion'],
  drafts: CampaignDrafts,
): string[] {
  const parts: string[] = [];
  if (drafts.baseMessage !== (saved.baseMessage ?? '')) parts.push('the message');
  if (drafts.baseImageAssetId !== (saved.baseImageAssetId ?? '')) parts.push('the image');
  for (const channel of Object.keys(drafts.channelTexts) as CommunicationChannel[]) {
    const savedText =
      saved.channelVersions.find((version) => version.channel === channel)?.text ?? '';
    if (drafts.channelTexts[channel] !== savedText) parts.push(`the ${channelLabel(channel)} text`);
  }
  const preferred =
    drafts.overlapStrategy === 'PreferSpecificAudience' ? drafts.preferAudienceGroupId : '';
  if (
    drafts.overlapStrategy !== (saved.overlapResolutionStrategy ?? 'FirstAudienceWins') ||
    preferred !== (saved.preferSpecificAudienceGroupId ?? '')
  ) {
    parts.push('the overlap strategy');
  }
  return parts;
}

export function unsavedCampaignMessage(parts: string[]): string {
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return `You changed ${list} but haven’t saved. Save on the Content tab first, or reload the page to undo.`;
}
