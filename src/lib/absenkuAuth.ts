export const ABSENKU_BASE_URL = 'https://apps.absenku.com';

export const ABSENKU_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export function getJwtSecret(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FATAL: SESSION_SECRET is not defined in production environment.');
    }
    return new TextEncoder().encode('fallback-secret-key-change-in-production');
  }
  return new TextEncoder().encode(secret);
}

export function mergeSetCookies(
  jar: Record<string, string>,
  setCookieHeaders: string[]
): Record<string, string> {
  const updated = { ...jar };
  for (const raw of setCookieHeaders) {
    const firstPart = raw.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const value = firstPart.slice(eqIdx + 1).trim();
    if (value === 'deleted' || value === '') {
      delete updated[name];
    } else {
      updated[name] = value;
    }
  }
  return updated;
}

export function serializeCookies(jar: Record<string, string>): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export function extractCsrfToken(html: string): string {
  const match =
    html.match(/<meta\s+name=["']csrf-token["']\s+content=["']([^"']+)["']/i) ||
    html.match(/<meta\s+content=["']([^"']+)["']\s+name=["']csrf-token["']/i);
  return match ? match[1] : '';
}
