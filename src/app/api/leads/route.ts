import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '@/lib/absenkuAuth';

export const dynamic = 'force-dynamic';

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

export async function GET() {
  const username = await checkAuth();
  if (!username) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    // Performance optimization: omit heavy kanbanActivities JSON from the 1,300+ lead list payload;
    // full timeline is fetched on-demand per lead via /api/leads/[id]/activities
    const leads = await prisma.lead.findMany({
      where: { username, deletedAt: null },
      orderBy: { lastSync: 'desc' },
      select: {
        id: true,
        sourceId: true,
        namaPerusahaan: true,
        pic: true,
        telepon: true,
        layanan: true,
        nilaiDeal: true,
        tahapan: true,
        bulan: true,
        catatan: true,
        email: true,
        updateTerakhir: true,
        nextFollowUpDate: true,
        activitiesSyncedAt: true,
        lastSync: true,
        chatActivities: { orderBy: { timestamp: 'asc' } },
      },
    });

    // Map chatActivities back to chatHistory string for frontend compatibility
    const mappedLeads = leads.map((lead: any) => {
      const chatHistoryObj = lead.chatActivities.map((c: any) => ({
        id: c.id,
        role: c.role,
        text: c.text,
        timestamp: new Date(c.timestamp).getTime(),
        isSent: c.isSent,
        status: c.status,
      }));
      return {
        ...lead,
        chatHistory: chatHistoryObj.length > 0 ? JSON.stringify(chatHistoryObj) : null,
      };
    });

    return NextResponse.json({ success: true, data: mappedLeads });
  } catch {
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  const username = await checkAuth();
  if (!username) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await req.json();
    const { id, email, catatan, chatHistory, nextFollowUpDate } = body;

    // First, verify the lead belongs to this user
    const existingLead = await prisma.lead.findFirst({ where: { id, username } });
    if (!existingLead) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const updateData: any = { lastSync: new Date() };
    if (email !== undefined) updateData.email = email;
    if (catatan !== undefined) updateData.catatan = catatan;
    if (nextFollowUpDate !== undefined) {
      updateData.nextFollowUpDate = nextFollowUpDate ? new Date(nextFollowUpDate) : null;
    }

    const updatedLead = await prisma.$transaction(async (tx) => {
      if (chatHistory !== undefined) {
        let msgs: any[] = [];
        try {
          msgs = JSON.parse(chatHistory);
        } catch {}

        if (!Array.isArray(msgs) || msgs.length === 0) {
          await tx.chatActivity.deleteMany({ where: { leadId: id } });
        } else {
          // Incremental diff: only insert new messages, update changed statuses, and delete removed ones
          const existingChats = await tx.chatActivity.findMany({
            where: { leadId: id },
            select: { id: true, status: true, isSent: true, text: true },
          });
          const existingMap = new Map(existingChats.map((c) => [c.id, c]));
          const incomingIds = new Set<string>();

          for (const m of msgs) {
            const msgId = typeof m.id === 'string' && m.id.trim() ? m.id.trim() : undefined;
            const status = m.status || (m.isSent ? 'SENT' : 'DRAFT');
            const isSent = Boolean(m.isSent);
            const text = m.text || '';

            if (msgId && existingMap.has(msgId)) {
              incomingIds.add(msgId);
              const prev = existingMap.get(msgId)!;
              if (prev.status !== status || prev.isSent !== isSent || prev.text !== text) {
                await tx.chatActivity.update({
                  where: { id: msgId },
                  data: { status, isSent, text },
                });
              }
            } else {
              const created = await tx.chatActivity.create({
                data: {
                  ...(msgId ? { id: msgId } : {}),
                  leadId: id,
                  role: m.role || 'user',
                  text,
                  timestamp: new Date(m.timestamp || Date.now()),
                  isSent,
                  status,
                },
              });
              incomingIds.add(created.id);
            }
          }

          const toRemove = existingChats.filter((c) => !incomingIds.has(c.id)).map((c) => c.id);
          if (toRemove.length > 0) {
            await tx.chatActivity.deleteMany({ where: { id: { in: toRemove } } });
          }
        }
      }

      return await tx.lead.update({
        where: { id },
        data: updateData,
      });
    });

    return NextResponse.json({ success: true, lead: updatedLead });
  } catch {
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const username = await checkAuth();
  if (!username) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await req.json();
    const { ids, clearAll } = body;

    if (clearAll === true) {
      const result = await prisma.lead.updateMany({
        where: { username, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      return NextResponse.json({ success: true, deletedCount: result.count });
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'ID prospek tidak valid' }, { status: 400 });
    }

    const result = await prisma.lead.updateMany({
      where: { username, id: { in: ids }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return NextResponse.json({ success: true, deletedCount: result.count });
  } catch {
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
