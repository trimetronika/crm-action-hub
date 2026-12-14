import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { prisma } from '@/lib/prisma';
import { execFile } from 'child_process';
import path from 'path';
import crypto from 'crypto';
import { logger } from '@/lib/logger';
import { withErrorHandler } from '@/lib/errorHandler';
import { decryptString } from '@/lib/encryption';
import { getJwtSecret } from '@/lib/absenkuAuth';

async function checkAuthAndGetSession() {
    const cookieStore = await cookies();
    const token = cookieStore.get('crm_session')?.value;
    if (!token) return null;
    try {
        const { payload } = await jwtVerify(token, getJwtSecret());
        if (!payload.encryptedAbsenkuCookie) {
            return { username: payload.username as string, absenkuCookie: null };
        }
        const absenkuCookie = decryptString(payload.encryptedAbsenkuCookie as string);
        return { username: payload.username as string, absenkuCookie };
    } catch {
        return null;
    }
}

class AbsenkuSessionExpiredError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'AbsenkuSessionExpiredError';
    }
}

function runPythonSync(absenkuCookie: string, start?: string, end?: string): Promise<any[]> {
    return new Promise((resolve, reject) => {
        const scriptPath = path.join(process.cwd(), 'python_scripts', 'sync_kanban.py');
        const args: string[] = [];
        if (start) args.push('--start', start);
        if (end) args.push('--end', end);

        execFile(
            'python',
            [scriptPath, ...args],
            {
                maxBuffer: 1024 * 1024 * 10,
                env: { ...process.env, ABSENKU_COOKIE: absenkuCookie },
            },
            (error, stdout, stderr) => {
                if (stderr && stderr.trim()) {
                    console.warn('[SYNC_KANBAN stderr]:', stderr.trim());
                }
                if (error) {
                    console.error('Python Error:', error, stderr);
                    return reject('Gagal menghubungi server pusat. Terjadi gangguan koneksi.');
                }
                try {
                    const jsonStart = stdout.indexOf('{');
                    if (jsonStart === -1) {
                        return reject('Format balasan dari server tidak valid.');
                    }
                    const jsonStr = stdout.substring(jsonStart);
                    const parsed = JSON.parse(jsonStr);
                    if (!parsed.success) {
                        if (parsed.code === 'SESSION_EXPIRED') {
                            return reject(
                                new AbsenkuSessionExpiredError(
                                    parsed.error || 'Sesi portal Absenku sudah habis. Silakan logout dan login ulang.'
                                )
                            );
                        }
                        return reject(parsed.error || parsed.message || 'Gagal menarik data dari server.');
                    }
                    resolve(parsed.data);
                } catch {
                    reject('Format balasan dari server tidak valid.');
                }
            }
        );
    });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject('Sistem terlalu lama merespon (Timeout).'), ms);
        promise
            .then((value) => {
                clearTimeout(timer);
                resolve(value);
            })
            .catch((err) => {
                clearTimeout(timer);
                reject(err);
            });
    });
}

export const POST = withErrorHandler(async (req: Request, correlationId: string) => {
    logger.info('Sync route hit', { correlationId });
    try {
        const auth = await checkAuthAndGetSession();
        if (!auth) return NextResponse.json({ success: false, error: 'Sesi tidak valid.' }, { status: 401 });
        const { username, absenkuCookie } = auth;
        if (!absenkuCookie) {
            return NextResponse.json(
                { success: false, error: 'Sesi Absenku tidak ditemukan. Silakan logout dan login ulang.' },
                { status: 401 }
            );
        }

        const body = await req.json();
        const { start, end } = body;

        if (start && end && new Date(start) > new Date(end)) {
            return NextResponse.json({ success: false, error: 'Rentang bulan tidak valid.' }, { status: 400 });
        }

        // Auto-expire stuck RUNNING jobs older than 5 minutes so stale locks never permanently block sync
        const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
        await prisma.syncJob.updateMany({
            where: { username, status: 'RUNNING', timestamp: { lt: fiveMinutesAgo } },
            data: {
                status: 'FAILED',
                errorMessage: 'Job timeout / terhenti sebelumnya',
                message: 'Auto-recovered stale lock',
                completedAt: new Date(),
            },
        });

        // Concurrency Lock: Check if a fresh job is already running
        const runningJob = await prisma.syncJob.findFirst({
            where: { username, status: 'RUNNING' },
        });
        if (runningJob) {
            return NextResponse.json(
                { success: false, error: 'Terdapat proses sinkronisasi yang sedang berjalan.' },
                { status: 409 }
            );
        }

        const job = await prisma.syncJob.create({
            data: {
                username,
                status: 'RUNNING',
                syncPeriodStart: start || null,
                syncPeriodEnd: end || null,
                message: 'Memulai proses sinkronisasi...',
            },
        });

        const isFullSync = !start && !end;

        try {
            let rawData: any[] = [];
            let attempt = 0;
            const maxAttempts = 3;
            let lastError = '';

            while (attempt < maxAttempts) {
                try {
                    rawData = await withTimeout(runPythonSync(absenkuCookie, start, end), 60000);
                    break;
                } catch (e: any) {
                    if (e instanceof AbsenkuSessionExpiredError) {
                        throw e;
                    }
                    attempt++;
                    lastError = typeof e === 'string' ? e : e.message || 'Unknown error';
                    if (attempt >= maxAttempts) {
                        throw new Error(`Gagal setelah ${maxAttempts} percobaan: ${lastError}`);
                    }
                    await new Promise((r) => setTimeout(r, 2000));
                }
            }

            // Load ALL existing leads (including soft-deleted) to avoid unique constraint collisions
            // and support seamless migration from legacy MD5 sourceId -> stable (leadId + bulan) key.
            const allExistingLeads = await prisma.lead.findMany({
                where: { username },
            });
            const existingBySourceId = new Map<string, (typeof allExistingLeads)[number]>();
            const existingByNameMonth = new Map<string, (typeof allExistingLeads)[number]>();

            for (const l of allExistingLeads) {
                existingBySourceId.set(l.sourceId, l);
                const nameMonthKey = `${l.namaPerusahaan.trim().toLowerCase()}::${l.bulan.trim()}`;
                const prev = existingByNameMonth.get(nameMonthKey);
                // Prefer active record with richer details when matching legacy rows
                if (
                    !prev ||
                    (prev.deletedAt && !l.deletedAt) ||
                    (!prev.pic && l.pic)
                ) {
                    existingByNameMonth.set(nameMonthKey, l);
                }
            }

            const newRows: any[] = [];
            const updateRows: { id: string; nextSourceId?: string; data: any }[] = [];
            let skippedCount = 0;
            let failedCount = 0;
            const seenInPayload = new Set<string>();
            const matchedExistingIds = new Set<string>();

            for (let i = 0; i < rawData.length; i++) {
                const row = rawData[i];
                const nama = (row['Nama Perusahaan'] || '').toString().trim();
                const pic = (row['PIC'] || '').toString().trim();
                const bulan = (row['Bulan'] || '').toString().trim();
                const leadId = (row['Lead ID'] || '').toString().trim();

                if (!nama) {
                    failedCount++;
                    continue;
                }

                // Month-scoped stable identity: preserves monthly pipeline snapshots (e.g. Sept Leads vs Nov PO)
                const sourceId = leadId
                    ? `absenku:${leadId}:${bulan}`
                    : crypto.createHash('md5').update(`${nama.toLowerCase()}::${bulan}`).digest('hex');

                // Deduplicate only within the SAME month/identity inside this sync payload
                if (seenInPayload.has(sourceId)) {
                    skippedCount++;
                    continue;
                }
                seenInPayload.add(sourceId);

                let rawNilai = row['Nilai Deal'] || '';
                if (typeof rawNilai === 'number') rawNilai = rawNilai.toString();
                const numericNilai = parseFloat(rawNilai.replace(/[^0-9]/g, '')) || 0;

                const normalizedRow = {
                    sourceId,
                    namaPerusahaan: nama,
                    pic,
                    telepon: (row['Telepon'] || '').toString().trim(),
                    layanan: (row['Layanan'] || '').toString().trim(),
                    nilaiDeal: numericNilai,
                    tahapan: (row['Tahapan'] || '').toString().trim(),
                    bulan,
                    updateTerakhir: (row['Update Terakhir'] || '').toString().trim(),
                };

                const nameMonthKey = `${nama.toLowerCase()}::${bulan}`;
                const existing =
                    existingBySourceId.get(sourceId) ||
                    (!matchedExistingIds.has(existingByNameMonth.get(nameMonthKey)?.id || '')
                        ? existingByNameMonth.get(nameMonthKey)
                        : undefined);

                if (existing && !matchedExistingIds.has(existing.id)) {
                    matchedExistingIds.add(existing.id);

                    // Merge Policy: never wipe richer existing fields with empty scraped values
                    if (!normalizedRow.pic && existing.pic) normalizedRow.pic = existing.pic;
                    if (!normalizedRow.telepon && existing.telepon) normalizedRow.telepon = existing.telepon;
                    if (!normalizedRow.layanan && existing.layanan) normalizedRow.layanan = existing.layanan;
                    if (normalizedRow.nilaiDeal === 0 && existing.nilaiDeal > 0) normalizedRow.nilaiDeal = existing.nilaiDeal;
                    if (!normalizedRow.updateTerakhir && existing.updateTerakhir) {
                        normalizedRow.updateTerakhir = existing.updateTerakhir;
                    }

                    const canUpgradeSourceId =
                        existing.sourceId !== sourceId && !existingBySourceId.has(sourceId);

                    const isChanged =
                        canUpgradeSourceId ||
                        existing.deletedAt !== null ||
                        existing.namaPerusahaan !== normalizedRow.namaPerusahaan ||
                        existing.pic !== normalizedRow.pic ||
                        existing.telepon !== normalizedRow.telepon ||
                        existing.layanan !== normalizedRow.layanan ||
                        existing.nilaiDeal !== normalizedRow.nilaiDeal ||
                        existing.tahapan !== normalizedRow.tahapan ||
                        existing.bulan !== normalizedRow.bulan ||
                        (existing.updateTerakhir || '') !== normalizedRow.updateTerakhir;

                    if (isChanged) {
                        if (canUpgradeSourceId) {
                            existingBySourceId.set(sourceId, existing);
                        }
                        updateRows.push({
                            id: existing.id,
                            nextSourceId: canUpgradeSourceId ? sourceId : undefined,
                            data: normalizedRow,
                        });
                    } else {
                        skippedCount++;
                    }
                } else {
                    newRows.push(normalizedRow);
                }
            }

            let missingIds: string[] = [];
            if (isFullSync) {
                missingIds = allExistingLeads
                    .filter((l) => l.deletedAt === null && !matchedExistingIds.has(l.id))
                    .map((l) => l.id);
            }

            await prisma.$transaction(async (tx) => {
                await tx.user.upsert({ where: { username }, create: { username }, update: {} });

                for (const row of newRows) {
                    await tx.lead.create({
                        data: {
                            username,
                            sourceId: row.sourceId,
                            namaPerusahaan: row.namaPerusahaan,
                            pic: row.pic,
                            telepon: row.telepon,
                            layanan: row.layanan,
                            nilaiDeal: row.nilaiDeal,
                            tahapan: row.tahapan,
                            bulan: row.bulan,
                            updateTerakhir: row.updateTerakhir,
                        },
                    });
                }

                for (const item of updateRows) {
                    await tx.lead.update({
                        where: { id: item.id },
                        data: {
                            ...(item.nextSourceId ? { sourceId: item.nextSourceId } : {}),
                            namaPerusahaan: item.data.namaPerusahaan,
                            pic: item.data.pic,
                            telepon: item.data.telepon,
                            layanan: item.data.layanan,
                            nilaiDeal: item.data.nilaiDeal,
                            tahapan: item.data.tahapan,
                            bulan: item.data.bulan,
                            updateTerakhir: item.data.updateTerakhir,
                            deletedAt: null,
                            lastSync: new Date(),
                        },
                    });
                }

                if (missingIds.length > 0) {
                    await tx.lead.updateMany({
                        where: { username, id: { in: missingIds } },
                        data: { deletedAt: new Date() },
                    });
                }
            });

            const statusStr = failedCount > 0 ? 'PARTIAL_SUCCESS' : 'SUCCESS';
            await prisma.syncJob.update({
                where: { id: job.id },
                data: {
                    status: statusStr,
                    importedCount: newRows.length,
                    updatedCount: updateRows.length,
                    skippedCount,
                    failedCount,
                    recordsAffected: newRows.length + updateRows.length + missingIds.length,
                    message: `Selesai: ${newRows.length} baru, ${updateRows.length} update, ${skippedCount} dilewati`,
                    completedAt: new Date(),
                },
            });

            return NextResponse.json({
                success: true,
                message: 'Sinkronisasi berhasil diselesaikan',
                data: {
                    imported: newRows.length,
                    updated: updateRows.length,
                    skipped: skippedCount,
                    failed: failedCount,
                },
            });
        } catch (jobError: any) {
            await prisma.syncJob.update({
                where: { id: job.id },
                data: {
                    status: 'FAILED',
                    errorMessage: jobError.message || 'Kesalahan sistem tidak terduga.',
                    message: 'Gagal selama eksekusi',
                    completedAt: new Date(),
                },
            });

            const isSessionExpired = jobError instanceof AbsenkuSessionExpiredError;
            return NextResponse.json(
                {
                    success: false,
                    error: jobError.message || 'Kesalahan saat sinkronisasi data.',
                },
                { status: isSessionExpired ? 401 : 500 }
            );
        }
    } catch (error: any) {
        return NextResponse.json({ success: false, error: 'Sistem sibuk. ' + error.toString() }, { status: 500 });
    }
});
