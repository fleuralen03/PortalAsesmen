import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { onAuthStateChanged } from 'firebase/auth';
import { ArrowLeft, Shield } from 'lucide-react';
import GoogleSignInButton from '../components/GoogleSignInButton.tsx';
import { clearAdminSessionToken } from '../lib/apiClient.ts';
import {
  auth,
  signInWithGoogleAccount,
  signOutFirebase,
} from '../lib/firebase.ts';
import { checkIsCurrentUserAdmin } from '../lib/firestoreQuizStore.ts';

export default function AdminLoginPage() {
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [checkingExisting, setCheckingExisting] = useState(true);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setCheckingExisting(false);
        return;
      }
      try {
        const status = await checkIsCurrentUserAdmin();
        if (status?.isAdmin) {
          navigate('/admin', { replace: true });
          return;
        }
      } catch {
        // ignore check error on mount
      }
      setCheckingExisting(false);
    });
    return () => unsubscribe();
  }, [navigate]);

  const handleGoogleLogin = async () => {
    setError('');
    setSubmitting(true);
    try {
      clearAdminSessionToken();
      await signInWithGoogleAccount();
      const status = await checkIsCurrentUserAdmin();
      if (status?.isAdmin) {
        navigate('/admin', { replace: true });
      } else {
        await signOutFirebase();
        setError(
          'Akun Google yang Anda pilih tidak terdaftar sebagai Admin. Silakan masuk dengan akun Google pengelola yang berwenang.'
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Login Google dibatalkan atau gagal memperoleh akses Admin.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-900 p-4">
      <div className="mx-auto w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-blue-500/30 bg-blue-600/20 text-blue-400">
            <Shield className="h-5 w-5" />
          </div>
          <h1 className="font-display text-2xl font-bold text-white">Login Admin Asesmen</h1>
        </div>

        <div className="rounded-xl border border-slate-800 bg-white p-6 md:p-7 shadow-xl">
          {error && (
            <div
              role="alert"
              className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-center text-sm font-medium text-red-700"
            >
              {error}
            </div>
          )}

          <div className="space-y-4 text-center">
            <div className="flex justify-center pt-1">
              <GoogleSignInButton
                onClick={handleGoogleLogin}
                disabled={submitting || checkingExisting}
                label={
                  checkingExisting
                    ? 'Memeriksa Sesi...'
                    : submitting
                    ? 'Memverifikasi Admin...'
                    : 'Masuk Dashboard dengan Google'
                }
              />
            </div>

            <p className="text-[11px] text-slate-400">
              Gunakan akun Google pengelola yang terdaftar.
            </p>
          </div>
        </div>

        <div className="mt-6 text-center">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm text-slate-400 transition-colors hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Kembali ke Portal Peserta</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
