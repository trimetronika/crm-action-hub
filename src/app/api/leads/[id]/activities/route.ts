import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { prisma } from '@/lib/prisma';
import { decryptString } from '@/lib/encryption';
import { ABSENKU_BASE_URL, ABSENKU_USER_AGENT, getJwtSecret } from '@/lib/absenkuAuth';
import {
  extractAbsenkuLeadId,
  KanbanActivity,
  parseCompanyDetailHtml,
  parseKanbanActivitiesHtml,
} from '@/lib/absenkuActivities';

export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes cache TTL to avoid redundant portal hits

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get('crm_session')?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    const absenkuCookie = payload.encryptedAbsenkuCookie
      ? decryptString(payload.encryptedAbsenkuCookie as string)
      : null;
    return { username: payload.username as string, absenkuCookie };
  } catch {
    return null;
  }
}

function safeParseActivities(raw?: string | null): KanbanActivity[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await context.params;
  const lead = await prisma.lead.findFirst({
    where: { id, username: session.username, deletedAt: null },
    select: {
      id: true,
      sourceId: true,
      kanbanActivities: true,
      activitiesSyncedAt: true,
      email: true,
    },
  });

  if (!lead) return NextResponse.json({ error: 'Lead not found' }, { status: 404 });

  const activities = safeParseActivities(lead.kanbanActivities);
  const absenkuLeadId = extractAbsenkuLeadId(lead.sourceId);
  const isStale =
    !lead.activitiesSyncedAt ||
    Date.now() - new Date(lead.activitiesSyncedAt).getTime() > CACHE_TTL_MS;

  return NextResponse.json({
    success: true,
    activities,
    syncedAt: lead.activitiesSyncedAt,
    hasAbsenkuId: Boolean(absenkuLeadId),
    isStale,
    email: lead.email,
  });
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await context.params;
  let force = false;
  try {
    const body = await req.json();
    force = Boolean(body?.force);
  } catch {
    // optional body
  }

  const lead = await prisma.lead.findFirst({
    where: { id, username: session.username, deletedAt: null },
    select: {
      id: true,
      sourceId: true,
      bulan: true,
      email: true,
      kanbanActivities: true,
      activitiesSyncedAt: true,
    },
  });

  if (!lead) return NextResponse.json({ error: 'Lead not found' }, { status: 404 });

  const cachedActivities = safeParseActivities(lead.kanbanActivities);
  const absenkuLeadId = extractAbsenkuLeadId(lead.sourceId);

  // Return cached data immediately if fresh and not forced
  if (
    !force &&
    lead.activitiesSyncedAt &&
    Date.now() - new Date(lead.activitiesSyncedAt).getTime() < CACHE_TTL_MS
  ) {
    return NextResponse.json({
      success: true,
      cached: true,
      activities: cachedActivities,
      syncedAt: lead.activitiesSyncedAt,
      hasAbsenkuId: Boolean(absenkuLeadId),
      email: lead.email,
    });
  }

  if (!absenkuLeadId) {
    return NextResponse.json({
      success: true,
      cached: true,
      activities: cachedActivities,
      syncedAt: lead.activitiesSyncedAt,
      hasAbsenkuId: false,
      message: 'Lead ini belum memiliki ID Absenku. Jalankan Smart Sync pada bulan terkait untuk mengaktifkan riwayat Kanban.',
    });
  }

  if (!session.absenkuCookie) {
    return NextResponse.json(
      {
        success: false,
        code: 'SESSION_EXPIRED',
        error: 'Sesi Absenku tidak ditemukan. Silakan login ulang.',
        activities: cachedActivities,
        syncedAt: lead.activitiesSyncedAt,
      },
      { status: 401 }
    );
  }

  try {
    const commonHeaders = {
      'User-Agent': ABSENKU_USER_AGENT,
      Cookie: session.absenkuCookie,
      Referer: `${ABSENKU_BASE_URL}/web/sales-activity`,
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'text/html, */*; q=0.01',
    };

    const aktivitasUrl = `${ABSENKU_BASE_URL}/web/sales-activity/kanban-board/detail/aktivitas/${encodeURIComponent(absenkuLeadId)}/index`;
    const shouldFetchDetail = !lead.email && Boolean(lead.bulan);
    const detailUrl = `${ABSENKU_BASE_URL}/web/sales-activity/kanban-board/detail/perusahaan/index/${encodeURIComponent(absenkuLeadId)}/${encodeURIComponent(lead.bulan)}`;

    const [actRes, detailRes] = await Promise.all([
      fetch(aktivitasUrl, {
        headers: commonHeaders,
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      }),
      shouldFetchDetail
        ? fetch(detailUrl, {
            headers: commonHeaders,
            cache: 'no-store',
            signal: AbortSignal.timeout(15000),
          }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const actHtml = await actRes.text();
    if (actRes.url.includes('/web/login') || actHtml.includes('class="formlogin"')) {
      return NextResponse.json(
        {
          success: false,
          code: 'SESSION_EXPIRED',
          error: 'Sesi portal Absenku sudah habis. Menampilkan data cache terakhir.',
          activities: cachedActivities,
          syncedAt: lead.activitiesSyncedAt,
        },
        { status: 401 }
      );
    }

    const activities = parseKanbanActivitiesHtml(actHtml);
    let enrichedEmail = lead.email;

    if (detailRes && detailRes.ok) {
      const detailHtml = await detailRes.text();
      if (!detailHtml.includes('class="formlogin"')) {
        const info = parseCompanyDetailHtml(detailHtml);
        if (info.email && !enrichedEmail) {
          enrichedEmail = info.email;
        }
      }
    }

    const now = new Date();
    await prisma.lead.update({
      where: { id: lead.id },
      data: {
        kanbanActivities: JSON.stringify(activities),
        activitiesSyncedAt: now,
        ...(enrichedEmail && enrichedEmail !== lead.email ? { email: enrichedEmail } : {}),
      },
    });

    return NextResponse.json({
      success: true,
      cached: false,
      activities,
      syncedAt: now.toISOString(),
      hasAbsenkuId: true,
      email: enrichedEmail,
    });
  } catch (err: any) {
    console.error('[LEAD_ACTIVITIES] Sync failed:', err?.message || err);
    return NextResponse.json(
      {
        success: false,
        error: 'Gagal menarik riwayat aktivitas dari Absenku.',
        activities: cachedActivities,
        syncedAt: lead.activitiesSyncedAt,
      },
      { status: 502 }
    );
  }
}
