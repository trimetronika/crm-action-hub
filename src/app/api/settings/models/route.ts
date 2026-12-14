import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '@/lib/absenkuAuth';

export const dynamic = 'force-dynamic';

const FALLBACK_MODELS = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite' },
];

const EXCLUDED_KEYWORDS = [
  'image',
  'tts',
  'transcribe',
  'robotics',
  'computer-use',
  'banana',
  'embedding',
  'aqa',
];

async function checkAuth() {
  const cookieStore = await cookies();
  const token = cookieStore.get('crm_session')?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    return payload.username as string;
  } catch {
    return null;
  }
}

function modelSortScore(id: string): number {
  const lower = id.toLowerCase();
  if (lower.startsWith('gemini-4')) return 400;
  const m = lower.match(/^gemini-(\d+)(?:\.(\d+))?/);
  if (m) {
    const major = parseInt(m[1], 10);
    const minor = m[2] ? parseInt(m[2], 10) : 0;
    return major * 100 + minor * 10;
  }
  if (lower.includes('latest')) return 50;
  return 0;
}

export async function GET() {
  const username = await checkAuth();
  if (!username) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const settings = await prisma.settings.findUnique({ where: { username } });
    const apiKey = (settings?.geminiKey || process.env.GEMINI_API_KEY || '').trim();

    if (!apiKey) {
      return NextResponse.json({ success: true, source: 'fallback', models: FALLBACK_MODELS });
    }

    const res = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
      {
        headers: { 'x-goog-api-key': apiKey },
        cache: 'no-store',
      }
    );

    if (!res.ok) {
      return NextResponse.json({ success: true, source: 'fallback', models: FALLBACK_MODELS });
    }

    const data = await res.json();
    const liveModels = (data.models || [])
      .filter((m: any) => {
        const name = String(m.name || '').replace(/^models\//, '');
        const lower = name.toLowerCase();
        const methods: string[] = m.supportedGenerationMethods || [];
        if (!methods.includes('generateContent')) return false;
        if (!lower.includes('gemini')) return false;
        if (EXCLUDED_KEYWORDS.some((kw) => lower.includes(kw))) return false;
        return true;
      })
      .map((m: any) => {
        const id = String(m.name || '').replace(/^models\//, '');
        const display = m.displayName ? `${m.displayName} (${id})` : id;
        return { id, label: display };
      })
      .sort((a: { id: string }, b: { id: string }) => {
        const diff = modelSortScore(b.id) - modelSortScore(a.id);
        if (diff !== 0) return diff;
        return b.id.localeCompare(a.id);
      });

    if (liveModels.length === 0) {
      return NextResponse.json({ success: true, source: 'fallback', models: FALLBACK_MODELS });
    }

    return NextResponse.json({ success: true, source: 'live', models: liveModels });
  } catch {
    return NextResponse.json({ success: true, source: 'fallback', models: FALLBACK_MODELS });
  }
}
