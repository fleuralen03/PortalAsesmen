import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  FileText,
  Layers,
  Lock,
  LogOut,
  Play,
  RefreshCw,
} from 'lucide-react';
import type { ActiveQuizWithStatus } from '../lib/firestoreQuizStore.ts';
import {
  formatQuizScheduleDateTime,
  formatQuizScheduleRange,
  getQuizAccessWindowStatus,
} from '../lib/scheduleHelper.ts';

interface StudentQuizPickerProps {
  loginId: string;
  participantName: string;
  activeQuizzes: ActiveQuizWithStatus[];
  loading: boolean;
  selectingQuizId: string | null;
  error?: string;
  onRefresh: () => void;
  onSelectQuiz: (quizId: string) => void;
  onLogout: () => void;
}

export default function StudentQuizPicker({
  loginId,
  participantName,
  activeQuizzes,
  loading,
  selectingQuizId,
  error,
  onRefresh,
  onSelectQuiz,
  onLogout,
}: StudentQuizPickerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  const completedCount = activeQuizzes.filter(
    (q) => q.attemptStatus === 'completed' || q.attemptStatus === 'stopped_at_level'
  ).length;
  const availableCount = activeQuizzes.filter((q) => {
    if (q.attemptStatus === 'completed' || q.attemptStatus === 'stopped_at_level') return false;
    if (q.attemptStatus === 'in_progress') return true;
    return getQuizAccessWindowStatus(q.accessStartAt, q.accessEndAt, nowMs) === 'open';
  }).length;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {/* Top Bar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src="/assets/aistudio/logo_sekolah_b3764704.png"
              alt="Logo SMP Negeri 2 Sewon"
              className="h-8 w-8 shrink-0 object-contain"
            />
            <div className="min-w-0">
              <p className="truncate font-display text-sm sm:text-base font-bold text-slate-900">
                Portal Asesmen
              </p>
              <p className="truncate font-mono text-[11px] text-slate-500">
                {loginId} · {participantName}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Keluar</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-10 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900">
                Pilih Paket Soal Aktif
              </h1>
              {!loading && (
                <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-800 tabular-nums">
                  {activeQuizzes.length} Paket Aktif
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-slate-600">
              Pilih paket soal yang ingin Anda kerjakan. Paket yang sudah selesai dikerjakan akan terkunci otomatis dan tidak dapat diulang.
            </p>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading || Boolean(selectingQuizId)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Segarkan Daftar</span>
          </button>
        </div>

        {/* Status Summary Strip */}
        {!loading && activeQuizzes.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
              <p className="text-xs font-medium text-slate-500">Total Paket Aktif</p>
              <p className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {activeQuizzes.length}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
              <p className="text-xs font-medium text-slate-500">Tersedia Dikerjakan</p>
              <p className="mt-1 font-mono text-xl font-bold text-blue-700 tabular-nums">
                {availableCount}
              </p>
            </div>
            <div className="col-span-2 sm:col-span-1 rounded-xl border border-slate-200 bg-white px-4 py-3">
              <p className="text-xs font-medium text-slate-500">Sudah Selesai</p>
              <p className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums">
                {completedCount}
              </p>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[1, 2].map((n) => (
              <div
                key={n}
                className="h-44 animate-pulse rounded-xl border border-slate-200 bg-white"
              />
            ))}
          </div>
        ) : activeQuizzes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-2">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
              <BookOpen className="h-6 w-6" />
            </div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Belum Ada Paket Soal Aktif
            </h2>
            <p className="mx-auto max-w-md text-sm text-slate-500">
              Saat ini belum ada paket soal yang diaktifkan oleh guru atau admin. Silakan tunggu dan tekan tombol Segarkan Daftar.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {activeQuizzes.map((quiz) => {
              const isCompleted =
                quiz.attemptStatus === 'completed' || quiz.attemptStatus === 'stopped_at_level';
              const isInProgress = quiz.attemptStatus === 'in_progress';
              const hasSchedule = Boolean(quiz.accessStartAt || quiz.accessEndAt);
              const scheduleStatus = getQuizAccessWindowStatus(
                quiz.accessStartAt,
                quiz.accessEndAt,
                nowMs
              );
              const isUpcoming = !isCompleted && !isInProgress && scheduleStatus === 'upcoming';
              const isClosed = !isCompleted && !isInProgress && scheduleStatus === 'closed';
              const isSelecting = selectingQuizId === quiz.id;
              const isBusy = Boolean(selectingQuizId);

              return (
                <div
                  key={quiz.id}
                  className={`flex flex-col justify-between rounded-xl border p-5 transition-all ${
                    isCompleted || isClosed
                      ? 'border-slate-200 bg-slate-100/80'
                      : isUpcoming
                      ? 'border-amber-200 bg-white'
                      : isInProgress
                      ? 'border-amber-300 bg-white shadow-xs'
                      : 'border-slate-200 bg-white shadow-xs hover:border-blue-300'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 leading-snug">
                        {quiz.title}
                      </h2>
                      {isCompleted ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                          <Lock className="h-3 w-3" />
                          <span>Sudah Dikerjakan</span>
                        </span>
                      ) : isInProgress ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          <Play className="h-3 w-3" />
                          <span>Sedang Dikerjakan</span>
                        </span>
                      ) : isUpcoming ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          <Calendar className="h-3 w-3" />
                          <span>Belum Dibuka</span>
                        </span>
                      ) : isClosed ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 bg-slate-200/80 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                          <Lock className="h-3 w-3" />
                          <span>Jadwal Berakhir</span>
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>Aktif</span>
                        </span>
                      )}
                    </div>

                    {quiz.description.trim() && (
                      <p className="mt-2 text-xs sm:text-sm leading-relaxed text-slate-600">
                        {quiz.description}
                      </p>
                    )}

                    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Layers className="h-3.5 w-3.5 text-blue-700" />
                        {quiz.assessmentMode === 'exam'
                          ? 'Mode Ujian'
                          : `Mode Level (${quiz.totalLevels} Level)`}
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                        <FileText className="h-3.5 w-3.5 text-slate-400" />
                        {quiz.totalQuestions} Soal
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                        <Clock className="h-3.5 w-3.5 text-slate-400" />
                        {quiz.globalDurationMinutes} Menit
                      </span>
                    </div>

                    {hasSchedule && (
                      <div
                        className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                          isUpcoming
                            ? 'border-amber-200 bg-amber-50/80 text-amber-900'
                            : isClosed
                            ? 'border-slate-200 bg-slate-100 text-slate-600'
                            : 'border-blue-100 bg-blue-50/60 text-slate-700'
                        }`}
                      >
                        <Calendar className="h-3.5 w-3.5 shrink-0 mt-0.5 text-blue-700" />
                        <span className="leading-snug">
                          <span className="font-semibold">Jadwal Akses:</span>{' '}
                          {formatQuizScheduleRange(quiz.accessStartAt, quiz.accessEndAt)}
                        </span>
                      </div>
                    )}

                    {isCompleted && quiz.assessmentMode !== 'exam' && quiz.totalScore !== null && (
                      <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900 flex items-center justify-between">
                        <span>Total Skor Akhir</span>
                        <strong className="font-mono text-sm font-bold tabular-nums">
                          {quiz.totalScore}
                        </strong>
                      </div>
                    )}
                  </div>

                  <div className="mt-5 border-t border-slate-100 pt-4">
                    {isCompleted ? (
                      <button
                        type="button"
                        disabled
                        className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-200/70 px-4 py-2 text-xs sm:text-sm font-semibold text-slate-500 cursor-not-allowed"
                      >
                        <Lock className="h-4 w-4" />
                        <span>Sudah Selesai · Tidak Dapat Dikerjakan Lagi</span>
                      </button>
                    ) : isUpcoming ? (
                      <button
                        type="button"
                        disabled
                        className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-800 cursor-not-allowed"
                      >
                        <Calendar className="h-4 w-4 shrink-0" />
                        <span className="truncate">
                          Dibuka {formatQuizScheduleDateTime(quiz.accessStartAt)}
                        </span>
                      </button>
                    ) : isClosed ? (
                      <button
                        type="button"
                        disabled
                        className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-200/70 px-4 py-2 text-xs sm:text-sm font-semibold text-slate-500 cursor-not-allowed"
                      >
                        <Lock className="h-4 w-4" />
                        <span>Akses Ditutup · Jadwal Berakhir</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onSelectQuiz(quiz.id)}
                        className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition-colors disabled:opacity-60 ${
                          isInProgress
                            ? 'bg-amber-600 hover:bg-amber-700'
                            : 'bg-blue-700 hover:bg-blue-800'
                        }`}
                      >
                        <span>
                          {isSelecting
                            ? 'Membuka Paket Soal...'
                            : isInProgress
                            ? quiz.assessmentMode === 'exam'
                              ? 'Lanjutkan Ujian'
                              : `Lanjutkan (Level ${quiz.currentLevel || 1})`
                            : 'Pilih & Kerjakan'}
                        </span>
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-500">
        Portal Asesmen · SMP Negeri 2 Sewon
      </footer>
    </div>
  );
}
