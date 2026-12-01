import React from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Clock,
  Edit3,
  FileText,
  Layers,
  LogOut,
  ShieldCheck,
  User,
  Users,
} from 'lucide-react';
import type { AssessmentMode, LevelConfig, StudentIdentity } from '../types.ts';
import { formatQuizScheduleRange, getQuizAccessWindowStatus } from '../lib/scheduleHelper.ts';

interface QuizDetailCardProps {
  loginId: string;
  quizTitle: string;
  quizDescription: string;
  assessmentMode: AssessmentMode;
  totalLevels: number;
  globalDurationMinutes: number;
  maxViolations?: number;
  accessStartAt?: string | null;
  accessEndAt?: string | null;
  totalQuestions: number;
  levelQuestionCounts: Record<string, number>;
  levelConfigs: LevelConfig[];
  identity: StudentIdentity;
  starting: boolean;
  error?: string;
  onBackToPackages?: () => void;
  onEditIdentity: () => void;
  onStartQuiz: () => void;
  onLogout: () => void;
}

export default function QuizDetailCard({
  loginId,
  quizTitle,
  quizDescription,
  assessmentMode,
  totalLevels,
  globalDurationMinutes,
  maxViolations = 2,
  accessStartAt,
  accessEndAt,
  totalQuestions,
  levelQuestionCounts,
  levelConfigs,
  identity,
  starting,
  error,
  onBackToPackages,
  onEditIdentity,
  onStartQuiz,
  onLogout,
}: QuizDetailCardProps) {
  const isExamMode = assessmentMode === 'exam';
  const hasSchedule = Boolean(accessStartAt || accessEndAt);
  const currentScheduleStatus = getQuizAccessWindowStatus(accessStartAt, accessEndAt);
  const isOutsideSchedule = currentScheduleStatus !== 'open';

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 sm:py-10 flex flex-col justify-center">
      <div className="mx-auto w-full max-w-2xl">
        <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-8 shadow-xs space-y-6">
          {/* Header */}
          <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide text-blue-700">
                <span>Detail Paket Soal</span>
                <span className="text-slate-300">·</span>
                <span className="font-mono text-slate-600">{loginId}</span>
              </div>
              <h1 className="mt-1.5 font-display text-xl sm:text-2xl font-bold text-slate-900">
                {quizTitle}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                {quizDescription.trim()
                  ? quizDescription
                  : 'Periksa keterangan paket soal, jumlah soal, serta waktu pengerjaan di bawah ini sebelum memulai asesmen.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
              {onBackToPackages && (
                <button
                  type="button"
                  onClick={onBackToPackages}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Daftar Paket</span>
                </button>
              )}
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Keluar</span>
              </button>
            </div>
          </div>

          {/* Main Paket Soal Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                <Layers className="h-4 w-4 text-blue-700" />
                <span>Mode Asesmen</span>
              </div>
              <p className="mt-1.5 font-display text-base font-bold text-slate-900">
                {isExamMode ? 'Mode Ujian' : `${totalLevels} Level`}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {isExamMode ? 'Semua soal dalam 1 sesi' : 'Bertahap per level'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                <FileText className="h-4 w-4 text-blue-700" />
                <span>Jumlah Soal</span>
              </div>
              <p className="mt-1.5 font-mono text-base font-bold text-slate-900 tabular-nums">
                {totalQuestions} Soal
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Urutan soal & opsi diacak
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                <Clock className="h-4 w-4 text-blue-700" />
                <span>Waktu Pengerjaan</span>
              </div>
              <p className="mt-1.5 font-mono text-base font-bold text-slate-900 tabular-nums">
                {globalDurationMinutes} Menit
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Mulai berjalan saat klik Mulai
              </p>
            </div>
          </div>

          {hasSchedule && (
            <div
              className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs leading-relaxed ${
                isOutsideSchedule
                  ? 'border-red-200 bg-red-50 text-red-800'
                  : 'border-blue-200 bg-blue-50/60 text-slate-700'
              }`}
            >
              <Calendar className="h-4 w-4 shrink-0 mt-0.5 text-blue-700" />
              <span>
                <strong className="font-semibold">Jadwal Akses Paket Soal:</strong>{' '}
                {formatQuizScheduleRange(accessStartAt, accessEndAt)}
              </span>
            </div>
          )}

          {/* Per-Level Breakdown when in Level Mode */}
          {!isExamMode && levelConfigs.length > 0 && (
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Rincian Soal per Level
              </h2>
              <div className="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                {levelConfigs.map((cfg) => {
                  const count = levelQuestionCounts[String(cfg.level)] ?? 0;
                  return (
                    <div
                      key={cfg.level}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
                    >
                      <div>
                        <span className="font-semibold text-slate-900">
                          Level {cfg.level}: {cfg.title}
                        </span>
                        {cfg.minPassingScore > 0 && (
                          <span className="ml-2 text-xs text-slate-500">
                            (KKM {cfg.minPassingScore} poin)
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-xs font-semibold text-blue-800 bg-blue-50 border border-blue-200 rounded-md px-2 py-0.5 tabular-nums">
                        {count} Soal
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Recorded Identity Summary */}
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                {identity.workMode === 'group' ? (
                  <Users className="h-4 w-4 text-blue-700" />
                ) : (
                  <User className="h-4 w-4 text-blue-700" />
                )}
                <span>
                  Identitas Peserta ({identity.workMode === 'group' ? 'Kerja Kelompok' : 'Kerja Individu'} · Kelas {identity.studentClass})
                </span>
              </div>
              <button
                type="button"
                onClick={onEditIdentity}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Edit3 className="h-3 w-3" />
                <span>Ubah Identitas</span>
              </button>
            </div>
            <ul className="mt-2.5 space-y-1 text-sm text-slate-700">
              {identity.members.map((m, idx) => (
                <li key={idx} className="flex items-center justify-between gap-3">
                  <span>
                    {identity.workMode === 'group' ? `${idx + 1}. ` : ''}
                    {m.name}
                  </span>
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    No. Urut {m.absen}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* Security Notice */}
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs leading-relaxed text-amber-900">
            <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
            <span>
              Pengawasan ujian otomatis aktif setelah Anda menekan tombol mulai (anti-screenshot, watermark identitas, blokir cetak/salin, serta{' '}
              {maxViolations === 0
                ? 'tanpa toleransi peringatan — pelanggaran pertama langsung submit otomatis'
                : `batas maksimal ${maxViolations} kali peringatan pindah tab/split-screen`}
              ).
            </span>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700"
            >
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={starting || isOutsideSchedule}
            onClick={onStartQuiz}
            className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <span>
              {starting
                ? 'Memulai Sesi Ujian...'
                : currentScheduleStatus === 'upcoming'
                ? 'Belum Masuk Jadwal Akses'
                : currentScheduleStatus === 'closed'
                ? 'Jadwal Akses Telah Berakhir'
                : 'Mulai Mengerjakan Soal'}
            </span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
