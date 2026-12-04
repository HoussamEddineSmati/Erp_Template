import { ApiError } from './api-client';
import { getErrorMessage } from './use-api-query';

/**
 * Maps a failed sign-in to the message shown on the login form.
 * 429 (rate limited) gets a dedicated bilingual message; everything else keeps the API message
 * (locked accounts return the same generic 401 as bad credentials) or the generic fallback.
 */
export function loginErrorMessage(
  err: unknown,
  messages: { rateLimited: string; failed: string },
): string {
  if (err instanceof ApiError && err.status === 429) {
    return messages.rateLimited;
  }
  return getErrorMessage(err, messages.failed);
}
