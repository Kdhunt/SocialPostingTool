import { describe, expect, it } from 'vitest';
import { formatDateTime } from './date-time';

describe('formatDateTime', () => {
  it('shows a stored time in the given zone, with the zone named', () => {
    expect(formatDateTime('2027-01-08T19:26:00.000Z', 'America/Denver')).toBe(
      'Jan 8, 2027, 12:26 PM MST',
    );
  });

  it('follows daylight saving', () => {
    expect(formatDateTime('2027-07-08T19:26:00.000Z', 'America/Denver')).toBe(
      'Jul 8, 2027, 1:26 PM MDT',
    );
  });
});
