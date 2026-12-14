import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { prisma } from '@/lib/prisma';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '@/lib/absenkuAuth';
import { resolveGeminiModel, runWithGeminiFallback } from '@/lib/geminiHelper';

async function getAuthUser() {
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

function buildAnalyticsSummary(
  allLeads: {
    namaPerusahaan: string;
    pic: string;
    layanan: string;
    tahapan: string;
    bulan: string;
    nilaiDeal: number;
  }[]
): string {
  const totalLeads = allLeads.length;
  const totalDeal = allLeads.reduce((acc, l) => acc + (l.nilaiDeal || 0), 0);

  const byStage: Record<string, { count: number; deal: number }> = {};
  const byMonth: Record<string, { count: number; deal: number; stages: Record<string, number> }> = {};

  for (const l of allLeads) {
    const st = l.tahapan || 'Lainnya';
    const bln = l.bulan || 'Unknown';
    if (!byStage[st]) byStage[st] = { count: 0, deal: 0 };
    byStage[st].count++;
    byStage[st].deal += l.nilaiDeal || 0;

    if (!byMonth[bln]) byMonth[bln] = { count: 0, deal: 0, stages: {} };
    byMonth[bln].count++;
    byMonth[bln].deal += l.nilaiDeal || 0;
    byMonth[bln].stages[st] = (byMonth[bln].stages[st] || 0) + 1;
  }

  const stageLines = Object.entries(byStage)
    .sort((a, b) => b[1].count - a[1].count)
    .map(([k, v]) => `- ${k}: ${v.count} leads (Rp ${v.deal.toLocaleString('id-ID')})`);

  const monthLines = Object.entries(byMonth)
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 12)
    .map(([m, v]) => {
      const stageDetail = Object.entries(v.stages)
        .map(([s, c]) => `${s}:${c}`)
        .join(', ');
      return `- ${m}: ${v.count} leads | Rp ${v.deal.toLocaleString('id-ID')} (${stageDetail})`;
    });

  // Include recent 3 months' active/non-Leads or high-value prospects for specific company queries
  const recentMonths = Object.keys(byMonth).sort().reverse().slice(0, 3);
  const recentSet = new Set(recentMonths);
  const spotlight = allLeads
    .filter((l) => recentSet.has(l.bulan) && (l.tahapan !== 'Leads' || l.nilaiDeal > 0))
    .slice(0, 80)
    .map(
      (l) =>
        `${l.bulan} | ${l.namaPerusahaan} | PIC: ${l.pic || '-'} | ${l.tahapan} | Rp ${(l.nilaiDeal || 0).toLocaleString('id-ID')} | ${l.layanan || '-'}`
    );

  return [
    `[RINGKASAN ANALITIK CRM (${totalLeads} total leads, Estimasi Total Deal Rp ${totalDeal.toLocaleString('id-ID')})]`,
    `Sebaran Tahapan:\n${stageLines.join('\n')}`,
    `Ringkasan 12 Bulan Terakhir:\n${monthLines.join('\n')}`,
    spotlight.length > 0
      ? `Daftar Prospek Aktif/Deal (3 Bulan Terakhir, ${spotlight.length} baris):\n${spotlight.join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function POST(req: Request) {
  try {
    const username = await getAuthUser();
    if (!username) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();
    const { action, leadData, context, history, message } = body;

    const settings = await prisma.settings.findUnique({ where: { username } });
    const finalApiKey = settings?.geminiKey || process.env.GEMINI_API_KEY;
    const modelToUse = resolveGeminiModel(settings?.aiModel);

    if (!finalApiKey) {
      const ctxMsg = context
        ? `\n\n(Catatan: Konfigurasi API AI belum diatur di server. Ini adalah pesan otomatis. Konteks Anda: ${context})`
        : '\n\n(Catatan: Konfigurasi API AI belum diatur di server.)';
      if (action === 'wa') {
        return NextResponse.json({
          text: `Halo Bapak/Ibu ${leadData?.['PIC'] || ''}, perkenalkan kami dari Absenku. Kami ingin menanyakan kabar mengenai rencana penggunaan layanan ${leadData?.['Layanan'] || ''} di perusahaan ${leadData?.['Nama Perusahaan'] || ''}?${ctxMsg}`,
        });
      }
      return NextResponse.json({
        text: `Subject: Follow up Layanan ${leadData?.['Layanan'] || ''}\n\nYth. ${leadData?.['PIC'] || ''},\n\nKami dari Absenku ingin memfollow-up...${ctxMsg}`,
      });
    }

    const genAI = new GoogleGenerativeAI(finalApiKey);

    const memories = await prisma.aiMemory.findMany({ where: { username } });
    const memoryString =
      memories.length > 0
        ? `\n[MEMORI USER]\nPatuhi:\n${memories.map((m) => `- ${m.content}`).join('\n')}\n`
        : '';

    const finalMessage = message || context || 'Bantu saya buatkan draf pesan.';
    let sysInstruct = '';

    if (leadData?.id === 'META_AI') {
      const lastHistoryText = history && history.length > 0 ? history[history.length - 1].parts[0].text : '';
      const combinedText = finalMessage + ' ' + lastHistoryText;
      const needsAnalytics =
        /analisis|lead|prospek|data|tahapan|deal|statistik|total|berapa|ringkasan|bulan|perusahaan|klien|po\b/i.test(
          combinedText
        );
      let leadsContext = '';

      if (needsAnalytics) {
        const allLeads = await prisma.lead.findMany({
          where: { username, deletedAt: null },
          select: {
            namaPerusahaan: true,
            pic: true,
            layanan: true,
            tahapan: true,
            bulan: true,
            nilaiDeal: true,
          },
        });
        leadsContext = `\n${buildAnalyticsSummary(allLeads)}\nJawab pertanyaan analisis secara akurat berdasarkan ringkasan angka di atas.`;
      }

      sysInstruct = `Anda adalah Absenku AI, Asisten CRM.
Tugas:
1. Jawab pertanyaan & bantu tugas CRM.
2. Analisis data prospek (suplai data teraggregasi ada di bawah jika diminta).
3. Ingat preferensi user.
${leadsContext}
${memoryString}
Jika ada instruksi permanen, konfirmasi Anda mengingatnya. Jawab dengan ramah, ringkas, & profesional.`;
    } else {
      // Load this single lead's cached Kanban activity timeline & internal notes directly from DB
      let activityContext = '';
      let internalNote = leadData?.['Catatan'] || leadData?.catatan || '';
      let leadEmail = leadData?.['Email'] || leadData?.email || '';

      if (leadData?.id) {
        const dbLead = await prisma.lead.findFirst({
          where: { id: leadData.id, username },
          select: { kanbanActivities: true, catatan: true, email: true, nextFollowUpDate: true },
        });
        if (dbLead) {
          if (dbLead.catatan) internalNote = dbLead.catatan;
          if (dbLead.email) leadEmail = dbLead.email;
          if (dbLead.kanbanActivities) {
            try {
              const parsed: { date?: string; title?: string; body?: string }[] = JSON.parse(
                dbLead.kanbanActivities
              );
              if (Array.isArray(parsed) && parsed.length > 0) {
                // Cap to latest 15 activities and trim each body to 400 chars for token efficiency
                const lines = parsed.slice(0, 15).map((a, idx) => {
                  const bodyText = String(a.body || '-').replace(/\s+/g, ' ').trim();
                  const clipped = bodyText.length > 400 ? bodyText.slice(0, 400) + '...' : bodyText;
                  return `${idx + 1}. [${a.date || '-'}] ${a.title || 'Aktivitas'}: ${clipped}`;
                });
                activityContext = `\n[RIWAYAT AKTIVITAS KANBAN ABSENKU (${parsed.length} catatan, terbaru di atas)]\n${lines.join('\n')}\n`;
              }
            } catch {
              // ignore malformed JSON
            }
          }
        }
      }

      const internalNoteBlock = internalNote
        ? `\n[CATATAN INTERNAL CRM]\n${internalNote}\n`
        : '';

      sysInstruct = `Anda adalah Asisten AI CRM Absenku.
Tugas: Buat draf pesan (WA/Email) atau analisis/saran follow-up yang sangat personal untuk prospek ini.
Data Prospek:
- PT: ${leadData?.['Nama Perusahaan'] || '-'}
- PIC: ${leadData?.['PIC'] || '-'}
- Telepon: ${leadData?.['Telepon'] || '-'}
- Email: ${leadEmail || '-'}
- Layanan: ${leadData?.['Layanan'] || '-'}
- Tahapan: ${leadData?.['Tahapan'] || '-'}
- Bulan: ${leadData?.['Bulan'] || '-'}
- Nilai Deal: ${leadData?.['Nilai Deal'] || '-'}
${internalNoteBlock}${activityContext}${memoryString}
Aturan:
1. Gunakan riwayat aktivitas Kanban & catatan internal di atas agar pesan terasa nyambung dan personal dengan progres terakhir klien (jangan mengarang fakta yang tidak ada di data).
2. Bahasa Indonesia santai-profesional.
3. Jika user meminta draf pesan WA/Email, HANYA berikan isi draf final siap kirim tanpa basa-basi pembuka/penutup/placeholder. Jika user meminta ringkasan/analisis/strategi, jawab secara terstruktur dan ringkas.`;
    }

    if (action === 'chat') {
      const mightBeRule = /ingat|panggil|mulai|jangan|selalu|aturan|biasakan|wajib|harus/i.test(finalMessage);

      if (leadData?.id === 'META_AI' && mightBeRule) {
        try {
          const { result: extResult } = await runWithGeminiFallback(genAI, modelToUse, (mName) =>
            genAI
              .getGenerativeModel({ model: mName })
              .generateContent(
                `Ekstrak instruksi permanen dari pesan berikut ke dalam 1 kalimat ringkas. Jika tidak ada aturan permanen, balas "NONE". Pesan: "${finalMessage}"`
              )
          );
          const rule = extResult.response.text().trim();

          if (rule && rule !== 'NONE' && !rule.toLowerCase().includes('none') && rule.length > 3) {
            await prisma.aiMemory.create({
              data: { username, content: rule },
            });
          }
        } catch (e) {
          console.error('Memory extraction error', e);
        }
      }

      const { result, modelUsed, fellBack } = await runWithGeminiFallback(genAI, modelToUse, (mName) => {
        const chatModel = genAI.getGenerativeModel({
          model: mName,
          systemInstruction: sysInstruct,
        });
        const chat = chatModel.startChat({ history: history || [] });
        return chat.sendMessage(finalMessage);
      });
      const text = result.response.text();
      return NextResponse.json({ text, modelUsed, fellBack });
    }

    let prompt = '';
    const ctxString = context ? `\nInstruksi Khusus: ${context}\n` : '';

    if (action === 'wa') {
      prompt = `Buatlah draf pesan WhatsApp awal untuk prospek ini.${ctxString}`;
    } else if (action === 'email') {
      prompt = `Buatlah draf email (Subjek dan Isi) untuk prospek ini.${ctxString}`;
    }

    const { result, modelUsed, fellBack } = await runWithGeminiFallback(genAI, modelToUse, (mName) =>
      genAI
        .getGenerativeModel({ model: mName, systemInstruction: sysInstruct })
        .generateContent(prompt)
    );
    const text = result.response.text();

    return NextResponse.json({ text, modelUsed, fellBack });
  } catch (error: any) {
    const requestId = Math.random().toString(36).substring(7);
    console.error(`[ReqID: ${requestId}] Gemini API Error:`, error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message
          ? `Gagal memproses AI: ${error.message}`
          : 'Terjadi kesalahan saat memproses permintaan AI.',
        requestId,
      },
      { status: 500 }
    );
  }
}
