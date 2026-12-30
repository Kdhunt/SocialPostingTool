import { describe, expect, it } from 'vitest';
import { personDisplayName } from './display-name.js';

describe('personDisplayName', () => {
  it('is the full name when there is no preferred name', () => {
    expect(
      personDisplayName({ firstName: 'Barnaby', lastName: 'Copperpot', preferredName: null }),
    ).toBe('Barnaby Copperpot');
    expect(
      personDisplayName({ firstName: 'Barnaby', lastName: 'Copperpot', preferredName: ' ' }),
    ).toBe('Barnaby Copperpot');
  });

  it('keeps the surname next to a preferred first name', () => {
    expect(
      personDisplayName({ firstName: 'Barnaby', lastName: 'Copperpot', preferredName: 'Barney' }),
    ).toBe('Barney Copperpot');
  });

  it('does not repeat a surname that was typed into the preferred name', () => {
    expect(
      personDisplayName({
        firstName: 'Barnaby',
        lastName: 'Copperpot',
        preferredName: 'Barney copperpot',
      }),
    ).toBe('Barney copperpot');
  });
});
