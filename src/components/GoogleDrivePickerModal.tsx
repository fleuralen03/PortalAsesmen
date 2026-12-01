import React, { useCallback, useEffect, useState } from 'react';
import { FileImage, Loader2, RefreshCw, Search, X } from 'lucide-react';
import GoogleSignInButton from './GoogleSignInButton.tsx';
import {
  DriveUnauthorizedError,
  blobToDataUrl,
  downloadDriveFileAsBlob,
  formatDriveFileSize,
  listDriveFiles,
  type DriveFileItem,
} from '../lib/googleDriveApi.ts';
import {
  clearCachedDriveToken,
  getDriveAccessToken,
  googleDriveSignIn,
} from '../lib/googleDriveAuth.ts';
import { uploadQuestionMediaToFirestore } from '../lib/firestoreQuizStore.ts';

interface GoogleDrivePickerModalProps {
  open: boolean;
  onClose: () => void;
  onSelectImageUrl: (url: string, fileName: string) => void;
}

export default function GoogleDrivePickerModal({
  open,
  onClose,
  onSelectImageUrl,
}: GoogleDrivePickerModalProps) {
  const [needsAuth, setNeedsAuth] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loading, setLoading] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [error, setError] = useState('');

  const loadImages = useCallback(async (queryText = '') => {
    const token = await getDriveAccessToken();
    if (!token) {
      setNeedsAuth(true);
      setFiles([]);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const res = await listDriveFiles({
        token,
        category: 'images',
        search: queryText,
        pageSize: 30,
      });
      setNeedsAuth(false);
      setFiles(res.files);
    } catch (err) {
      if (err instanceof DriveUnauthorizedError) {
        clearCachedDriveToken();
        setNeedsAuth(true);
      } else {
        setError(err instanceof Error ? err.message : 'Gagal memuat daftar gambar Google Drive.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      loadImages(search);
    }
  }, [open, loadImages]);

  if (!open) return null;

  const handleSignIn = async () => {
    setIsLoggingIn(true);
    setError('');
    try {
      const result = await googleDriveSignIn();
      if (result?.accessToken) {
        setNeedsAuth(false);
        await loadImages(search);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Login Google dibatalkan atau gagal memperoleh akses.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handlePickFile = async (file: DriveFileItem) => {
    const token = await getDriveAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }

    setImportingId(file.id);
    setError('');
    try {
      const { blob } = await downloadDriveFileAsBlob({ token, file });
      if (!blob.type.startsWith('image/')) {
        throw new Error('File yang dipilih bukan file gambar yang valid.');
      }
      if (blob.size > 8 * 1024 * 1024) {
        throw new Error('Ukuran gambar maksimal 8 MB.');
      }
      const dataUrl = await blobToDataUrl(blob);
      const mediaUrl = await uploadQuestionMediaToFirestore(dataUrl);
      onSelectImageUrl(mediaUrl, file.name);
      onClose();
    } catch (err) {
      if (err instanceof DriveUnauthorizedError) {
        clearCachedDriveToken();
        setNeedsAuth(true);
      } else {
        setError(err instanceof Error ? err.message : 'Gagal mengambil gambar dari Google Drive.');
      }
    } finally {
      setImportingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="font-display text-base font-bold text-slate-900">
              Pilih Gambar Soal dari Google Drive
            </h3>
            <p className="text-xs text-slate-500">
              Gambar yang dipilih akan disalin aman ke server agar tampil untuk seluruh siswa.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pilihan Google Drive"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          {needsAuth ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-6 py-10 text-center">
              <FileImage className="mb-3 h-10 w-10 text-blue-700" />
              <p className="text-sm font-semibold text-slate-900">
                Hubungkan Akun Google Drive Anda
              </p>
              <p className="mt-1 mb-5 max-w-md text-xs text-slate-600">
                Masuk dengan Google untuk menelusuri dan menyematkan gambar dari Google Drive Anda
                ke dalam soal.
              </p>
              <GoogleSignInButton onClick={handleSignIn} disabled={isLoggingIn} />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Cari nama gambar di Google Drive..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        loadImages(search);
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-xs focus:border-blue-700 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => loadImages(search)}
                  disabled={loading}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span>Cari / Muat Ulang</span>
                </button>
              </div>

              {loading ? (
                <div className="flex items-center justify-center py-12 text-xs text-slate-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-blue-700" />
                  Memuat gambar dari Google Drive...
                </div>
              ) : files.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 py-10 text-center text-xs text-slate-500">
                  Tidak ada file gambar yang ditemukan di Google Drive Anda.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {files.map((file) => (
                    <div
                      key={file.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 hover:border-blue-300"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                          {file.thumbnailLink ? (
                            <img
                              src={file.thumbnailLink}
                              alt={file.name}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <FileImage className="h-5 w-5 text-slate-400" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-slate-900" title={file.name}>
                            {file.name}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {formatDriveFileSize(file.size)}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={importingId !== null}
                        onClick={() => handlePickFile(file)}
                        className="shrink-0 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                      >
                        {importingId === file.id ? 'Mengambil...' : 'Pilih'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
