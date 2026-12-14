"use client";

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Lock, RefreshCw } from 'lucide-react';
import toast, { Toaster } from 'react-hot-toast';

export default function LoginPage() {
    const router = useRouter();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [captcha, setCaptcha] = useState('');
    const [captchaImage, setCaptchaImage] = useState<string | null>(null);
    const [captchaLoading, setCaptchaLoading] = useState(false);
    const [captchaError, setCaptchaError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    const loadCaptcha = useCallback(async () => {
        setCaptchaLoading(true);
        setCaptchaError(null);
        setCaptcha('');
        try {
            const res = await fetch(`/api/auth/captcha?t=${Date.now()}`, { cache: 'no-store' });
            const data = await res.json();
            if (data.success && data.captchaImage) {
                setCaptchaImage(data.captchaImage);
            } else {
                setCaptchaImage(null);
                setCaptchaError(data.error || 'Gagal memuat CAPTCHA dari Absenku.');
            }
        } catch {
            setCaptchaImage(null);
            setCaptchaError('Gagal menghubungi server untuk memuat CAPTCHA.');
        } finally {
            setCaptchaLoading(false);
        }
    }, []);

    useEffect(() => {
        loadCaptcha();
    }, [loadCaptcha]);

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!captcha.trim()) {
            toast.error('Silakan ketik kode CAPTCHA terlebih dahulu.');
            return;
        }
        setLoading(true);
        const loadingToast = toast.loading("Memverifikasi kredensial ke apps.absenku.com...");

        try {
            const res = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password, captcha })
            });
            const data = await res.json();

            if (data.success) {
                toast.success("Login berhasil!", { id: loadingToast });
                router.push('/');
                router.refresh();
            } else {
                toast.error(data.error || "Gagal masuk", { id: loadingToast });
                await loadCaptcha();
            }
        } catch {
            toast.error("Terjadi kesalahan jaringan", { id: loadingToast });
            await loadCaptcha();
        }
        setLoading(false);
    };

    return (
        <div className="flex min-h-screen w-full items-center justify-center bg-gray-50 dark:bg-slate-950 p-4">
            <Toaster position="bottom-right" />
            <div className="w-full max-w-md p-8 bg-white dark:bg-slate-900 shadow-xl rounded-2xl border border-gray-100 dark:border-slate-800">
                <div className="flex flex-col items-center mb-6">
                    <div className="w-14 h-14 bg-blue-100 dark:bg-blue-900/50 rounded-2xl flex items-center justify-center mb-4">
                        <Lock className="text-blue-600 dark:text-blue-400" size={28} />
                    </div>
                    <h1 className="text-2xl font-bold text-gray-800 dark:text-white">Masuk ke CRM</h1>
                    <p className="text-sm text-gray-500 dark:text-slate-400 mt-2 text-center">
                        Login menggunakan akun portal <span className="font-medium text-blue-600 dark:text-blue-400">apps.absenku.com</span> Anda.
                    </p>
                </div>

                <form onSubmit={handleLogin} className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1.5">Username Absenku</label>
                        <input
                            type="text"
                            required
                            value={username}
                            onChange={e => setUsername(e.target.value)}
                            className="w-full border border-gray-300 dark:border-slate-700 rounded-xl p-3 text-sm text-gray-900 dark:text-slate-100 bg-white dark:bg-slate-950 outline-none focus:ring-2 focus:ring-blue-500 transition"
                            placeholder="Ketik username Anda"
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1.5">Password</label>
                        <input
                            type="password"
                            required
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            className="w-full border border-gray-300 dark:border-slate-700 rounded-xl p-3 text-sm text-gray-900 dark:text-slate-100 bg-white dark:bg-slate-950 outline-none focus:ring-2 focus:ring-blue-500 transition"
                            placeholder="••••••••"
                        />
                    </div>

                    <div>
                        <div className="flex items-center justify-between mb-1.5">
                            <label className="block text-sm font-medium text-gray-700 dark:text-slate-300">
                                Verifikasi CAPTCHA
                            </label>
                            <button
                                type="button"
                                onClick={loadCaptcha}
                                disabled={captchaLoading || loading}
                                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 disabled:opacity-50"
                            >
                                <RefreshCw size={13} className={captchaLoading ? 'animate-spin' : ''} />
                                Muat Ulang
                            </button>
                        </div>

                        <div className="mb-2 flex items-center justify-center min-h-[64px] rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-100 dark:bg-slate-800/70 p-2">
                            {captchaLoading ? (
                                <span className="text-xs text-gray-500 dark:text-slate-400">Memuat gambar CAPTCHA...</span>
                            ) : captchaImage ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                    src={captchaImage}
                                    alt="CAPTCHA Absenku"
                                    className="max-h-14 rounded bg-white px-2 py-1"
                                />
                            ) : (
                                <span className="text-xs text-red-500 text-center">
                                    {captchaError || 'CAPTCHA tidak tersedia. Klik Muat Ulang.'}
                                </span>
                            )}
                        </div>

                        <input
                            type="text"
                            required
                            autoComplete="off"
                            value={captcha}
                            onChange={e => setCaptcha(e.target.value)}
                            className="w-full border border-gray-300 dark:border-slate-700 rounded-xl p-3 text-sm text-gray-900 dark:text-slate-100 bg-white dark:bg-slate-950 outline-none focus:ring-2 focus:ring-blue-500 transition"
                            placeholder="Ketik kode CAPTCHA di atas"
                        />
                    </div>

                    <button
                        type="submit"
                        disabled={loading || captchaLoading || !captchaImage}
                        className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-3 rounded-xl transition-all shadow-md active:scale-95 disabled:opacity-70 disabled:active:scale-100 mt-2 flex justify-center items-center gap-2"
                    >
                        {loading ? 'Memverifikasi...' : 'Masuk Sekarang'}
                    </button>
                </form>
            </div>
        </div>
    );
}
