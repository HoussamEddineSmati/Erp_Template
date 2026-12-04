export const DEFAULT_API_URL: string;
export function resolveApiOrigin(rawApiUrl?: string | null): string;
export function buildContentSecurityPolicy(options?: {
  apiUrl?: string;
  isDev?: boolean;
}): string;
export function buildSecurityHeaders(options?: {
  apiUrl?: string;
  isDev?: boolean;
}): Array<{ key: string; value: string }>;
