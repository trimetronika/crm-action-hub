import React, { useState, useEffect } from 'react';
import { Trash2, Plus } from 'lucide-react';
import toast from 'react-hot-toast';

export function MemoryManager() {
    const [memories, setMemories] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [newRule, setNewRule] = useState('');
    const [saving, setSaving] = useState(false);

    const loadMemories = async () => {
        setLoading(true);
        try {
            const res = await fetch('/api/memory');
            if (res.ok) {
                setMemories(await res.json());
            }
        } catch {}
        setLoading(false);
    };

    useEffect(() => {
        loadMemories();
    }, []);

    const addMemory = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newRule.trim()) return;
        setSaving(true);
        try {
            const res = await fetch('/api/memory', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content: newRule.trim() }),
            });
            if (res.ok) {
                setNewRule('');
                toast.success('Memori AI ditambahkan');
                await loadMemories();
            } else {
                const err = await res.json().catch(() => ({}));
                toast.error(err.error || 'Gagal menambah memori');
            }
        } catch {
            toast.error('Kesalahan jaringan saat menambah memori');
        } finally {
            setSaving(false);
        }
    };

    const deleteMemory = async (id: string) => {
        try {
            const res = await fetch(`/api/memory?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
            if (res.ok) {
                toast.success('Memori dihapus');
                await loadMemories();
            }
        } catch {
            toast.error('Gagal menghapus memori');
        }
    };

    if (loading) return <div className="text-sm text-gray-500">Memuat memori...</div>;

    return (
        <div className="space-y-4">
            <form onSubmit={addMemory} className="flex gap-2">
                <input
                    type="text"
                    value={newRule}
                    onChange={(e) => setNewRule(e.target.value)}
                    placeholder="Contoh: Selalu sapa dengan 'Selamat pagi/siang' dan gunakan bahasa sopan..."
                    className="flex-1 border border-gray-300 dark:border-slate-600 rounded-lg px-3 py-2 text-sm text-gray-900 dark:text-slate-100 bg-white dark:bg-slate-900 outline-none focus:ring-2 focus:ring-blue-500 transition"
                />
                <button
                    type="submit"
                    disabled={saving || !newRule.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition shrink-0"
                >
                    <Plus size={16} />
                    Tambah
                </button>
            </form>

            {memories.length === 0 ? (
                <p className="text-sm text-gray-500">Belum ada memori AI yang tersimpan.</p>
            ) : (
                <div className="space-y-2">
                    {memories.map((m) => (
                        <div
                            key={m.id}
                            className="flex justify-between items-center bg-gray-50 dark:bg-slate-800/50 p-3 rounded-lg border border-gray-100 dark:border-slate-700/50 gap-3"
                        >
                            <span className="text-sm text-gray-700 dark:text-slate-300">{m.content}</span>
                            <button
                                type="button"
                                onClick={() => deleteMemory(m.id)}
                                aria-label="Hapus memori"
                                className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg transition-colors shrink-0"
                            >
                                <Trash2 size={16} />
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
