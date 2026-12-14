import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { encryptString } from '@/lib/encryption';
import {
  ABSENKU_BASE_URL,
  ABSENKU_USER_AGENT,
  extractCsrfToken,
  mergeSetCookies,
  serializeCookies,
} from '@/lib/absenkuAuth';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    // 1. Fetch login page to obtain initial session cookies and CSRF token
    const loginPageRes = await fetch(`${ABSENKU_BASE_URL}/web/login`, {
      method: 'GET',
      headers: {
        'User-Agent': ABSENKU_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      cache: 'no-store',
    });

    if (!loginPageRes.ok) {
      console.error('[CAPTCHA] Failed to load Absenku login page:', loginPageRes.status);
      return NextResponse.json(
        { success: false, error: `Gagal menghubungi portal Absenku (HTTP ${loginPageRes.status})` },
        { status: 502 }
      );
    }

    const html = await loginPageRes.text();
    const csrfToken = extractCsrfToken(html);
    let cookieJar = mergeSetCookies({}, loginPageRes.headers.getSetCookie());

    if (!csrfToken) {
      console.error('[CAPTCHA] CSRF token not found on Absenku login page');
      return NextResponse.json(
        { success: false, error: 'Gagal membaca CSRF token dari portal Absenku.' },
        { status: 502 }
      );
    }

    // 2. Fetch CAPTCHA image using the same Absenku session cookies
    const captchaRes = await fetch(`${ABSENKU_BASE_URL}/web/login/captcha`, {
      method: 'GET',
      headers: {
        'User-Agent': ABSENKU_USER_AGENT,
        Referer: `${ABSENKU_BASE_URL}/web/login`,
        Cookie: serializeCookies(cookieJar),
      },
      cache: 'no-store',
    });

    if (!captchaRes.ok) {
      console.error('[CAPTCHA] Failed to fetch CAPTCHA image:', captchaRes.status);
      return NextResponse.json(
        { success: false, error: `Gagal memuat gambar CAPTCHA (HTTP ${captchaRes.status})` },
        { status: 502 }
      );
    }

    cookieJar = mergeSetCookies(cookieJar, captchaRes.headers.getSetCookie());
    const contentType = captchaRes.headers.get('content-type') || 'image/png';
    const imageBuffer = Buffer.from(await captchaRes.arrayBuffer());
    const captchaImage = `data:${contentType};base64,${imageBuffer.toString('base64')}`;

    // 3. Persist encrypted temporary login context in HTTP-only cookie
    const encryptedCtx = encryptString(JSON.stringify({ csrfToken, cookies: cookieJar }));
    const cookieStore = await cookies();
    cookieStore.set('absenku_login_ctx', encryptedCtx, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 5, // 5 minutes
      path: '/',
    });

    return NextResponse.json({
      success: true,
      captchaImage,
    });
  } catch (err: any) {
    console.error('[CAPTCHA] Unexpected error:', err?.message || err);
    return NextResponse.json(
      { success: false, error: 'Gagal terhubung ke portal Absenku untuk memuat CAPTCHA.' },
      { status: 502 }
    );
  }
}
