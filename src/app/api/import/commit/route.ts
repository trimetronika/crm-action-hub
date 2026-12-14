import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { prisma } from '@/lib/prisma';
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
    if (!username) return NextResponse.json({ success: false, error: 'Sesi tidak valid.' }, { status: 401 });

    try {
        const body = await req.json();
        const { newRows, updateRows, missingIds } = body;

        if (!Array.isArray(newRows) || !Array.isArray(updateRows)) {
            return NextResponse.json({ success: false, error: 'Payload tidak valid.' }, { status: 400 });
        }

        await prisma.$transaction(async (tx) => {
            await tx.user.upsert({ where: { username }, create: { username }, update: {} });

            for (const row of newRows) {
                await tx.lead.upsert({
                    where: { username_sourceId: { username, sourceId: row.sourceId } },
                    create: {
                        username,
                        sourceId: row.sourceId,
                        namaPerusahaan: row.namaPerusahaan,
                        pic: row.pic || '',
                        telepon: row.telepon || '',
                        layanan: row.layanan || '',
                        nilaiDeal: row.nilaiDeal || 0,
                        tahapan: row.tahapan || 'Leads',
                        bulan: row.bulan || '',
                        email: row.email || null,
                        catatan: row.catatan || null,
                        updateTerakhir: row.updateTerakhir || '',
                    },
                    update: {
                        namaPerusahaan: row.namaPerusahaan,
                        pic: row.pic || '',
                        telepon: row.telepon || '',
                        layanan: row.layanan || '',
                        nilaiDeal: row.nilaiDeal || 0,
                        tahapan: row.tahapan || 'Leads',
                        bulan: row.bulan || '',
                        email: row.email || null,
                        catatan: row.catatan || null,
                        updateTerakhir: row.updateTerakhir || '',
                        deletedAt: null,
                        lastSync: new Date(),
                    },
                });
            }

            for (const row of updateRows) {
                const whereClause = row.existingId
                    ? { id: row.existingId }
                    : { username_sourceId: { username, sourceId: row.sourceId } };

                await tx.lead.update({
                    where: whereClause,
                    data: {
                        pic: row.pic || '',
                        telepon: row.telepon || '',
                        layanan: row.layanan || '',
                        nilaiDeal: row.nilaiDeal || 0,
                        tahapan: row.tahapan || '',
                        bulan: row.bulan || '',
                        ...(row.email !== undefined ? { email: row.email } : {}),
                        ...(row.catatan !== undefined ? { catatan: row.catatan } : {}),
                        updateTerakhir: row.updateTerakhir || '',
                        deletedAt: null,
                        lastSync: new Date(),
                    },
                });
            }

            if (Array.isArray(missingIds) && missingIds.length > 0) {
                await tx.lead.updateMany({
                    where: { username, sourceId: { in: missingIds } },
                    data: { deletedAt: new Date() },
                });
            }

            await tx.syncJob.create({
                data: {
                    username,
                    status: 'SUCCESS',
                    importedCount: newRows.length,
                    updatedCount: updateRows.length,
                    recordsAffected: newRows.length + updateRows.length + (missingIds?.length || 0),
                    message: `Impor Excel sukses: ${newRows.length} baru, ${updateRows.length} diperbarui.`,
                    completedAt: new Date(),
                },
            });
        });

        return NextResponse.json({ success: true, message: 'Impor berhasil diselesaikan.' });
    } catch (error: any) {
        try {
            await prisma.syncJob.create({
                data: {
                    username,
                    status: 'FAILED',
                    recordsAffected: 0,
                    errorMessage: error.message || 'Atomic commit failed',
                    message: 'Gagal impor Excel',
                    completedAt: new Date(),
                },
            });
        } catch {}

        return NextResponse.json({ success: false, error: 'Gagal menyimpan ke database: ' + error.message }, { status: 500 });
    }
}
