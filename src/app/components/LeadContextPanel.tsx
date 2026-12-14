"use client";

import React from 'react';
import {
  RefreshCw,
  X,
  History,
  Sparkles,
  MessageCircle,
  Mail,
  Briefcase,
  StickyNote,
  Calendar,
} from 'lucide-react';
import { Lead } from './types';

export interface KanbanActivityItem {
  date: string;
  title: string;
  body: string;
}

interface LeadContextPanelProps {
  lead: Lead;
  activities: KanbanActivityItem[];
  syncedAt: string | null;
  hasAbsenkuId: boolean;
  isLoading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

function getActivityDotColor(title: string): string {
  const t = title.toLowerCase();
  if (t.includes('po') || t.includes('aktivasi') || t.includes('deal')) {
    return 'bg-emerald-500 ring-emerald-500/20';
  }
  if (t.includes('demo') || t.includes('meeting') || t.includes('presentasi')) {
    return 'bg-blue-500 ring-blue-500/20';
  }
  if (t.includes('penawaran') || t.includes('sph') || t.includes('harga')) {
    return 'bg-amber-500 ring-amber-500/20';
  }
  if (t.includes('visit') || t.includes('kunjungan')) {
    return 'bg-violet-500 ring-violet-500/20';
  }
  return 'bg-slate-400 ring-slate-400/20';
}

function toWhatsAppUrl(rawPhone?: string): string | null {
  if (!rawPhone) return null;
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 8) return null;
  const normalized = digits.startsWith('0') ? `62${digits.slice(1)}` : digits;
  return `https://wa.me/${normalized}`;
}

export default function LeadContextPanel({
  lead,
  activities,
  syncedAt,
  hasAbsenkuId,
  isLoading,
  onRefresh,
  onClose,
}: LeadContextPanelProps) {
  const waUrl = toWhatsAppUrl(lead.Telepon || lead.telepon);

  return (
    <aside className="w-full xl:w-96 bg-white dark:bg-slate-900 border-l border-gray-200 dark:border-slate-800 flex flex-col shrink-0 h-full overflow-hidden">
      {/* Header */}
      <div className="h-16 px-4 border-b border-gray-200 dark:border-slate-800 flex items-center justify-between shrink-0 bg-gray-50/80 dark:bg-slate-900">
        <div className="flex items-center gap-2 min-w-0">
          <History size={17} className="text-blue-600 dark:text-blue-400 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-gray-800 dark:text-slate-100 truncate">
              Konteks & Riwayat Kanban
            </h3>
            <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
              <Sparkles size={11} />
              <span>
                {activities.length > 0
                  ? `${activities.length} aktivitas aktif di AI`
                  : 'Konteks profil aktif di AI'}
              </span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading || !hasAbsenkuId}
            title={
              hasAbsenkuId
                ? 'Sinkronisasi ulang riwayat aktivitas dari Absenku'
                : 'Lead lama belum memiliki ID Absenku'
            }
            className="p-2 text-gray-500 hover:text-blue-600 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-slate-800 rounded-lg transition disabled:opacity-40"
          >
            <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup panel konteks"
            className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-lg transition"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* Profile Snapshot */}
        <div className="rounded-xl border border-gray-200 dark:border-slate-800 bg-gray-50/70 dark:bg-slate-800/40 p-3.5 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="px-2 py-0.5 rounded-full font-semibold bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
              {lead.Tahapan || '-'}
            </span>
            <span className="font-mono text-[11px] text-gray-500 dark:text-slate-400">
              {lead.Bulan}
            </span>
          </div>

          <div className="space-y-1.5 text-gray-700 dark:text-slate-300">
            <div className="flex items-center justify-between gap-2">
              <span className="text-gray-500 dark:text-slate-400">PIC</span>
              <span className="font-semibold text-right truncate">{lead.PIC || '-'}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-gray-500 dark:text-slate-400">Telepon</span>
              {waUrl ? (
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400 hover:underline tabular-nums"
                >
                  <MessageCircle size={12} />
                  {lead.Telepon}
                </a>
              ) : (
                <span>{lead.Telepon || '-'}</span>
              )}
            </div>
            {lead.Email && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-500 dark:text-slate-400 flex items-center gap-1">
                  <Mail size={11} /> Email
                </span>
                <span className="truncate font-medium">{lead.Email}</span>
              </div>
            )}
            {lead.Layanan && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-500 dark:text-slate-400 flex items-center gap-1">
                  <Briefcase size={11} /> Layanan
                </span>
                <span className="truncate font-medium">{lead.Layanan}</span>
              </div>
            )}
            {lead.NextFollowUpDate && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-500 dark:text-slate-400 flex items-center gap-1">
                  <Calendar size={11} /> Jadwal FU
                </span>
                <span className="font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                  {String(lead.NextFollowUpDate).slice(0, 10)}
                </span>
              </div>
            )}
          </div>

          {lead.Catatan && (
            <div className="pt-2 border-t border-gray-200 dark:border-slate-700/70">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-gray-500 dark:text-slate-400 mb-1">
                <StickyNote size={11} /> Catatan Internal CRM
              </div>
              <p className="text-xs text-gray-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                {lead.Catatan}
              </p>
            </div>
          )}
        </div>

        {/* Kanban Activity Timeline */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400">
              Timeline SalMon Absenku
            </h4>
            {syncedAt && (
              <span className="text-[10px] text-gray-400 dark:text-slate-500 tabular-nums">
                Sync: {new Date(syncedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>

          {isLoading && activities.length === 0 ? (
            <div className="space-y-4 pl-3 border-l-2 border-gray-200 dark:border-slate-800">
              {[1, 2, 3].map((i) => (
                <div key={i} className="animate-pulse space-y-2">
                  <div className="h-3 bg-gray-200 dark:bg-slate-800 rounded w-1/3" />
                  <div className="h-4 bg-gray-200 dark:bg-slate-800 rounded w-2/3" />
                  <div className="h-10 bg-gray-100 dark:bg-slate-800/60 rounded w-full" />
                </div>
              ))}
            </div>
          ) : activities.length === 0 ? (
            <div className="rounded-xl border border-dashed border-gray-300 dark:border-slate-700 p-5 text-center space-y-2.5">
              <p className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed">
                {hasAbsenkuId
                  ? 'Belum ada catatan aktivitas Kanban yang tercatat untuk lead ini.'
                  : 'Lead ini berasal dari sync lama sebelum ID Absenku disimpan. Jalankan Smart Sync pada bulan terkait untuk menarik riwayat Kanban.'}
              </p>
              {hasAbsenkuId && (
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={isLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 hover:bg-blue-100 dark:hover:bg-blue-900/50 rounded-lg transition"
                >
                  <RefreshCw size={12} className={isLoading ? 'animate-spin' : ''} />
                  Tarik dari Absenku
                </button>
              )}
            </div>
          ) : (
            <div className="relative pl-4 space-y-4 before:content-[''] before:absolute before:left-[5px] before:top-2 before:bottom-2 before:w-[2px] before:bg-gray-200 dark:before:bg-slate-800">
              {activities.map((act, idx) => (
                <div key={`${act.date}-${act.title}-${idx}`} className="relative">
                  <span
                    className={`absolute -left-[15px] top-1.5 w-2.5 h-2.5 rounded-full ring-4 ${getActivityDotColor(act.title)}`}
                  />
                  <div className="rounded-xl border border-gray-200/80 dark:border-slate-800 bg-white dark:bg-slate-800/50 p-3 shadow-xs hover:border-blue-300 dark:hover:border-blue-800 transition-colors">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-xs font-bold text-gray-800 dark:text-slate-100">
                        {act.title}
                      </span>
                    </div>
                    <div className="text-[10px] font-medium text-blue-600 dark:text-blue-400 mb-1.5 tabular-nums">
                      {act.date}
                    </div>
                    <p className="text-xs text-gray-600 dark:text-slate-300 whitespace-pre-line leading-relaxed break-words">
                      {act.body}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
