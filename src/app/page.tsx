"use client";

import React, { useState, useEffect, useMemo, useLayoutEffect, useRef } from 'react';
import * as XLSX from 'xlsx';
import { Upload, RefreshCw, Search, Filter, X, Download } from 'lucide-react';
import { Toaster, toast } from 'react-hot-toast';
import { useRouter } from 'next/navigation';

import { Lead } from './components/types';
import SummaryCards from './components/SummaryCards';
import LeadsTable from './components/LeadsTable';
import FloatingCopilot from './components/FloatingCopilot';
import SyncPreviewModal from './components/SyncPreviewModal';
import BulkWAModal from './components/BulkWAModal';
import { useLeads } from './context/LeadsContext';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export default function Dashboard() {
    const router = useRouter();
    const { leads, setLeads, refreshLeads, isLoading } = useLeads();
    const [loadingSync, setLoadingSync] = useState(false);
    const [previewData, setPreviewData] = useState<any>(null);
    const [isCommitting, setIsCommitting] = useState(false);
    
    // Filters and UI state
    const [filterStage, setFilterStage] = useState("All");
    const [filterMonth, setFilterMonth] = useState("All");
    const [followUpFilter, setFollowUpFilter] = useState<'all' | 'overdue' | 'today'>('all');
    const [searchQuery, setSearchQuery] = useState("");
    const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
    const debounceTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
    const [syncStart, setSyncStart] = useState("");
    const [syncEnd, setSyncEnd] = useState("");
    const [sortConfig, setSortConfig] = useState<{ key: keyof Lead, direction: 'asc'|'desc' } | null>(null);
    const [selectedLeads, setSelectedLeads] = useState<string[]>([]);
  
    // Modals state
    const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [showClearConfirm, setShowClearConfirm] = useState(false);
    const [density, setDensity] = useState<'compact' | 'standard' | 'comfortable'>('standard');
    const [showBulkWAModal, setShowBulkWAModal] = useState(false);

    // Sync filters with session storage (use layout effect to avoid visual jump)
    useIsomorphicLayoutEffect(() => {
        const savedStage = sessionStorage.getItem('crm_filterStage');
        const savedMonth = sessionStorage.getItem('crm_filterMonth');
        const savedSearch = sessionStorage.getItem('crm_searchQuery');
        const savedDensity = sessionStorage.getItem('crm_density');
        const savedSort = sessionStorage.getItem('crm_sortConfig');

        if (savedStage) setFilterStage(savedStage);
        if (savedMonth) setFilterMonth(savedMonth);
        if (savedSearch) setSearchQuery(savedSearch);
        if (savedDensity) setDensity(savedDensity as any);
        if (savedSort) {
            try {
                setSortConfig(JSON.parse(savedSort));
            } catch (e) {}
        }
        
        const now = new Date();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const ym = `${now.getFullYear()}-${month}`;
        setSyncStart(ym);
        setSyncEnd(ym);
    }, []);

    const getLeadKey = (l: Lead) => l.id || `${l['Nama Perusahaan'] || l.namaPerusahaan || 'lead'}::${l.Bulan || ''}::`;

    const handleToggleSelect = (leadKey: string) => {
        setSelectedLeads(prev => 
            prev.includes(leadKey) 
                ? prev.filter(k => k !== leadKey)
                : [...prev, leadKey]
        );
    };

    const handleSelectAll = (selectAll: boolean, displayedLeadKeys: string[]) => {
        if (selectAll) {
            const newSelected = new Set([...selectedLeads, ...displayedLeadKeys]);
            setSelectedLeads(Array.from(newSelected));
        } else {
            setSelectedLeads(prev => prev.filter(key => !displayedLeadKeys.includes(key)));
        }
    };

    const handleBulkDelete = async () => {
        const idsToDelete = leads
            .filter(l => selectedLeads.includes(getLeadKey(l)) && l.id)
            .map(l => l.id as string);

        const loadingToast = toast.loading("Menghapus prospek...");
        try {
            if (idsToDelete.length > 0) {
                const res = await fetch('/api/leads', {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ids: idsToDelete })
                });
                const data = await res.json();
                if (!res.ok || !data.success) {
                    throw new Error(data.error || 'Gagal menghapus data di database');
                }
            }
            const newLeads = leads.filter(l => !selectedLeads.includes(getLeadKey(l)));
            setLeads(newLeads);
            toast.success(`${selectedLeads.length} prospek berhasil dihapus`, { id: loadingToast });
            setSelectedLeads([]);
            setShowDeleteConfirm(false);
        } catch (e: any) {
            toast.error(e.message || 'Gagal menghapus prospek', { id: loadingToast });
        }
    };

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const loadingToast = toast.loading("Membaca & memvalidasi file Excel...");
        const reader = new FileReader();
        reader.onload = async (evt) => {
            try {
                const bstr = evt.target?.result;
                const wb = XLSX.read(bstr, { type: 'binary' });
                const wsname = wb.SheetNames[0];
                const ws = wb.Sheets[wsname];
                const data = XLSX.utils.sheet_to_json(ws);

                if (!Array.isArray(data) || data.length === 0) {
                    toast.error("File Excel kosong atau format tidak dikenali.", { id: loadingToast });
                    return;
                }

                const res = await fetch('/api/import/preview', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: 'excel', data })
                });
                const resData = await res.json();
                if (!res.ok || !resData.success) {
                    throw new Error(resData.error || "Gagal memproses pratinjau impor Excel");
                }

                toast.dismiss(loadingToast);
                setPreviewData(resData.preview);
            } catch (err: any) {
                toast.error(err.message || "Gagal membaca file Excel", { id: loadingToast });
            }
        };
        reader.readAsBinaryString(file);
        e.target.value = '';
    };

    const handleCommitImport = async () => {
        if (!previewData) return;
        setIsCommitting(true);
        const loadingToast = toast.loading("Menyimpan data ke database...");
        try {
            const res = await fetch('/api/import/commit', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(previewData)
            });
            const data = await res.json();
            if (data.success) {
                const totalSaved = (previewData.newRows?.length || 0) + (previewData.updateRows?.length || 0);
                toast.success(`Berhasil menyimpan ${totalSaved} prospek ke database!`, { id: loadingToast });
                setPreviewData(null);
                refreshLeads();
            } else {
                throw new Error(data.error);
            }
        } catch (e: any) {
            toast.error(e.message || "Gagal menyimpan data", { id: loadingToast });
        } finally {
            setIsCommitting(false);
        }
    };

    const handleSyncAbsenku = async () => {
        setLoadingSync(true);
        const loadingToast = toast.loading("Sinkronisasi latar belakang sedang berjalan...");
        
        try {
            const res = await fetch('/api/sync/run', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ start: syncStart, end: syncEnd })
            });
            const responseData = await res.json();
            
            if (res.status === 409) {
                toast.error(responseData.error || "Terdapat proses sinkronisasi lain yang sedang berjalan.", { id: loadingToast });
                return;
            }

            if (res.status === 401) {
                toast.error(responseData.error || "Sesi Absenku habis. Silakan login ulang.", { id: loadingToast });
                return;
            }
            
            if (responseData.success) {
                const stats = responseData.data;
                const detail = stats ? ` (+${stats.imported} baru, ${stats.updated} update, ${stats.skipped} tetap)` : '';
                toast.success(`Sinkronisasi ${syncStart} - ${syncEnd} selesai${detail}`, { id: loadingToast });
                refreshLeads();
            } else {
                throw new Error(responseData.error);
            }
        } catch (e: any) {
            toast.error(e.message || "Gagal menghubungi server Absenku", { id: loadingToast });
        } finally {
            setLoadingSync(false);
        }
    };

    const handleExportExcel = () => {
        if (processedLeads.length === 0) {
            toast.error("Tidak ada data untuk diekspor");
            return;
        }
        const worksheet = XLSX.utils.json_to_sheet(processedLeads.map(l => ({
            "Nama Perusahaan": l['Nama Perusahaan'] || l.namaPerusahaan,
            "PIC": l.PIC || l.pic,
            "Telepon": l.Telepon || l.telepon,
            "Layanan": l.Layanan || l.layanan,
            "Tahapan": l.Tahapan || l.tahapan,
            "Bulan": l.Bulan || l.bulan,
            "Nilai Deal": l['Nilai Deal'] || l.nilaiDeal || 0,
            "Catatan": l.Catatan || l.catatan,
            "Email": l.Email || l.email,
            "Jadwal Follow Up": l.NextFollowUpDate || '',
            "Update Terakhir": l['Last Updated'] || l.updateTerakhir
        })));
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Data_Leads");
        XLSX.writeFile(workbook, `Data_Leads_Absenku_${new Date().toISOString().split('T')[0]}.xlsx`);
        toast.success("Berhasil mengekspor data ke Excel");
    };

    const handleUpdateField = (leadKey: string, field: keyof Lead, value: any) => {
        const leadToUpdate = leads.find(l => getLeadKey(l) === leadKey);
        
        setLeads(prev => prev.map(l => {
            if (getLeadKey(l) === leadKey) {
                return { ...l, [field]: value };
            }
            return l;
        }));
        
        if (leadToUpdate && leadToUpdate.id) {
            if (field === 'Email' || field === 'Catatan' || field === 'NextFollowUpDate') {
                const payload = {
                    id: leadToUpdate.id,
                    email: field === 'Email' ? value : leadToUpdate.Email,
                    catatan: field === 'Catatan' ? value : leadToUpdate.Catatan,
                    nextFollowUpDate: field === 'NextFollowUpDate' ? value : leadToUpdate.NextFollowUpDate
                };

                const persistChange = async () => {
                    setSaveStatus('saving');
                    try {
                        const res = await fetch('/api/leads', {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(payload)
                        });
                        if (!res.ok) throw new Error('Gagal menyimpan perubahan');
                        setSaveStatus('saved');
                        setTimeout(() => setSaveStatus(prev => (prev === 'saved' ? 'idle' : prev)), 2000);
                    } catch (err) {
                        console.error(err);
                        setSaveStatus('idle');
                        toast.error('Gagal menyimpan perubahan ke database');
                    }
                };

                const timerKey = `${leadToUpdate.id}:${field}`;
                if (debounceTimersRef.current[timerKey]) {
                    clearTimeout(debounceTimersRef.current[timerKey]);
                }

                // Save date immediately; debounce text fields (Email / Catatan) by 500ms
                if (field === 'NextFollowUpDate') {
                    persistChange();
                } else {
                    setSaveStatus('saving');
                    debounceTimersRef.current[timerKey] = setTimeout(() => {
                        delete debounceTimersRef.current[timerKey];
                        persistChange();
                    }, 500);
                }
            }
        }
    };

    const requestSort = (key: keyof Lead) => {
        let direction: 'asc' | 'desc' = 'asc';
        if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
            direction = 'desc';
        }
        const newSortConfig = { key, direction };
        setSortConfig(newSortConfig);
        sessionStorage.setItem('crm_sortConfig', JSON.stringify(newSortConfig));
    };

    const stageOrder = ['Leads', 'Prospect', 'Hot Prospect', 'PO', 'Failed'];
    const allStages = Array.from(new Set(leads.map(l => l.Tahapan))).filter(Boolean).sort((a, b) => {
        const idxA = stageOrder.indexOf(a);
        const idxB = stageOrder.indexOf(b);
        const rankA = idxA !== -1 ? idxA : 999;
        const rankB = idxB !== -1 ? idxB : 999;
        if (rankA !== rankB) return rankA - rankB;
        return a.localeCompare(b);
    });
    const allMonths = Array.from(new Set(leads.map(l => l.Bulan))).filter(Boolean).sort().reverse();
    
    // Helper untuk mengubah string relatif waktu (Bahasa Indonesia) menjadi angka representasi milidetik yang lalu.
    const parseRelativeTime = (timeStr: string): number => {
        if (!timeStr) return 9999999999999; // Sangat lama / unknown
        const s = timeStr.toLowerCase();
        
        if (s.includes('baru saja') || s.includes('just now')) return 0;
        if (s.includes('kemarin')) return 1 * 24 * 60 * 60 * 1000;
        
        const match = s.match(/(\d+)\s+(detik|menit|jam|hari|minggu|bulan|tahun)/);
        if (match) {
            const value = parseInt(match[1], 10);
            const unit = match[2];
            let multiplier = 1;
            
            switch (unit) {
                case 'detik': multiplier = 1000; break;
                case 'menit': multiplier = 60 * 1000; break;
                case 'jam': multiplier = 60 * 60 * 1000; break;
                case 'hari': multiplier = 24 * 60 * 60 * 1000; break;
                case 'minggu': multiplier = 7 * 24 * 60 * 60 * 1000; break;
                case 'bulan': multiplier = 30 * 24 * 60 * 60 * 1000; break;
                case 'tahun': multiplier = 365 * 24 * 60 * 60 * 1000; break;
            }
            return value * multiplier;
        }
        
        return 9999999999999; // Fallback untuk teks yang tidak dikenali
    };

    const processedLeads = useMemo(() => {
        const now = new Date();
        const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

        let filtered = leads.filter(l => {
            if (filterStage !== "All" && l.Tahapan !== filterStage) return false;
            if (filterMonth !== "All" && l.Bulan !== filterMonth) return false;
            if (followUpFilter !== 'all') {
                const dateKey = l.NextFollowUpDate ? String(l.NextFollowUpDate).slice(0, 10) : '';
                if (!dateKey) return false;
                if (followUpFilter === 'overdue' && !(dateKey < todayKey)) return false;
                if (followUpFilter === 'today' && dateKey !== todayKey) return false;
            }
            if (searchQuery) {
                const q = searchQuery.toLowerCase();
                return (l['Nama Perusahaan'] && l['Nama Perusahaan'].toLowerCase().includes(q)) || (l.PIC && l.PIC.toLowerCase().includes(q));
            }
            return true;
        });

        if (sortConfig) {
            filtered.sort((a, b) => {
                const aVal = a[sortConfig.key] || "";
                const bVal = b[sortConfig.key] || "";
                
                if (sortConfig.key === 'Tahapan') {
                    const idxA = stageOrder.indexOf(aVal as string);
                    const idxB = stageOrder.indexOf(bVal as string);
                    const rankA = idxA !== -1 ? idxA : 999;
                    const rankB = idxB !== -1 ? idxB : 999;
                    
                    if (rankA !== rankB) {
                        return sortConfig.direction === 'asc' ? rankA - rankB : rankB - rankA;
                    }
                }

                if (sortConfig.key === 'Last Updated') {
                    const timeA = parseRelativeTime(aVal as string);
                    const timeB = parseRelativeTime(bVal as string);
                    return sortConfig.direction === 'asc' ? timeA - timeB : timeB - timeA;
                }

                if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
                if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
                return 0;
            });
        }

        return filtered;
    }, [leads, filterStage, filterMonth, followUpFilter, searchQuery, sortConfig]);

    return (
        <>
            <Toaster position="bottom-right" />
            
            {previewData && (
                <SyncPreviewModal
                    previewData={previewData}
                    isSubmitting={isCommitting}
                    onConfirm={handleCommitImport}
                    onCancel={() => setPreviewData(null)}
                />
            )}

            {showBulkWAModal && (
                <BulkWAModal
                    selectedLeads={leads.filter(l => selectedLeads.includes(getLeadKey(l)))}
                    onClose={() => {
                        setShowBulkWAModal(false);
                        setSelectedLeads([]);
                        refreshLeads();
                    }} 
                    onSuccess={() => {}}
                />
            )}

            <main className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-8 w-full relative">
                <div className="max-w-7xl mx-auto">
                    <SummaryCards
                        leads={processedLeads}
                        followUpFilter={followUpFilter}
                        onFollowUpFilterChange={setFollowUpFilter}
                    />

                    {/* Action Toolbar */}
                    <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-6 gap-4 bg-white dark:bg-slate-900 p-4 rounded-xl shadow-sm border border-gray-200 dark:border-slate-800 transition-colors">
                        <div className="flex flex-col gap-2">
                            <span className="text-sm font-semibold text-gray-700 dark:text-slate-300">Periode Sinkronisasi Absenku</span>
                            <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-slate-300">
                                <input type="month" value={syncStart} onChange={e => setSyncStart(e.target.value)} className="border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-md px-3 py-1.5 outline-none focus:ring-2 focus:ring-blue-500 transition" />
                                <span className="text-gray-400 font-medium">sd</span>
                                <input type="month" value={syncEnd} onChange={e => setSyncEnd(e.target.value)} className="border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-md px-3 py-1.5 outline-none focus:ring-2 focus:ring-blue-500 transition" />
                            </div>
                        </div>
                        
                        <div className="flex gap-3">
                            <button 
                                onClick={handleExportExcel}
                                disabled={processedLeads.length === 0}
                                className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 border border-gray-300 dark:border-slate-700 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-700 transition shadow-sm active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <Download size={18} className="text-gray-500 dark:text-slate-400" /> 
                                <span className="text-sm font-medium">Export Excel</span>
                            </button>
                            <button 
                                onClick={handleSyncAbsenku}
                                disabled={loadingSync}
                                className={`flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 shadow-sm transition active:scale-95 ${loadingSync ? 'opacity-70 cursor-not-allowed' : ''}`}
                            >
                                <RefreshCw size={18} className={loadingSync ? "animate-spin" : ""} /> 
                                <span className="hidden md:inline">{loadingSync ? 'Sinkronisasi...' : 'Smart Sync'}</span>
                            </button>
                            <label className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 border border-gray-300 dark:border-slate-700 rounded-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-700 transition shadow-sm active:scale-95">
                                <Upload size={18} className="text-gray-500 dark:text-slate-400" />
                                <span className="text-sm font-medium">Import Excel</span>
                                <input type="file" accept=".xlsx, .xls" className="hidden" onChange={handleFileUpload} />
                            </label>
                        </div>
                    </div>

                    {/* Data Table Section */}
                    <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-gray-200 dark:border-slate-800 flex flex-col mb-8 transition-colors">
                        <div className="p-4 border-b border-gray-200 dark:border-slate-800 flex flex-col md:flex-row justify-between items-center bg-white dark:bg-slate-900 gap-4 z-10 relative rounded-t-xl transition-colors">
                            <div className="flex items-center gap-4 w-full md:w-auto">
                                <div className="relative flex-1 md:w-72">
                                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                        <Search size={16} className="text-gray-400" />
                                    </div>
                                    <input
                                        type="text"
                                        aria-label="Search leads"
                                        className="block w-full pl-9 pr-3 py-2 border border-gray-300 dark:border-slate-700 rounded-lg leading-5 bg-gray-50 dark:bg-slate-800 placeholder-gray-500 dark:placeholder-slate-400 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white dark:focus:bg-slate-900 transition sm:text-sm"
                                        placeholder="Cari perusahaan atau PIC..."
                                        value={searchQuery}
                                        onChange={e => {
                                            setSearchQuery(e.target.value);
                                            sessionStorage.setItem('crm_searchQuery', e.target.value);
                                        }}
                                    />
                                </div>
                                <div className="flex items-center gap-2 bg-gray-50 dark:bg-slate-800 border border-gray-300 dark:border-slate-700 rounded-lg px-3 py-2 text-sm transition focus-within:ring-2 focus-within:ring-blue-500">
                                    <Filter size={16} className="text-gray-500 dark:text-slate-400" />
                                    <select 
                                        aria-label="Filter Bulan"
                                        className="bg-transparent focus:outline-none text-gray-700 dark:text-slate-200 font-medium w-full"
                                        value={filterMonth}
                                        onChange={(e) => {
                                            setFilterMonth(e.target.value);
                                            sessionStorage.setItem('crm_filterMonth', e.target.value);
                                        }}
                                    >
                                        <option value="All" className="bg-white dark:bg-slate-800 dark:text-slate-200">Bulan: Semua</option>
                                        {allMonths.map(m => (
                                            <option key={m} value={m} className="bg-white dark:bg-slate-800 dark:text-slate-200">{m}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="flex items-center gap-2 bg-gray-50 dark:bg-slate-800 border border-gray-300 dark:border-slate-700 rounded-lg px-3 py-2 text-sm transition focus-within:ring-2 focus-within:ring-blue-500">
                                    <Filter size={16} className="text-gray-500 dark:text-slate-400" />
                                    <select 
                                        aria-label="Filter Tahapan"
                                        className="bg-transparent focus:outline-none text-gray-700 dark:text-slate-200 font-medium w-full"
                                        value={filterStage}
                                        onChange={(e) => {
                                            setFilterStage(e.target.value);
                                            sessionStorage.setItem('crm_filterStage', e.target.value);
                                        }}
                                    >
                                        <option value="All" className="bg-white dark:bg-slate-800 dark:text-slate-200">Semua Tahapan</option>
                                        {allStages.map(stage => (
                                            <option key={stage} value={stage} className="bg-white dark:bg-slate-800 dark:text-slate-200">{stage}</option>
                                        ))}
                                    </select>
                                </div>
                                
                                <div className="flex items-center bg-gray-100 dark:bg-slate-800 rounded-lg p-1 border border-gray-200 dark:border-slate-700">
                                    {(['compact', 'standard', 'comfortable'] as const).map(d => (
                                        <button
                                            key={d}
                                            aria-label={`Mode Tampilan ${d}`}
                                            onClick={() => {
                                                setDensity(d);
                                                sessionStorage.setItem('crm_density', d);
                                            }}
                                            className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-all active:scale-95 ${density === d ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-400 shadow-sm' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200'}`}
                                        >
                                            {d}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="text-sm font-medium flex items-center gap-4">
                                {saveStatus === 'saving' && (
                                    <span className="text-xs text-blue-500 animate-pulse">Menyimpan...</span>
                                )}
                                {saveStatus === 'saved' && (
                                    <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">Tersimpan ✓</span>
                                )}
                                {leads.length > 0 && (
                                    <>
                                        <span className="text-xs text-gray-500 dark:text-slate-400 hidden lg:inline">
                                            {leads[0]?.lastSync ? `Terakhir disinkronisasi: ${new Date(leads[0].lastSync).toLocaleString('id-ID')}` : 'Sinkronisasi siap'}
                                        </span>
                                        <button onClick={() => setShowClearConfirm(true)} className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 px-3 py-1 rounded-md hover:bg-red-50 dark:hover:bg-red-900/30 transition-all active:scale-95 text-xs font-semibold">
                                            Clear Data
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>
                        
                        {/* Selected actions */}
                        {selectedLeads.length > 0 && (
                            <div className="bg-blue-50 dark:bg-blue-900/20 px-4 py-3 flex justify-between items-center border-b border-blue-100 dark:border-blue-900/50">
                                <span className="text-sm font-medium text-blue-800 dark:text-blue-300">
                                    {selectedLeads.length} prospek dipilih
                                </span>
                                <div className="flex gap-2">
                                    <button 
                                        onClick={() => setShowBulkWAModal(true)}
                                        className="text-xs font-semibold px-3 py-1.5 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition"
                                    >
                                        Draft WA Massal
                                    </button>
                                    <button onClick={() => setShowDeleteConfirm(true)} className="text-xs font-semibold text-red-600 dark:text-red-400 hover:text-red-700 bg-red-100 dark:bg-red-900/30 hover:bg-red-200 dark:hover:bg-red-900/50 px-3 py-1.5 rounded-md transition">
                                        Hapus
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Onboarding State (only when entire database has 0 leads) */}
                        {leads.length === 0 && !isLoading && (
                            <div className="bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800 p-6 text-blue-800 dark:text-blue-300">
                                <h3 className="text-lg font-bold mb-2">Selamat Datang di CRM Absenku!</h3>
                                <p className="mb-4 text-sm">Sepertinya data leads Anda masih kosong. Anda dapat memulai dengan:</p>
                                <ul className="list-disc list-inside space-y-2 text-sm mb-4">
                                    <li>Klik tombol <strong>Smart Sync</strong> di atas untuk menarik data terbaru dari server Absenku (Kanban).</li>
                                    <li>Gunakan <strong>Import Excel</strong> untuk memasukkan data prospek yang sudah ada dari spreadsheet Anda.</li>
                                    <li>Jika sudah ada data, klik tombol <strong>Follow Up</strong> pada baris data untuk membuat draft WhatsApp otomatis melalui AI yang kemudian bisa Anda kirim secara manual.</li>
                                </ul>
                            </div>
                        )}

                        {/* Filter empty state notice when DB has data but current filter matches 0 rows */}
                        {leads.length > 0 && processedLeads.length === 0 && !isLoading && (
                            <div className="bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800/50 px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-amber-900 dark:text-amber-200">
                                <p className="text-sm">
                                    Tidak ada prospek yang cocok dengan filter aktif (<strong>{filterMonth === 'All' ? 'Semua Bulan' : filterMonth}</strong> / <strong>{filterStage === 'All' ? 'Semua Tahapan' : filterStage}</strong>) dari total <strong>{leads.length}</strong> data tersimpan.
                                </p>
                                <button
                                    onClick={() => {
                                        setFilterMonth('All');
                                        setFilterStage('All');
                                        setFollowUpFilter('all');
                                        setSearchQuery('');
                                        sessionStorage.setItem('crm_filterMonth', 'All');
                                        sessionStorage.setItem('crm_filterStage', 'All');
                                        sessionStorage.setItem('crm_searchQuery', '');
                                    }}
                                    className="px-3 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-lg transition shrink-0"
                                >
                                    Reset Filter
                                </button>
                            </div>
                        )}

                        <LeadsTable  
                            leads={processedLeads} 
                            selectedLeads={selectedLeads}
                            onToggleSelect={handleToggleSelect}
                            onSelectAll={(s) => handleSelectAll(s, processedLeads.map(l => getLeadKey(l)))}
                            onFollowUp={(lead) => router.push(`/copilot?id=${encodeURIComponent(lead.id || '')}`)}
                            onUpdateField={handleUpdateField}
                            density={density}
                            requestSort={requestSort}
                            isLoading={isLoading}
                        />
                    </div>
                </div>
              <FloatingCopilot />
            </main>

            {/* Clear All Confirmation Modal */}
            {showClearConfirm && (
                <div role="dialog" aria-modal="true" aria-labelledby="clear-title" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in duration-200 p-4">
                    <div className="bg-white dark:bg-slate-900 w-full max-w-sm rounded-2xl shadow-xl flex flex-col overflow-hidden animate-in zoom-in-95 duration-200 border border-gray-100 dark:border-slate-800">
                        <div className="p-6 text-center">
                            <div className="w-16 h-16 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center mx-auto mb-4">
                                <X size={32} className="text-red-600 dark:text-red-400" />
                            </div>
                            <h3 id="clear-title" className="text-lg font-bold text-gray-900 dark:text-slate-100 mb-2">Reset Database</h3>
                            <p className="text-sm text-gray-500 dark:text-slate-400">
                                Apakah Anda yakin ingin menghapus <strong>seluruh {leads.length} data</strong> dari sistem lokal? Data ini tidak dapat dikembalikan.
                            </p>
                        </div>
                        <div className="p-4 bg-gray-50 dark:bg-slate-800 flex gap-3">
                            <button 
                                onClick={() => setShowClearConfirm(false)}
                                className="flex-1 px-4 py-2 bg-white dark:bg-slate-700 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-slate-200 font-medium hover:bg-gray-50 dark:hover:bg-slate-600 transition-all active:scale-95"
                            >
                                Batal
                            </button>
                            <button 
                                onClick={async () => {
                                    const loadingToast = toast.loading("Menghapus seluruh data...");
                                    try {
                                        const res = await fetch('/api/leads', {
                                            method: 'DELETE',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({ clearAll: true })
                                        });
                                        const data = await res.json();
                                        if (!res.ok || !data.success) {
                                            throw new Error(data.error || 'Gagal menghapus data di database');
                                        }
                                        setLeads([]);
                                        setSelectedLeads([]);
                                        setShowClearConfirm(false);
                                        toast.success("Seluruh data berhasil dihapus", { id: loadingToast });
                                    } catch (e: any) {
                                        toast.error(e.message || "Gagal menghapus data", { id: loadingToast });
                                    }
                                }}
                                className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700 transition-all active:scale-95 shadow-sm shadow-red-500/20"
                            >
                                Ya, Hapus Semua
                            </button>
                        </div>
                    </div>
                </div>
            )}
            
            {/* Bulk Delete Modal */}
            {showDeleteConfirm && (
                <div role="dialog" aria-modal="true" aria-labelledby="bulk-delete-title" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in duration-200 p-4">
                    <div className="bg-white dark:bg-slate-900 w-full max-w-sm rounded-2xl shadow-xl flex flex-col overflow-hidden animate-in zoom-in-95 duration-200 border border-gray-100 dark:border-slate-800">
                        <div className="p-6 text-center">
                            <div className="w-16 h-16 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center mx-auto mb-4">
                                <X size={32} className="text-red-600 dark:text-red-400" />
                            </div>
                            <h3 id="bulk-delete-title" className="text-lg font-bold text-gray-900 dark:text-slate-100 mb-2">Hapus Prospek</h3>
                            <p className="text-sm text-gray-500 dark:text-slate-400">
                                Apakah Anda yakin ingin menghapus <strong>{selectedLeads.length} prospek</strong>?
                            </p>
                        </div>
                        <div className="p-4 bg-gray-50 dark:bg-slate-800 flex gap-3">
                            <button onClick={() => setShowDeleteConfirm(false)} className="flex-1 px-4 py-2 bg-white dark:bg-slate-700 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-slate-200 font-medium hover:bg-gray-50 dark:hover:bg-slate-600 transition-all active:scale-95">
                                Batal
                            </button>
                            <button onClick={handleBulkDelete} className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700 transition-all active:scale-95 shadow-sm shadow-red-500/20">
                                Hapus
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}





