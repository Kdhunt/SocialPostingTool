import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@ward-comms/api-client';
import { NO_ACCESS_MESSAGE, apiErrorMessage } from './api-error-message';

describe('apiErrorMessage', () => {
  it('says what is wrong with each field instead of "Validation failed"', () => {
    const error = new ApiRequestError('Validation failed', 400, [
      'name: Household name is required.',
    ]);
    expect(apiErrorMessage(error, 'fallback')).toBe('Household name is required.');
  });

  it('names the field when its message is not a sentence', () => {
    const error = new ApiRequestError('Validation failed', 400, ['address.postalCode: Too long']);
    expect(apiErrorMessage(error, 'fallback')).toBe('Postal code: Too long.');
  });

  it('keeps the API’s own message when there are no field problems', () => {
    expect(apiErrorMessage(new ApiRequestError('Campaign not found.', 404), 'fallback')).toBe(
      'Campaign not found.',
    );
  });

  it('explains a missing permission in plain words', () => {
    expect(
      apiErrorMessage(
        new ApiRequestError('Missing required permission: one of [x]', 403),
        'fallback',
      ),
    ).toBe(NO_ACCESS_MESSAGE);
  });

  it('uses the fallback for anything else', () => {
    expect(apiErrorMessage(new Error('socket'), 'Unable to save.')).toBe('Unable to save.');
  });
});
