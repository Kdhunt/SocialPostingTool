const NOTICES = new Map([
  ['password-changed', 'Your password was changed. Sign in with the new one.'],
  ['two-factor-on', 'Two-factor authentication is on. Sign in again with a code from your app.'],
  ['two-factor-off', 'Two-factor authentication is off. Sign in again to continue.'],
]);

/** Why the person was signed out, from the ?notice= of the sign-in page. Unknown values show nothing. */
export function signInNotice(notice: unknown): string | null {
  return typeof notice === 'string' ? (NOTICES.get(notice) ?? null) : null;
}
