import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '@/lib/absenkuAuth';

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

export async function POST(req: Request) {
  const username = await checkAuth();
  if (!username) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await req.json();
    const { chats } = body;

    if (!Array.isArray(chats)) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    let importedCount = 0;

    await prisma.$transaction(async (tx) => {
      for (const chatData of chats) {
        const { companyName, messages } = chatData;

        const lead = await tx.lead.findFirst({
          where: { username, namaPerusahaan: companyName, deletedAt: null },
        });

        if (lead && Array.isArray(messages) && messages.length > 0) {
          await tx.chatActivity.deleteMany({ where: { leadId: lead.id } });

          const activities = messages.map((m: any) => ({
            leadId: lead.id,
            role: m.role || 'user',
            text: m.text || '',
            timestamp: new Date(m.timestamp || Date.now()),
            isSent: m.isSent || false,
          }));

          for (const act of activities) {
            await tx.chatActivity.create({ data: act });
          }
          importedCount += messages.length;
        }
      }
    });

    return NextResponse.json({ success: true, importedCount });
  } catch (error: any) {
    return NextResponse.json({ error: 'Database error', details: error.message }, { status: 500 });
  }
}
