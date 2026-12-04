import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api-client';
import { loginErrorMessage } from '@/lib/login-error';
import { getDictionary } from '@/lib/i18n';

describe('loginErrorMessage', () => {
  const messages = { rateLimited: 'Too many attempts', failed: 'Sign-in failed' };

  it('maps 429 to the rate-limited message regardless of the API text', () => {
    expect(loginErrorMessage(new ApiError(429, 'ThrottlerException: Too Many Requests'), messages)).toBe(
      'Too many attempts',
    );
  });

  it('keeps the generic API message for 401 (bad credentials or locked account)', () => {
    expect(loginErrorMessage(new ApiError(401, 'Invalid credentials'), messages)).toBe('Invalid credentials');
  });

  it('falls back to the generic failure message', () => {
    expect(loginErrorMessage(new ApiError(500, ''), messages)).toBe('Sign-in failed');
    expect(loginErrorMessage('boom', messages)).toBe('Sign-in failed');
  });

  it('has the rate-limit message in both locales', () => {
    expect(getDictionary('en').pages.loginRateLimited.length).toBeGreaterThan(5);
    expect(getDictionary('ar').pages.loginRateLimited).not.toBe(getDictionary('en').pages.loginRateLimited);
  });
});
