import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { prisma } from '@/lib/prisma';
import crypto from 'crypto';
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
    try {
        const body = await req.json();
        const { type, data } = body;

        const username = await checkAuth();
        if (!username) return NextResponse.json({ success: false, error: 'Sesi tidak valid.' }, { status: 401 });

        if (type !== 'excel' || !Array.isArray(data)) {
            return NextResponse.json({ success: false, error: 'Format data Excel tidak valid.' }, { status: 400 });
        }

        const existingLeads = await prisma.lead.findMany({
            where: { username, deletedAt: null },
        });
        const existingBySourceId = new Map<string, (typeof existingLeads)[number]>();
        const existingByNameMonth = new Map<string, (typeof existingLeads)[number]>();
        existingLeads.forEach((l) => {
            existingBySourceId.set(l.sourceId, l);
            existingByNameMonth.set(`${l.namaPerusahaan.trim().toLowerCase()}::${l.bulan.trim()}`, l);
        });

        const preview = {
            newRows: [] as any[],
            updateRows: [] as any[],
            missingIds: [] as string[],
            invalidRows: [] as any[],
            totalIncoming: data.length,
        };

        const incomingKeys = new Set<string>();
        const defaultMonth = new Date().toISOString().slice(0, 7);

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            const nama = (row['Nama Perusahaan'] || row['namaPerusahaan'] || '').toString().trim();
            const pic = (row['PIC'] || row['pic'] || '').toString().trim();
            const bulan = (row['Bulan'] || row['bulan'] || defaultMonth).toString().trim();

            if (!nama) {
                preview.invalidRows.push({ rowNumber: i + 1, reason: 'Nama Perusahaan kosong.' });
                continue;
            }

            const nameMonthKey = `${nama.toLowerCase()}::${bulan}`;
            if (incomingKeys.has(nameMonthKey)) {
                preview.invalidRows.push({
                    rowNumber: i + 1,
                    reason: `Duplikasi internal pada data masuk (${nama} - ${bulan})`,
                });
                continue;
            }
            incomingKeys.add(nameMonthKey);

            let rawNilai = row['Nilai Deal'] ?? row['nilaiDeal'] ?? '';
            if (typeof rawNilai === 'number') rawNilai = rawNilai.toString();
            const numericNilai = parseFloat(String(rawNilai).replace(/[^0-9]/g, '')) || 0;

            const existing = existingByNameMonth.get(nameMonthKey);
            const sourceId =
                existing?.sourceId ||
                crypto.createHash('md5').update(`${nama.toLowerCase()}::${bulan}`).digest('hex');

            const normalizedRow = {
                existingId: existing?.id || null,
                sourceId,
                namaPerusahaan: nama,
                pic,
                telepon: (row['Telepon'] || row['telepon'] || '').toString().trim(),
                layanan: (row['Layanan'] || row['layanan'] || '').toString().trim(),
                nilaiDeal: numericNilai,
                tahapan: (row['Tahapan'] || row['tahapan'] || 'Leads').toString().trim(),
                bulan,
                email: (row['Email'] || row['email'] || '').toString().trim() || null,
                catatan: (row['Catatan'] || row['catatan'] || '').toString().trim() || null,
                updateTerakhir: (row['Update Terakhir'] || row['Last Updated'] || '').toString().trim(),
            };

            if (existing) {
                if (!normalizedRow.pic && existing.pic) normalizedRow.pic = existing.pic;
                if (!normalizedRow.telepon && existing.telepon) normalizedRow.telepon = existing.telepon;
                if (!normalizedRow.layanan && existing.layanan) normalizedRow.layanan = existing.layanan;
                if (normalizedRow.nilaiDeal === 0 && existing.nilaiDeal > 0) normalizedRow.nilaiDeal = existing.nilaiDeal;
                if (!normalizedRow.email && existing.email) normalizedRow.email = existing.email;
                if (!normalizedRow.catatan && existing.catatan) normalizedRow.catatan = existing.catatan;

                const changes: string[] = [];
                if (existing.tahapan !== normalizedRow.tahapan) {
                    changes.push(`Tahapan: ${existing.tahapan} -> ${normalizedRow.tahapan}`);
                }
                if (existing.nilaiDeal !== normalizedRow.nilaiDeal) {
                    changes.push(`Nilai Deal: ${existing.nilaiDeal} -> ${normalizedRow.nilaiDeal}`);
                }
                if (existing.pic !== normalizedRow.pic) {
                    changes.push(`PIC: ${existing.pic || '-'} -> ${normalizedRow.pic}`);
                }

                preview.updateRows.push({ ...normalizedRow, _changes: changes });
            } else {
                preview.newRows.push(normalizedRow);
            }
        }

        return NextResponse.json({ success: true, preview });
    } catch (error: any) {
        return NextResponse.json({ success: false, error: error.toString() }, { status: 500 });
    }
}
