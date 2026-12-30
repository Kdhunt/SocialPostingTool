import { describe, expect, it } from 'vitest';
import { signInNotice } from './sign-in-notice';

describe('signInNotice', () => {
  it('explains why someone landed on the sign-in page', () => {
    expect(signInNotice('password-changed')).toBe(
      'Your password was changed. Sign in with the new one.',
    );
    expect(signInNotice('two-factor-on')).toMatch(/Two-factor authentication is on/);
    expect(signInNotice('two-factor-off')).toMatch(/Two-factor authentication is off/);
  });

  it('shows nothing for words it does not know, so a link cannot put text on the page', () => {
    expect(signInNotice('Call this number')).toBeNull();
    expect(signInNotice('constructor')).toBeNull();
    expect(signInNotice(undefined)).toBeNull();
  });
});
