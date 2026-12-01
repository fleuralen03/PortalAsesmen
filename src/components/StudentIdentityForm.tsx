import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, LogOut, Plus, Trash2, User, Users } from 'lucide-react';
import {
  getQuizSessionState,
  submitStudentIdentityToFirestore,
} from '../lib/firestoreQuizStore.ts';
import type { AssessmentMode, StudentIdentity, WorkMode } from '../types.ts';

const CLASS_OPTIONS = ['9A', '9B', '9C', '9D', '9E', '9F', '9G', '9H'] as const;
const ABSEN_OPTIONS = Array.from({ length: 32 }, (_, idx) => String(idx + 1));

interface MemberDraft {
  name: string;
  absen: string;
}

interface StudentIdentityFormProps {
  attemptId?: string;
  quizTitle: string;
  assessmentMode: AssessmentMode;
  totalLevels: number;
  globalDurationMinutes: number;
  loginId: string;
  initialIdentity?: StudentIdentity;
  onBackToPackages?: () => void;
  onSubmitted: () => Promise<void> | void;
  onLogout: () => Promise<void> | void;
}

export default function StudentIdentityForm({
  attemptId,
  quizTitle,
  assessmentMode,
  totalLevels,
  globalDurationMinutes,
  loginId,
  initialIdentity,
  onBackToPackages,
  onSubmitted,
  onLogout,
}: StudentIdentityFormProps) {
  const hasPrefill = Boolean(initialIdentity?.submitted && initialIdentity.members.length > 0);
  const [workMode, setWorkMode] = useState<WorkMode | null>(
    hasPrefill ? initialIdentity!.workMode : null
  );
  const [studentClass, setStudentClass] = useState(
    hasPrefill ? initialIdentity!.studentClass : ''
  );
  const [members, setMembers] = useState<MemberDraft[]>(
    hasPrefill
      ? initialIdentity!.members.map((m) => ({ name: m.name, absen: String(m.absen) }))
      : [{ name: '', absen: '' }]
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSelectMode = (mode: WorkMode) => {
    setError('');
    setWorkMode(mode);
    if (mode === 'individual') {
      setMembers((prev) => [prev[0] || { name: '', absen: '' }]);
    } else {
      setMembers((prev) => {
        if (prev.length >= 2) return prev;
        const first = prev[0] || { name: '', absen: '' };
        return [first, { name: '', absen: '' }];
      });
    }
  };

  const handleMemberChange = (index: number, field: keyof MemberDraft, value: string) => {
    setMembers((prev) =>
      prev.map((m, idx) => (idx === index ? { ...m, [field]: value } : m))
    );
  };

  const handleAddMember = () => {
    setMembers((prev) => [...prev, { name: '', absen: '' }]);
  };

  const handleRemoveMember = (index: number) => {
    if (members.length <= 2) return;
    setMembers((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!workMode) {
      setError('Silakan pilih opsi kerja Individu atau Kelompok terlebih dahulu.');
      return;
    }

    if (!studentClass) {
      setError('Silakan pilih kelas (9A – 9H).');
      return;
    }

    for (let i = 0; i < members.length; i += 1) {
      if (!members[i].name.trim()) {
        setError(
          workMode === 'group'
            ? `Nama lengkap anggota ke-${i + 1} wajib diisi.`
            : 'Nama lengkap wajib diisi.'
        );
        return;
      }
      if (!members[i].absen) {
        setError(
          workMode === 'group'
            ? `Nomor urut anggota ke-${i + 1} wajib dipilih.`
            : 'Nomor urut wajib dipilih.'
        );
        return;
      }
    }

    const activeAttemptId = attemptId || getQuizSessionState()?.attemptId;
    if (!activeAttemptId) {
      setError('Sesi peserta berakhir. Silakan login kembali.');
      return;
    }

    setSubmitting(true);
    try {
      await submitStudentIdentityToFirestore(activeAttemptId, {
        workMode,
        studentClass,
        members: members.map((m) => ({
          name: m.name.trim(),
          absen: Number(m.absen),
        })),
      });
      await onSubmitted();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal menyimpan identitas peserta. Silakan coba lagi.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 sm:py-10 flex flex-col justify-center">
      <div className="mx-auto w-full max-w-2xl">
        <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-8 shadow-xs">
          {/* Header */}
          <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">
                {assessmentMode === 'exam' ? 'Mode Ujian' : `Mode Level · ${totalLevels} Level`} ·{' '}
                {globalDurationMinutes} Menit
              </p>
              <h1 className="mt-1 font-display text-xl sm:text-2xl font-bold text-slate-900">
                {quizTitle}
              </h1>
              <p className="mt-1 text-xs font-mono text-slate-500">Username: {loginId}</p>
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

          <form onSubmit={handleSubmit} className="mt-6 space-y-6">
            {/* Step 1: Work Mode Selection */}
            <div>
              <label className="block text-sm font-bold text-slate-900">
                1. Pilih Mode Pengerjaan
              </label>
              <p className="mt-0.5 text-xs text-slate-500">
                Pilih apakah soal dikerjakan secara individu atau berkelompok.
              </p>
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => handleSelectMode('individual')}
                  className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-colors ${
                    workMode === 'individual'
                      ? 'border-blue-700 bg-blue-50/70 ring-1 ring-blue-700'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                      workMode === 'individual'
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <User className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900">Kerja Individu</div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Dikerjakan mandiri oleh 1 siswa.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectMode('group')}
                  className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-colors ${
                    workMode === 'group'
                      ? 'border-blue-700 bg-blue-50/70 ring-1 ring-blue-700'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                      workMode === 'group'
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <Users className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900">Kerja Kelompok</div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Default 2 anggota, bisa tambah anggota lain.
                    </p>
                  </div>
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700"
              >
                {error}
              </div>
            )}

            {/* Step 2: Class + Members */}
            {workMode && (
              <div className="space-y-5 border-t border-slate-100 pt-5">
                <div>
                  <label
                    htmlFor="studentClass"
                    className="block text-sm font-bold text-slate-900"
                  >
                    2. Kelas
                  </label>
                  <select
                    id="studentClass"
                    required
                    value={studentClass}
                    onChange={(e) => setStudentClass(e.target.value)}
                    className="mt-1.5 w-full sm:w-56 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/15"
                  >
                    <option value="">-- Pilih Kelas --</option>
                    {CLASS_OPTIONS.map((cls) => (
                      <option key={cls} value={cls}>
                        Kelas {cls}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-sm font-bold text-slate-900">
                      {workMode === 'group'
                        ? `3. Identitas Anggota Kelompok (${members.length} orang)`
                        : '3. Identitas Siswa'}
                    </label>
                  </div>

                  <div className="space-y-3">
                    {members.map((member, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold uppercase tracking-wide text-slate-600">
                            {workMode === 'group' ? `Anggota ${idx + 1}` : 'Data Siswa'}
                          </span>
                          {workMode === 'group' && idx >= 2 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveMember(idx)}
                              className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>Hapus</span>
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                          <div className="sm:col-span-8">
                            <label
                              htmlFor={`member-name-${idx}`}
                              className="block text-xs font-semibold text-slate-700"
                            >
                              Nama Lengkap
                            </label>
                            <input
                              id={`member-name-${idx}`}
                              type="text"
                              required
                              placeholder="Masukkan nama lengkap"
                              value={member.name}
                              onChange={(e) => handleMemberChange(idx, 'name', e.target.value)}
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/15"
                            />
                          </div>

                          <div className="sm:col-span-4">
                            <label
                              htmlFor={`member-absen-${idx}`}
                              className="block text-xs font-semibold text-slate-700"
                            >
                              Nomor Urut
                            </label>
                            <select
                              id={`member-absen-${idx}`}
                              required
                              value={member.absen}
                              onChange={(e) => handleMemberChange(idx, 'absen', e.target.value)}
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/15"
                            >
                              <option value="">-- No. Urut --</option>
                              {ABSEN_OPTIONS.map((num) => (
                                <option key={num} value={num}>
                                  {num}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {workMode === 'group' && (
                    <button
                      type="button"
                      onClick={handleAddMember}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Tambah Anggota</span>
                    </button>
                  )}
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60"
                  >
                    <span>
                      {submitting
                        ? 'Menyimpan Identitas...'
                        : 'Simpan Identitas & Lanjutkan'}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}
