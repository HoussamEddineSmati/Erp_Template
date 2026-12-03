/**
 * Returns a safe same-origin post-login path, or null. Only paths that start with
 * `/<locale>/` are accepted; absolute URLs, protocol-relative (`//`), backslashes
 * and control characters are rejected (open-redirect safe).
 */
export function sanitizeNextPath(
  next: string | null | undefined,
  locale: string,
): string | null {
  if (typeof next !== 'string' || next === '' || next.length > 2048) {
    return null;
  }
  if (!next.startsWith(`/${locale}/`)) {
    return null;
  }
  if (next.includes('\\')) {
    return null;
  }
  for (let i = 0; i < next.length; i += 1) {
    const code = next.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return null;
    }
  }
  // The login page itself is never a useful destination.
  if (next === `/${locale}/login` || next.startsWith(`/${locale}/login?`)) {
    return null;
  }
  return next;
}

/** Login URL that remembers where to return to (omits `next` for the login page). */
export function buildLoginHref(locale: string, currentPath?: string | null): string {
  const base = `/${locale}/login`;
  const safe = sanitizeNextPath(currentPath, locale);
  return safe ? `${base}?next=${encodeURIComponent(safe)}` : base;
}
