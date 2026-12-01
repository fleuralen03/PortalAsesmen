import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, Menu, User as UserIcon, X } from 'lucide-react';
import { loginParticipantWithFirestore } from '../lib/firestoreQuizStore.ts';

export default function ParticipantLoginPage() {
  const navigate = useNavigate();

  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const errorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (error && errorRef.current) {
      errorRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [error]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await loginParticipantWithFirestore(loginId, password);
      navigate('/quiz');
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      const friendlyMsg =
        rawMsg && !rawMsg.startsWith('{')
          ? rawMsg
          : 'Username atau Password salah! Silakan periksa kembali Username dan Password Anda.';
      setError(friendlyMsg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {/* Top Bar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 sm:py-4">
          <Link
            to="/"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Portal Asesmen
          </Link>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex">
            <a
              href="#ketentuan"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-slate-900"
            >
              Ketentuan Ujian
            </a>
            <Link
              to="/admin/login"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-slate-900"
            >
              Panel Admin
            </Link>
          </nav>

          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="Buka menu navigasi"
            aria-expanded={menuOpen}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 md:hidden"
          >
            <Menu className="h-4 w-4" />
            <span>Menu</span>
          </button>
        </div>
      </header>

      {/* Slide Menu Bar Drawer (Mobile) */}
      <div
        className={`fixed inset-0 z-50 transition-opacity duration-200 md:hidden ${
          menuOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
        }`}
        aria-hidden={!menuOpen}
      >
        <div
          onClick={() => setMenuOpen(false)}
          className="absolute inset-0 bg-slate-900/45"
        />
        <aside
          role="dialog"
          aria-modal="true"
          aria-label="Menu Navigasi"
          className={`absolute top-0 right-0 flex h-full w-72 max-w-[85vw] flex-col justify-between border-l border-slate-200 bg-white shadow-xl transition-transform duration-200 ease-out ${
            menuOpen ? 'translate-x-0' : 'translate-x-full'
          }`}
        >
          <div>
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <img
                  src="/assets/aistudio/logo_sekolah_b3764704.png"
                  alt="Logo Sekolah"
                  className="h-8 w-8 shrink-0 object-contain"
                />
                <span className="truncate font-display text-base font-bold text-slate-900">
                  Portal Asesmen
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="Tutup menu"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <nav className="space-y-1 p-3">
              <a
                href="#login-peserta"
                onClick={() => setMenuOpen(false)}
                className="flex items-center rounded-lg px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"
              >
                Login Peserta Ujian
              </a>
              <a
                href="#ketentuan"
                onClick={() => setMenuOpen(false)}
                className="flex items-center rounded-lg px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"
              >
                Ketentuan Ujian
              </a>
              <Link
                to="/admin/login"
                onClick={() => setMenuOpen(false)}
                className="flex items-center rounded-lg px-3.5 py-2.5 text-sm font-semibold text-blue-700 hover:bg-blue-50"
              >
                Panel Admin
              </Link>
            </nav>
          </div>

          <div className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
            SMP Negeri 2 Sewon Bantul
          </div>
        </aside>
      </div>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-10 md:py-14">
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12 lg:gap-8">
          {/* School Heading */}
          <div className="order-1 lg:col-span-7">
            <h1 className="font-display text-2xl font-bold leading-tight tracking-tight text-balance text-slate-900 sm:text-3xl md:text-4xl">
              SMP NEGERI 2 SEWON
            </h1>
          </div>

          {/* Right Column on Desktop / Below Logo on Mobile: Participant Login Card */}
          <div
            id="login-peserta"
            className="order-3 flex flex-col justify-center lg:order-2 lg:col-span-5 lg:row-span-2"
          >
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6 md:p-8">
              <h2 className="font-display text-lg font-bold text-slate-900 sm:text-xl">
                Login Peserta Ujian
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-500">
                Masukkan Username dan Password untuk memilih paket soal aktif yang akan dikerjakan.
              </p>

              {error && (
                <div
                  ref={errorRef}
                  role="alert"
                  aria-live="assertive"
                  className="mt-4 flex items-start justify-between gap-2.5 rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3.5 text-sm text-red-800 shadow-xs"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
                    <div className="space-y-0.5">
                      <p className="font-bold text-red-900">Peringatan Login</p>
                      <p className="font-medium leading-snug text-red-800">{error}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setError('')}
                    aria-label="Tutup peringatan"
                    className="rounded-md p-1 text-red-500 hover:bg-red-100 hover:text-red-800 shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}

              <form onSubmit={handleSubmit} className="mt-5 space-y-4 sm:space-y-5">
                <div>
                  <label
                    htmlFor="loginId"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Username
                  </label>
                  <div className="relative mt-1.5">
                    <UserIcon className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="loginId"
                      type="text"
                      required
                      autoComplete="username"
                      placeholder="Masukkan username peserta"
                      value={loginId}
                      onChange={(e) => {
                        setLoginId(e.target.value);
                        if (error) setError('');
                      }}
                      className={`w-full rounded-lg border bg-white py-2.5 pr-3.5 pl-10 font-mono text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 sm:text-sm ${
                        error
                          ? 'border-red-400 focus:border-red-600 focus:ring-red-600/15'
                          : 'border-slate-300 focus:border-blue-700 focus:ring-blue-700/15'
                      }`}
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="password"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Password
                  </label>
                  <div className="relative mt-1.5">
                    <Lock className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      placeholder="Masukkan password peserta"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) setError('');
                      }}
                      className={`w-full rounded-lg border bg-white py-2.5 pr-11 pl-10 font-mono text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 sm:text-sm ${
                        error
                          ? 'border-red-400 focus:border-red-600 focus:ring-red-600/15'
                          : 'border-slate-300 focus:border-blue-700 focus:ring-blue-700/15'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Sembunyikan password' : 'Lihat password'}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
                >
                  <span>{submitting ? 'Memverifikasi Akun...' : 'Masuk & Pilih Paket Soal'}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>

              <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4 text-xs text-slate-500">
                <span>Pengelola ujian?</span>
                <Link
                  to="/admin/login"
                  className="font-semibold text-blue-700 hover:text-blue-800 hover:underline"
                >
                  Masuk Dashboard Admin
                </Link>
              </div>
            </div>
          </div>

          {/* Logo Visual */}
          <div className="order-2 overflow-hidden rounded-xl border border-slate-200 bg-white lg:order-3 lg:col-span-7">
            <div className="flex items-center justify-center bg-white p-4 sm:p-8 md:p-10">
              <img
                src="/assets/aistudio/logo_sekolah_b3764704.png"
                alt="Logo SMP Negeri 2 Sewon Bantul"
                className="h-40 w-auto max-w-full object-contain sm:h-56 md:h-72"
              />
            </div>
          </div>
        </div>

        {/* Bottom Information Section */}
        <section id="ketentuan" className="mt-10 border-t border-slate-200 pt-8 sm:mt-14 sm:pt-10">
          <div className="max-w-3xl">
            <h2 className="font-display text-lg font-bold text-slate-900">
              Ketentuan Keamanan Ujian
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Sistem pengawasan otomatis aktif selama pengerjaan soal untuk menjaga integritas hasil asesmen.
            </p>
            <ul className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-700">
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 font-mono text-xs font-semibold text-blue-700">01</span>
                <span>
                  Dilarang berpindah tab browser atau meminimalkan jendela ujian (batas peringatan sesuai ketentuan pada paket soal).
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 font-mono text-xs font-semibold text-blue-700">02</span>
                <span>
                  Pengguna perangkat mobile wajib menggunakan tampilan layar penuh dan dilarang mengaktifkan split-screen.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 font-mono text-xs font-semibold text-blue-700">03</span>
                <span>
                  Proteksi anti-screenshot, watermark identitas peserta, serta blokir salin/cetak layar aktif selama sesi berlangsung.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 font-mono text-xs font-semibold text-blue-700">04</span>
                <span>
                  Jika batas pelanggaran terlampaui atau waktu habis, jawaban level aktif akan dikirim secara otomatis. Paket soal yang sudah selesai tidak dapat dikerjakan ulang.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 font-mono text-xs font-semibold text-blue-700">05</span>
                <span>
                  Satu username hanya dapat digunakan untuk login pada satu perangkat dalam satu waktu. Gunakan tombol Keluar terlebih dahulu jika ingin berpindah perangkat.
                </span>
              </li>
            </ul>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 text-center text-xs text-slate-500">
        Portal Asesmen
      </footer>
    </div>
  );
}
