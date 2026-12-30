import { ApiRequestError } from '@ward-comms/api-client';

/** Shown instead of the API's "Missing required permission: one of [...]" text. */
export const NO_ACCESS_MESSAGE =
  'Your role doesn’t include access to this. Ask your unit administrator if you need it.';

/** A message fit to show a person for a failed request. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiRequestError) {
    if (error.issues.length > 0) return error.issues.map(issueSentence).join(' ');
    return error.status === 403 && error.message.startsWith('Missing required permission')
      ? NO_ACCESS_MESSAGE
      : error.message;
  }
  return fallback;
}

/**
 * "name: Name is required." reads as its own sentence once the field is
 * dropped. A message that is not a sentence keeps the field, in words.
 */
function issueSentence(issue: string): string {
  const [, field = '', message = issue] = /^([\w.]*): (.*)$/s.exec(issue) ?? [];
  if (message.endsWith('.') || field === '') return message;
  const words = (field.split('.').at(-1) ?? field).replace(/([A-Z])/g, ' $1').toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}: ${message}.`;
}
