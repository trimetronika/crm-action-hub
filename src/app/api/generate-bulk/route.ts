import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { prisma } from '@/lib/prisma';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '@/lib/absenkuAuth';
import { resolveGeminiModel, runWithGeminiFallback } from '@/lib/geminiHelper';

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

export async function POST(req: Request) {
    const username = await checkAuth();
    if (!username) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    try {
        const body = await req.json();
        const { leads, context } = body;

        if (!leads || !Array.isArray(leads) || leads.length === 0) {
            return NextResponse.json({ error: 'Daftar prospek tidak valid.' }, { status: 400 });
        }

        const settings = await prisma.settings.findUnique({ where: { username } });
        const finalApiKey = settings?.geminiKey || process.env.GEMINI_API_KEY;
        const modelToUse = resolveGeminiModel(settings?.aiModel);

        if (!finalApiKey) {
            return NextResponse.json(
                { error: 'Gemini API Key belum diatur di menu Pengaturan.' },
                { status: 400 }
            );
        }

        const genAI = new GoogleGenerativeAI(finalApiKey);

        const memories = await prisma.aiMemory.findMany({ where: { username } });
        const memoryString =
            memories.length > 0
                ? `\n[MEMORI USER]\nPatuhi:\n${memories.map((m) => `- ${m.content}`).join('\n')}\n`
                : '';

        const leadsData = leads.map((l) => ({
            id: l.id,
            perusahaan: l['Nama Perusahaan'] || l.namaPerusahaan,
            pic: l['PIC'] || l.pic,
            layanan: l['Layanan'] || l.layanan,
            tahapan: l['Tahapan'] || l.tahapan,
        }));

        const sysInstruct = `Anda adalah Asisten AI CRM Absenku.
Tugas Anda meracik pesan massal (Bulk WhatsApp Draft) untuk beberapa prospek sekaligus.
Anda akan menerima daftar prospek berformat JSON dan sebuah instruksi konteks.
Buatkan pesan yang dipersonalisasi untuk setiap prospek (sebut nama perusahaannya, atau layanannya jika relevan) agar tidak terlihat seperti template kaku.
${memoryString}
Aturan Penting:
1. JANGAN gunakan placeholder [Nama] atau [Perusahaan]. Langsung isi dengan data prospek.
2. Gunakan bahasa Indonesia profesional-santai.
3. OUTPUT HARUS BERUPA ARRAY JSON VALID berformat:
[
  { "leadId": "id-prospek", "draft": "Isi draf pesan untuk prospek ini" }
]
JANGAN berikan teks apapun di luar JSON array tersebut. Jangan gunakan blockquote markdown \`\`\`json. Langsung keluarkan Array JSON murni.`;

        const prompt = `Instruksi Pesan Massal: ${context}\n\nDaftar Prospek:\n${JSON.stringify(leadsData, null, 2)}`;

        const { result, modelUsed, fellBack } = await runWithGeminiFallback(genAI, modelToUse, (mName) =>
            genAI
                .getGenerativeModel({ model: mName, systemInstruction: sysInstruct })
                .generateContent(prompt)
        );
        const textResult = result.response.text();

        let cleanedText = textResult.trim();
        if (cleanedText.startsWith('```json')) cleanedText = cleanedText.substring(7);
        if (cleanedText.startsWith('```')) cleanedText = cleanedText.substring(3);
        if (cleanedText.endsWith('```')) cleanedText = cleanedText.substring(0, cleanedText.length - 3);
        cleanedText = cleanedText.trim();

        const drafts = JSON.parse(cleanedText);

        const now = new Date();
        const chatActivitiesData: any[] = [];

        for (const item of drafts) {
            if (!item.leadId || !item.draft) continue;

            chatActivitiesData.push({
                leadId: item.leadId,
                role: 'user',
                text: `[Bulk WA Massal]: ${context}`,
                timestamp: now,
                isSent: true,
                status: 'SENT',
            });

            chatActivitiesData.push({
                leadId: item.leadId,
                role: 'model',
                text: item.draft,
                timestamp: new Date(now.getTime() + 1000),
                isSent: false,
                status: 'DRAFT',
            });
        }

        if (chatActivitiesData.length > 0) {
            await prisma.$transaction(
                chatActivitiesData.map((data) => prisma.chatActivity.create({ data }))
            );

            const leadIds = [...new Set(drafts.map((d: any) => d.leadId))] as string[];
            await prisma.lead.updateMany({
                where: { id: { in: leadIds }, username },
                data: { lastSync: new Date() },
            });
        }

        return NextResponse.json({ success: true, drafts, modelUsed, fellBack });
    } catch (error: any) {
        console.error('Bulk generate error:', error);
        return NextResponse.json(
            { error: error?.message || 'Gagal meracik pesan massal.' },
            { status: 500 }
        );
    }
}
