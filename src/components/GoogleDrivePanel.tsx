import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CloudUpload,
  ExternalLink,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  Loader2,
  LogOut,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import GoogleSignInButton from './GoogleSignInButton.tsx';
import { adminFetch } from '../lib/apiClient.ts';
import {
  bulkImportQuestionsToFirestore,
  listQuestionsForAdmin,
  listResultsForAdmin,
  uploadQuestionMediaToFirestore,
} from '../lib/firestoreQuizStore.ts';
import {
  buildQuestionsExcelBlob,
  buildResultsExcelBlob,
  parseQuestionFile,
  type ImportedQuestionRow,
} from '../lib/exportHelper.ts';
import {
  DriveUnauthorizedError,
  blobToDataUrl,
  deleteDriveFile,
  downloadDriveFileAsBlob,
  formatDriveFileSize,
  isFolderDriveFile,
  isImageDriveFile,
  isImportableQuestionFile,
  listDriveFiles,
  renameDriveFile,
  uploadBlobToDrive,
  type DriveFileCategory,
  type DriveFileItem,
} from '../lib/googleDriveApi.ts';
import {
  clearCachedDriveToken,
  getDriveAccessToken,
  googleDriveSignIn,
  googleDriveSignOut,
  initDriveAuth,
} from '../lib/googleDriveAuth.ts';
import type { QuestionFull, QuizSummary, ResultRow } from '../types.ts';

interface GoogleDrivePanelProps {
  quizzes: QuizSummary[];
  selectedQuizId: string;
  onSelectQuizId: (quizId: string) => void;
  onNotice: (type: 'success' | 'error', text: string) => void;
  onUseImageInQuestionForm: (imageUrl: string) => void;
  onQuestionsImported: () => Promise<void>;
}

type PendingDriveMutation =
  | {
      type: 'upload_results';
      fileName: string;
      quizTitle: string;
      results: ResultRow[];
      questions: QuestionFull[];
    }
  | {
      type: 'upload_questions';
      fileName: string;
      quizTitle: string;
      questions: QuestionFull[];
    }
  | {
      type: 'rename';
      file: DriveFileItem;
      nextName: string;
    }
  | {
      type: 'delete';
      file: DriveFileItem;
    };

export default function GoogleDrivePanel({
  quizzes,
  selectedQuizId,
  onSelectQuizId,
  onNotice,
  onUseImageInQuestionForm,
  onQuestionsImported,
}: GoogleDrivePanelProps) {
  const [needsAuth, setNeedsAuth] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<DriveFileCategory>('all');
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [preparingBackup, setPreparingBackup] = useState<'results' | 'questions' | null>(null);
  const [pendingMutation, setPendingMutation] = useState<PendingDriveMutation | null>(null);
  const [executingMutation, setExecutingMutation] = useState(false);

  const selectedQuiz = quizzes.find((q) => q.id === selectedQuizId) || null;

  const loadFiles = useCallback(
    async (cat: DriveFileCategory = category, queryText: string = search) => {
      const token = await getDriveAccessToken();
      if (!token) {
        setNeedsAuth(true);
        setFiles([]);
        return;
      }

      setLoadingFiles(true);
      try {
        const res = await listDriveFiles({
          token,
          category: cat,
          search: queryText,
          pageSize: 30,
        });
        setNeedsAuth(false);
        setFiles(res.files);
      } catch (err) {
        if (err instanceof DriveUnauthorizedError) {
          clearCachedDriveToken();
          setNeedsAuth(true);
          onNotice('error', err.message);
        } else {
          onNotice(
            'error',
            err instanceof Error ? err.message : 'Gagal memuat daftar file Google Drive.'
          );
        }
      } finally {
        setLoadingFiles(false);
      }
    },
    [category, search, onNotice]
  );

  useEffect(() => {
    const unsubscribe = initDriveAuth(
      () => {
        setNeedsAuth(false);
        loadFiles();
      },
      () => {
        setNeedsAuth(true);
      }
    );
    return () => unsubscribe();
  }, [loadFiles]);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    try {
      const res = await googleDriveSignIn();
      if (res) {
        setNeedsAuth(false);
        onNotice('success', 'Berhasil terhubung ke Google Drive.');
        await loadFiles(category, search);
      }
    } catch (err) {
      onNotice(
        'error',
        err instanceof Error ? err.message : 'Gagal menghubungkan akun Google Drive.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleDisconnect = async () => {
    await googleDriveSignOut();
    setFiles([]);
    setNeedsAuth(true);
    onNotice('success', 'Koneksi Google Drive telah diputuskan.');
  };

  const handlePrepareUploadResults = async () => {
    if (!selectedQuizId) {
      onNotice('error', 'Pilih paket soal terlebih dahulu.');
      return;
    }
    setPreparingBackup('results');
    try {
      const [resultsList, qList] = await Promise.all([
        listResultsForAdmin(selectedQuizId),
        listQuestionsForAdmin(selectedQuizId, undefined, true),
      ]);
      if (resultsList.length === 0) {
        onNotice('error', 'Belum ada data hasil peserta pada paket soal ini.');
        return;
      }
      const slug = (selectedQuiz?.title || 'kuis')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 32);
      const dateStr = new Date().toISOString().slice(0, 10);
      setPendingMutation({
        type: 'upload_results',
        fileName: `hasil-${slug || 'kuis'}-${dateStr}.xlsx`,
        quizTitle: selectedQuiz?.title || 'Paket Soal',
        results: resultsList,
        questions: qList,
      });
    } catch {
      onNotice('error', 'Gagal menyiapkan file hasil ujian.');
    } finally {
      setPreparingBackup(null);
    }
  };

  const handlePrepareUploadQuestions = async () => {
    if (!selectedQuizId) {
      onNotice('error', 'Pilih paket soal terlebih dahulu.');
      return;
    }
    setPreparingBackup('questions');
    try {
      const qList = await listQuestionsForAdmin(selectedQuizId, undefined, true);
      if (qList.length === 0) {
        onNotice('error', 'Belum ada soal pada paket soal ini.');
        return;
      }
      const slug = (selectedQuiz?.title || 'kuis')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 32);
      const dateStr = new Date().toISOString().slice(0, 10);
      setPendingMutation({
        type: 'upload_questions',
        fileName: `bank-soal-${slug || 'kuis'}-${dateStr}.xlsx`,
        quizTitle: selectedQuiz?.title || 'Paket Soal',
        questions: qList,
      });
    } catch {
      onNotice('error', 'Gagal menyiapkan file bank soal.');
    } finally {
      setPreparingBackup(null);
    }
  };

  const handleConfirmMutation = async () => {
    if (!pendingMutation) return;
    const token = await getDriveAccessToken();
    if (!token) {
      setPendingMutation(null);
      setNeedsAuth(true);
      onNotice('error', 'Sesi Google Drive tidak ditemukan. Silakan masuk ulang.');
      return;
    }

    setExecutingMutation(true);
    try {
      if (pendingMutation.type === 'upload_results') {
        const blob = buildResultsExcelBlob(pendingMutation.results, pendingMutation.questions);
        await uploadBlobToDrive({
          token,
          fileName: pendingMutation.fileName,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          blob,
        });
        onNotice(
          'success',
          `File "${pendingMutation.fileName}" berhasil disimpan ke Google Drive.`
        );
      } else if (pendingMutation.type === 'upload_questions') {
        const blob = buildQuestionsExcelBlob(pendingMutation.questions);
        await uploadBlobToDrive({
          token,
          fileName: pendingMutation.fileName,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          blob,
        });
        onNotice(
          'success',
          `File "${pendingMutation.fileName}" berhasil disimpan ke Google Drive.`
        );
      } else if (pendingMutation.type === 'rename') {
        if (!pendingMutation.nextName.trim()) {
          onNotice('error', 'Nama file baru tidak boleh kosong.');
          return;
        }
        await renameDriveFile({
          token,
          fileId: pendingMutation.file.id,
          newName: pendingMutation.nextName.trim(),
        });
        onNotice('success', `File berhasil diubah namanya menjadi "${pendingMutation.nextName.trim()}".`);
      } else if (pendingMutation.type === 'delete') {
        await deleteDriveFile({
          token,
          fileId: pendingMutation.file.id,
        });
        onNotice('success', `File "${pendingMutation.file.name}" dihapus dari Google Drive.`);
      }
      setPendingMutation(null);
      await loadFiles(category, search);
    } catch (err) {
      if (err instanceof DriveUnauthorizedError) {
        clearCachedDriveToken();
        setPendingMutation(null);
        setNeedsAuth(true);
        onNotice('error', err.message);
      } else {
        onNotice(
          'error',
          err instanceof Error ? err.message : 'Gagal menjalankan operasi Google Drive.'
        );
      }
    } finally {
      setExecutingMutation(false);
    }
  };

  const handleUseDriveImage = async (file: DriveFileItem) => {
    const token = await getDriveAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }

    setBusyFileId(file.id);
    try {
      const { blob } = await downloadDriveFileAsBlob({ token, file });
      if (!blob.type.startsWith('image/')) {
        throw new Error('File yang dipilih bukan gambar yang didukung.');
      }
      if (blob.size > 8 * 1024 * 1024) {
        throw new Error('Ukuran gambar maksimal 8 MB.');
      }
      const dataUrl = await blobToDataUrl(blob);
      const mediaUrl = await uploadQuestionMediaToFirestore(dataUrl);
      onUseImageInQuestionForm(mediaUrl);
      onNotice('success', `Gambar "${file.name}" dimuat ke form pembuatan soal.`);
    } catch (err) {
      if (err instanceof DriveUnauthorizedError) {
        clearCachedDriveToken();
        setNeedsAuth(true);
        onNotice('error', err.message);
      } else {
        onNotice('error', err instanceof Error ? err.message : 'Gagal mengambil gambar.');
      }
    } finally {
      setBusyFileId(null);
    }
  };

  const handleImportQuestionsFromDrive = async (file: DriveFileItem) => {
    if (!selectedQuizId) {
      onNotice('error', 'Pilih paket soal tujuan terlebih dahulu.');
      return;
    }
    const token = await getDriveAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }

    setBusyFileId(file.id);
    try {
      const { blob, effectiveFilename } = await downloadDriveFileAsBlob({ token, file });
      const lower = effectiveFilename.toLowerCase();
      let parsed: ImportedQuestionRow[] = [];

      if (lower.endsWith('.docx')) {
        const contentBase64 = await blobToDataUrl(blob);
        const parseRes = await adminFetch('/api/admin/questions/parse-document', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: effectiveFilename,
            contentBase64,
            defaultLevel: 1,
          }),
        });
        const parseJson = await parseRes.json();
        if (!parseRes.ok) {
          throw new Error(parseJson.error || 'Gagal memproses dokumen Word dari Google Drive.');
        }
        parsed = parseJson.questions || [];
      } else {
        const fileObj = new File([blob], effectiveFilename, { type: blob.type });
        parsed = await parseQuestionFile(fileObj);
      }

      if (parsed.length === 0) {
        throw new Error('Tidak ada soal valid yang ditemukan pada file Google Drive tersebut.');
      }

      const inserted = await bulkImportQuestionsToFirestore(selectedQuizId, parsed);

      await onQuestionsImported();
      onNotice(
        'success',
        `Berhasil mengimpor ${inserted} soal dari "${file.name}" ke paket "${selectedQuiz?.title || ''}".`
      );
    } catch (err) {
      if (err instanceof DriveUnauthorizedError) {
        clearCachedDriveToken();
        setNeedsAuth(true);
        onNotice('error', err.message);
      } else {
        onNotice(
          'error',
          err instanceof Error ? err.message : 'Gagal mengimpor soal dari Google Drive.'
        );
      }
    } finally {
      setBusyFileId(null);
    }
  };

  if (needsAuth) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
          <CloudUpload className="h-6 w-6" />
        </div>
        <h2 className="font-display text-lg font-bold text-slate-900">
          Integrasi Google Drive
        </h2>
        <p className="mx-auto mt-2 mb-6 max-w-lg text-sm text-slate-600">
          Hubungkan akun Google Anda untuk mengakses file Google Drive, menyisipkan gambar soal,
          mengimpor soal dari Spreadsheet/Word, serta mencadangkan hasil asesmen dan bank soal ke
          Google Drive dengan izin Anda.
        </p>
        <div className="flex justify-center">
          <GoogleSignInButton onClick={handleLogin} disabled={isLoggingIn} />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Connected Account & Quick Backup Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 text-sm font-bold text-blue-800">
              G
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-slate-900">
                Akun Google Terhubung
              </p>
              <p className="truncate text-xs text-slate-500">
                Akses Google Drive aktif
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <span className="text-xs font-medium text-emerald-700">Google Drive Terhubung</span>
            <button
              type="button"
              onClick={handleDisconnect}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Keluar Google</span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-bold text-slate-900">
                Simpan Cadangan ke Google Drive
              </h2>
              <p className="text-xs text-slate-500">
                Unggah file hasil asesmen atau bank soal dalam format Excel (.xlsx) ke Drive Anda.
              </p>
            </div>
            <select
              value={selectedQuizId}
              onChange={(e) => onSelectQuizId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
            >
              {quizzes.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.title}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              disabled={!selectedQuizId || preparingBackup !== null}
              onClick={handlePrepareUploadResults}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <CloudUpload className="h-3.5 w-3.5" />
              <span>
                {preparingBackup === 'results'
                  ? 'Menyiapkan...'
                  : 'Simpan Hasil Ujian ke Drive (.xlsx)'}
              </span>
            </button>

            <button
              type="button"
              disabled={!selectedQuizId || preparingBackup !== null}
              onClick={handlePrepareUploadQuestions}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700" />
              <span>
                {preparingBackup === 'questions'
                  ? 'Menyiapkan...'
                  : 'Simpan Bank Soal ke Drive (.xlsx)'}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* File Browser */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'all', label: 'Semua File' },
                { id: 'images', label: 'Gambar' },
                { id: 'documents', label: 'Spreadsheet & Dokumen' },
                { id: 'folders', label: 'Folder' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setCategory(tab.id);
                  loadFiles(tab.id, search);
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  category === tab.id
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex w-full sm:w-auto items-center gap-2">
            <div className="relative flex-1 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Cari file Google Drive..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    loadFiles(category, search);
                  }
                }}
                className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-3 text-xs focus:border-blue-700 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => loadFiles(category, search)}
              disabled={loadingFiles}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
              <span>Muat Ulang</span>
            </button>
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {loadingFiles ? (
            <div className="flex items-center justify-center py-12 text-xs text-slate-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-blue-700" />
              Memuat file dari Google Drive...
            </div>
          ) : files.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              Tidak ada file yang cocok di Google Drive Anda.
            </div>
          ) : (
            files.map((file) => {
              const isImg = isImageDriveFile(file);
              const isFolder = isFolderDriveFile(file);
              const isImportable = isImportableQuestionFile(file);
              const isBusy = busyFileId === file.id;

              return (
                <div
                  key={file.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3.5 hover:bg-slate-50"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600">
                      {isFolder ? (
                        <Folder className="h-4 w-4 text-amber-600" />
                      ) : isImg ? (
                        <FileImage className="h-4 w-4 text-blue-700" />
                      ) : isImportable ? (
                        <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
                      ) : (
                        <FileText className="h-4 w-4 text-slate-500" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900" title={file.name}>
                        {file.name}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {formatDriveFileSize(file.size)} ·{' '}
                        {file.modifiedTime
                          ? new Date(file.modifiedTime).toLocaleString('id-ID')
                          : '-'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isImg && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleUseDriveImage(file)}
                        className="rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                      >
                        {isBusy ? 'Memuat...' : 'Jadikan Gambar Soal'}
                      </button>
                    )}

                    {isImportable && (
                      <button
                        type="button"
                        disabled={isBusy || !selectedQuizId}
                        onClick={() => handleImportQuestionsFromDrive(file)}
                        className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        {isBusy ? 'Mengimpor...' : 'Impor Soal'}
                      </button>
                    )}

                    {file.webViewLink && (
                      <a
                        href={file.webViewLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <span>Buka</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setPendingMutation({
                          type: 'rename',
                          file,
                          nextName: file.name,
                        })
                      }
                      aria-label="Ubah nama file Google Drive"
                      className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setPendingMutation({
                          type: 'delete',
                          file,
                        })
                      }
                      aria-label="Hapus file Google Drive"
                      className="rounded-lg border border-red-200 bg-white p-1.5 text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Explicit Confirmation Modal for Every Mutating / Destructive Google Drive Operation */}
      {pendingMutation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  pendingMutation.type === 'delete'
                    ? 'bg-red-100 text-red-700'
                    : 'bg-blue-100 text-blue-700'
                }`}
              >
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  {pendingMutation.type === 'delete'
                    ? 'Hapus File dari Google Drive?'
                    : pendingMutation.type === 'rename'
                    ? 'Ubah Nama File Google Drive?'
                    : 'Simpan File ke Google Drive?'}
                </h3>
                <p className="mt-1 text-xs text-slate-600">
                  {pendingMutation.type === 'delete' && (
                    <>
                      File <strong className="text-slate-900">{pendingMutation.file.name}</strong>{' '}
                      akan dihapus secara permanen dari Google Drive Anda. Tindakan ini tidak dapat
                      dibatalkan.
                    </>
                  )}
                  {pendingMutation.type === 'rename' && (
                    <>
                      Mengubah nama file{' '}
                      <strong className="text-slate-900">{pendingMutation.file.name}</strong> di
                      Google Drive Anda.
                    </>
                  )}
                  {pendingMutation.type === 'upload_results' && (
                    <>
                      File <strong className="text-slate-900">{pendingMutation.fileName}</strong>{' '}
                      ({pendingMutation.results.length} data peserta dari paket{' '}
                      <strong>{pendingMutation.quizTitle}</strong>) akan diunggah ke Google Drive
                      Anda.
                    </>
                  )}
                  {pendingMutation.type === 'upload_questions' && (
                    <>
                      File <strong className="text-slate-900">{pendingMutation.fileName}</strong>{' '}
                      ({pendingMutation.questions.length} soal dari paket{' '}
                      <strong>{pendingMutation.quizTitle}</strong>) akan diunggah ke Google Drive
                      Anda.
                    </>
                  )}
                </p>
              </div>
            </div>

            {pendingMutation.type === 'rename' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Nama File Baru
                </label>
                <input
                  type="text"
                  value={pendingMutation.nextName}
                  onChange={(e) =>
                    setPendingMutation({ ...pendingMutation, nextName: e.target.value })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                />
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={executingMutation}
                onClick={() => setPendingMutation(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={executingMutation}
                onClick={handleConfirmMutation}
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                  pendingMutation.type === 'delete'
                    ? 'bg-red-700 hover:bg-red-800'
                    : 'bg-blue-700 hover:bg-blue-800'
                }`}
              >
                {executingMutation
                  ? 'Memproses...'
                  : pendingMutation.type === 'delete'
                  ? 'Ya, Hapus File'
                  : pendingMutation.type === 'rename'
                  ? 'Simpan Perubahan Nama'
                  : 'Ya, Unggah ke Drive'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
