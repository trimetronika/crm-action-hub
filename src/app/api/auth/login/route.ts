import { NextResponse } from 'next/server';
import { SignJWT } from 'jose';
import { cookies } from 'next/headers';
import { decryptString, encryptString } from '@/lib/encryption';
import {
  ABSENKU_BASE_URL,
  ABSENKU_USER_AGENT,
  getJwtSecret,
  mergeSetCookies,
  serializeCookies,
} from '@/lib/absenkuAuth';

export async function POST(req: Request) {
  try {
    const { username, password, captcha } = await req.json();

    if (!username || !password) {
      return NextResponse.json(
        { success: false, error: 'Username dan Password wajib diisi' },
        { status: 400 }
      );
    }

    if (!captcha || !captcha.trim()) {
      return NextResponse.json(
        { success: false, error: 'Kode CAPTCHA wajib diisi' },
        { status: 400 }
      );
    }

    const cookieStore = await cookies();
    const encryptedCtx = cookieStore.get('absenku_login_ctx')?.value;
    if (!encryptedCtx) {
      return NextResponse.json(
        { success: false, error: 'Sesi CAPTCHA kedaluwarsa. Silakan muat ulang CAPTCHA.' },
        { status: 400 }
      );
    }

    let loginCtx: { csrfToken: string; cookies: Record<string, string> };
    try {
      loginCtx = JSON.parse(decryptString(encryptedCtx));
    } catch (e) {
      console.error('[LOGIN] Failed to decrypt absenku_login_ctx:', e);
      return NextResponse.json(
        { success: false, error: 'Sesi CAPTCHA tidak valid. Silakan muat ulang CAPTCHA.' },
        { status: 400 }
      );
    }

    const formBody = new URLSearchParams({
      username: username.trim(),
      password,
      captcha: captcha.trim(),
    });

    const loginRes = await fetch(`${ABSENKU_BASE_URL}/web/login/proses`, {
      method: 'POST',
      headers: {
        'User-Agent': ABSENKU_USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Csrf-Token': loginCtx.csrfToken,
        CustomCrsf: 'Custom CRSF',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: `${ABSENKU_BASE_URL}/web/login`,
        Origin: ABSENKU_BASE_URL,
        Accept: 'application/json, text/javascript, */*; q=0.01',
        Cookie: serializeCookies(loginCtx.cookies),
      },
      body: formBody.toString(),
      redirect: 'manual',
      cache: 'no-store',
    });

    const mergedCookies = mergeSetCookies(loginCtx.cookies, loginRes.headers.getSetCookie());

    let isSuccess = false;
    let errorMessage = 'Login gagal. Periksa kembali username, password, dan CAPTCHA.';

    // Handle redirect-based success
    const location = loginRes.headers.get('location') || '';
    if (
      loginRes.status >= 300 &&
      loginRes.status < 400 &&
      location &&
      !location.toLowerCase().includes('login')
    ) {
      isSuccess = true;
    } else {
      const rawText = await loginRes.text();
      try {
        const result = JSON.parse(rawText);
        if (result.success === true) {
          isSuccess = true;
        } else {
          errorMessage = result.message || result.error || errorMessage;
          console.warn('[LOGIN] Absenku rejected credentials/CAPTCHA:', {
            username: username.trim(),
            status: loginRes.status,
            message: errorMessage,
          });
        }
      } catch {
        console.error('[LOGIN] Non-JSON response from Absenku:', {
          status: loginRes.status,
          snippet: rawText.slice(0, 300),
        });
        errorMessage = `Respon portal Absenku tidak valid (HTTP ${loginRes.status}).`;
      }
    }

    // Clear temporary CAPTCHA context cookie either way
    cookieStore.delete('absenku_login_ctx');

    if (!isSuccess) {
      return NextResponse.json({ success: false, error: errorMessage }, { status: 401 });
    }

    // Store encrypted Absenku session cookie inside JWT (no raw/encrypted password stored)
    const serializedAbsenkuCookie = serializeCookies(mergedCookies);
    const encryptedAbsenkuCookie = encryptString(serializedAbsenkuCookie);

    const token = await new SignJWT({
      username: username.trim(),
      encryptedAbsenkuCookie,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('24h')
      .sign(getJwtSecret());

    cookieStore.set('crm_session', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24, // 1 day
      path: '/',
    });

    return NextResponse.json({ success: true, message: 'Login berhasil' });
  } catch (err: any) {
    console.error('[LOGIN] Unexpected server error:', err?.message || err);
    return NextResponse.json(
      { success: false, error: 'Terjadi kesalahan server internal saat verifikasi login.' },
      { status: 500 }
    );
  }
}
