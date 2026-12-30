import { describe, expect, it } from 'vitest';
import {
  deliveryFailureReason,
  householdRoleLabel,
  deliveryBatchStatusLabel,
  deliveryRecipientStatusLabel,
  skipReasonLabel,
} from './display-labels';

describe('delivery status labels', () => {
  it('uses words, not color alone, for batch and recipient status', () => {
    expect(deliveryBatchStatusLabel('PartialFailure')).toBe('Some not delivered');
    expect(deliveryRecipientStatusLabel('DeadLettered')).toBe('Not delivered');
    expect(deliveryRecipientStatusLabel('Sent')).toBe('Sent');
  });

  it('explains skip reasons in plain language', () => {
    expect(skipReasonLabel('no_consent')).toBe('Consent not granted');
    expect(skipReasonLabel('no_contact_method')).toBe('No matching contact method');
  });
});

describe('householdRoleLabel', () => {
  it('says "Head of household" rather than "Head"', () => {
    expect(householdRoleLabel('Head')).toBe('Head of household');
    expect(householdRoleLabel('Member')).toBe('Member');
  });
});

describe('deliveryFailureReason', () => {
  const recipient = (over: object): Parameters<typeof deliveryFailureReason>[0] =>
    ({
      status: 'DeadLettered',
      channel: 'Email',
      attempts: [
        { errorCode: 'timeout', errorMessage: 'Timed out.' },
        { errorCode: 'invalid_destination', errorMessage: 'No such mailbox.' },
      ],
      ...over,
    }) as Parameters<typeof deliveryFailureReason>[0];

  it('gives the latest reason, and none once the message has gone out', () => {
    expect(deliveryFailureReason(recipient({}))).toBe('No such mailbox.');
    expect(deliveryFailureReason(recipient({ status: 'Sent' }))).toBeNull();
    expect(deliveryFailureReason(recipient({ attempts: [] }))).toBeNull();
  });

  it('says to connect the Page again when Facebook has withdrawn access', () => {
    const attempts = [{ errorCode: 'unauthorized', errorMessage: 'Error validating access token.' }];
    expect(deliveryFailureReason(recipient({ channel: 'FacebookPage', attempts }))).toMatch(/Connect the Page again/);
  });
});
