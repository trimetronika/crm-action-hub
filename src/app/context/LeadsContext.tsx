"use client";
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { Lead } from '../components/types';

interface LeadsContextType {
    leads: Lead[];
    setLeads: React.Dispatch<React.SetStateAction<Lead[]>>;
    refreshLeads: () => Promise<void>;
    isLoading: boolean;
}

const LeadsContext = createContext<LeadsContextType | null>(null);

export function LeadsProvider({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    const [leads, setLeads] = useState<Lead[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const hasLoadedRef = useRef(false);

    const refreshLeads = useCallback(async () => {
        setIsLoading(true);
        try {
            const res = await fetch('/api/leads?t=' + Date.now(), { cache: 'no-store' });
            if (!res.ok) {
                setIsLoading(false);
                return;
            }
            const data = await res.json();
            if (data.success && data.data) {
                const mappedLeads = data.data.map((lead: any) => ({
                    ...lead,
                    'Nama Perusahaan': lead.namaPerusahaan,
                    'PIC': lead.pic,
                    'Telepon': lead.telepon,
                    'Layanan': lead.layanan,
                    'Nilai Deal': lead.nilaiDeal,
                    'Tahapan': lead.tahapan,
                    'Bulan': lead.bulan,
                    'Email': lead.email,
                    'Catatan': lead.catatan,
                    'Last Updated': lead.updateTerakhir,
                    'NextFollowUpDate': lead.nextFollowUpDate
                        ? String(lead.nextFollowUpDate).slice(0, 10)
                        : '',
                }));
                setLeads(mappedLeads);
                hasLoadedRef.current = true;
            }
        } catch (e) {
            console.error('Failed to fetch leads:', e);
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        if (pathname === '/login') {
            hasLoadedRef.current = false;
            setLeads([]);
            setIsLoading(false);
            return;
        }
        // Only fetch once per authenticated session; tab switches (/, /copilot, /settings) reuse cached Context
        if (!hasLoadedRef.current) {
            hasLoadedRef.current = true;
            refreshLeads();
        }
    }, [pathname, refreshLeads]);

    return (
        <LeadsContext.Provider value={{ leads, setLeads, refreshLeads, isLoading }}>
            {children}
        </LeadsContext.Provider>
    );
}

export function useLeads() {
    const context = useContext(LeadsContext);
    if (!context) {
        throw new Error('useLeads must be used within a LeadsProvider');
    }
    return context;
}
