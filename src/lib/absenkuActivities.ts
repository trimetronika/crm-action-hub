export interface KanbanActivity {
  date: string;
  title: string;
  body: string;
}

export interface CompanyDetailInfo {
  email?: string;
  jenisPerusahaan?: string;
  alamat?: string;
  judul?: string;
  keterangan?: string;
}

export function extractAbsenkuLeadId(sourceId?: string | null): string | null {
  if (!sourceId) return null;
  const match = sourceId.match(/^absenku:([^:]+):/);
  return match ? match[1].trim() : null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function parseKanbanActivitiesHtml(html: string): KanbanActivity[] {
  if (!html || !html.trim()) return [];

  // Split by each card-activity block (matches Absenku SalMon detail/aktivitas HTML)
  const parts = html.split(/(?=<div\b[^>]*class=["'][^"']*\bcard-activity\b[^"']*["'][^>]*>)/i);
  const activities: KanbanActivity[] = [];

  for (const chunk of parts) {
    if (!/\bcard-activity\b/i.test(chunk)) continue;

    // Extract timestamp from text-right or text-biru span
    const dateMatch =
      chunk.match(/<span\b[^>]*class=["'][^"']*\b(?:text-right|text-biru)\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) ||
      chunk.match(/<small\b[^>]*>([\s\S]*?)<\/small>/i);
    const date = dateMatch ? stripTags(dateMatch[1]).replace(/\s+/g, ' ').trim() : '';

    // Extract activity title from card-activity-title (div or label)
    const titleMatch = chunk.match(
      /<(?:div|label|h[4-6]|strong)\b[^>]*class=["'][^"']*\bcard-activity-title\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|label|h[4-6]|strong)>/i
    );
    const title = titleMatch ? stripTags(titleMatch[1]).replace(/\.+$/, '').trim() : '';

    // Extract activity body from card-activity-body (span, div, or p)
    const bodyMatch = chunk.match(
      /<(?:span|div|p)\b[^>]*class=["'][^"']*\bcard-activity-body\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div|p)>/i
    );
    const body = bodyMatch ? stripTags(bodyMatch[1]) : '';

    if (title || body || date) {
      activities.push({
        date: date || '-',
        title: title || 'Aktivitas',
        body: body || '-',
      });
    }
  }

  return activities;
}

export function parseCompanyDetailHtml(html: string): CompanyDetailInfo {
  const info: CompanyDetailInfo = {};
  if (!html || !html.trim()) return info;

  const pairRegex = /<label\b[^>]*>([\s\S]*?)<\/label>\s*<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let match: RegExpExecArray | null;
  while ((match = pairRegex.exec(html)) !== null) {
    const label = stripTags(match[1]).toLowerCase();
    const val = stripTags(match[2]);
    if (!val || val === '-') continue;

    if (label === 'email' && val.includes('@')) info.email = val;
    else if (label === 'jenis perusahaan') info.jenisPerusahaan = val;
    else if (label === 'alamat') info.alamat = val;
    else if (label === 'judul project' || label === 'judul') info.judul = val;
    else if (label === 'keterangan') info.keterangan = val;
  }

  return info;
}
