import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '@/lib/absenkuAuth';
import fs from 'fs';
import path from 'path';
import os from 'os';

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

export async function GET(req: Request) {
    const username = await checkAuth();
    if (!username) {
        return new NextResponse('Unauthorized', { status: 401 });
    }

    const url = new URL(req.url);
    const id = url.searchParams.get('id');

    if (!id || typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
        return new NextResponse('Invalid ID', { status: 400 });
    }

    const filePath = path.join(os.tmpdir(), `crm_doc_${id}.docx`);

    try {
        if (!fs.existsSync(filePath)) {
            return new NextResponse('File not found or expired', { status: 404 });
        }

        const fileBuffer = fs.readFileSync(filePath);

        setTimeout(() => {
            try {
                if (fs.existsSync(filePath)) {
                    fs.unlinkSync(filePath);
                }
            } catch {}
        }, 1000 * 60 * 5);

        return new NextResponse(fileBuffer, {
            headers: {
                'Content-Disposition': `attachment; filename="SPH_${id}.docx"`,
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            },
        });
    } catch {
        return new NextResponse('Error reading file', { status: 500 });
    }
}
