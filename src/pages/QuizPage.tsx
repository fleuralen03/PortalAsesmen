import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Flag,
  Lock,
  LogOut,
  AlertCircle,
  Award,
  ZoomIn,
  ZoomOut,
  X,
  RotateCcw,
} from 'lucide-react';
import MathText from '../components/MathText.tsx';
import QuestionImage from '../components/QuestionImage.tsx';
import QuizDetailCard from '../components/QuizDetailCard.tsx';
import QuizSecurityGuard from '../components/QuizSecurityGuard.tsx';
import StudentIdentityForm from '../components/StudentIdentityForm.tsx';
import StudentQuizPicker from '../components/StudentQuizPicker.tsx';
import {
  clearQuizSessionState,
  clearSelectedQuizInSession,
  fetchQuizStateFromFirestore,
  getOrCreateDeviceId,
  getQuizSessionState,
  listActiveQuizzesWithStudentStatus,
  logoutParticipantInFirestore,
  saveStudentDraftToFirestore,
  startStudentQuizInFirestore,
  submitStudentLevelToFirestore,
  subscribeAttemptInFirestore,
  subscribeParticipantAccessInFirestore,
  switchParticipantActiveQuizInFirestore,
  type ActiveQuizWithStatus,
  type StoredQuizSession,
} from '../lib/firestoreQuizStore.ts';
import {
  QUESTION_TYPE_SHORT_LABELS,
  isQuestionAnswered,
  normalizeMultipleChoiceAnswer,
  parseIndexedAnswerMap,
  serializeIndexedAnswerMap,
} from '../lib/questionHelpers.ts';
import { shuffleWithSeed } from '../lib/shuffle.ts';
import type { QuestionPublic, QuizStateResponse, SubmitLevelResponse } from '../types.ts';

const CHOICE_KEYS = ['A', 'B', 'C', 'D', 'E'] as const;

function getShuffledChoiceEntries(q: QuestionPublic, seed: string) {
  const activeOrigKeys = CHOICE_KEYS.filter((k) => Boolean(q.options[k]));
  const shuffledOrigKeys = shuffleWithSeed(activeOrigKeys, `${seed}:q:${q.id}:opts`);
  return shuffledOrigKeys.map((origKey, idx) => ({
    displayKey: CHOICE_KEYS[idx] || origKey,
    origKey,
    text: q.options[origKey] || '',
  }));
}

function getShuffledStatements(q: QuestionPublic, seed: string) {
  const statements = q.options.statements || [];
  const indexed = statements.map((text, idx) => ({
    origIndex1Based: idx + 1,
    text,
  }));
  return {
    totalCount: statements.length,
    items: shuffleWithSeed(indexed, `${seed}:q:${q.id}:stmts`),
  };
}

function getShuffledMatchingView(q: QuestionPublic, seed: string) {
  const leftItems = q.options.leftItems || [];
  const rightMap = q.options.rightOptions || {};
  const shuffledLeft = shuffleWithSeed(
    leftItems.map((text, idx) => ({ origLeftNum: idx + 1, text })),
    `${seed}:q:${q.id}:left`
  );
  const shuffledRightRaw = shuffleWithSeed(
    Object.entries(rightMap),
    `${seed}:q:${q.id}:right`
  );
  const rightOptions = shuffledRightRaw.map(([origKey, text], idx) => ({
    displayKey: String.fromCharCode(65 + idx),
    origKey,
    text,
  }));
  const origToDisplayKey: Record<string, string> = {};
  for (const r of rightOptions) {
    origToDisplayKey[r.origKey] = r.displayKey;
  }
  return {
    leftCount: leftItems.length,
    leftItems: shuffledLeft,
    rightOptions,
    origToDisplayKey,
    rightMap,
  };
}

export default function QuizPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<QuizStateResponse | null>(null);
  const [answersByLevel, setAnswersByLevel] = useState<Record<string, Record<string, string>>>({});
  const [viewingLevel, setViewingLevel] = useState(1);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(true);
  const [timeLeft, setTimeLeft] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [levelResult, setLevelResult] = useState<SubmitLevelResponse | null>(null);
  const [autoSubmitReason, setAutoSubmitReason] = useState<string | null>(null);
  const [levelAdvanceBanner, setLevelAdvanceBanner] = useState<string | null>(null);
  const [kkmRetryBanner, setKkmRetryBanner] = useState<string | null>(null);
  const [imageZoomOpen, setImageZoomOpen] = useState(false);
  const [imageZoomScale, setImageZoomScale] = useState(1);
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [startingQuiz, setStartingQuiz] = useState(false);
  const [startError, setStartError] = useState('');
  const [authReady, setAuthReady] = useState(false);
  const [session, setSession] = useState<StoredQuizSession | null>(() => getQuizSessionState());
  const [doubtByLevel, setDoubtByLevel] = useState<Record<string, Record<string, boolean>>>({});
  const [activeQuizzes, setActiveQuizzes] = useState<ActiveQuizWithStatus[]>([]);
  const [loadingActiveQuizzes, setLoadingActiveQuizzes] = useState(false);
  const [selectingQuizId, setSelectingQuizId] = useState<string | null>(null);
  const [switchingQuiz, setSwitchingQuiz] = useState(false);
  const [switchError, setSwitchError] = useState('');
  const [violationResetToken, setViolationResetToken] = useState(0);
  const draftTimerRef = useRef<number | null>(null);
  const pendingDraftRef = useRef<{ level: number; answers: Record<string, string> } | null>(null);
  const isLoggingOutRef = useRef(false);

  useEffect(() => {
    setImageZoomOpen(false);
    setImageZoomScale(1);
  }, [currentIdx, viewingLevel, data?.attempt?.currentLevel]);

  useEffect(() => {
    if (!imageZoomOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setImageZoomOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [imageZoomOpen]);

  useEffect(() => {
    const currentSession = getQuizSessionState();
    if (!currentSession) {
      clearQuizSessionState();
      navigate('/', { replace: true });
      return;
    }
    setSession(currentSession);
    setAuthReady(true);
  }, [navigate]);

  const refreshActiveQuizzes = useCallback(
    async (targetSession: StoredQuizSession, forceRefresh = false) => {
      setLoadingActiveQuizzes(true);
      try {
        const list = await listActiveQuizzesWithStudentStatus(
          targetSession.participantId,
          targetSession.assignedQuizId,
          targetSession.credHash,
          forceRefresh
        );
        setActiveQuizzes(list);
      } catch (err) {
        setActiveQuizzes([]);
        setSwitchError(
          err instanceof Error && !err.message.startsWith('{')
            ? err.message
            : 'Gagal memuat daftar paket soal aktif. Silakan klik Segarkan Daftar.'
        );
      } finally {
        setLoadingActiveQuizzes(false);
      }
    },
    []
  );

  const loadQuizState = useCallback(async () => {
    const activeSession = getQuizSessionState();
    if (!activeSession) {
      clearQuizSessionState();
      navigate('/', { replace: true });
      return;
    }
    setSession(activeSession);

    // Step 0: Authenticated student has not chosen an active quiz package yet
    if (!activeSession.quizId || !activeSession.attemptId) {
      setData(null);
      setLevelResult(null);
      setEditingIdentity(false);
      setConfirmOpen(false);
      await refreshActiveQuizzes(activeSession);
      return;
    }

    try {
      const json = await fetchQuizStateFromFirestore(activeSession);
      setData(json);
      setCurrentIdx(0);
      setLevelResult(null);
      setAutoSubmitReason(null);
      setConfirmOpen(false);

      if (json.attempt?.status === 'in_progress') {
        const maxUnlocked =
          json.assessmentMode === 'exam' ? 1 : Math.max(1, json.attempt.currentLevel || 1);
        const nextAnswersByLevel: Record<string, Record<string, string>> = {};
        const nextDoubtByLevel: Record<string, Record<string, boolean>> = {};

        for (let lv = 1; lv <= maxUnlocked; lv++) {
          const lvKey = String(lv);
          const saved = localStorage.getItem(`quiz_ans_${json.loginId}_${json.quizId}_lv_${lv}`);
          let parsedAnswers: Record<string, string> = {};
          if (saved) {
            try {
              parsedAnswers = JSON.parse(saved) as Record<string, string>;
            } catch {
              parsedAnswers = {};
            }
          }
          const serverDraft =
            json.allLevelAnswers?.[lvKey] ||
            (lv === maxUnlocked ? json.draftAnswers : undefined) ||
            {};
          nextAnswersByLevel[lvKey] = { ...serverDraft, ...parsedAnswers };

          const savedDoubt = localStorage.getItem(
            `quiz_doubt_${json.loginId}_${json.quizId}_lv_${lv}`
          );
          let parsedDoubt: Record<string, boolean> = {};
          if (savedDoubt) {
            try {
              parsedDoubt = JSON.parse(savedDoubt) as Record<string, boolean>;
            } catch {
              parsedDoubt = {};
            }
          }
          nextDoubtByLevel[lvKey] = parsedDoubt;
        }

        setAnswersByLevel(nextAnswersByLevel);
        setDoubtByLevel(nextDoubtByLevel);
        setViewingLevel(maxUnlocked);

        if ((json.attempt.violations ?? 0) === 0) {
          localStorage.setItem(
            `quiz_violations_${json.loginId}_${json.quizId}_lv_${maxUnlocked}`,
            '0'
          );
          setViolationResetToken((n) => n + 1);
        }

        setTimeLeft(
          typeof json.attempt.remainingSeconds === 'number'
            ? json.attempt.remainingSeconds
            : (json.globalDurationMinutes || 45) * 60
        );
      }
    } catch (err) {
      if (err instanceof Error && (err.message === 'SESSION_RESET' || err.message === 'FORCE_LOGOUT')) {
        clearQuizSessionState();
        navigate('/', { replace: true });
        return;
      }
      // If selected quiz became inactive or missing, return student to the post-login package menu
      const resetSession = clearSelectedQuizInSession(activeSession);
      setSession(resetSession);
      setData(null);
      setSwitchError(
        err instanceof Error ? err.message : 'Paket soal tidak tersedia. Silakan pilih paket aktif lain.'
      );
      await refreshActiveQuizzes(resetSession);
    }
  }, [navigate, refreshActiveQuizzes]);

  useEffect(() => {
    if (authReady) {
      void loadQuizState();
    }
  }, [authReady, loadQuizState]);

  const flushPendingDraft = useCallback(() => {
    if (draftTimerRef.current) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    const pending = pendingDraftRef.current;
    if (pending && session?.attemptId) {
      pendingDraftRef.current = null;
      saveStudentDraftToFirestore(session.attemptId, pending.level, pending.answers).catch(
        () => {}
      );
    }
  }, [session]);

  const handleNavigateToQuestion = useCallback(
    (targetLevel: number, targetIdx: number) => {
      if (!data) return;
      const maxUnlocked =
        data.assessmentMode === 'exam' ? 1 : Math.max(1, data.attempt.currentLevel || 1);
      if (targetLevel < 1 || targetLevel > maxUnlocked) return;
      flushPendingDraft();
      setViewingLevel(targetLevel);
      setCurrentIdx(Math.max(0, targetIdx));
    },
    [data, flushPendingDraft]
  );

  const handleSubmitLevel = useCallback(
    async (reason?: string, timeExpired?: boolean) => {
      if (!data || !session || submitting) return;
      if (draftTimerRef.current) {
        window.clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      pendingDraftRef.current = null;
      setSubmitting(true);
      setConfirmOpen(false);
      if (reason) setAutoSubmitReason(reason);

      try {
        const lv = data.attempt.currentLevel;
        const lvKey = String(lv);
        const frontierAnswers = answersByLevel[lvKey] || {};
        const result = await submitStudentLevelToFirestore(session, {
          level: lv,
          answers: frontierAnswers,
          allLevelAnswers: answersByLevel,
          autoSubmitReason: reason || undefined,
          timeExpired: Boolean(timeExpired),
        });

        if (result.status === 'in_progress' && result.retrySameLevel) {
          const nextRetryCount =
            result.levelRetries?.[lvKey] ?? ((data.attempt.levelRetries?.[lvKey] ?? 0) + 1);
          const updatedRetries = result.levelRetries || {
            ...(data.attempt.levelRetries || {}),
            [lvKey]: nextRetryCount,
          };

          setViewingLevel(lv);
          setCurrentIdx(0);
          setLevelAdvanceBanner(null);
          setAutoSubmitReason(null);
          setKkmRetryBanner(
            `Skor Level ${lv} Anda (${result.levelScore} poin) belum mencapai batas minimal KKM (${result.minPassingScore} poin). Pengulangan level ini: ${nextRetryCount} kali. Soal dan pilihan jawaban telah diacak kembali (jawaban Anda tetap tersimpan); silakan periksa dan kerjakan ulang dengan teliti.`
          );

          try {
            const stateJson = await fetchQuizStateFromFirestore(session);
            setData(stateJson);
            if (typeof stateJson.attempt?.remainingSeconds === 'number') {
              setTimeLeft(stateJson.attempt.remainingSeconds);
            }
          } catch {
            const fallbackSeed = `${
              data.attempt.shuffleSeed?.replace(/:r\d+$/, '') ||
              `${data.loginId}:${data.quizId}:${lv}`
            }:r${nextRetryCount}`;
            setData((prev) => {
              if (!prev) return prev;
              const reshuffled = shuffleWithSeed(prev.questions, `${fallbackSeed}:questions`);
              return {
                ...prev,
                questions: reshuffled,
                questionsByLevel: {
                  ...(prev.questionsByLevel || {}),
                  [lvKey]: reshuffled,
                },
                levelShuffleSeeds: {
                  ...(prev.levelShuffleSeeds || {}),
                  [lvKey]: fallbackSeed,
                },
                draftAnswers: frontierAnswers,
                attempt: {
                  ...prev.attempt,
                  levelRetries: updatedRetries,
                  shuffleSeed: fallbackSeed,
                },
              };
            });
          }
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (result.status === 'in_progress' && result.nextLevel) {
          localStorage.removeItem(`quiz_violations_${data.loginId}_${data.quizId}_lv_${lv}`);
          setKkmRetryBanner(null);
          setLevelAdvanceBanner(
            `Skor Level ${lv} (${result.levelScore} poin) terpenuhi. Beralih ke kelompok soal Level ${result.nextLevel}. Anda tetap dapat kembali meninjau level sebelumnya melalui Navigasi Soal.`
          );
          await loadQuizState();
        } else {
          const maxLv = Math.max(3, data.totalLevels || 3);
          for (let i = 1; i <= maxLv; i++) {
            localStorage.removeItem(`quiz_ans_${data.loginId}_${data.quizId}_lv_${i}`);
            localStorage.removeItem(`quiz_doubt_${data.loginId}_${data.quizId}_lv_${i}`);
            localStorage.removeItem(`quiz_violations_${data.loginId}_${data.quizId}_lv_${i}`);
          }
          setAnswersByLevel({});
          setDoubtByLevel({});
          setViewingLevel(1);
          setLevelAdvanceBanner(null);
          setKkmRetryBanner(null);
          setLevelResult(result);
        }
      } finally {
        setSubmitting(false);
      }
    },
    [data, session, answersByLevel, submitting, loadQuizState]
  );

  // Global countdown timer across all levels (only starts after student clicks Mulai Mengerjakan)
  useEffect(() => {
    if (
      timeLeft === null ||
      levelResult ||
      data?.attempt?.status !== 'in_progress' ||
      !data?.identity?.submitted ||
      !data?.attempt?.quizStarted
    ) {
      return;
    }
    if (timeLeft <= 0) {
      void handleSubmitLevel('Waktu global pengerjaan kuis telah habis.', true);
      return;
    }
    const timer = setInterval(() => {
      setTimeLeft((t) => (t !== null && t > 0 ? t - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [timeLeft, levelResult, data, handleSubmitLevel]);

  // Real-time Firestore listener to detect Admin force-logout, force-submit, resume, or reset
  useEffect(() => {
    if (!authReady || !session || !session.attemptId || !data) {
      return;
    }
    const effectiveStatus = levelResult?.status || data.attempt.status;
    const unsubscribe = subscribeAttemptInFirestore(
      session.attemptId,
      session.sessionVersion,
      effectiveStatus,
      () => {
        void loadQuizState();
      },
      () => {
        for (const lv of [1, 2, 3]) {
          localStorage.removeItem(`quiz_ans_${data.loginId}_${data.quizId}_lv_${lv}`);
          localStorage.removeItem(`quiz_doubt_${data.loginId}_${data.quizId}_lv_${lv}`);
          localStorage.removeItem(`quiz_violations_${data.loginId}_${data.quizId}_lv_${lv}`);
        }
        clearQuizSessionState();
        navigate('/', { replace: true });
      },
      () => {
        const lv = data.attempt.currentLevel;
        localStorage.setItem(`quiz_violations_${data.loginId}_${data.quizId}_lv_${lv}`, '0');
        setData((prev) =>
          prev
            ? {
                ...prev,
                attempt: {
                  ...prev.attempt,
                  violations: 0,
                  lastViolationReason: null,
                },
              }
            : prev
        );
        setViolationResetToken((n) => n + 1);
      }
    );
    return () => unsubscribe();
  }, [authReady, session, data, levelResult, navigate, loadQuizState]);

  // Real-time Firestore listener on participant_access to detect Admin force-logout / device unlock
  useEffect(() => {
    if (!authReady || !session?.credHash) {
      return;
    }
    const expectedDeviceId = session.deviceId || getOrCreateDeviceId();
    const unsubscribe = subscribeParticipantAccessInFirestore(
      session.credHash,
      session.sessionVersion || 1,
      expectedDeviceId,
      () => {
        if (isLoggingOutRef.current) return;
        clearQuizSessionState();
        navigate('/', { replace: true });
      }
    );
    return () => unsubscribe();
  }, [authReady, session, navigate]);

  const getActiveViewLevel = () => {
    if (!data) return 1;
    if (data.assessmentMode === 'exam') return 1;
    const maxUnlocked = Math.max(1, data.attempt.currentLevel || 1);
    return Math.min(maxUnlocked, Math.max(1, viewingLevel));
  };

  const toggleDoubt = (questionId: string) => {
    const lv = getActiveViewLevel();
    const lvKey = String(lv);
    setDoubtByLevel((prev) => {
      const currentMap = { ...(prev[lvKey] || {}) };
      if (currentMap[questionId]) {
        delete currentMap[questionId];
      } else {
        currentMap[questionId] = true;
      }
      if (data) {
        try {
          localStorage.setItem(
            `quiz_doubt_${data.loginId}_${data.quizId}_lv_${lv}`,
            JSON.stringify(currentMap)
          );
        } catch {
          // ignore storage failure
        }
      }
      return {
        ...prev,
        [lvKey]: currentMap,
      };
    });
  };

  const selectAnswer = (questionId: string, value: string) => {
    const lv = getActiveViewLevel();
    const lvKey = String(lv);
    const currentLevelAnswers = answersByLevel[lvKey] || {};
    const updated = { ...currentLevelAnswers, [questionId]: value };
    setAnswersByLevel((prev) => ({
      ...prev,
      [lvKey]: updated,
    }));
    if (data && session) {
      localStorage.setItem(
        `quiz_ans_${data.loginId}_${data.quizId}_lv_${lv}`,
        JSON.stringify(updated)
      );
      if (draftTimerRef.current) {
        window.clearTimeout(draftTimerRef.current);
      }
      pendingDraftRef.current = { level: lv, answers: updated };
      draftTimerRef.current = window.setTimeout(() => {
        pendingDraftRef.current = null;
        saveStudentDraftToFirestore(session.attemptId, lv, updated).catch(() => {});
      }, 600);
    }
  };

  const toggleMultipleChoiceAnswer = (questionId: string, optionKey: string) => {
    const lvKey = String(getActiveViewLevel());
    const currentAnswers = answersByLevel[lvKey] || {};
    const current = normalizeMultipleChoiceAnswer(currentAnswers[questionId] || '')
      .split(',')
      .filter(Boolean);
    const exists = current.includes(optionKey);
    const next = exists ? current.filter((k) => k !== optionKey) : [...current, optionKey];
    selectAnswer(questionId, next.sort().join(','));
  };

  const selectIndexedSubAnswer = (
    questionId: string,
    itemIndex1Based: number,
    totalItems: number,
    value: string
  ) => {
    const lvKey = String(getActiveViewLevel());
    const currentAnswers = answersByLevel[lvKey] || {};
    const currentMap = parseIndexedAnswerMap(currentAnswers[questionId] || '');
    currentMap[String(itemIndex1Based)] = value;
    selectAnswer(questionId, serializeIndexedAnswerMap(currentMap, totalItems));
  };

  const handleLogout = async () => {
    isLoggingOutRef.current = true;
    flushPendingDraft();
    await logoutParticipantInFirestore(session);
    navigate('/', { replace: true });
  };

  const handleStartQuiz = async () => {
    if (startingQuiz || !session) return;
    setStartError('');
    setStartingQuiz(true);
    try {
      await startStudentQuizInFirestore(session.attemptId);
      await loadQuizState();
    } catch (err) {
      setStartError(
        err instanceof Error
          ? err.message
          : 'Terjadi gangguan koneksi ke server. Silakan coba lagi.'
      );
    } finally {
      setStartingQuiz(false);
    }
  };

  const handleSwitchActiveQuiz = async (targetQuizId: string) => {
    if (!session || switchingQuiz || selectingQuizId) return;
    flushPendingDraft();
    setStartError('');
    setSwitchError('');
    setSwitchingQuiz(true);
    setSelectingQuizId(targetQuizId);
    try {
      const nextSession = await switchParticipantActiveQuizInFirestore(session, targetQuizId);
      setSession(nextSession);
      setLevelResult(null);
      setKkmRetryBanner(null);
      setLevelAdvanceBanner(null);
      setAnswersByLevel({});
      setDoubtByLevel({});
      setViewingLevel(1);
      await loadQuizState();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Gagal membuka paket soal. Silakan coba lagi.';
      setStartError(msg);
      setSwitchError(msg);
    } finally {
      setSwitchingQuiz(false);
      setSelectingQuizId(null);
    }
  };

  const handleBackToPackages = () => {
    if (!session) return;
    flushPendingDraft();
    const cleared = clearSelectedQuizInSession(session);
    setSession(cleared);
    setData(null);
    setLevelResult(null);
    setEditingIdentity(false);
    setStartError('');
    setSwitchError('');
    setKkmRetryBanner(null);
    setLevelAdvanceBanner(null);
    setAnswersByLevel({});
    setDoubtByLevel({});
    setViewingLevel(1);
    void refreshActiveQuizzes(cleared, true);
  };

  // STEP 0: POST-LOGIN ACTIVE QUIZ PACKAGE MENU
  if (session && (!session.quizId || !session.attemptId)) {
    return (
      <StudentQuizPicker
        loginId={session.loginId}
        participantName={session.participantName}
        activeQuizzes={activeQuizzes}
        loading={loadingActiveQuizzes}
        selectingQuizId={selectingQuizId}
        error={switchError}
        onRefresh={() => void refreshActiveQuizzes(session, true)}
        onSelectQuiz={(quizId) => void handleSwitchActiveQuiz(quizId)}
        onLogout={handleLogout}
      />
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm font-medium text-slate-600">
        Memuat sesi kuis...
      </div>
    );
  }

  // STEP 1: POST-LOGIN IDENTITY FORM (Individu / Kelompok, Nama, No Urut 1-32, Kelas 9A-9H)
  if (data.attempt.status === 'in_progress' && (!data.identity?.submitted || editingIdentity)) {
    return (
      <StudentIdentityForm
        attemptId={session?.attemptId}
        quizTitle={data.quizTitle}
        assessmentMode={data.assessmentMode}
        totalLevels={data.totalLevels}
        globalDurationMinutes={data.globalDurationMinutes}
        loginId={data.loginId}
        initialIdentity={editingIdentity ? data.identity : undefined}
        onBackToPackages={handleBackToPackages}
        onSubmitted={async () => {
          setEditingIdentity(false);
          await loadQuizState();
        }}
        onLogout={handleLogout}
      />
    );
  }

  // STEP 2: PAKET SOAL DESCRIPTION, QUESTION COUNT & DURATION BRIEFING
  if (data.attempt.status === 'in_progress' && data.identity?.submitted && !data.attempt.quizStarted) {
    return (
      <QuizDetailCard
        loginId={data.loginId}
        quizTitle={data.quizTitle}
        quizDescription={data.quizDescription || ''}
        assessmentMode={data.assessmentMode}
        totalLevels={data.totalLevels}
        globalDurationMinutes={data.globalDurationMinutes}
        maxViolations={data.maxViolations ?? 2}
        accessStartAt={data.accessStartAt}
        accessEndAt={data.accessEndAt}
        totalQuestions={data.totalQuestions ?? 0}
        levelQuestionCounts={data.levelQuestionCounts || {}}
        levelConfigs={data.levelConfigs || []}
        identity={data.identity}
        starting={startingQuiz}
        error={startError}
        onBackToPackages={handleBackToPackages}
        onEditIdentity={() => setEditingIdentity(true)}
        onStartQuiz={handleStartQuiz}
        onLogout={handleLogout}
      />
    );
  }

  const identityMembersLabel =
    data.identity?.submitted && data.identity.members.length > 0
      ? data.identity.members.map((m) => `${m.name} (${m.absen})`).join(', ')
      : data.participantName;

  const isExamMode = (levelResult?.assessmentMode || data.assessmentMode) === 'exam';
  const currentLevelRetries =
    (levelResult?.levelRetries || data.attempt.levelRetries || {})[
      String(data.attempt.currentLevel)
    ] ?? 0;

  // LEVEL TRANSITION / COMPLETED / STOPPED VIEW
  if (levelResult || data.attempt.status !== 'in_progress') {
    const status = levelResult?.status || data.attempt.status;
    const totalScore = levelResult?.totalScore ?? data.attempt.totalScore;
    const nextLevel = levelResult?.nextLevel;
    const levelScore = levelResult?.levelScore ?? 0;

    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-8 text-center shadow-xs">
          {autoSubmitReason && (
            <div className="mb-5 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3.5 text-left text-sm font-medium text-red-700">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{autoSubmitReason}</span>
            </div>
          )}

          {status === 'in_progress' && nextLevel ? (
            <>
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <h2 className="font-display text-2xl font-bold text-slate-900">
                Selamat! Anda Lolos Level {data.attempt.currentLevel}
              </h2>
              <p className="mt-2 text-sm text-slate-600">
                Skor Level {data.attempt.currentLevel}:{' '}
                <strong className="font-mono text-slate-900 tabular-nums">{levelScore}</strong>{' '}
                poin (batas minimal {levelResult?.minPassingScore ?? 0} poin).
              </p>
              <button
                type="button"
                onClick={loadQuizState}
                className="mt-6 w-full rounded-lg bg-blue-700 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-800"
              >
                Lanjut ke Level {nextLevel}
              </button>
            </>
          ) : status === 'stopped_at_level' ? (
            <>
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                <AlertCircle className="h-6 w-6" />
              </div>
              <h2 className="font-display text-2xl font-bold text-slate-900">
                Kuis Berhenti di Level {data.attempt.currentLevel}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Skor Level {data.attempt.currentLevel} Anda ({levelScore} poin) belum memenuhi ambang batas minimal ({levelResult?.minPassingScore ?? 0} poin) untuk melanjutkan ke level berikutnya.
              </p>
              {!isExamMode && totalScore !== null && (
                <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-5">
                  <p className="text-xs font-medium text-slate-500">Total Skor Akhir</p>
                  <p className="mt-1 font-mono text-4xl font-bold text-slate-900 tabular-nums">
                    {totalScore}
                  </p>
                </div>
              )}
              <div className="mt-6 space-y-2.5">
                <button
                  type="button"
                  onClick={handleBackToPackages}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  <span>Kembali ke Daftar Paket Soal</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Keluar dari Sesi</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
                <Award className="h-6 w-6" />
              </div>
              <h2 className="font-display text-2xl font-bold text-slate-900">
                {isExamMode ? 'Ujian Selesai!' : 'Kuis Selesai!'}
              </h2>
              <p className="mt-2 text-sm text-slate-600">
                Terima kasih, <strong className="text-slate-900">{identityMembersLabel}</strong>
                {data.identity?.studentClass ? ` · Kelas ${data.identity.studentClass}` : ''} ({data.loginId}). Semua jawaban Anda telah tersimpan.
              </p>
              {!isExamMode && totalScore !== null && (
                <div className="mt-6 rounded-xl border border-blue-200 bg-blue-50/70 p-5">
                  <p className="text-xs font-medium text-blue-800">Total Skor Akhir Anda</p>
                  <p className="mt-1 font-mono text-4xl font-bold text-blue-900 tabular-nums">
                    {totalScore}
                  </p>
                </div>
              )}
              <div className="mt-6 space-y-2.5">
                <button
                  type="button"
                  onClick={handleBackToPackages}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  <span>Kembali ke Daftar Paket Soal</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Keluar ke Beranda</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  // ACTIVE QUIZ WORKSPACE WITH SECURITY GUARD
  const highestUnlockedLevel = isExamMode ? 1 : Math.max(1, data.attempt.currentLevel || 1);
  const activeViewLevel = isExamMode
    ? 1
    : Math.min(highestUnlockedLevel, Math.max(1, viewingLevel));
  const isMultiLevel = !isExamMode && (data.totalLevels || 1) > 1;
  const isReviewingPreviousLevel = isMultiLevel && activeViewLevel < highestUnlockedLevel;

  const questionsByLevelMap: Record<string, QuestionPublic[]> =
    data.questionsByLevel && Object.keys(data.questionsByLevel).length > 0
      ? data.questionsByLevel
      : { [String(highestUnlockedLevel)]: data.questions || [] };

  const questions =
    questionsByLevelMap[String(activeViewLevel)] ||
    (activeViewLevel === highestUnlockedLevel ? data.questions || [] : []);
  const safeCurrentIdx = questions.length > 0 ? Math.min(currentIdx, questions.length - 1) : 0;
  const currentQ = questions[safeCurrentIdx];

  const answers = answersByLevel[String(activeViewLevel)] || {};
  const doubtMap = doubtByLevel[String(activeViewLevel)] || {};
  const activeShuffleSeed =
    data.levelShuffleSeeds?.[String(activeViewLevel)] ||
    data.attempt.shuffleSeed ||
    `${data.loginId}:${data.quizId}:${activeViewLevel}`;
  const viewingLevelConfig =
    data.levelConfigs?.find((c) => c.level === activeViewLevel) ||
    (activeViewLevel === highestUnlockedLevel ? data.levelConfig : undefined);

  const frontierQuestions =
    questionsByLevelMap[String(highestUnlockedLevel)] || data.questions || [];
  const frontierAnswers = answersByLevel[String(highestUnlockedLevel)] || {};
  const frontierDoubts = doubtByLevel[String(highestUnlockedLevel)] || {};
  const frontierAnsweredCount = frontierQuestions.filter((q) =>
    isQuestionAnswered(q, frontierAnswers[q.id])
  ).length;
  const frontierDoubtCount = frontierQuestions.filter((q) =>
    Boolean(frontierDoubts[q.id])
  ).length;

  let totalUnlockedQuestions = 0;
  let totalUnlockedAnswered = 0;
  let totalUnlockedDoubt = 0;
  for (let lv = 1; lv <= highestUnlockedLevel; lv++) {
    const lvQs =
      questionsByLevelMap[String(lv)] ||
      (lv === highestUnlockedLevel ? data.questions || [] : []);
    const lvAns = answersByLevel[String(lv)] || {};
    const lvDoubt = doubtByLevel[String(lv)] || {};
    totalUnlockedQuestions += lvQs.length;
    totalUnlockedAnswered += lvQs.filter((q) => isQuestionAnswered(q, lvAns[q.id])).length;
    totalUnlockedDoubt += lvQs.filter((q) => Boolean(lvDoubt[q.id])).length;
  }

  const minutes = timeLeft !== null ? Math.floor(timeLeft / 60) : 0;
  const seconds = timeLeft !== null ? timeLeft % 60 : 0;
  const isCurrentDoubt = currentQ ? Boolean(doubtMap[currentQ.id]) : false;
  const isCriticalTime = timeLeft !== null && timeLeft <= 120;

  const renderQuestionNavigator = () => {
    if (!isMultiLevel) {
      return (
        <>
          <div className="grid grid-cols-5 gap-2">
            {questions.map((q, idx) => {
              const isAnswered = isQuestionAnswered(q, answers[q.id]);
              const isDoubt = Boolean(doubtMap[q.id]);
              const isCurrent = idx === safeCurrentIdx;
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => handleNavigateToQuestion(activeViewLevel, idx)}
                  className={`relative h-10 rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors ${
                    isCurrent
                      ? 'border-blue-700 bg-blue-700 text-white'
                      : isDoubt
                      ? 'border-amber-400 bg-amber-100 text-amber-900 hover:bg-amber-200'
                      : isAnswered
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {idx + 1}
                  {isDoubt && isCurrent && (
                    <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full border border-white bg-amber-400" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="mt-3.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-emerald-300 bg-emerald-50" />
              Terjawab
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-amber-400 bg-amber-100" />
              Ragu-ragu ({totalUnlockedDoubt})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-slate-200 bg-white" />
              Belum
            </span>
          </div>
        </>
      );
    }

    const levelNumbers = Array.from({ length: data.totalLevels || 1 }, (_, i) => i + 1);

    return (
      <>
        <div className="space-y-3">
          {levelNumbers.map((lv) => {
            const lvKey = String(lv);
            const isUnlocked = lv <= highestUnlockedLevel;
            const isViewingLv = lv === activeViewLevel;
            const isFrontierLv = lv === highestUnlockedLevel;
            const lvConfig = data.levelConfigs?.find((c) => c.level === lv);

            if (!isUnlocked) {
              const lockedCount = data.levelQuestionCounts?.[lvKey] ?? 0;
              return (
                <div
                  key={lv}
                  className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-3 py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                      <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span>Level {lv}</span>
                      {lvConfig?.title && (
                        <span className="hidden sm:inline font-normal text-slate-400">
                          · {lvConfig.title}
                        </span>
                      )}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {lockedCount} soal
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Terkunci · Selesaikan Level {lv - 1} untuk membuka
                  </p>
                </div>
              );
            }

            const lvQuestions =
              questionsByLevelMap[lvKey] ||
              (lv === highestUnlockedLevel ? data.questions || [] : []);
            const lvAnswers = answersByLevel[lvKey] || {};
            const lvDoubts = doubtByLevel[lvKey] || {};
            const lvAnsweredCount = lvQuestions.filter((q) =>
              isQuestionAnswered(q, lvAnswers[q.id])
            ).length;

            return (
              <div
                key={lv}
                className={`rounded-lg border p-2.5 transition-colors ${
                  isViewingLv
                    ? 'border-blue-300 bg-blue-50/40'
                    : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleNavigateToQuestion(lv, 0)}
                  className="mb-2 flex w-full items-center justify-between gap-2 text-left"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`text-xs font-bold ${
                        isViewingLv ? 'text-blue-800' : 'text-slate-700'
                      }`}
                    >
                      Level {lv}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        isFrontierLv
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {isFrontierLv ? 'Aktif' : 'Terbuka'}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] font-medium text-slate-600 tabular-nums">
                    {lvAnsweredCount}/{lvQuestions.length} terjawab
                  </span>
                </button>

                {lvQuestions.length > 0 ? (
                  <div className="grid grid-cols-5 gap-2">
                    {lvQuestions.map((q, idx) => {
                      const isAnswered = isQuestionAnswered(q, lvAnswers[q.id]);
                      const isDoubt = Boolean(lvDoubts[q.id]);
                      const isCurrent = isViewingLv && idx === safeCurrentIdx;
                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => handleNavigateToQuestion(lv, idx)}
                          className={`relative h-10 rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors ${
                            isCurrent
                              ? 'border-blue-700 bg-blue-700 text-white'
                              : isDoubt
                              ? 'border-amber-400 bg-amber-100 text-amber-900 hover:bg-amber-200'
                              : isAnswered
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {idx + 1}
                          {isDoubt && isCurrent && (
                            <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full border border-white bg-amber-400" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500">Belum ada soal pada level ini.</p>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-3.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded border border-emerald-300 bg-emerald-50" />
            Terjawab
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded border border-amber-400 bg-amber-100" />
            Ragu-ragu ({totalUnlockedDoubt})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded border border-slate-200 bg-white" />
            Belum
          </span>
        </div>
      </>
    );
  };

  return (
    <QuizSecurityGuard
      quizKey={`${data.loginId}_${data.quizId}_lv_${highestUnlockedLevel}`}
      attemptId={session?.attemptId}
      watermarkText={`${data.loginId} · ${identityMembersLabel}${
        data.identity?.studentClass ? ` (${data.identity.studentClass})` : ''
      }`}
      isActive={data.attempt.status === 'in_progress' && !levelResult}
      maxViolations={data.maxViolations ?? 2}
      serverViolations={data.attempt.violations ?? 0}
      violationResetToken={violationResetToken}
      onAutoSubmit={(reason) => handleSubmitLevel(reason)}
    >
      <div className="min-h-screen bg-slate-50 px-3 py-3 sm:px-6 sm:py-6 md:py-8">
        <div className="mx-auto max-w-5xl space-y-3.5 sm:space-y-6">
          {levelAdvanceBanner && (
            <div
              role="status"
              className="flex items-start sm:items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm leading-relaxed font-medium text-emerald-800"
            >
              <div className="flex items-start sm:items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" />
                <span>{levelAdvanceBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setLevelAdvanceBanner(null)}
                className="text-xs underline shrink-0"
              >
                Tutup
              </button>
            </div>
          )}

          {kkmRetryBanner && (
            <div
              role="alert"
              className="flex items-start sm:items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-sm leading-relaxed font-medium text-amber-900"
            >
              <div className="flex items-start sm:items-center gap-2.5">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0 text-amber-700" />
                <span>{kkmRetryBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setKkmRetryBanner(null)}
                className="text-xs underline shrink-0"
              >
                Tutup
              </button>
            </div>
          )}

          {/* Exam Header Bar (sticky on mobile so countdown stays visible while scrolling) */}
          <header className="sticky top-2 z-30 lg:static flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 sm:px-5 sm:py-4 shadow-xs lg:shadow-none">
            <div className="min-w-0">
              <h1 className="truncate font-display text-sm sm:text-lg font-bold text-slate-900">
                {data.quizTitle}
              </h1>
              <p className="mt-0.5 truncate text-xs sm:text-sm text-slate-600">
                {isExamMode ? (
                  <>
                    <span className="font-semibold text-blue-700">Mode Ujian</span>
                    <span> · </span>
                    <span className="font-mono">{questions.length} Soal</span>
                    <span> · </span>
                    <span className="font-mono">{data.globalDurationMinutes} mnt</span>
                    {data.identity?.studentClass && (
                      <>
                        <span> · </span>
                        <span className="font-medium text-slate-700">
                          {data.identity.workMode === 'group' ? 'Kelompok' : 'Individu'}{' '}
                          {data.identity.studentClass}
                        </span>
                      </>
                    )}
                    <span className="hidden sm:inline"> · </span>
                    <span className="hidden sm:inline font-mono">{data.loginId}</span>
                  </>
                ) : (
                  <>
                    <span className="font-semibold text-blue-700">
                      Level {activeViewLevel}/{data.totalLevels}
                      {isReviewingPreviousLevel ? ' (Tinjau Ulang)' : ''}
                    </span>
                    {viewingLevelConfig?.title ? ` · ${viewingLevelConfig.title}` : ''}
                    <span> · </span>
                    <span className="font-mono">{questions.length} Soal</span>
                    <span> · </span>
                    <span className="font-mono">{data.globalDurationMinutes} mnt</span>
                    {data.identity?.studentClass && (
                      <>
                        <span> · </span>
                        <span className="font-medium text-slate-700">
                          {data.identity.workMode === 'group' ? 'Kelompok' : 'Individu'}{' '}
                          {data.identity.studentClass}
                        </span>
                      </>
                    )}
                    <span className="hidden sm:inline"> · </span>
                    <span className="hidden sm:inline font-mono">{data.loginId}</span>
                  </>
                )}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div
                className={`flex items-center gap-1.5 sm:gap-2 rounded-lg border px-2.5 py-1.5 sm:px-3.5 sm:py-2 font-mono text-sm sm:text-base font-bold tabular-nums ${
                  isCriticalTime
                    ? 'border-red-200 bg-red-50 text-red-700'
                    : 'border-slate-200 bg-slate-50 text-slate-900'
                }`}
              >
                <Clock className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>
                  {String(minutes).padStart(2, '0')}:{String(seconds).padStart(2, '0')}
                </span>
              </div>
            </div>
          </header>

          {/* Reviewing Previous Level Banner */}
          {isReviewingPreviousLevel && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 sm:px-4 sm:py-3 text-xs sm:text-sm text-blue-900">
              <div className="flex items-center gap-2">
                <ArrowLeft className="h-4 w-4 shrink-0 text-blue-700" />
                <span>
                  Sedang meninjau <strong>Level {activeViewLevel}</strong>. Perubahan jawaban akan tersimpan otomatis.
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleNavigateToQuestion(highestUnlockedLevel, 0)}
                className="shrink-0 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
              >
                Kembali ke Level {highestUnlockedLevel}
              </button>
            </div>
          )}

          {/* Mobile 5-Column Per-Level Question Navigator */}
          {totalUnlockedQuestions > 0 && (
            <div className="lg:hidden rounded-xl border border-slate-200 bg-white px-3.5 py-3">
              <button
                type="button"
                onClick={() => setMobileNavOpen((prev) => !prev)}
                aria-expanded={mobileNavOpen}
                className="flex w-full items-center justify-between gap-2 text-left"
              >
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-slate-800">
                    {isMultiLevel ? 'Navigasi Soal per Level' : 'Navigasi Soal'}
                  </span>
                  <div className="mt-0.5 flex items-center gap-2.5 font-mono text-[11px] tabular-nums">
                    <span className="text-slate-500">
                      {totalUnlockedAnswered}/{totalUnlockedQuestions} terjawab
                    </span>
                    {totalUnlockedDoubt > 0 && (
                      <span className="font-semibold text-amber-700">
                        {totalUnlockedDoubt} ragu
                      </span>
                    )}
                  </div>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
                  <span>{mobileNavOpen ? 'Tutup' : 'Buka'}</span>
                  {mobileNavOpen ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </span>
              </button>
              {mobileNavOpen && <div className="mt-3">{renderQuestionNavigator()}</div>}
            </div>
          )}

          {currentQ ? (
            <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-12 items-start">
              {/* Left / Main Question Stage */}
              <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-4 sm:p-6 md:p-7">
                <div className="mb-4 sm:mb-5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 text-xs font-medium text-slate-500">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tabular-nums">
                      {isMultiLevel ? `Level ${activeViewLevel} · ` : ''}
                      Soal {safeCurrentIdx + 1} dari {questions.length} ·{' '}
                      <span className="font-semibold text-blue-700">
                        {QUESTION_TYPE_SHORT_LABELS[currentQ.questionType]}
                      </span>
                    </span>
                    {isCurrentDoubt && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                        <Flag className="h-3 w-3" />
                        <span>Ragu-ragu</span>
                      </span>
                    )}
                  </div>
                  <span className="font-mono tabular-nums">Bobot: {currentQ.points} poin</span>
                </div>

                <MathText
                  text={currentQ.questionText}
                  className="mb-4 sm:mb-5 text-[15px] sm:text-lg font-medium leading-[1.65] text-slate-900"
                />

                {currentQ.imageUrl && (
                  <div
                    className={`${
                      currentQ.questionTextAfter?.trim() ? 'mb-4 sm:mb-5' : 'mb-5'
                    } overflow-hidden rounded-lg border border-slate-200 bg-white p-2 sm:p-3`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setImageZoomScale(1);
                        setImageZoomOpen(true);
                      }}
                      className="group relative block w-full cursor-zoom-in focus:outline-none"
                      aria-label="Perbesar gambar soal"
                    >
                      <QuestionImage
                        src={currentQ.imageUrl}
                        alt={`Ilustrasi soal nomor ${safeCurrentIdx + 1}`}
                        showErrorHint
                        className="mx-auto max-h-56 sm:max-h-72 object-contain"
                      />
                    </button>
                    <div className="mt-2 flex items-center justify-end border-t border-slate-100 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setImageZoomScale(1);
                          setImageZoomOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <ZoomIn className="h-3.5 w-3.5 text-blue-700" />
                        <span>Perbesar Gambar</span>
                      </button>
                    </div>
                  </div>
                )}

                {currentQ.questionTextAfter && currentQ.questionTextAfter.trim() && (
                  <MathText
                    text={currentQ.questionTextAfter}
                    className="mb-5 text-[15px] sm:text-lg font-medium leading-[1.65] text-slate-900"
                  />
                )}

                {/* 1. Single Choice */}
                {currentQ.questionType === 'single_choice' && (
                  <div className="space-y-2.5 sm:space-y-3">
                    {getShuffledChoiceEntries(
                      currentQ,
                      activeShuffleSeed
                    ).map(({ displayKey, origKey, text }) => {
                      const isSelected = answers[currentQ.id] === origKey;
                      return (
                        <button
                          key={origKey}
                          type="button"
                          onClick={() => selectAnswer(currentQ.id, origKey)}
                          className={`flex min-h-[52px] w-full items-start gap-3 sm:gap-3.5 rounded-xl border p-3.5 sm:p-4 text-left transition-colors ${
                            isSelected
                              ? 'border-blue-700 bg-blue-50/70 ring-1 ring-blue-700'
                              : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <span
                            className={`flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold ${
                              isSelected
                                ? 'bg-blue-700 text-white'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {displayKey}
                          </span>
                          <MathText
                            text={text}
                            className="pt-0.5 text-[15px] sm:text-base leading-relaxed text-slate-800"
                          />
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 2. Multiple Choice (>1 Answer) */}
                {currentQ.questionType === 'multiple_choice' && (
                  <div className="space-y-2.5 sm:space-y-3">
                    <p className="text-xs sm:text-sm font-medium text-blue-700">
                      Pilih lebih dari satu jawaban yang benar.
                    </p>
                    {getShuffledChoiceEntries(
                      currentQ,
                      activeShuffleSeed
                    ).map(({ displayKey, origKey, text }) => {
                      const selectedKeys = normalizeMultipleChoiceAnswer(answers[currentQ.id] || '')
                        .split(',')
                        .filter(Boolean);
                      const isSelected = selectedKeys.includes(origKey);
                      return (
                        <button
                          key={origKey}
                          type="button"
                          onClick={() => toggleMultipleChoiceAnswer(currentQ.id, origKey)}
                          className={`flex min-h-[52px] w-full items-start gap-3 sm:gap-3.5 rounded-xl border p-3.5 sm:p-4 text-left transition-colors ${
                            isSelected
                              ? 'border-blue-700 bg-blue-50/70 ring-1 ring-blue-700'
                              : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <span
                            className={`flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-bold ${
                              isSelected
                                ? 'border-blue-700 bg-blue-700 text-white'
                                : 'border-slate-300 bg-white text-slate-700'
                            }`}
                          >
                            {isSelected ? <Check className="h-4 w-4" /> : displayKey}
                          </span>
                          <div className="flex-1 pt-0.5 text-[15px] sm:text-base leading-relaxed text-slate-800">
                            <span className="mr-2 font-mono text-xs font-bold text-slate-500">
                              {displayKey}.
                            </span>
                            <MathText text={text} className="inline" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 3. True/False Statements */}
                {currentQ.questionType === 'true_false_statements' && (() => {
                  const tfView = getShuffledStatements(
                    currentQ,
                    activeShuffleSeed
                  );
                  const tfMap = parseIndexedAnswerMap(answers[currentQ.id] || '');
                  return (
                    <div className="space-y-3">
                      <p className="text-xs sm:text-sm font-medium text-blue-700">
                        Tentukan Benar atau Salah untuk setiap pernyataan berikut.
                      </p>
                      <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                        {tfView.items.map((stmtItem, visualIdx) => {
                          const currentVal = tfMap[String(stmtItem.origIndex1Based)] || '';
                          return (
                            <div
                              key={stmtItem.origIndex1Based}
                              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 sm:p-4"
                            >
                              <div className="flex items-start gap-2.5 text-[15px] sm:text-base leading-relaxed text-slate-800">
                                <span className="font-mono text-xs font-bold text-slate-500 mt-1 shrink-0">
                                  {visualIdx + 1}.
                                </span>
                                <MathText text={stmtItem.text} />
                              </div>
                              <div className="grid grid-cols-2 sm:flex items-center gap-2 shrink-0 w-full sm:w-auto">
                                {(['B', 'S'] as const).map((tf) => {
                                  const active = currentVal === tf;
                                  return (
                                    <button
                                      key={tf}
                                      type="button"
                                      onClick={() =>
                                        selectIndexedSubAnswer(
                                          currentQ.id,
                                          stmtItem.origIndex1Based,
                                          tfView.totalCount,
                                          tf
                                        )
                                      }
                                      className={`min-h-[42px] sm:min-h-0 rounded-lg border px-4 py-2 sm:py-1.5 text-sm sm:text-xs font-semibold transition-colors ${
                                        active
                                          ? 'border-blue-700 bg-blue-700 text-white'
                                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      {tf === 'B' ? 'Benar' : 'Salah'}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {/* 4. Matching (Menjodohkan) */}
                {currentQ.questionType === 'matching' && (() => {
                  const matchView = getShuffledMatchingView(
                    currentQ,
                    activeShuffleSeed
                  );
                  const matchMap = parseIndexedAnswerMap(answers[currentQ.id] || '');
                  return (
                    <div className="space-y-3.5 sm:space-y-4">
                      <p className="text-xs sm:text-sm font-medium text-blue-700">
                        Pilih huruf pasangan (A, B, C, ...) yang sesuai untuk setiap item di sebelah kiri.
                      </p>

                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 sm:p-4 space-y-2.5">
                        <p className="text-xs font-semibold text-slate-600">
                          Pilihan Pasangan (Kolom Kanan):
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {matchView.rightOptions.map((rOpt) => (
                            <div
                              key={rOpt.origKey}
                              className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800"
                            >
                              <span className="font-mono font-bold text-blue-700 shrink-0">
                                {rOpt.displayKey}.
                              </span>
                              <MathText text={rOpt.text} />
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                        {matchView.leftItems.map((leftItem, visualIdx) => {
                          const chosenOrigRight = matchMap[String(leftItem.origLeftNum)] || '';
                          const chosenDisplayLetter = chosenOrigRight
                            ? matchView.origToDisplayKey[chosenOrigRight] || chosenOrigRight
                            : '';
                          const chosenRightText = chosenOrigRight
                            ? matchView.rightMap[chosenOrigRight] || ''
                            : '';
                          return (
                            <div
                              key={leftItem.origLeftNum}
                              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 sm:p-4"
                            >
                              <div className="space-y-1">
                                <div className="flex items-start gap-2.5 text-[15px] sm:text-base leading-relaxed text-slate-800">
                                  <span className="font-mono text-xs font-bold text-slate-500 mt-1 shrink-0">
                                    {visualIdx + 1}.
                                  </span>
                                  <MathText text={leftItem.text} />
                                </div>
                                {chosenRightText && (
                                  <div className="pl-5 text-xs text-blue-800 flex items-start gap-1.5">
                                    <span className="font-semibold shrink-0">
                                      Dipilih ({chosenDisplayLetter}):
                                    </span>
                                    <MathText text={chosenRightText} className="inline" />
                                  </div>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 shrink-0 pl-5 sm:pl-0">
                                {matchView.rightOptions.map((rOpt) => {
                                  const active = chosenOrigRight === rOpt.origKey;
                                  return (
                                    <button
                                      key={rOpt.origKey}
                                      type="button"
                                      onClick={() =>
                                        selectIndexedSubAnswer(
                                          currentQ.id,
                                          leftItem.origLeftNum,
                                          matchView.leftCount,
                                          rOpt.origKey
                                        )
                                      }
                                      className={`h-10 w-10 sm:h-9 sm:w-9 rounded-lg border font-mono text-sm sm:text-xs font-bold transition-colors ${
                                        active
                                          ? 'border-blue-700 bg-blue-700 text-white'
                                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      {rOpt.displayKey}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                <div className="mt-6 sm:mt-8 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 border-t border-slate-100 pt-4 sm:pt-5">
                  <button
                    type="button"
                    disabled={safeCurrentIdx === 0 && (!isMultiLevel || activeViewLevel <= 1)}
                    onClick={() => {
                      if (safeCurrentIdx > 0) {
                        setCurrentIdx(safeCurrentIdx - 1);
                      } else if (isMultiLevel && activeViewLevel > 1) {
                        const prevLv = activeViewLevel - 1;
                        const prevQs = questionsByLevelMap[String(prevLv)] || [];
                        handleNavigateToQuestion(prevLv, Math.max(0, prevQs.length - 1));
                      }
                    }}
                    className="inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 sm:py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    <span>
                      {safeCurrentIdx === 0 && isMultiLevel && activeViewLevel > 1
                        ? `Level ${activeViewLevel - 1}`
                        : 'Sebelumnya'}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={isCurrentDoubt}
                    onClick={() => toggleDoubt(currentQ.id)}
                    className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-4 py-2.5 sm:py-2 text-sm font-semibold transition-colors whitespace-nowrap ${
                      isCurrentDoubt
                        ? 'border-amber-500 bg-amber-500 text-white hover:bg-amber-600'
                        : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                    }`}
                  >
                    <Flag className="h-4 w-4" />
                    <span>{isCurrentDoubt ? 'Ragu-ragu ✓' : 'Ragu-ragu'}</span>
                  </button>

                  {safeCurrentIdx < questions.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => setCurrentIdx(safeCurrentIdx + 1)}
                      className="inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2.5 sm:py-2 text-sm font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
                    >
                      <span>Lanjut Berikutnya</span>
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  ) : isReviewingPreviousLevel ? (
                    <button
                      type="button"
                      onClick={() => handleNavigateToQuestion(activeViewLevel + 1, 0)}
                      className="inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2.5 sm:py-2 text-sm font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
                    >
                      <span>Lanjut Level {activeViewLevel + 1}</span>
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  ) : !isExamMode && highestUnlockedLevel < (data.totalLevels || 1) ? (
                    <button
                      type="button"
                      onClick={() => setConfirmOpen(true)}
                      disabled={submitting}
                      className="inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-5 py-2.5 sm:py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <span>
                        {submitting ? 'Mengirim...' : `Lanjut Level ${highestUnlockedLevel + 1}`}
                      </span>
                      {!submitting && <ChevronRight className="h-4 w-4" />}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmOpen(true)}
                      disabled={submitting}
                      className="inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center rounded-lg bg-emerald-700 px-5 py-2.5 sm:py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      {submitting ? 'Mengirim...' : 'Kumpulkan Jawaban'}
                    </button>
                  )}
                </div>
              </div>

              {/* Mobile Level Info Footer (level mode only; submit button lives exclusively on the last question) */}
              {!isExamMode && (
                <div className="lg:hidden rounded-xl border border-slate-200 bg-white p-4">
                  <div className="space-y-1.5 text-xs text-slate-600">
                    <div className="flex items-center justify-between">
                      <span>Syarat lolos (KKM) Level {highestUnlockedLevel}</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {data.levelConfig?.minPassingScore ?? 0} poin
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Pengulangan Level {highestUnlockedLevel}</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {currentLevelRetries} kali
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Desktop Right Sidebar: Question Palette */}
              <aside className="hidden lg:block lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold text-slate-900">
                    {isMultiLevel ? 'Navigasi Soal per Level' : 'Navigasi Soal'}
                  </h2>
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    {totalUnlockedAnswered}/{totalUnlockedQuestions} terjawab
                  </span>
                </div>

                <div className="mt-4">{renderQuestionNavigator()}</div>

                {!isExamMode && (
                  <div className="mt-5 border-t border-slate-100 pt-4 text-xs text-slate-500 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span>Syarat lolos (KKM) Level {highestUnlockedLevel}</span>
                      <span className="font-mono font-semibold text-slate-800 tabular-nums">
                        {data.levelConfig?.minPassingScore ?? 0} poin
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Pengulangan Level {highestUnlockedLevel}</span>
                      <span className="font-mono font-semibold text-slate-800 tabular-nums">
                        {currentLevelRetries} kali
                      </span>
                    </div>
                  </div>
                )}
              </aside>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-8 sm:p-10 text-center text-sm text-slate-500">
              {isExamMode
                ? 'Belum ada soal pada ujian ini. Hubungi panitia atau admin ujian.'
                : 'Belum ada soal pada level ini. Hubungi panitia atau admin ujian.'}
            </div>
          )}
        </div>
      </div>

      {/* Image Zoom Modal */}
      {imageZoomOpen && currentQ?.imageUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigasi Zoom Gambar Soal"
          className="fixed inset-0 z-50 flex flex-col bg-slate-950/90 p-3 sm:p-5"
        >
          <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-white">
            <span className="text-xs sm:text-sm font-semibold">
              Gambar Soal {safeCurrentIdx + 1}
            </span>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => setImageZoomScale((s) => Math.max(1, Number((s - 0.5).toFixed(2))))}
                disabled={imageZoomScale <= 1}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-40"
                aria-label="Perkecil gambar"
              >
                <ZoomOut className="h-4 w-4" />
                <span className="hidden sm:inline">Perkecil</span>
              </button>
              <span className="min-w-[54px] text-center font-mono text-xs font-bold tabular-nums text-slate-200">
                {Math.round(imageZoomScale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setImageZoomScale((s) => Math.min(3, Number((s + 0.5).toFixed(2))))}
                disabled={imageZoomScale >= 3}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-40"
                aria-label="Perbesar gambar"
              >
                <ZoomIn className="h-4 w-4" />
                <span className="hidden sm:inline">Perbesar</span>
              </button>
              <button
                type="button"
                onClick={() => setImageZoomScale(1)}
                disabled={imageZoomScale === 1}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-40"
                aria-label="Reset zoom"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Reset</span>
              </button>
              <button
                type="button"
                onClick={() => setImageZoomOpen(false)}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                aria-label="Tutup tampilan zoom"
              >
                <X className="h-4 w-4" />
                <span>Tutup</span>
              </button>
            </div>
          </div>

          <div className="mx-auto mt-3 flex-1 w-full max-w-5xl overflow-auto rounded-xl border border-slate-800 bg-slate-900/80 p-3 sm:p-6">
            <div
              className={`flex min-h-full ${
                imageZoomScale === 1 ? 'items-center justify-center' : 'items-start justify-start'
              }`}
            >
              <QuestionImage
                src={currentQ.imageUrl}
                alt={`Tampilan zoom ilustrasi soal nomor ${safeCurrentIdx + 1}`}
                showErrorHint
                className={`h-auto rounded-lg bg-white object-contain transition-all duration-150 ${
                  imageZoomScale === 1
                    ? 'max-h-[75vh] w-auto max-w-full'
                    : imageZoomScale === 1.5
                    ? 'w-[150%] max-w-none'
                    : imageZoomScale === 2
                    ? 'w-[200%] max-w-none'
                    : imageZoomScale === 2.5
                    ? 'w-[250%] max-w-none'
                    : 'w-[300%] max-w-none'
                }`}
              />
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xl">
            <h3 className="font-display text-lg font-bold text-slate-900">
              {!isExamMode && highestUnlockedLevel < (data.totalLevels || 1)
                ? `Konfirmasi Lanjut Level ${highestUnlockedLevel + 1}`
                : 'Konfirmasi Pengumpulan Jawaban'}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Anda telah menjawab{' '}
              <strong className="font-mono text-slate-900 tabular-nums">
                {frontierAnsweredCount} dari {frontierQuestions.length}
              </strong>{' '}
              soal{isMultiLevel ? ` pada Level ${highestUnlockedLevel}` : ''}.
              {!isExamMode &&
                ' Jika skor belum mencapai KKM, Anda akan diarahkan kembali ke soal selama waktu pengerjaan masih tersisa.'}
            </p>
            {frontierDoubtCount > 0 && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-medium text-amber-900">
                <Flag className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                <span>
                  Masih ada <strong className="font-mono">{frontierDoubtCount}</strong> soal
                  {isMultiLevel ? ` di Level ${highestUnlockedLevel}` : ''} yang Anda tandai{' '}
                  <strong>Ragu-ragu</strong>. Pastikan sudah diperiksa kembali sebelum mengirim.
                </span>
              </div>
            )}
            <div className="mt-6 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 sm:gap-3">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Periksa Kembali
              </button>
              <button
                type="button"
                onClick={() => handleSubmitLevel()}
                disabled={submitting}
                className="min-h-[44px] rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {submitting
                  ? 'Mengirim...'
                  : !isExamMode && highestUnlockedLevel < (data.totalLevels || 1)
                  ? `Ya, Lanjut Level ${highestUnlockedLevel + 1}`
                  : 'Ya, Kumpulkan Jawaban'}
              </button>
            </div>
          </div>
        </div>
      )}
    </QuizSecurityGuard>
  );
}
