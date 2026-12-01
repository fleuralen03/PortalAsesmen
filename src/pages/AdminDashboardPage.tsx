import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Layers,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  Users,
  Edit3,
  AlertTriangle,
  ExternalLink,
  Send,
  Eye,
  X,
  Menu,
  HardDrive,
  Play,
  ShieldCheck,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import GoogleDrivePanel from '../components/GoogleDrivePanel.tsx';
import GoogleDrivePickerModal from '../components/GoogleDrivePickerModal.tsx';
import LatexHelperBar, {
  applyLatexSnippet,
  hasLatexSyntax,
  type LatexInsertMode,
} from '../components/LatexHelperBar.tsx';
import MathText from '../components/MathText.tsx';
import QuestionImage from '../components/QuestionImage.tsx';
import { adminFetch, clearAdminSessionToken } from '../lib/apiClient.ts';
import { auth, signOutFirebase } from '../lib/firebase.ts';
import {
  ALL_ACTIVE_QUIZZES_ID,
  bulkDeleteParticipantsFromFirestore,
  bulkForceLogoutParticipantsInFirestore,
  bulkForceSubmitAttemptsInFirestore,
  bulkImportQuestionsToFirestore,
  bulkMoveParticipantsQuizInFirestore,
  bulkMoveQuestionLevelInFirestore,
  bulkResetAttemptsInFirestore,
  bulkResumeAttemptsInFirestore,
  bulkUpdateQuestionPointsInFirestore,
  checkIsCurrentUserAdmin,
  createParticipantManualInFirestore,
  deleteParticipantFromFirestore,
  deleteQuestionFromFirestore,
  deleteQuizFromFirestore,
  ensureSeedDataIfEmpty,
  forceLogoutParticipantInFirestore,
  forceSubmitAttemptInFirestore,
  generateParticipantsBatchInFirestore,
  importParticipantsBatchInFirestore,
  listParticipantsForAdmin,
  listQuestionsForAdmin,
  listQuizzesWithCounts,
  listResultsForAdmin,
  resetAttemptInFirestore,
  resumeAttemptInFirestore,
  saveQuestionToFirestore,
  saveQuizToFirestore,
  toggleQuizActiveInFirestore,
  updateParticipantInFirestore,
  uploadQuestionMediaToFirestore,
} from '../lib/firestoreQuizStore.ts';
import { normalizeQuestionImageUrl } from '../lib/imageUrl.ts';
import {
  downloadParticipantTemplate,
  downloadQuestionTemplate,
  exportParticipantsToExcel,
  exportQuestions,
  exportResultsToExcel,
  getParticipantAnswerForQuestion,
  parseParticipantFile,
  parseQuestionFile,
  type QuestionExportFormat,
} from '../lib/exportHelper.ts';
import {
  QUESTION_TYPE_LABELS,
  QUESTION_TYPE_SHORT_LABELS,
  isAnswerCorrect,
  isQuestionAnswered,
  normalizeMultipleChoiceAnswer,
  parseDecimalInput,
  parseIndexedAnswerMap,
  roundDecimalScore,
  serializeIndexedAnswerMap,
} from '../lib/questionHelpers.ts';
import {
  datetimeLocalInputToIso,
  formatQuizScheduleDateTime,
  formatQuizScheduleRange,
  getQuizAccessWindowStatus,
  isoToDatetimeLocalInput,
} from '../lib/scheduleHelper.ts';
import type {
  AssessmentMode,
  LevelConfig,
  ParticipantRecord,
  QuestionFull,
  QuestionType,
  QuizOptions,
  QuizSummary,
  ResultRow,
} from '../types.ts';

type AdminTab = 'results' | 'quizzes' | 'questions' | 'participants' | 'drive';

function extractErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  try {
    const parsed = JSON.parse(err.message) as { error?: string };
    if (parsed && typeof parsed.error === 'string' && parsed.error) {
      return parsed.error;
    }
  } catch {
    // ignore non-JSON error message
  }
  return err.message || fallback;
}

export default function AdminDashboardPage() {
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const participantFileInputRef = useRef<HTMLInputElement>(null);
  const questionImageInputRef = useRef<HTMLInputElement>(null);

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState<AdminTab>('results');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [quizzes, setQuizzes] = useState<QuizSummary[]>([]);
  const [selectedQuizId, setSelectedQuizId] = useState<string>('');
  const [results, setResults] = useState<ResultRow[]>([]);
  const [questions, setQuestions] = useState<QuestionFull[]>([]);
  const [participants, setParticipants] = useState<ParticipantRecord[]>([]);

  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [loadingData, setLoadingData] = useState(false);

  // Filters
  const [resultSearch, setResultSearch] = useState('');
  const [resultStatusFilter, setResultStatusFilter] = useState<'all' | 'in_progress' | 'completed' | 'stopped_at_level'>('all');
  const [participantSearch, setParticipantSearch] = useState('');
  const [questionLevel, setQuestionLevel] = useState<number>(1);

  // Quiz Form State
  const [editingQuizId, setEditingQuizId] = useState<string | null>(null);
  const [quizTitle, setQuizTitle] = useState('');
  const [quizDesc, setQuizDesc] = useState('');
  const [quizAssessmentMode, setQuizAssessmentMode] = useState<AssessmentMode>('level');
  const [quizTotalLevels, setQuizTotalLevels] = useState(3);
  const [quizGlobalDuration, setQuizGlobalDuration] = useState(45);
  const [quizMaxViolations, setQuizMaxViolations] = useState(2);
  const [quizLevelConfigs, setQuizLevelConfigs] = useState<LevelConfig[]>([
    { level: 1, title: 'Dasar', minPassingScore: 20 },
    { level: 2, title: 'Menengah', minPassingScore: 20 },
    { level: 3, title: 'Lanjut', minPassingScore: 0 },
  ]);
  const [quizActivateNow, setQuizActivateNow] = useState(true);
  const [quizAccessStart, setQuizAccessStart] = useState('');
  const [quizAccessEnd, setQuizAccessEnd] = useState('');

  // Question Form State
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [qLevel, setQLevel] = useState<number>(1);
  const [qType, setQType] = useState<QuestionType>('single_choice');
  const [qText, setQText] = useState('');
  const [qTextAfter, setQTextAfter] = useState('');
  const [qImageUrl, setQImageUrl] = useState('');
  const [uploadingQuestionImage, setUploadingQuestionImage] = useState(false);
  const [drivePickerOpen, setDrivePickerOpen] = useState(false);
  const [qOptions, setQOptions] = useState<QuizOptions>({ A: '', B: '', C: '', D: '', E: '' });
  const [qStatements, setQStatements] = useState<string[]>(['', '', '']);
  const [qLeftItems, setQLeftItems] = useState<string[]>(['', '', '']);
  const [qRightOptions, setQRightOptions] = useState<Record<string, string>>({
    A: '',
    B: '',
    C: '',
    D: '',
  });
  const [qCorrect, setQCorrect] = useState('A');
  const [qPoints, setQPoints] = useState<string>('10');
  const [activeLatexTarget, setActiveLatexTarget] = useState<string>('qText');
  const qTextRef = useRef<HTMLTextAreaElement>(null);
  const qTextAfterRef = useRef<HTMLTextAreaElement>(null);
  const activeLatexElRef = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);

  // Participant Manual Input, Import & Generator State
  const [participantInputMode, setParticipantInputMode] = useState<'manual' | 'import' | 'batch'>('manual');
  const [participantFormQuizId, setParticipantFormQuizId] = useState<string>('');
  const [participantQuizFilter, setParticipantQuizFilter] = useState<string>('all');
  const [manualLoginId, setManualLoginId] = useState('');
  const [manualPassword, setManualPassword] = useState('');
  const [manualName, setManualName] = useState('');
  const [addingManual, setAddingManual] = useState(false);
  const [editingParticipant, setEditingParticipant] = useState<{
    id: string;
    quizId: string;
    loginId: string;
    password: string;
    name: string;
  } | null>(null);
  const [savingParticipantEdit, setSavingParticipantEdit] = useState(false);

  const [genPrefix, setGenPrefix] = useState('PESERTA');
  const [genCount, setGenCount] = useState(50);
  const [generating, setGenerating] = useState(false);
  const [exportingQuestions, setExportingQuestions] = useState(false);
  const [exportQuestionFormat, setExportQuestionFormat] = useState<QuestionExportFormat>('xlsx');
  const [importingQuestions, setImportingQuestions] = useState(false);
  const [showDocFormatHelp, setShowDocFormatHelp] = useState(false);
  const [exportingResults, setExportingResults] = useState(false);
  const [inspectResult, setInspectResult] = useState<{
    row: ResultRow;
    questions: QuestionFull[];
  } | null>(null);

  // Bulk Action Selection State
  const [selectedResultIds, setSelectedResultIds] = useState<string[]>([]);
  const [selectedParticipantIds, setSelectedParticipantIds] = useState<string[]>([]);
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [bulkQuestionPoints, setBulkQuestionPoints] = useState<string>('10');
  const [bulkQuestionTargetLevel, setBulkQuestionTargetLevel] = useState<number>(2);
  const [bulkTargetQuizId, setBulkTargetQuizId] = useState<string>('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkConfirmModal, setBulkConfirmModal] = useState<{
    kind:
      | 'results_logout'
      | 'results_submit'
      | 'participants_delete';
    title: string;
    description: string;
    confirmLabel: string;
    tone: 'slate' | 'amber' | 'red';
    ids: string[];
  } | null>(null);
  const [resetChoiceModal, setResetChoiceModal] = useState<{
    mode: 'single' | 'bulk';
    attemptIds: string[];
    label: string;
  } | null>(null);
  const [resetActionBusy, setResetActionBusy] = useState<'resume' | 'full' | null>(null);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 5000);
  }, []);

  const lastLoadedResultsQuizRef = useRef<string | null>(null);

  const loadQuizzes = useCallback(
    async (forceRefresh = false) => {
      try {
        const list = await listQuizzesWithCounts(forceRefresh);
        setQuizzes(list);
        if (list.length > 0) {
          setSelectedQuizId((prev) => {
            if (prev && list.some((q) => q.id === prev)) return prev;
            const active = list.find((q) => q.isActive);
            return active ? active.id : list[0].id;
          });
        } else {
          setSelectedQuizId('');
          setResults([]);
          setQuestions([]);
          setParticipants([]);
          lastLoadedResultsQuizRef.current = null;
        }
        return list;
      } catch (err) {
        showNotice('error', extractErrorMessage(err, 'Gagal memuat daftar paket soal.'));
        return [];
      }
    },
    [showNotice]
  );

  const loadResults = useCallback(
    async (quizId?: string) => {
      try {
        const list = await listResultsForAdmin(quizId);
        setResults(list);
        lastLoadedResultsQuizRef.current = quizId || null;
      } catch (err) {
        showNotice('error', extractErrorMessage(err, 'Gagal memuat hasil ujian.'));
      }
    },
    [showNotice]
  );

  const loadQuestions = useCallback(
    async (quizId: string, level: number, allLevels = false, forceRefresh = false) => {
      if (!quizId) return;
      try {
        const list = await listQuestionsForAdmin(quizId, level, allLevels, forceRefresh);
        setQuestions(list);
      } catch (err) {
        showNotice('error', extractErrorMessage(err, 'Gagal memuat bank soal.'));
      }
    },
    [showNotice]
  );

  const loadParticipants = useCallback(
    async (quizId?: string, forceRefresh = false) => {
      try {
        const list = await listParticipantsForAdmin(quizId, forceRefresh);
        setParticipants(list);
      } catch (err) {
        showNotice('error', extractErrorMessage(err, 'Gagal memuat daftar akun peserta.'));
      }
    },
    [showNotice]
  );

  // Auth Check & Initial Load via Firebase Auth
  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      if (!user) {
        clearAdminSessionToken();
        navigate('/admin/login', { replace: true });
        return;
      }
      try {
        const adminStatus = await checkIsCurrentUserAdmin();
        if (!active) return;
        if (!adminStatus?.isAdmin) {
          clearAdminSessionToken();
          navigate('/admin/login', { replace: true });
          return;
        }
        try {
          await ensureSeedDataIfEmpty();
        } catch (seedErr) {
          showNotice('error', extractErrorMessage(seedErr, 'Gagal memeriksa data awal kuis.'));
        }
        await loadQuizzes();
        if (active) setCheckingAuth(false);
      } catch {
        if (!active) return;
        clearAdminSessionToken();
        navigate('/admin/login', { replace: true });
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [navigate, loadQuizzes, showNotice]);

  const selectedQuizMode: AssessmentMode =
    quizzes.find((q) => q.id === selectedQuizId)?.assessmentMode || 'level';

  useEffect(() => {
    if (selectedQuizId) {
      setParticipantFormQuizId(selectedQuizId);
      setBulkTargetQuizId((prev) => prev || selectedQuizId);
    }
  }, [selectedQuizId]);

  useEffect(() => {
    setSelectedResultIds([]);
    setSelectedQuestionIds([]);
  }, [selectedQuizId]);

  useEffect(() => {
    setSelectedQuestionIds([]);
    if (!editingQuestionId) {
      setQLevel(questionLevel);
    }
    const maxLevels = quizzes.find((q) => q.id === selectedQuizId)?.totalLevels || 3;
    setBulkQuestionTargetLevel(questionLevel < maxLevels ? questionLevel + 1 : 1);
  }, [questionLevel, selectedQuizId, quizzes, editingQuestionId]);

  // Lazy-load Results only when Results or Drive tab is active and quiz selection changed
  useEffect(() => {
    if (checkingAuth || !selectedQuizId) return;
    if (activeTab !== 'results' && activeTab !== 'drive') return;
    if (lastLoadedResultsQuizRef.current === selectedQuizId) return;
    setLoadingData(true);
    loadResults(selectedQuizId).finally(() => setLoadingData(false));
  }, [checkingAuth, selectedQuizId, activeTab, loadResults]);

  // Lazy-load Questions only when Questions tab is active (uses 60s per-quiz cache for level switches)
  useEffect(() => {
    if (checkingAuth || !selectedQuizId || activeTab !== 'questions') return;
    setLoadingData(true);
    loadQuestions(selectedQuizId, questionLevel, selectedQuizMode === 'exam').finally(() =>
      setLoadingData(false)
    );
  }, [checkingAuth, selectedQuizId, activeTab, questionLevel, selectedQuizMode, loadQuestions]);

  // Lazy-load Participants only when Participants tab is active (uses 45s per-filter cache)
  useEffect(() => {
    if (checkingAuth || !selectedQuizId || activeTab !== 'participants') return;
    setLoadingData(true);
    const participantFilterParam =
      participantQuizFilter === 'all' ? undefined : participantQuizFilter || selectedQuizId;
    loadParticipants(participantFilterParam).finally(() => setLoadingData(false));
  }, [checkingAuth, selectedQuizId, activeTab, participantQuizFilter, loadParticipants]);

  const handleLogout = async () => {
    clearAdminSessionToken();
    await signOutFirebase();
    navigate('/admin/login', { replace: true });
  };

  // Quiz Actions
  const handleSaveQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    const accessStartIso = datetimeLocalInputToIso(quizAccessStart);
    const accessEndIso = datetimeLocalInputToIso(quizAccessEnd);
    if (accessStartIso && accessEndIso && new Date(accessEndIso) <= new Date(accessStartIso)) {
      showNotice('error', 'Batas akhir akses harus lebih lambat daripada waktu mulai akses.');
      return;
    }

    const effectiveLevels = quizAssessmentMode === 'exam' ? 1 : quizTotalLevels;
    const payload = {
      title: quizTitle,
      description: quizDesc,
      assessmentMode: quizAssessmentMode,
      totalLevels: effectiveLevels,
      globalDurationMinutes: quizGlobalDuration,
      maxViolations: quizMaxViolations,
      levelConfigs: quizLevelConfigs.slice(0, effectiveLevels),
      isActive: quizActivateNow,
      accessStartAt: accessStartIso,
      accessEndAt: accessEndIso,
    };

    try {
      await saveQuizToFirestore(payload, editingQuizId);
      showNotice('success', editingQuizId ? 'Kuis berhasil diperbarui.' : 'Kuis baru berhasil dibuat.');
      setEditingQuizId(null);
      setQuizTitle('');
      setQuizDesc('');
      setQuizAssessmentMode('level');
      setQuizGlobalDuration(45);
      setQuizMaxViolations(2);
      setQuizAccessStart('');
      setQuizAccessEnd('');
      await loadQuizzes();
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal menyimpan kuis.'));
    }
  };

  const handleToggleQuizActive = async (quiz: QuizSummary, nextActive: boolean) => {
    try {
      await toggleQuizActiveInFirestore(quiz.id, nextActive);
      showNotice(
        'success',
        nextActive
          ? `Paket soal "${quiz.title}" sekarang aktif untuk peserta.`
          : `Paket soal "${quiz.title}" dinonaktifkan.`
      );
      await loadQuizzes();
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal memperbarui status paket soal.'));
    }
  };

  const handleDeleteQuiz = async (id: string) => {
    try {
      await deleteQuizFromFirestore(id);
      showNotice('success', 'Kuis berhasil dihapus.');
      await loadQuizzes();
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal menghapus kuis.'));
    }
  };

  const startEditQuiz = (q: QuizSummary) => {
    setEditingQuizId(q.id);
    setQuizTitle(q.title);
    setQuizDesc(q.description);
    setQuizAssessmentMode(q.assessmentMode || 'level');
    setQuizTotalLevels(q.totalLevels);
    setQuizGlobalDuration(q.globalDurationMinutes || 45);
    setQuizMaxViolations(typeof q.maxViolations === 'number' ? q.maxViolations : 2);
    const padded = [1, 2, 3].map(
      (lv) =>
        q.levelConfigs.find((c) => c.level === lv) || {
          level: lv,
          title: `Level ${lv}`,
          minPassingScore: lv < 3 ? 20 : 0,
        }
    );
    setQuizLevelConfigs(padded);
    setQuizActivateNow(q.isActive);
    setQuizAccessStart(isoToDatetimeLocalInput(q.accessStartAt));
    setQuizAccessEnd(isoToDatetimeLocalInput(q.accessEndAt));
  };

  // Question Actions
  const resetQuestionForm = (nextType: QuestionType = 'single_choice') => {
    setEditingQuestionId(null);
    setQLevel(questionLevel);
    setQType(nextType);
    setQText('');
    setQTextAfter('');
    setQImageUrl('');
    setQOptions({ A: '', B: '', C: '', D: '', E: '' });
    setQStatements(['', '', '']);
    setQLeftItems(['', '', '']);
    setQRightOptions({ A: '', B: '', C: '', D: '' });
    setQPoints('10');
    if (nextType === 'multiple_choice') {
      setQCorrect('A,B');
    } else if (nextType === 'true_false_statements') {
      setQCorrect('1:B,2:S,3:B');
    } else if (nextType === 'matching') {
      setQCorrect('1:A,2:B,3:C');
    } else {
      setQCorrect('A');
    }
  };

  const handleQuestionTypeChange = (nextType: QuestionType) => {
    setQType(nextType);
    if (nextType === 'single_choice') {
      setQCorrect(/^[A-E]$/.test(qCorrect) ? qCorrect : 'A');
    } else if (nextType === 'multiple_choice') {
      const norm = normalizeMultipleChoiceAnswer(qCorrect);
      setQCorrect(norm || 'A,B');
    } else if (nextType === 'true_false_statements') {
      const count = qStatements.length || 3;
      const map: Record<string, string> = {};
      for (let i = 1; i <= count; i += 1) {
        map[String(i)] = i % 2 === 1 ? 'B' : 'S';
      }
      setQCorrect(serializeIndexedAnswerMap(map, count));
    } else if (nextType === 'matching') {
      const rightKeys = Object.keys(qRightOptions);
      const count = qLeftItems.length || 3;
      const map: Record<string, string> = {};
      for (let i = 1; i <= count; i += 1) {
        map[String(i)] = rightKeys[i - 1] || rightKeys[0] || 'A';
      }
      setQCorrect(serializeIndexedAnswerMap(map, count));
    }
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedQuizId) return;

    let cleanOptions: QuizOptions;
    let finalCorrectAnswer = qCorrect;

    if (qType === 'true_false_statements') {
      const oldMap = parseIndexedAnswerMap(qCorrect);
      const filteredStatements: string[] = [];
      const remappedAnswers: Record<string, string> = {};
      qStatements.forEach((stmt, idx) => {
        const trimmed = stmt.trim();
        if (trimmed) {
          filteredStatements.push(trimmed);
          const newIdx = String(filteredStatements.length);
          const val = oldMap[String(idx + 1)] === 'S' ? 'S' : 'B';
          remappedAnswers[newIdx] = val;
        }
      });
      if (filteredStatements.length < 2) {
        showNotice('error', 'Masukkan minimal 2 pernyataan untuk soal Benar/Salah.');
        return;
      }
      cleanOptions = { statements: filteredStatements };
      finalCorrectAnswer = serializeIndexedAnswerMap(remappedAnswers, filteredStatements.length);
    } else if (qType === 'matching') {
      const rightEntries = Object.entries(qRightOptions)
        .map(([k, v]) => [k, v.trim()] as const)
        .filter(([, v]) => Boolean(v));
      if (rightEntries.length < 2) {
        showNotice('error', 'Masukkan minimal 2 pilihan kanan untuk soal menjodohkan.');
        return;
      }
      const cleanRightOptions: Record<string, string> = {};
      const oldToNewKey: Record<string, string> = {};
      const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
      rightEntries.forEach(([oldKey, val], idx) => {
        const newKey = letters[idx] || oldKey;
        cleanRightOptions[newKey] = val;
        oldToNewKey[oldKey] = newKey;
      });

      const oldMap = parseIndexedAnswerMap(qCorrect);
      const filteredLeft: string[] = [];
      const remappedAnswers: Record<string, string> = {};
      qLeftItems.forEach((item, idx) => {
        const trimmed = item.trim();
        if (trimmed) {
          filteredLeft.push(trimmed);
          const newIdx = String(filteredLeft.length);
          const prevRightKey = oldMap[String(idx + 1)] || 'A';
          const mappedKey = oldToNewKey[prevRightKey] || Object.keys(cleanRightOptions)[0] || 'A';
          remappedAnswers[newIdx] = mappedKey;
        }
      });
      if (filteredLeft.length < 2) {
        showNotice('error', 'Masukkan minimal 2 item kiri untuk soal menjodohkan.');
        return;
      }
      cleanOptions = {
        leftItems: filteredLeft,
        rightOptions: cleanRightOptions,
      };
      finalCorrectAnswer = serializeIndexedAnswerMap(remappedAnswers, filteredLeft.length);
    } else {
      cleanOptions = {
        A: (qOptions.A || '').trim(),
        B: (qOptions.B || '').trim(),
        C: (qOptions.C || '').trim(),
        D: (qOptions.D || '').trim(),
      };
      if (qOptions.E && qOptions.E.trim()) {
        cleanOptions.E = qOptions.E.trim();
      }
      if (qType === 'multiple_choice') {
        const normalizedMulti = normalizeMultipleChoiceAnswer(qCorrect);
        if (!normalizedMulti) {
          showNotice('error', 'Pilih minimal 1 kunci jawaban benar untuk soal pilihan ganda (>1 jawaban).');
          return;
        }
        finalCorrectAnswer = normalizedMulti;
      }
    }

    const parsedPoints = parseDecimalInput(qPoints);
    if (parsedPoints === null || parsedPoints <= 0 || parsedPoints > 1000) {
      showNotice('error', 'Bobot poin harus berupa angka lebih dari 0 hingga 1000 (boleh desimal, contoh: 2.5).');
      return;
    }

    const payload = {
      quizId: selectedQuizId,
      level: selectedQuizMode === 'exam' ? 1 : qLevel,
      questionType: qType,
      questionText: qText,
      questionTextAfter: qTextAfter.trim() || null,
      imageUrl: normalizeQuestionImageUrl(qImageUrl) || null,
      options: cleanOptions,
      correctAnswer: finalCorrectAnswer,
      points: roundDecimalScore(parsedPoints, 4),
    };

    try {
      await saveQuestionToFirestore(payload, editingQuestionId);
      showNotice('success', editingQuestionId ? 'Soal diperbarui.' : 'Soal ditambahkan.');
      resetQuestionForm(qType);
      setActiveLatexTarget('qText');
      activeLatexElRef.current = qTextRef.current;
      await Promise.all([
        loadQuestions(selectedQuizId, questionLevel, selectedQuizMode === 'exam'),
        loadQuizzes(),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal menyimpan soal.'));
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedQuizId) return;

    setImportingQuestions(true);
    try {
      const lowerName = file.name.toLowerCase();
      let parsed: Array<{
        level: number;
        questionType: QuestionType;
        questionText: string;
        questionTextAfter?: string | null;
        options: QuizOptions;
        correctAnswer: string;
        points: number;
        imageUrl?: string | null;
      }> = [];

      if (lowerName.endsWith('.docx')) {
        const contentBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Gagal membaca file dokumen.'));
          reader.readAsDataURL(file);
        });

        const parseRes = await adminFetch('/api/admin/questions/parse-document', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: file.name,
            contentBase64,
            defaultLevel: selectedQuizMode === 'exam' ? 1 : questionLevel,
          }),
        });
        const parseJson = await parseRes.json();
        if (!parseRes.ok) {
          showNotice('error', parseJson.error || 'Gagal memproses file Word (.docx).');
          return;
        }
        parsed = parseJson.questions || [];
        if (parsed.length === 0) {
          showNotice(
            'error',
            'Tidak ditemukan soal valid pada dokumen Word. Pastikan format bernomor (1., A., B., Kunci:) atau tabel sesuai panduan.'
          );
          return;
        }
      } else if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
        parsed = await parseQuestionFile(file);
        if (parsed.length === 0) {
          showNotice('error', 'File tidak berisi baris soal yang valid. Gunakan template Excel.');
          return;
        }
      } else {
        showNotice(
          'error',
          'Format file tidak didukung untuk impor. Gunakan file Excel (.xlsx, .xls) atau Word (.docx).'
        );
        return;
      }

      const inserted = await bulkImportQuestionsToFirestore(selectedQuizId, parsed);
      showNotice('success', `Berhasil mengimpor ${inserted} soal dari file ${file.name}.`);
      await Promise.all([
        loadQuestions(selectedQuizId, questionLevel, selectedQuizMode === 'exam'),
        loadQuizzes(),
      ]);
    } catch (err) {
      showNotice(
        'error',
        extractErrorMessage(
          err,
          'Format file tidak dapat dibaca. Gunakan file Excel (.xlsx, .xls) atau Word (.docx).'
        )
      );
    } finally {
      setImportingQuestions(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteQuestion = async (id: string) => {
    try {
      await deleteQuestionFromFirestore(id);
      setSelectedQuestionIds((prev) => prev.filter((qId) => qId !== id));
      if (editingQuestionId === id) {
        resetQuestionForm('single_choice');
      }
      showNotice('success', 'Soal dihapus.');
      await Promise.all([
        loadQuestions(selectedQuizId, questionLevel, selectedQuizMode === 'exam'),
        loadQuizzes(),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal menghapus soal.'));
    }
  };

  const toggleQuestionSelection = (questionId: string) => {
    setSelectedQuestionIds((prev) =>
      prev.includes(questionId) ? prev.filter((id) => id !== questionId) : [...prev, questionId]
    );
  };

  const toggleAllQuestions = () => {
    const allIds = questions.map((q) => q.id);
    const allSelected = allIds.length > 0 && allIds.every((id) => selectedQuestionIds.includes(id));
    if (allSelected) {
      setSelectedQuestionIds([]);
    } else {
      setSelectedQuestionIds(allIds);
    }
  };

  const handleBulkUpdateQuestionPoints = async () => {
    if (selectedQuestionIds.length === 0 || bulkBusy) return;
    const parsedPoints = parseDecimalInput(bulkQuestionPoints);
    if (parsedPoints === null || parsedPoints <= 0 || parsedPoints > 1000) {
      showNotice('error', 'Masukkan bobot poin lebih dari 0 hingga 1000 (boleh desimal, contoh: 2.5).');
      return;
    }
    const cleanPoints = roundDecimalScore(parsedPoints, 4);
    setBulkBusy(true);
    try {
      const updated = await bulkUpdateQuestionPointsInFirestore(selectedQuestionIds, cleanPoints);
      if (editingQuestionId && selectedQuestionIds.includes(editingQuestionId)) {
        setQPoints(String(cleanPoints));
      }
      showNotice(
        'success',
        updated > 0
          ? `Bobot ${updated} soal berhasil diubah menjadi ${cleanPoints} poin.`
          : `Semua soal terpilih sudah memiliki bobot ${cleanPoints} poin.`
      );
      setSelectedQuestionIds([]);
      await Promise.all([
        loadQuestions(selectedQuizId, questionLevel, selectedQuizMode === 'exam'),
        loadQuizzes(),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal mengubah poin soal secara massal.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkMoveQuestionLevel = async () => {
    if (selectedQuestionIds.length === 0 || bulkBusy || selectedQuizMode === 'exam') return;
    const maxLevels = selectedQuiz?.totalLevels || 3;
    const targetLevel = Math.min(maxLevels, Math.max(1, bulkQuestionTargetLevel));
    setBulkBusy(true);
    try {
      const moved = await bulkMoveQuestionLevelInFirestore(selectedQuestionIds, targetLevel);
      if (editingQuestionId && selectedQuestionIds.includes(editingQuestionId)) {
        setQLevel(targetLevel);
      }
      showNotice(
        'success',
        moved > 0
          ? `${moved} soal dipindahkan ke Level ${targetLevel} tanpa menghapus.`
          : `Semua soal terpilih sudah berada di Level ${targetLevel}.`
      );
      setSelectedQuestionIds([]);
      await Promise.all([
        loadQuestions(selectedQuizId, questionLevel, false),
        loadQuizzes(),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal memindahkan level soal secara massal.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleMoveSingleQuestionLevel = async (q: QuestionFull, targetLevel: number) => {
    if (bulkBusy || selectedQuizMode === 'exam' || q.level === targetLevel) return;
    setBulkBusy(true);
    try {
      const moved = await bulkMoveQuestionLevelInFirestore([q.id], targetLevel);
      if (editingQuestionId === q.id) {
        setQLevel(targetLevel);
      }
      setSelectedQuestionIds((prev) => prev.filter((id) => id !== q.id));
      if (moved > 0) {
        showNotice('success', `Soal dipindahkan ke Level ${targetLevel} tanpa menghapus.`);
      }
      await Promise.all([
        loadQuestions(selectedQuizId, questionLevel, false),
        loadQuizzes(),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal memindahkan level soal.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleUploadQuestionImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showNotice('error', 'Pilih file gambar yang valid (PNG, JPG, GIF, WEBP, atau SVG).');
      if (questionImageInputRef.current) questionImageInputRef.current.value = '';
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      showNotice('error', 'Ukuran file gambar maksimal 8 MB.');
      if (questionImageInputRef.current) questionImageInputRef.current.value = '';
      return;
    }

    setUploadingQuestionImage(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
        reader.readAsDataURL(file);
      });

      const uploadedUrl = await uploadQuestionMediaToFirestore(dataUrl);
      setQImageUrl(uploadedUrl);
      showNotice('success', 'Gambar berhasil diunggah permanen dan ditautkan ke soal.');
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Terjadi kesalahan saat mengunggah gambar.'));
    } finally {
      setUploadingQuestionImage(false);
      if (questionImageInputRef.current) questionImageInputRef.current.value = '';
    }
  };

  const handleExportQuestions = async () => {
    if (!selectedQuizId || exportingQuestions) return;
    setExportingQuestions(true);
    try {
      const allQuestions = await listQuestionsForAdmin(selectedQuizId, undefined, true);
      if (allQuestions.length === 0) {
        showNotice('error', 'Belum ada soal pada kuis ini untuk diekspor.');
        return;
      }
      await exportQuestions(allQuestions, exportQuestionFormat, selectedQuiz?.title || 'kuis');
      const formatLabel =
        exportQuestionFormat === 'xlsx'
          ? 'Excel (.xlsx)'
          : exportQuestionFormat === 'csv'
          ? 'CSV (.csv)'
          : exportQuestionFormat === 'docx'
          ? 'Word (.docx)'
          : 'PDF (.pdf)';
      showNotice('success', `Berhasil mengekspor ${allQuestions.length} soal ke ${formatLabel}.`);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Terjadi kesalahan saat mengekspor bank soal.'));
    } finally {
      setExportingQuestions(false);
    }
  };

  const handleExportResults = async () => {
    if (filteredResults.length === 0 || exportingResults) return;
    setExportingResults(true);
    try {
      const quizQuestions = selectedQuizId
        ? await listQuestionsForAdmin(selectedQuizId, undefined, true)
        : [];
      exportResultsToExcel(filteredResults, quizQuestions);
      showNotice(
        'success',
        `Hasil & analisis jawaban (${filteredResults.length} peserta) berhasil diekspor ke Excel.`
      );
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal mengekspor hasil dan jawaban peserta.'));
    } finally {
      setExportingResults(false);
    }
  };

  const handleInspectAnswers = async (row: ResultRow) => {
    try {
      const questionsList = await listQuestionsForAdmin(row.quizId, undefined, true);
      setInspectResult({ row, questions: questionsList });
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal memuat detail jawaban peserta.'));
    }
  };

  const targetParticipantQuizId = participantFormQuizId || selectedQuizId;
  const activeParticipantFilterId =
    participantQuizFilter === 'all' ? undefined : participantQuizFilter || selectedQuizId;

  // Participant Actions
  const handleAddManualParticipant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetParticipantQuizId) return;
    setAddingManual(true);
    try {
      const participant = await createParticipantManualInFirestore({
        quizId: targetParticipantQuizId,
        loginId: manualLoginId,
        password: manualPassword,
        name: manualName,
      });
      showNotice('success', `Akun peserta ${participant.loginId} berhasil ditambahkan.`);
      setManualLoginId('');
      setManualPassword('');
      setManualName('');
      await Promise.all([loadParticipants(activeParticipantFilterId), loadQuizzes()]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal menambahkan akun peserta.'));
    } finally {
      setAddingManual(false);
    }
  };

  const handleGenerateParticipants = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetParticipantQuizId) return;
    setGenerating(true);
    try {
      const count = await generateParticipantsBatchInFirestore({
        quizId: targetParticipantQuizId,
        count: genCount,
        prefix: genPrefix,
      });
      showNotice('success', `Berhasil membuat ${count} akun peserta baru.`);
      await Promise.all([loadParticipants(activeParticipantFilterId), loadQuizzes()]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal membuat akun peserta.'));
    } finally {
      setGenerating(false);
    }
  };

  const handleImportParticipants = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !targetParticipantQuizId) return;

    try {
      const parsed = await parseParticipantFile(file);
      if (parsed.length === 0) {
        showNotice('error', 'File tidak berisi data akun peserta yang valid. Gunakan template Excel.');
        return;
      }

      const result = await importParticipantsBatchInFirestore({
        quizId: targetParticipantQuizId,
        participants: parsed,
      });
      showNotice(
        'success',
        `Berhasil mengimpor ${result.inserted} akun peserta${result.skipped > 0 ? ` (${result.skipped} dilewati karena duplikat/kosong)` : ''}.`
      );
      await Promise.all([loadParticipants(activeParticipantFilterId), loadQuizzes()]);
    } catch (err) {
      showNotice(
        'error',
        extractErrorMessage(err, 'Format file tidak dapat dibaca. Pastikan berformat .xlsx atau .csv.')
      );
    } finally {
      if (participantFileInputRef.current) participantFileInputRef.current.value = '';
    }
  };

  const handleChangeParticipantQuiz = async (
    participant: ParticipantRecord,
    nextQuizId: string
  ) => {
    if (!nextQuizId || nextQuizId === participant.quizId) return;
    try {
      await updateParticipantInFirestore(participant.id, {
        quizId: nextQuizId,
      });
      const targetTitle =
        nextQuizId === ALL_ACTIVE_QUIZZES_ID
          ? 'Semua (Paket Aktif)'
          : quizzes.find((q) => q.id === nextQuizId)?.title || 'paket soal baru';
      showNotice('success', `Paket soal ${participant.loginId} diubah ke "${targetTitle}".`);
      await Promise.all([
        loadParticipants(activeParticipantFilterId),
        loadQuizzes(),
        loadResults(selectedQuizId),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal mengubah paket soal peserta.'));
    }
  };

  const handleSaveParticipantEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingParticipant || savingParticipantEdit) return;
    setSavingParticipantEdit(true);
    try {
      await updateParticipantInFirestore(editingParticipant.id, {
        quizId: editingParticipant.quizId,
        loginId: editingParticipant.loginId,
        password: editingParticipant.password,
        name: editingParticipant.name,
      });
      showNotice(
        'success',
        `Pengaturan akun ${editingParticipant.loginId.toUpperCase()} berhasil diperbarui.`
      );
      setEditingParticipant(null);
      await Promise.all([
        loadParticipants(activeParticipantFilterId),
        loadQuizzes(),
        loadResults(selectedQuizId),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal memperbarui akun peserta.'));
    } finally {
      setSavingParticipantEdit(false);
    }
  };

  const handleForceLogout = async (participantId: string, loginId: string) => {
    try {
      await forceLogoutParticipantInFirestore(participantId);
      showNotice(
        'success',
        `Sesi peserta ${loginId} berhasil di-log out paksa & kunci perangkat telah dibuka.`
      );
      await loadParticipants(activeParticipantFilterId);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal me-log out peserta.'));
    }
  };

  const handleForceSubmit = async (
    participantId: string,
    loginId: string,
    quizId?: string,
    attemptId?: string
  ) => {
    try {
      const resolvedAttemptId = attemptId || `${participantId}__${quizId || selectedQuizId}`;
      await forceSubmitAttemptInFirestore(resolvedAttemptId);
      showNotice('success', `Ujian peserta ${loginId} berhasil dipaksa submit.`);
      await loadResults(selectedQuizId);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal memaksa submit ujian.'));
    }
  };

  const openResetChoiceForRow = (row: ResultRow) => {
    const resolvedAttemptId = row.attemptId || `${row.participantId}__${row.quizId || selectedQuizId}`;
    setResetChoiceModal({
      mode: 'single',
      attemptIds: [resolvedAttemptId],
      label: `${row.name} (${row.loginId})`,
    });
  };

  const handleExecuteResetChoice = async (action: 'resume' | 'full') => {
    if (!resetChoiceModal || resetActionBusy) return;
    setResetActionBusy(action);
    try {
      if (action === 'resume') {
        if (resetChoiceModal.mode === 'single') {
          await resumeAttemptInFirestore(resetChoiceModal.attemptIds[0]);
          showNotice(
            'success',
            `Pengerjaan ${resetChoiceModal.label} dibuka kembali. Semua jawaban tersimpan dan pelanggaran direset ke 0.`
          );
        } else {
          const count = await bulkResumeAttemptsInFirestore(resetChoiceModal.attemptIds);
          showNotice(
            'success',
            `${count} pengerjaan peserta dibuka kembali dengan jawaban tetap tersimpan dan pelanggaran direset ke 0.`
          );
          setSelectedResultIds([]);
        }
      } else {
        if (resetChoiceModal.mode === 'single') {
          await resetAttemptInFirestore(resetChoiceModal.attemptIds[0]);
          showNotice(
            'success',
            `Semua jawaban & hasil pengerjaan ${resetChoiceModal.label} berhasil dihapus/direset total.`
          );
        } else {
          const count = await bulkResetAttemptsInFirestore(resetChoiceModal.attemptIds);
          showNotice(
            'success',
            `${count} hasil pengerjaan peserta berhasil dihapus/direset total.`
          );
          setSelectedResultIds([]);
        }
      }
      setResetChoiceModal(null);
      await loadResults(selectedQuizId);
    } catch (err) {
      showNotice(
        'error',
        extractErrorMessage(
          err,
          action === 'resume'
            ? 'Gagal membuka kembali pengerjaan peserta.'
            : 'Gagal mereset data ujian peserta.'
        )
      );
    } finally {
      setResetActionBusy(null);
    }
  };

  const handleDeleteParticipant = async (id: string) => {
    try {
      await deleteParticipantFromFirestore(id);
      showNotice('success', 'Akun peserta dihapus.');
      await Promise.all([
        loadParticipants(activeParticipantFilterId),
        loadResults(selectedQuizId),
        loadQuizzes(),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal menghapus akun peserta.'));
    }
  };

  // Bulk Handlers for Results & Monitoring
  const toggleResultSelection = (attemptId: string) => {
    setSelectedResultIds((prev) =>
      prev.includes(attemptId) ? prev.filter((id) => id !== attemptId) : [...prev, attemptId]
    );
  };

  const toggleAllFilteredResults = (filteredRows: ResultRow[]) => {
    const filteredIds = filteredRows.map((r) => r.attemptId);
    const allSelected =
      filteredIds.length > 0 && filteredIds.every((id) => selectedResultIds.includes(id));
    if (allSelected) {
      setSelectedResultIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
    } else {
      setSelectedResultIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  };

  const handleBulkExportSelectedResults = async (rowsToExport: ResultRow[]) => {
    if (rowsToExport.length === 0 || exportingResults) return;
    setExportingResults(true);
    try {
      const quizQuestions = selectedQuizId
        ? await listQuestionsForAdmin(selectedQuizId, undefined, true)
        : [];
      exportResultsToExcel(rowsToExport, quizQuestions);
      showNotice(
        'success',
        `Berhasil mengekspor ${rowsToExport.length} hasil peserta terpilih ke Excel.`
      );
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal mengekspor hasil peserta terpilih.'));
    } finally {
      setExportingResults(false);
    }
  };

  // Bulk Handlers for Participant Accounts
  const toggleParticipantSelection = (participantId: string) => {
    setSelectedParticipantIds((prev) =>
      prev.includes(participantId)
        ? prev.filter((id) => id !== participantId)
        : [...prev, participantId]
    );
  };

  const toggleAllFilteredParticipants = (filteredRows: ParticipantRecord[]) => {
    const filteredIds = filteredRows.map((p) => p.id);
    const allSelected =
      filteredIds.length > 0 && filteredIds.every((id) => selectedParticipantIds.includes(id));
    if (allSelected) {
      setSelectedParticipantIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
    } else {
      setSelectedParticipantIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  };

  const handleBulkMoveParticipantsQuiz = async (rowsToMove: ParticipantRecord[]) => {
    const targetQuiz = bulkTargetQuizId || selectedQuizId;
    if (!targetQuiz || rowsToMove.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const movedCount = await bulkMoveParticipantsQuizInFirestore(
        rowsToMove.map((p) => p.id),
        targetQuiz
      );
      const targetTitle =
        targetQuiz === ALL_ACTIVE_QUIZZES_ID
          ? 'Semua (Paket Aktif)'
          : quizzes.find((q) => q.id === targetQuiz)?.title || 'paket soal tujuan';
      showNotice(
        'success',
        movedCount > 0
          ? `${movedCount} akun peserta dipindahkan ke "${targetTitle}".`
          : 'Semua akun peserta terpilih sudah berada di paket soal tersebut.'
      );
      setSelectedParticipantIds([]);
      await Promise.all([
        loadParticipants(activeParticipantFilterId),
        loadQuizzes(),
        loadResults(selectedQuizId),
      ]);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal memindahkan paket soal peserta.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExecuteBulkConfirm = async () => {
    if (!bulkConfirmModal || bulkBusy) return;
    setBulkBusy(true);
    try {
      if (bulkConfirmModal.kind === 'results_logout') {
        const count = await bulkForceLogoutParticipantsInFirestore(bulkConfirmModal.ids);
        showNotice(
          'success',
          `${count} sesi peserta berhasil di-log out paksa & kunci perangkat dibuka.`
        );
        setSelectedResultIds([]);
        await loadParticipants(activeParticipantFilterId);
      } else if (bulkConfirmModal.kind === 'results_submit') {
        const count = await bulkForceSubmitAttemptsInFirestore(bulkConfirmModal.ids);
        showNotice('success', `${count} ujian peserta yang aktif berhasil dipaksa submit.`);
        setSelectedResultIds([]);
        await loadResults(selectedQuizId);
      } else if (bulkConfirmModal.kind === 'participants_delete') {
        const count = await bulkDeleteParticipantsFromFirestore(bulkConfirmModal.ids);
        showNotice('success', `${count} akun peserta beserta riwayat pengerjaannya berhasil dihapus.`);
        setSelectedParticipantIds([]);
        await Promise.all([
          loadParticipants(activeParticipantFilterId),
          loadResults(selectedQuizId),
          loadQuizzes(),
        ]);
      }
      setBulkConfirmModal(null);
    } catch (err) {
      showNotice('error', extractErrorMessage(err, 'Gagal menjalankan aksi massal.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const getActiveLatexLabel = (target: string): string => {
    if (target === 'qText') return 'Teks Soal';
    if (target === 'qTextAfter') return 'Teks Setelah Gambar';
    if (target.startsWith('opt:')) return `Opsi ${target.slice(4)}`;
    if (target.startsWith('stmt:')) return `Pernyataan ${Number(target.slice(5)) + 1}`;
    if (target.startsWith('right:')) return `Pilihan Kanan ${target.slice(6)}`;
    if (target.startsWith('left:')) return `Item Kiri ${Number(target.slice(5)) + 1}`;
    return 'Teks Soal';
  };

  const handleLatexInsert = (snippet: string, mode: LatexInsertMode = 'math') => {
    const target = activeLatexTarget || 'qText';
    const el =
      target === 'qText'
        ? activeLatexElRef.current || qTextRef.current
        : target === 'qTextAfter'
        ? activeLatexElRef.current || qTextAfterRef.current
        : activeLatexElRef.current;

    let currentValue = qText;
    if (target === 'qTextAfter') {
      currentValue = qTextAfter;
    } else if (target.startsWith('opt:')) {
      const key = target.slice(4) as keyof QuizOptions;
      currentValue = String(qOptions[key] || '');
    } else if (target.startsWith('stmt:')) {
      const idx = Number(target.slice(5));
      currentValue = qStatements[idx] || '';
    } else if (target.startsWith('right:')) {
      const key = target.slice(6);
      currentValue = qRightOptions[key] || '';
    } else if (target.startsWith('left:')) {
      const idx = Number(target.slice(5));
      currentValue = qLeftItems[idx] || '';
    }

    const selStart = el?.selectionStart ?? currentValue.length;
    const selEnd = el?.selectionEnd ?? selStart;
    const { nextValue, cursorStart, cursorEnd } = applyLatexSnippet(
      currentValue,
      selStart,
      selEnd,
      snippet,
      mode
    );

    if (target === 'qText') {
      setQText(nextValue);
    } else if (target === 'qTextAfter') {
      setQTextAfter(nextValue);
    } else if (target.startsWith('opt:')) {
      const key = target.slice(4) as keyof QuizOptions;
      setQOptions((prev) => ({ ...prev, [key]: nextValue }));
    } else if (target.startsWith('stmt:')) {
      const idx = Number(target.slice(5));
      setQStatements((prev) => prev.map((v, i) => (i === idx ? nextValue : v)));
    } else if (target.startsWith('right:')) {
      const key = target.slice(6);
      setQRightOptions((prev) => ({ ...prev, [key]: nextValue }));
    } else if (target.startsWith('left:')) {
      const idx = Number(target.slice(5));
      setQLeftItems((prev) => prev.map((v, i) => (i === idx ? nextValue : v)));
    }

    requestAnimationFrame(() => {
      const focusEl =
        target === 'qText'
          ? qTextRef.current
          : target === 'qTextAfter'
          ? qTextAfterRef.current
          : activeLatexElRef.current;
      if (focusEl) {
        focusEl.focus();
        try {
          focusEl.setSelectionRange(cursorStart, cursorEnd);
        } catch {
          // ignore selection range errors on unsupported elements
        }
      }
    });
  };

  const handleRichFormatKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 'b') {
      e.preventDefault();
      handleLatexInsert('', 'bold');
    } else if (key === 'i') {
      e.preventDefault();
      handleLatexInsert('', 'italic');
    } else if (key === 'u') {
      e.preventDefault();
      handleLatexInsert('', 'underline');
    }
  };

  if (checkingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm font-medium text-slate-600">
        Memeriksa sesi admin...
      </div>
    );
  }

  const selectedQuiz = quizzes.find((q) => q.id === selectedQuizId) || null;

  const filteredResults = results.filter((r) => {
    const q = resultSearch.trim().toLowerCase();
    const memberNames = (r.identityMembers || []).map((m) => m.name.toLowerCase()).join(' ');
    const matchesSearch =
      !q ||
      r.loginId.toLowerCase().includes(q) ||
      r.name.toLowerCase().includes(q) ||
      (r.studentClass || '').toLowerCase().includes(q) ||
      memberNames.includes(q);
    const matchesStatus = resultStatusFilter === 'all' || r.status === resultStatusFilter;
    return matchesSearch && matchesStatus;
  });

  const filteredParticipants = participants.filter(
    (p) =>
      !participantSearch.trim() ||
      p.loginId.toLowerCase().includes(participantSearch.toLowerCase()) ||
      p.name.toLowerCase().includes(participantSearch.toLowerCase()) ||
      (p.quizTitle || '').toLowerCase().includes(participantSearch.toLowerCase())
  );

  const selectedResultSet = new Set(selectedResultIds);
  const selectedResultRows = filteredResults.filter((r) => selectedResultSet.has(r.attemptId));
  const selectedInProgressResults = selectedResultRows.filter((r) => r.status === 'in_progress');
  const allFilteredResultsSelected =
    filteredResults.length > 0 && filteredResults.every((r) => selectedResultSet.has(r.attemptId));

  const selectedParticipantSet = new Set(selectedParticipantIds);
  const selectedParticipantRows = filteredParticipants.filter((p) =>
    selectedParticipantSet.has(p.id)
  );
  const allFilteredParticipantsSelected =
    filteredParticipants.length > 0 &&
    filteredParticipants.every((p) => selectedParticipantSet.has(p.id));

  const avgScore =
    results.length > 0
      ? roundDecimalScore(results.reduce((s, r) => s + r.totalScore, 0) / results.length, 2)
      : 0;
  const completedCount = results.filter((r) => r.status === 'completed').length;
  const inProgressCount = results.filter((r) => r.status === 'in_progress').length;

  const tabLabels: Record<AdminTab, string> = {
    results: 'Hasil & Monitoring',
    quizzes: 'Kelola Kuis & Level',
    questions: 'Bank Soal & Impor',
    participants: 'Akun Peserta',
    drive: 'Google Drive',
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Mobile Slide Menu Backdrop */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-40 bg-slate-900/45 lg:hidden"
        />
      )}

      {/* Sidebar Navigation (Slide Drawer on mobile, fixed 256px sidebar on desktop) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 shrink-0 border-r border-slate-200 bg-white flex flex-col justify-between transition-transform duration-200 ease-out lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0 shadow-xl' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              Admin Asesmen
            </span>
            <div className="flex items-center gap-2">
              <Link
                to="/"
                title="Buka Portal Peserta"
                className="text-xs font-medium text-slate-500 hover:text-blue-700 inline-flex items-center gap-1"
              >
                <span>Portal</span>
                <ExternalLink className="h-3 w-3" />
              </Link>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Tutup menu admin"
                className="lg:hidden rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <nav className="flex flex-col gap-1 p-3">
            <button
              type="button"
              onClick={() => {
                setActiveTab('results');
                setMobileMenuOpen(false);
              }}
              className={`flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'results'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <BarChart3 className="h-4 w-4 shrink-0" />
              <span>Hasil & Monitoring</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('quizzes');
                setMobileMenuOpen(false);
              }}
              className={`flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'quizzes'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Layers className="h-4 w-4 shrink-0" />
              <span>Kuis & Level</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('questions');
                setMobileMenuOpen(false);
              }}
              className={`flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'questions'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <BookOpen className="h-4 w-4 shrink-0" />
              <span>Bank Soal & Impor</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('participants');
                setMobileMenuOpen(false);
              }}
              className={`flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'participants'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Users className="h-4 w-4 shrink-0" />
              <span>Akun Peserta</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('drive');
                setMobileMenuOpen(false);
              }}
              className={`flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'drive'
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <HardDrive className="h-4 w-4 shrink-0" />
              <span>Google Drive</span>
            </button>
          </nav>
        </div>

        <div className="border-t border-slate-200 p-4">
          <div className="mb-3 text-xs font-medium text-slate-500">
            Sesi Admin Aktif
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Keluar Admin</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3.5 sm:px-6 sm:py-4">
          <div className="flex items-center gap-2.5 text-sm min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Buka menu navigasi admin"
              className="lg:hidden inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-2 text-slate-700 hover:bg-slate-50 shrink-0"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="hidden sm:inline text-slate-500">Dashboard</span>
            <span className="hidden sm:inline text-slate-400">/</span>
            <h1 className="font-display font-bold text-slate-900 truncate">{tabLabels[activeTab]}</h1>
          </div>

          <div className="flex items-center gap-3">
            <select
              aria-label="Pilih Kuis"
              value={selectedQuizId}
              onChange={(e) => setSelectedQuizId(e.target.value)}
              className="max-w-[200px] sm:max-w-xs truncate rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              {quizzes.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.title} {q.isActive ? '(Aktif)' : ''}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleLogout}
              className="lg:hidden rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700"
            >
              Keluar
            </button>
          </div>
        </header>

        <main className="flex-1 min-w-0 p-4 sm:p-6 space-y-6 max-w-[1440px] w-full mx-auto">
          {banner && (
            <div
              role="status"
              className={`flex items-center justify-between rounded-lg border px-4 py-3 text-sm font-medium ${
                banner.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              <span>{banner.text}</span>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="text-xs underline ml-4"
              >
                Tutup
              </button>
            </div>
          )}

          {/* TAB 1: RESULTS & MONITORING */}
          {activeTab === 'results' && (
            <div className="space-y-6">
              {/* 4-Column KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">Total Akun Peserta</p>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {selectedQuiz?.participantCount ?? participants.length}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">Sedang Mengerjakan</p>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-blue-700 tabular-nums">
                    {inProgressCount}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">Selesai Seluruh Level</p>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
                    {completedCount}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">Rata-rata Total Skor</p>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {avgScore}
                  </p>
                </div>
              </div>

              {/* Controls Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Cari username atau nama..."
                      value={resultSearch}
                      onChange={(e) => setResultSearch(e.target.value)}
                      className="rounded-lg border border-slate-300 py-1.5 pl-9 pr-3 text-sm focus:border-blue-700 focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                    {(
                      [
                        ['all', 'Semua'],
                        ['in_progress', 'Aktif'],
                        ['completed', 'Selesai'],
                        ['stopped_at_level', 'Terhenti'],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setResultStatusFilter(val)}
                        className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                          resultStatusFilter === val
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => loadResults(selectedQuizId)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingData ? 'animate-spin' : ''}`} />
                    <span>Muat Ulang</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportResults}
                    disabled={filteredResults.length === 0 || exportingResults}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{exportingResults ? 'Mengekspor...' : 'Ekspor Hasil & Jawaban Excel'}</span>
                  </button>
                </div>
              </div>

              {/* Bulk Actions Bar (Hasil & Monitoring) */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
                <div className="flex items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700 select-none">
                    <input
                      type="checkbox"
                      checked={allFilteredResultsSelected}
                      disabled={filteredResults.length === 0}
                      onChange={() => toggleAllFilteredResults(filteredResults)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                    />
                    <span>Pilih Semua ({filteredResults.length})</span>
                  </label>
                  <span className="font-mono text-xs font-semibold text-blue-700 tabular-nums">
                    {selectedResultRows.length} dipilih
                  </span>
                  {selectedResultRows.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedResultIds([])}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800 underline"
                    >
                      Batal Pilih
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedResultRows.length === 0 || bulkBusy}
                    onClick={() =>
                      setBulkConfirmModal({
                        kind: 'results_logout',
                        title: 'Log Out Massal Peserta',
                        description: `Paksa log out ${selectedResultRows.length} peserta terpilih? Peserta yang sedang aktif harus login ulang menggunakan ID & Password.`,
                        confirmLabel: `Log Out (${selectedResultRows.length})`,
                        tone: 'slate',
                        ids: selectedResultRows.map((r) => r.participantId),
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-45 whitespace-nowrap"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Log Out Massal</span>
                  </button>

                  <button
                    type="button"
                    disabled={selectedInProgressResults.length === 0 || bulkBusy}
                    onClick={() =>
                      setBulkConfirmModal({
                        kind: 'results_submit',
                        title: 'Paksa Submit Massal',
                        description: `Hitung skor dan akhiri ujian untuk ${selectedInProgressResults.length} peserta terpilih yang berstatus "Mengerjakan"?`,
                        confirmLabel: `Paksa Submit (${selectedInProgressResults.length})`,
                        tone: 'amber',
                        ids: selectedInProgressResults.map((r) => r.attemptId),
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-45 whitespace-nowrap"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>
                      Paksa Submit Massal
                      {selectedInProgressResults.length > 0
                        ? ` (${selectedInProgressResults.length})`
                        : ''}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={selectedResultRows.length === 0 || bulkBusy || Boolean(resetActionBusy)}
                    onClick={() =>
                      setResetChoiceModal({
                        mode: 'bulk',
                        attemptIds: selectedResultRows.map((r) => r.attemptId),
                        label: `${selectedResultRows.length} peserta terpilih`,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-45 whitespace-nowrap"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reset Massal</span>
                  </button>

                  <button
                    type="button"
                    disabled={selectedResultRows.length === 0 || exportingResults}
                    onClick={() => handleBulkExportSelectedResults(selectedResultRows)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-45 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Ekspor Terpilih ({selectedResultRows.length})</span>
                  </button>
                </div>
              </div>

              {/* Results Table */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="w-10 px-2.5 py-3 text-center">
                        <input
                          type="checkbox"
                          aria-label="Pilih semua hasil"
                          checked={allFilteredResultsSelected}
                          disabled={filteredResults.length === 0}
                          onChange={() => toggleAllFilteredResults(filteredResults)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                        />
                      </th>
                      <th className="px-2.5 py-3 whitespace-nowrap">Username</th>
                      <th className="min-w-[200px] px-2.5 py-3">Nama</th>
                      <th className="px-2 py-3 text-center whitespace-nowrap">Level</th>
                      <th className="px-2 py-3 text-right whitespace-nowrap">L1</th>
                      <th className="px-2 py-3 text-right whitespace-nowrap">L2</th>
                      <th className="px-2 py-3 text-right whitespace-nowrap">L3</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">Total</th>
                      <th className="px-2.5 py-3 whitespace-nowrap">Status</th>
                      <th
                        className="px-2 py-3 text-center whitespace-nowrap"
                        title="Jumlah Pelanggaran"
                      >
                        Plg
                      </th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredResults.map((row) => {
                      const retries = row.levelRetries || {};
                      const retryBadges = [1, 2, 3]
                        .map((lv) => ({ lv, count: retries[String(lv)] ?? 0 }))
                        .filter((item) => item.count > 0);
                      const isChecked = selectedResultSet.has(row.attemptId);
                      return (
                      <tr
                        key={row.attemptId}
                        className={isChecked ? 'bg-blue-50/50 hover:bg-blue-50/70' : 'hover:bg-slate-50/80'}
                      >
                        <td className="px-2.5 py-3 text-center align-top">
                          <input
                            type="checkbox"
                            aria-label={`Pilih hasil ${row.loginId}`}
                            checked={isChecked}
                            onChange={() => toggleResultSelection(row.attemptId)}
                            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                          />
                        </td>
                        <td className="px-2.5 py-3 align-top font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                          {row.loginId}
                        </td>
                        <td className="min-w-[200px] max-w-[300px] px-2.5 py-3 align-top text-slate-800">
                          {row.identitySubmitted && (row.identityMembers?.length || 0) > 0 ? (
                            <div className="space-y-0.5">
                              <p className="text-[13px] font-semibold leading-snug text-slate-900">
                                {row.identityMembers!.map((m) => `${m.name} (${m.absen})`).join(', ')}
                              </p>
                              <div className="text-[11px] text-slate-500 font-mono">
                                {row.workMode === 'group' ? 'Kelompok' : 'Individu'}
                                {row.studentClass ? ` · Kelas ${row.studentClass}` : ''}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[13px] font-medium text-slate-800">{row.name}</span>
                          )}
                        </td>
                        <td className="px-2 py-3 align-top text-center whitespace-nowrap">
                          <div className="font-mono text-xs font-semibold tabular-nums text-slate-800">
                            {row.assessmentMode === 'exam' ? 'Ujian' : `Lv ${row.currentLevel}`}
                          </div>
                          {row.assessmentMode !== 'exam' && (
                            <div className="mt-0.5 font-mono text-[11px] tabular-nums">
                              {retryBadges.length > 0 ? (
                                <span
                                  className="font-semibold text-amber-700"
                                  title="Jumlah pengulangan per level"
                                >
                                  {retryBadges.map((b) => `L${b.lv}:${b.count}x`).join(' ')}
                                </span>
                              ) : (
                                <span className="text-slate-400">0x ulang</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-3 align-top text-right font-mono text-xs tabular-nums text-slate-600">
                          {row.levelScores['1'] ?? '-'}
                        </td>
                        <td className="px-2 py-3 align-top text-right font-mono text-xs tabular-nums text-slate-600">
                          {row.levelScores['2'] ?? '-'}
                        </td>
                        <td className="px-2 py-3 align-top text-right font-mono text-xs tabular-nums text-slate-600">
                          {row.levelScores['3'] ?? '-'}
                        </td>
                        <td className="px-2.5 py-3 align-top text-right font-mono text-sm font-bold tabular-nums text-slate-900">
                          {row.totalScore}
                        </td>
                        <td className="px-2.5 py-3 align-top whitespace-nowrap">
                          {row.status === 'completed' ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                              Selesai
                            </span>
                          ) : row.status === 'stopped_at_level' ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              Terhenti (Lv {row.currentLevel})
                            </span>
                          ) : (
                            <span className="text-xs font-semibold text-blue-700">
                              Mengerjakan
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-3 align-top text-center font-mono text-xs tabular-nums whitespace-nowrap">
                          {row.violations > 0 ? (
                            <span
                              title={row.lastViolationReason || 'Pelanggaran keamanan'}
                              className="font-semibold text-red-700"
                            >
                              {row.violations}x
                            </span>
                          ) : (
                            <span className="text-slate-400">0</span>
                          )}
                        </td>
                        <td className="px-3 py-3 align-top text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title="Lihat detail jawaban peserta"
                              onClick={() => handleInspectAnswers(row)}
                              className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>Jawaban</span>
                            </button>
                            <button
                              type="button"
                              title="Log out peserta"
                              aria-label={`Log out ${row.loginId}`}
                              onClick={() => handleForceLogout(row.participantId, row.loginId)}
                              className="rounded border border-slate-200 bg-white p-1.5 text-slate-700 hover:bg-slate-100"
                            >
                              <LogOut className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Paksa submit ujian peserta"
                              aria-label={`Paksa submit ${row.loginId}`}
                              disabled={row.status !== 'in_progress'}
                              onClick={() =>
                                handleForceSubmit(
                                  row.participantId,
                                  row.loginId,
                                  row.quizId,
                                  row.attemptId
                                )
                              }
                              className="rounded border border-amber-200 bg-amber-50 p-1.5 text-amber-800 hover:bg-amber-100 disabled:opacity-40"
                            >
                              <Send className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Reset ujian / teruskan pengerjaan peserta ini"
                              aria-label={`Reset hasil ${row.loginId}`}
                              onClick={() => openResetChoiceForRow(row)}
                              className="rounded border border-red-200 bg-red-50 p-1.5 text-red-700 hover:bg-red-100"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                      );
                    })}
                    {filteredResults.length === 0 && (
                      <tr>
                        <td colSpan={11} className="px-4 py-10 text-center text-sm text-slate-500">
                          Belum ada peserta yang memulai ujian pada kuis ini.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 2: QUIZZES & LEVEL CONFIG */}
          {activeTab === 'quizzes' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Create/Edit Quiz Form */}
              <form
                onSubmit={handleSaveQuiz}
                className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-base font-bold text-slate-900">
                    {editingQuizId ? 'Edit Kuis' : 'Buat Kuis Baru'}
                  </h2>
                  {editingQuizId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingQuizId(null);
                        setQuizTitle('');
                        setQuizDesc('');
                        setQuizAssessmentMode('level');
                        setQuizGlobalDuration(45);
                        setQuizMaxViolations(2);
                        setQuizAccessStart('');
                        setQuizAccessEnd('');
                      }}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800"
                    >
                      Batal Edit
                    </button>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">Judul Kuis</label>
                  <input
                    type="text"
                    required
                    placeholder="Contoh: Tryout UTBK Matematika 2026"
                    value={quizTitle}
                    onChange={(e) => setQuizTitle(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">Deskripsi</label>
                  <textarea
                    rows={2}
                    placeholder="Keterangan singkat ujian..."
                    value={quizDesc}
                    onChange={(e) => setQuizDesc(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Mode Asesmen
                  </label>
                  <select
                    value={quizAssessmentMode}
                    onChange={(e) => setQuizAssessmentMode(e.target.value as AssessmentMode)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="level">Mode Level (Bertingkat &amp; Skor Tampil)</option>
                    <option value="exam">Mode Ujian (Tanpa Level &amp; Tanpa Skor Tampil)</option>
                  </select>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {quizAssessmentMode === 'exam'
                      ? 'Semua soal ditampilkan langsung tanpa tahapan level dan peserta tidak melihat skor akhir.'
                      : 'Peserta mengerjakan soal per level dan harus mencapai KKM untuk naik ke level berikutnya.'}
                  </p>
                </div>

                <div className={`grid gap-3 ${quizAssessmentMode === 'exam' ? 'grid-cols-1' : 'grid-cols-2'}`}>
                  {quizAssessmentMode !== 'exam' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Jumlah Level (1–3)
                      </label>
                      <select
                        value={quizTotalLevels}
                        onChange={(e) => setQuizTotalLevels(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                      >
                        <option value={1}>1 Level</option>
                        <option value={2}>2 Level</option>
                        <option value={3}>3 Level</option>
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Durasi Global (Menit)
                    </label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={quizGlobalDuration}
                      onChange={(e) => setQuizGlobalDuration(Math.max(1, Number(e.target.value) || 45))}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Anti-Cheat Warning Limit Setting */}
                <div>
                  <label
                    htmlFor="quiz-max-violations"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Batas Peringatan Kecurangan (0–20 kali)
                  </label>
                  <div className="mt-1 flex items-center gap-2.5">
                    <input
                      id="quiz-max-violations"
                      type="number"
                      min={0}
                      max={20}
                      step={1}
                      required
                      value={quizMaxViolations}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === '') {
                          setQuizMaxViolations(0);
                          return;
                        }
                        const parsed = Number(raw);
                        if (!Number.isNaN(parsed)) {
                          setQuizMaxViolations(Math.round(Math.min(20, Math.max(0, parsed))));
                        }
                      }}
                      className="w-28 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-blue-700 focus:outline-none"
                    />
                    <span className="text-xs text-slate-600">
                      {quizMaxViolations === 0
                        ? 'Langsung submit otomatis pada pelanggaran ke-1'
                        : `Auto-submit otomatis pada pelanggaran ke-${quizMaxViolations + 1}`}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                    Menentukan berapa kali peserta diberi peringatan kecurangan (pindah tab, split-screen, atau screenshot) sebelum jawaban dikirim otomatis.
                  </p>
                </div>

                {/* Access Schedule (Day, Date & Time) */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                      <Calendar className="h-3.5 w-3.5 text-blue-700" />
                      <span>Jadwal Akses Paket Soal (Hari, Tanggal &amp; Jam)</span>
                    </div>
                    {(quizAccessStart || quizAccessEnd) && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuizAccessStart('');
                          setQuizAccessEnd('');
                        }}
                        className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 underline"
                      >
                        Reset (Bebas)
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="quiz-access-start"
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Mulai Bisa Diakses
                      </label>
                      <input
                        id="quiz-access-start"
                        type="datetime-local"
                        value={quizAccessStart}
                        onChange={(e) => setQuizAccessStart(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                      />
                      {quizAccessStart && (
                        <p className="mt-1 text-[11px] font-medium text-blue-700">
                          {formatQuizScheduleDateTime(datetimeLocalInputToIso(quizAccessStart))}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="quiz-access-end"
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Batas Akhir Akses
                      </label>
                      <input
                        id="quiz-access-end"
                        type="datetime-local"
                        min={quizAccessStart || undefined}
                        value={quizAccessEnd}
                        onChange={(e) => setQuizAccessEnd(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                      />
                      {quizAccessEnd && (
                        <p className="mt-1 text-[11px] font-medium text-slate-600">
                          {formatQuizScheduleDateTime(datetimeLocalInputToIso(quizAccessEnd))}
                        </p>
                      )}
                    </div>
                  </div>

                  <p className="text-[11px] leading-relaxed text-slate-500">
                    Opsional. Kosongkan jika paket soal boleh diakses kapan saja selama berstatus Aktif.
                  </p>
                </div>

                {quizAssessmentMode !== 'exam' && (
                  <div className="space-y-3 border-t border-slate-100 pt-3">
                    <p className="text-xs font-semibold text-slate-700">
                      Konfigurasi Tiap Level (Naik level otomatis jika skor terpenuhi)
                    </p>
                    {quizLevelConfigs.slice(0, quizTotalLevels).map((cfg, idx) => (
                      <div
                        key={cfg.level}
                        className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2"
                      >
                        <div className="text-xs font-bold text-slate-800">Level {cfg.level}</div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div className="sm:col-span-2">
                            <label className="block text-[11px] text-slate-500">Nama Level</label>
                            <input
                              type="text"
                              placeholder="Nama Level"
                              value={cfg.title}
                              onChange={(e) => {
                                const next = [...quizLevelConfigs];
                                next[idx] = { ...cfg, title: e.target.value };
                                setQuizLevelConfigs(next);
                              }}
                              className="mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500">
                              Skor Min. Lolos
                            </label>
                            <input
                              type="number"
                              min={0}
                              step="any"
                              value={cfg.minPassingScore}
                              onChange={(e) => {
                                const next = [...quizLevelConfigs];
                                next[idx] = { ...cfg, minPassingScore: Number(e.target.value) || 0 };
                                setQuizLevelConfigs(next);
                              }}
                              className="mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums"
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={quizActivateNow}
                    onChange={(e) => setQuizActivateNow(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  <span>Aktifkan paket soal ini (bisa lebih dari 1 paket aktif)</span>
                </label>

                <button
                  type="submit"
                  className="w-full rounded-lg bg-blue-700 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  {editingQuizId ? 'Simpan Perubahan' : 'Buat Kuis'}
                </button>
              </form>

              {/* Quizzes List */}
              <div className="lg:col-span-7 space-y-4">
                {quizzes.map((q) => {
                  const totalQuizQuestions = Object.values(q.questionCounts || {}).reduce(
                    (sum, c) => sum + c,
                    0
                  );
                  const hasSchedule = Boolean(q.accessStartAt || q.accessEndAt);
                  const scheduleStatus = getQuizAccessWindowStatus(q.accessStartAt, q.accessEndAt);
                  return (
                  <div
                    key={q.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col gap-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-display text-base font-bold text-slate-900">
                            {q.title}
                          </h3>
                          {q.isActive && (
                            <span className="text-xs font-semibold text-emerald-700">
                              · Aktif
                            </span>
                          )}
                          {q.isActive && hasSchedule && scheduleStatus === 'upcoming' && (
                            <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                              Terjadwal
                            </span>
                          )}
                          {q.isActive && hasSchedule && scheduleStatus === 'closed' && (
                            <span className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">
                              Jadwal Berakhir
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-sm text-slate-600">{q.description}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500 font-mono tabular-nums">
                          <span>
                            {q.assessmentMode === 'exam'
                              ? 'Mode Ujian (Tanpa Level)'
                              : `Mode Level · ${q.totalLevels} Level`}
                          </span>
                          <span>·</span>
                          <span>Durasi Global {q.globalDurationMinutes || 45} mnt</span>
                          <span>·</span>
                          <span>Batas Peringatan {typeof q.maxViolations === 'number' ? q.maxViolations : 2}x</span>
                          <span>·</span>
                          <span>{q.participantCount ?? 0} Peserta</span>
                          <span>·</span>
                          <span>
                            {q.assessmentMode === 'exam'
                              ? `Total Soal: ${totalQuizQuestions}`
                              : `Soal: ${Array.from({ length: q.totalLevels }, (_, i) => i + 1)
                                  .map((lv) => `L${lv}=${q.questionCounts?.[lv] ?? 0}`)
                                  .join(' / ')}`}
                          </span>
                        </div>
                        <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-600">
                          <Clock className="h-3.5 w-3.5 shrink-0 text-blue-700" />
                          <span>
                            <span className="font-semibold text-slate-700">Jadwal Akses:</span>{' '}
                            {formatQuizScheduleRange(q.accessStartAt, q.accessEndAt)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {q.isActive ? (
                          <button
                            type="button"
                            onClick={() => handleToggleQuizActive(q, false)}
                            className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                          >
                            Nonaktifkan
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleToggleQuizActive(q, true)}
                            className="rounded-lg border border-emerald-700 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                          >
                            Aktifkan
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => startEditQuiz(q)}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteQuiz(q.id)}
                          aria-label={`Hapus kuis ${q.title}`}
                          className="rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 3: QUESTIONS & EXCEL/CSV IMPORT */}
          {activeTab === 'questions' && (
            <div className="space-y-6">
              {/* Top Controls: Level Selector & Excel Bulk Import */}
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4">
                {selectedQuiz?.assessmentMode === 'exam' ? (
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                    <span className="rounded-md bg-blue-50 px-3 py-1.5 text-blue-800">
                      Mode Ujian (Tanpa Level) · Total {questions.length} Soal
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                    {Array.from({ length: selectedQuiz?.totalLevels || 3 }, (_, idx) => idx + 1).map(
                      (lv) => (
                        <button
                          key={lv}
                          type="button"
                          onClick={() => setQuestionLevel(lv)}
                          className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                            questionLevel === lv
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Level {lv} ({selectedQuiz?.questionCounts?.[lv] ?? 0})
                        </button>
                      )
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-stretch rounded-lg border border-emerald-700 overflow-hidden">
                    <select
                      aria-label="Pilih format ekspor bank soal"
                      value={exportQuestionFormat}
                      onChange={(e) =>
                        setExportQuestionFormat(e.target.value as QuestionExportFormat)
                      }
                      className="bg-white px-2.5 py-2 text-xs font-semibold text-emerald-800 focus:outline-none border-r border-emerald-200"
                    >
                      <option value="xlsx">Excel (.xlsx)</option>
                      <option value="csv">CSV (.csv)</option>
                      <option value="docx">Word (.docx)</option>
                      <option value="pdf">PDF (.pdf)</option>
                    </select>
                    <button
                      type="button"
                      onClick={handleExportQuestions}
                      disabled={
                        exportingQuestions ||
                        Object.values(selectedQuiz?.questionCounts || {}).reduce(
                          (a, b) => a + b,
                          0
                        ) === 0
                      }
                      className="inline-flex items-center gap-1.5 bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{exportingQuestions ? 'Mengekspor...' : 'Ekspor Bank Soal'}</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={downloadQuestionTemplate}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    <span>Unduh Template Excel</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowDocFormatHelp((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <span>{showDocFormatHelp ? 'Tutup Panduan Word' : 'Panduan Word (.docx)'}</span>
                  </button>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.docx"
                    onChange={handleImportFile}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={importingQuestions}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>
                      {importingQuestions ? 'Memproses File...' : 'Impor Excel / Word'}
                    </span>
                  </button>
                </div>
              </div>

              {showDocFormatHelp && (
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 text-xs text-slate-700 space-y-2">
                  <p className="font-semibold text-blue-900">
                    Format Impor Dokumen Word (.docx)
                  </p>
                  <p className="leading-relaxed">
                    Untuk file <strong>Word (.docx)</strong> Anda dapat menggunakan <strong>tabel</strong> dengan kolom header seperti Template Excel (<code className="font-mono">QuestionText</code>, <code className="font-mono">OptionA</code>–<code className="font-mono">OptionE</code>, <code className="font-mono">CorrectAnswer</code>, <code className="font-mono">Level</code>, <code className="font-mono">Points</code>) atau menggunakan <strong>teks bernomor</strong>:
                  </p>
                  <pre className="overflow-x-auto rounded-lg border border-blue-200 bg-white p-3 font-mono text-[11px] leading-relaxed text-slate-800">
{`1. Berapakah hasil dari 2x + 4 = 10?
A. 2
B. 3
C. 4
D. 5
Kunci: B
Level: 1
Bobot: 10`}
                  </pre>
                  <p className="text-[11px] text-slate-600">
                    Mendukung juga jenis soal lain dengan menambahkan baris opsional <code className="font-mono">Jenis: multiple_choice</code> (atau kunci <code className="font-mono">A,C</code>), <code className="font-mono">Jenis: true_false_statements</code> dengan <code className="font-mono">Pernyataan: ... | ...</code> &amp; <code className="font-mono">Kunci: 1:B,2:S</code>, serta <code className="font-mono">Jenis: matching</code> dengan <code className="font-mono">Item Kiri: ... | ...</code>.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Manual Question Form */}
                <form
                  onSubmit={handleSaveQuestion}
                  className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-base font-bold text-slate-900">
                      {selectedQuiz?.assessmentMode === 'exam'
                        ? editingQuestionId
                          ? 'Edit Soal Ujian'
                          : 'Tambah Soal Ujian'
                        : editingQuestionId
                        ? `Edit Soal Level ${questionLevel}`
                        : `Tambah Soal Level ${questionLevel}`}
                    </h2>
                    {editingQuestionId && (
                      <button
                        type="button"
                        onClick={() => resetQuestionForm('single_choice')}
                        className="text-xs text-slate-500 hover:text-slate-900"
                      >
                        Batal
                      </button>
                    )}
                  </div>

                  <div
                    className={`grid gap-3 ${
                      selectedQuiz?.assessmentMode !== 'exam' && (selectedQuiz?.totalLevels || 3) > 1
                        ? 'grid-cols-1 sm:grid-cols-3'
                        : 'grid-cols-1'
                    }`}
                  >
                    <div
                      className={
                        selectedQuiz?.assessmentMode !== 'exam' &&
                        (selectedQuiz?.totalLevels || 3) > 1
                          ? 'sm:col-span-2'
                          : ''
                      }
                    >
                      <label className="block text-xs font-semibold text-slate-700">
                        Jenis Soal
                      </label>
                      <select
                        value={qType}
                        onChange={(e) => handleQuestionTypeChange(e.target.value as QuestionType)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
                      >
                        {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map((typeKey) => (
                          <option key={typeKey} value={typeKey}>
                            {QUESTION_TYPE_LABELS[typeKey]}
                          </option>
                        ))}
                      </select>
                    </div>

                    {selectedQuiz?.assessmentMode !== 'exam' &&
                      (selectedQuiz?.totalLevels || 3) > 1 && (
                        <div>
                          <label
                            htmlFor="question-form-level"
                            className="block text-xs font-semibold text-slate-700"
                          >
                            Level Soal
                          </label>
                          <select
                            id="question-form-level"
                            value={qLevel}
                            onChange={(e) => setQLevel(Number(e.target.value) || 1)}
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
                          >
                            {Array.from(
                              { length: selectedQuiz?.totalLevels || 3 },
                              (_, i) => i + 1
                            ).map((lv) => (
                              <option key={lv} value={lv}>
                                Level {lv}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                  </div>

                  <LatexHelperBar
                    activeFieldLabel={getActiveLatexLabel(activeLatexTarget)}
                    onInsert={handleLatexInsert}
                  />

                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Teks Soal (Mendukung Bold, Italic, Underline, Coret &amp; LaTeX)
                    </label>
                    <textarea
                      ref={qTextRef}
                      required
                      rows={3}
                      placeholder="Contoh: Tentukan nilai $x$ jika $\frac{2x + 4}{2} = 5$..."
                      value={qText}
                      onKeyDown={handleRichFormatKeyDown}
                      onFocus={(e) => {
                        setActiveLatexTarget('qText');
                        activeLatexElRef.current = e.currentTarget;
                      }}
                      onChange={(e) => setQText(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                    />
                    {qText.trim() && (
                      <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <p className="mb-1 text-[11px] font-medium text-slate-500">Pratinjau:</p>
                        <MathText text={qText} className="text-sm text-slate-800" />
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      URL Gambar Soal / Upload Gambar (Opsional)
                    </label>
                    <div className="mt-1 flex flex-wrap gap-2">
                      <input
                        type="text"
                        placeholder="https://... / link Google Drive / atau upload gambar"
                        value={qImageUrl}
                        onChange={(e) => setQImageUrl(e.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:border-blue-700 focus:outline-none"
                      />
                      <input
                        ref={questionImageInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
                        onChange={handleUploadQuestionImage}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={uploadingQuestionImage}
                        onClick={() => questionImageInputRef.current?.click()}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        <Upload className="h-3.5 w-3.5 text-blue-700" />
                        <span>{uploadingQuestionImage ? 'Mengunggah...' : 'Upload Gambar'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDrivePickerOpen(true)}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                      >
                        <HardDrive className="h-3.5 w-3.5" />
                        <span>Google Drive</span>
                      </button>
                    </div>
                    {qImageUrl.trim() && (
                      <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-500">
                            Pratinjau Gambar:
                          </span>
                          <button
                            type="button"
                            onClick={() => setQImageUrl('')}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600 hover:text-red-700"
                          >
                            <X className="h-3 w-3" />
                            <span>Hapus Gambar</span>
                          </button>
                        </div>
                        <QuestionImage
                          src={qImageUrl}
                          alt="Pratinjau ilustrasi soal"
                          showErrorHint
                          className="mx-auto max-h-44 rounded border border-slate-200 bg-white object-contain"
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Teks Soal Setelah Gambar (Opsional — Bold, Italic, Underline, Coret &amp; LaTeX)
                    </label>
                    <textarea
                      ref={qTextAfterRef}
                      rows={2}
                      placeholder="Kosongkan jika tidak diperlukan. Contoh: Berdasarkan diagram tersebut, tentukan nilai..."
                      value={qTextAfter}
                      onKeyDown={handleRichFormatKeyDown}
                      onFocus={(e) => {
                        setActiveLatexTarget('qTextAfter');
                        activeLatexElRef.current = e.currentTarget;
                      }}
                      onChange={(e) => setQTextAfter(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                    />
                    {qTextAfter.trim() && (
                      <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <p className="mb-1 text-[11px] font-medium text-slate-500">
                          Pratinjau Teks Setelah Gambar:
                        </p>
                        <MathText text={qTextAfter} className="text-sm text-slate-800" />
                      </div>
                    )}
                  </div>

                  {/* Dynamic Options Editor per Question Type */}
                  {(qType === 'single_choice' || qType === 'multiple_choice') && (
                    <>
                      <div className="space-y-2">
                        <label className="block text-xs font-semibold text-slate-700">
                          Pilihan Jawaban (Mendukung Format Teks &amp; LaTeX)
                        </label>
                        {(['A', 'B', 'C', 'D', 'E'] as const).map((key) => {
                          const optVal = qOptions[key] || '';
                          return (
                            <div key={key} className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="w-6 text-center font-mono text-xs font-bold text-slate-600">
                                  {key}
                                </span>
                                <input
                                  type="text"
                                  required={key !== 'E'}
                                  placeholder={key === 'E' ? 'Opsi E (opsional)' : `Opsi ${key} (misal: $\\frac{1}{2}$)`}
                                  value={optVal}
                                  onFocus={(e) => {
                                    setActiveLatexTarget(`opt:${key}`);
                                    activeLatexElRef.current = e.currentTarget;
                                  }}
                                  onChange={(e) =>
                                    setQOptions((prev) => ({ ...prev, [key]: e.target.value }))
                                  }
                                  className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-blue-700 focus:outline-none"
                                />
                              </div>
                              {optVal.trim() && hasLatexSyntax(optVal) && (
                                <div className="ml-8 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800">
                                  <MathText text={optVal} className="text-xs" />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <div className="grid grid-cols-2 gap-3 items-start">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            {qType === 'multiple_choice'
                              ? 'Kunci Jawaban (>1)'
                              : 'Kunci Jawaban'}
                          </label>
                          {qType === 'single_choice' ? (
                            <select
                              value={qCorrect}
                              onChange={(e) => setQCorrect(e.target.value)}
                              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                            >
                              {(['A', 'B', 'C', 'D', 'E'] as const).map((k) => (
                                <option key={k} value={k}>
                                  {k}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {(['A', 'B', 'C', 'D', 'E'] as const).map((k) => {
                                const selectedList = normalizeMultipleChoiceAnswer(qCorrect)
                                  .split(',')
                                  .filter(Boolean);
                                const isChecked = selectedList.includes(k);
                                return (
                                  <button
                                    key={k}
                                    type="button"
                                    onClick={() => {
                                      const next = isChecked
                                        ? selectedList.filter((item) => item !== k)
                                        : [...selectedList, k];
                                      setQCorrect(next.sort().join(','));
                                    }}
                                    className={`h-8 w-8 rounded-lg border font-mono text-xs font-bold transition-colors ${
                                      isChecked
                                        ? 'border-blue-700 bg-blue-700 text-white'
                                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    {k}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            Bobot Poin
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            required
                            placeholder="Contoh: 2.5 atau 10"
                            value={qPoints}
                            onChange={(e) => setQPoints(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                          />
                        </div>
                      </div>
                    </>
                  )}

                  {qType === 'true_false_statements' && (
                    <>
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <label className="block text-xs font-semibold text-slate-700">
                            Daftar Pernyataan & Kunci (Benar / Salah)
                          </label>
                          {qStatements.length < 6 && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextIdx = qStatements.length + 1;
                                const map = parseIndexedAnswerMap(qCorrect);
                                map[String(nextIdx)] = 'B';
                                setQStatements((prev) => [...prev, '']);
                                setQCorrect(serializeIndexedAnswerMap(map, nextIdx));
                              }}
                              className="text-xs font-semibold text-blue-700 hover:underline"
                            >
                              + Tambah Pernyataan
                            </button>
                          )}
                        </div>

                        {qStatements.map((stmt, idx) => {
                          const keyNum = String(idx + 1);
                          const currentMap = parseIndexedAnswerMap(qCorrect);
                          const val = currentMap[keyNum] === 'S' ? 'S' : 'B';
                          return (
                            <div
                              key={idx}
                              className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-2"
                            >
                              <div className="flex items-center gap-2">
                                <span className="w-5 text-center font-mono text-xs font-bold text-slate-600">
                                  {idx + 1}.
                                </span>
                                <input
                                  type="text"
                                  required
                                  placeholder={`Teks pernyataan ${idx + 1}`}
                                  value={stmt}
                                  onFocus={(e) => {
                                    setActiveLatexTarget(`stmt:${idx}`);
                                    activeLatexElRef.current = e.currentTarget;
                                  }}
                                  onChange={(e) => {
                                    const next = [...qStatements];
                                    next[idx] = e.target.value;
                                    setQStatements(next);
                                  }}
                                  className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus:border-blue-700 focus:outline-none"
                                />
                                {qStatements.length > 2 && (
                                  <button
                                    type="button"
                                    aria-label="Hapus pernyataan"
                                    onClick={() => {
                                      const next = qStatements.filter((_, i) => i !== idx);
                                      const map: Record<string, string> = {};
                                      next.forEach((_, newI) => {
                                        const oldKey = newI >= idx ? String(newI + 2) : String(newI + 1);
                                        map[String(newI + 1)] = currentMap[oldKey] === 'S' ? 'S' : 'B';
                                      });
                                      setQStatements(next);
                                      setQCorrect(serializeIndexedAnswerMap(map, next.length));
                                    }}
                                    className="rounded border border-red-200 bg-white p-1 text-red-700 hover:bg-red-50"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                              {stmt.trim() && hasLatexSyntax(stmt) && (
                                <div className="ml-7 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800">
                                  <MathText text={stmt} className="text-xs" />
                                </div>
                              )}
                              <div className="flex items-center gap-2 pl-7">
                                <span className="text-[11px] font-medium text-slate-500">Kunci:</span>
                                {(['B', 'S'] as const).map((tf) => (
                                  <button
                                    key={tf}
                                    type="button"
                                    onClick={() => {
                                      const nextMap = { ...currentMap, [keyNum]: tf };
                                      setQCorrect(serializeIndexedAnswerMap(nextMap, qStatements.length));
                                    }}
                                    className={`rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors ${
                                      val === tf
                                        ? 'border-blue-700 bg-blue-700 text-white'
                                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                                    }`}
                                  >
                                    {tf === 'B' ? 'Benar' : 'Salah'}
                                  </button>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Bobot Poin
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          required
                          placeholder="Contoh: 2.5 atau 10"
                          value={qPoints}
                          onChange={(e) => setQPoints(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                        />
                      </div>
                    </>
                  )}

                  {qType === 'matching' && (
                    <>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <label className="block text-xs font-semibold text-slate-700">
                            Pilihan Kanan (Pasangan A, B, C...)
                          </label>
                          {Object.keys(qRightOptions).length < 6 && (
                            <button
                              type="button"
                              onClick={() => {
                                const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
                                const nextKey = letters[Object.keys(qRightOptions).length];
                                if (nextKey) {
                                  setQRightOptions((prev) => ({ ...prev, [nextKey]: '' }));
                                }
                              }}
                              className="text-xs font-semibold text-blue-700 hover:underline"
                            >
                              + Tambah Pilihan Kanan
                            </button>
                          )}
                        </div>
                        {Object.entries(qRightOptions).map(([rKey, rVal], idx, arr) => (
                          <div key={rKey} className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="w-6 text-center font-mono text-xs font-bold text-slate-600">
                                {rKey}
                              </span>
                              <input
                                type="text"
                                required
                                placeholder={`Pilihan kanan ${rKey}`}
                                value={rVal}
                                onFocus={(e) => {
                                  setActiveLatexTarget(`right:${rKey}`);
                                  activeLatexElRef.current = e.currentTarget;
                                }}
                                onChange={(e) =>
                                  setQRightOptions((prev) => ({ ...prev, [rKey]: e.target.value }))
                                }
                                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-blue-700 focus:outline-none"
                              />
                              {arr.length > 2 && (
                                <button
                                  type="button"
                                  aria-label="Hapus pilihan kanan"
                                  onClick={() => {
                                    const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
                                    const remaining = arr.filter((_, i) => i !== idx).map(([, v]) => v);
                                    const nextRight: Record<string, string> = {};
                                    remaining.forEach((v, i) => {
                                      nextRight[letters[i]] = v;
                                    });
                                    setQRightOptions(nextRight);
                                  }}
                                  className="rounded border border-red-200 p-1 text-red-700 hover:bg-red-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                            {rVal.trim() && hasLatexSyntax(rVal) && (
                              <div className="ml-8 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800">
                                <MathText text={rVal} className="text-xs" />
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      <div className="space-y-2 border-t border-slate-100 pt-3">
                        <div className="flex items-center justify-between">
                          <label className="block text-xs font-semibold text-slate-700">
                            Item Kiri & Kunci Pasangannya
                          </label>
                          {qLeftItems.length < 6 && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextIdx = qLeftItems.length + 1;
                                const map = parseIndexedAnswerMap(qCorrect);
                                const rightKeys = Object.keys(qRightOptions);
                                map[String(nextIdx)] = rightKeys[nextIdx - 1] || rightKeys[0] || 'A';
                                setQLeftItems((prev) => [...prev, '']);
                                setQCorrect(serializeIndexedAnswerMap(map, nextIdx));
                              }}
                              className="text-xs font-semibold text-blue-700 hover:underline"
                            >
                              + Tambah Item Kiri
                            </button>
                          )}
                        </div>
                        {qLeftItems.map((leftVal, idx) => {
                          const keyNum = String(idx + 1);
                          const currentMap = parseIndexedAnswerMap(qCorrect);
                          const rightKeys = Object.keys(qRightOptions);
                          const selectedRight =
                            currentMap[keyNum] && rightKeys.includes(currentMap[keyNum])
                              ? currentMap[keyNum]
                              : rightKeys[0] || 'A';
                          return (
                            <div key={idx} className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="w-5 text-center font-mono text-xs font-bold text-slate-600">
                                  {idx + 1}.
                                </span>
                                <input
                                  type="text"
                                  required
                                  placeholder={`Item kiri ${idx + 1}`}
                                  value={leftVal}
                                  onFocus={(e) => {
                                    setActiveLatexTarget(`left:${idx}`);
                                    activeLatexElRef.current = e.currentTarget;
                                  }}
                                  onChange={(e) => {
                                    const next = [...qLeftItems];
                                    next[idx] = e.target.value;
                                    setQLeftItems(next);
                                  }}
                                  className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-blue-700 focus:outline-none"
                                />
                                <select
                                  aria-label={`Pasangan item ${idx + 1}`}
                                  value={selectedRight}
                                  onChange={(e) => {
                                    const nextMap = { ...currentMap, [keyNum]: e.target.value };
                                    setQCorrect(serializeIndexedAnswerMap(nextMap, qLeftItems.length));
                                  }}
                                  className="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs font-semibold"
                                >
                                  {rightKeys.map((rk) => (
                                    <option key={rk} value={rk}>
                                      → {rk}
                                    </option>
                                  ))}
                                </select>
                                {qLeftItems.length > 2 && (
                                  <button
                                    type="button"
                                    aria-label="Hapus item kiri"
                                    onClick={() => {
                                      const next = qLeftItems.filter((_, i) => i !== idx);
                                      const map: Record<string, string> = {};
                                      next.forEach((_, newI) => {
                                        const oldKey = newI >= idx ? String(newI + 2) : String(newI + 1);
                                        map[String(newI + 1)] = currentMap[oldKey] || rightKeys[0] || 'A';
                                      });
                                      setQLeftItems(next);
                                      setQCorrect(serializeIndexedAnswerMap(map, next.length));
                                    }}
                                    className="rounded border border-red-200 p-1 text-red-700 hover:bg-red-50"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                              {leftVal.trim() && hasLatexSyntax(leftVal) && (
                                <div className="ml-7 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800">
                                  <MathText text={leftVal} className="text-xs" />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Bobot Poin
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          required
                          placeholder="Contoh: 2.5 atau 10"
                          value={qPoints}
                          onChange={(e) => setQPoints(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                        />
                      </div>
                    </>
                  )}

                  <button
                    type="submit"
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{editingQuestionId ? 'Perbarui Soal' : 'Simpan Soal'}</span>
                  </button>
                </form>

                {/* Question Bank List */}
                <div className="lg:col-span-7 min-w-0 space-y-4">
                  {questions.length > 0 && (
                    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={
                              questions.length > 0 &&
                              questions.every((q) => selectedQuestionIds.includes(q.id))
                            }
                            onChange={toggleAllQuestions}
                            className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />
                          <span>Pilih Semua ({questions.length} soal)</span>
                        </label>
                        {selectedQuestionIds.length === 0 ? (
                          <span className="text-[11px] text-slate-500">
                            Centang soal untuk ganti poin massal atau pindah level
                          </span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="rounded-md bg-blue-50 px-2.5 py-1 text-xs font-bold text-blue-800">
                              {selectedQuestionIds.length} soal dipilih
                            </span>
                            <button
                              type="button"
                              onClick={() => setSelectedQuestionIds([])}
                              className="text-xs font-medium text-slate-500 hover:text-slate-900"
                            >
                              Batal Pilih
                            </button>
                          </div>
                        )}
                      </div>

                      {selectedQuestionIds.length > 0 && (
                        <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
                          <div className="flex items-center gap-1.5">
                            <label
                              htmlFor="bulk-question-points"
                              className="text-xs font-semibold text-slate-700 whitespace-nowrap"
                            >
                              Poin Baru:
                            </label>
                            <input
                              id="bulk-question-points"
                              type="text"
                              inputMode="decimal"
                              placeholder="2.5"
                              value={bulkQuestionPoints}
                              onChange={(e) => setBulkQuestionPoints(e.target.value)}
                              className="w-20 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono font-semibold text-slate-800 tabular-nums focus:border-blue-700 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={bulkBusy}
                              onClick={handleBulkUpdateQuestionPoints}
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Terapkan Poin</span>
                            </button>
                          </div>

                          {selectedQuiz?.assessmentMode !== 'exam' &&
                            (selectedQuiz?.totalLevels || 3) > 1 && (
                              <div className="flex items-center gap-1.5 sm:border-l sm:border-slate-200 sm:pl-3">
                                <label
                                  htmlFor="bulk-question-level"
                                  className="text-xs font-semibold text-slate-700 whitespace-nowrap"
                                >
                                  Pindah ke:
                                </label>
                                <select
                                  id="bulk-question-level"
                                  value={bulkQuestionTargetLevel}
                                  onChange={(e) =>
                                    setBulkQuestionTargetLevel(Number(e.target.value) || 1)
                                  }
                                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 focus:border-blue-700 focus:outline-none"
                                >
                                  {Array.from(
                                    { length: selectedQuiz?.totalLevels || 3 },
                                    (_, i) => i + 1
                                  ).map((lv) => (
                                    <option key={lv} value={lv}>
                                      Level {lv}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  disabled={bulkBusy || bulkQuestionTargetLevel === questionLevel}
                                  onClick={handleBulkMoveQuestionLevel}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                                >
                                  <Layers className="h-3.5 w-3.5" />
                                  <span>Pindah Level</span>
                                </button>
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  )}

                  {questions.map((q, idx) => {
                    const isChecked = selectedQuestionIds.includes(q.id);
                    return (
                    <div
                      key={q.id}
                      className={`rounded-xl border p-5 space-y-3 transition-colors ${
                        isChecked
                          ? 'border-blue-400 bg-blue-50/20'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleQuestionSelection(q.id)}
                            aria-label={`Pilih soal #${idx + 1}`}
                            className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />
                          <div className="text-xs font-mono text-slate-500 tabular-nums">
                            Soal #{idx + 1} ·{' '}
                            <span className="font-sans font-semibold text-blue-700">
                              {QUESTION_TYPE_SHORT_LABELS[q.questionType]}
                            </span>{' '}
                            · Level {q.level} · Bobot {q.points} poin · Kunci:{' '}
                            <strong className="text-emerald-700">{q.correctAnswer}</strong>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {selectedQuiz?.assessmentMode !== 'exam' &&
                            (selectedQuiz?.totalLevels || 3) > 1 && (
                              <select
                                aria-label={`Pindah level soal #${idx + 1}`}
                                value={q.level}
                                disabled={bulkBusy}
                                onChange={(e) =>
                                  handleMoveSingleQuestionLevel(q, Number(e.target.value) || 1)
                                }
                                title="Pindahkan soal ke level lain tanpa menghapus"
                                className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 focus:border-blue-700 focus:outline-none disabled:opacity-50"
                              >
                                {Array.from(
                                  { length: selectedQuiz?.totalLevels || 3 },
                                  (_, i) => i + 1
                                ).map((lv) => (
                                  <option key={lv} value={lv}>
                                    Level {lv}
                                  </option>
                                ))}
                              </select>
                            )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingQuestionId(q.id);
                              setQLevel(q.level);
                              setQType(q.questionType);
                              setQText(q.questionText);
                              setQTextAfter(q.questionTextAfter || '');
                              setQImageUrl(q.imageUrl || '');
                              setQOptions({
                                A: q.options.A || '',
                                B: q.options.B || '',
                                C: q.options.C || '',
                                D: q.options.D || '',
                                E: q.options.E || '',
                              });
                              setQStatements(
                                q.options.statements && q.options.statements.length >= 2
                                  ? q.options.statements
                                  : ['', '', '']
                              );
                              setQLeftItems(
                                q.options.leftItems && q.options.leftItems.length >= 2
                                  ? q.options.leftItems
                                  : ['', '', '']
                              );
                              setQRightOptions(
                                q.options.rightOptions &&
                                  Object.keys(q.options.rightOptions).length >= 2
                                  ? q.options.rightOptions
                                  : { A: '', B: '', C: '', D: '' }
                              );
                              setQCorrect(q.correctAnswer);
                              setQPoints(String(q.points));
                            }}
                            aria-label="Edit soal"
                            className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteQuestion(q.id)}
                            aria-label="Hapus soal"
                            className="rounded-md border border-red-200 p-1.5 text-red-700 hover:bg-red-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <MathText text={q.questionText} className="text-sm font-medium text-slate-900" />

                      {q.imageUrl && (
                        <QuestionImage
                          src={q.imageUrl}
                          alt="Ilustrasi soal"
                          showErrorHint
                          className="max-h-44 rounded-lg border border-slate-200 bg-white object-contain"
                        />
                      )}

                      {q.questionTextAfter && q.questionTextAfter.trim() && (
                        <MathText text={q.questionTextAfter} className="text-sm font-medium text-slate-900" />
                      )}

                      {(q.questionType === 'single_choice' ||
                        q.questionType === 'multiple_choice') && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                          {(['A', 'B', 'C', 'D', 'E'] as const).map((k) => {
                            const v = q.options[k];
                            if (!v) return null;
                            const correctKeys =
                              q.questionType === 'multiple_choice'
                                ? normalizeMultipleChoiceAnswer(q.correctAnswer).split(',')
                                : [q.correctAnswer.trim().toUpperCase()];
                            const isKey = correctKeys.includes(k);
                            return (
                              <div
                                key={k}
                                className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                                  isKey
                                    ? 'border-emerald-300 bg-emerald-50/70 text-emerald-950 font-medium'
                                    : 'border-slate-200 bg-slate-50 text-slate-700'
                                }`}
                              >
                                <span className="font-mono font-bold shrink-0">{k}.</span>
                                <MathText text={v} />
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {q.questionType === 'true_false_statements' && (
                        <div className="space-y-1.5 pt-1">
                          {(q.options.statements || []).map((stmt, sIdx) => {
                            const tfMap = parseIndexedAnswerMap(q.correctAnswer);
                            const ans = tfMap[String(sIdx + 1)] === 'S' ? 'Salah' : 'Benar';
                            return (
                              <div
                                key={sIdx}
                                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                              >
                                <div className="flex items-start gap-2 text-slate-800">
                                  <span className="font-mono font-bold text-slate-500">
                                    {sIdx + 1}.
                                  </span>
                                  <MathText text={stmt} />
                                </div>
                                <span className="font-mono font-semibold text-emerald-700 shrink-0">
                                  [{ans}]
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {q.questionType === 'matching' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
                          <div className="space-y-1.5">
                            <p className="font-semibold text-slate-500">Item Kiri</p>
                            {(q.options.leftItems || []).map((leftText, lIdx) => {
                              const matchMap = parseIndexedAnswerMap(q.correctAnswer);
                              const targetKey = matchMap[String(lIdx + 1)] || '-';
                              return (
                                <div
                                  key={lIdx}
                                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                                >
                                  <div className="flex items-start gap-2 text-slate-800">
                                    <span className="font-mono font-bold text-slate-500">
                                      {lIdx + 1}.
                                    </span>
                                    <MathText text={leftText} />
                                  </div>
                                  <span className="font-mono font-bold text-emerald-700 shrink-0">
                                    → {targetKey}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                          <div className="space-y-1.5">
                            <p className="font-semibold text-slate-500">Pilihan Kanan</p>
                            {Object.entries(q.options.rightOptions || {}).map(([rKey, rText]) => (
                              <div
                                key={rKey}
                                className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700"
                              >
                                <span className="font-mono font-bold text-slate-600 shrink-0">
                                  {rKey}.
                                </span>
                                <MathText text={rText} />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                  })}
                  {questions.length === 0 && (
                    <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
                      Belum ada soal pada Level {questionLevel}. Tambah soal secara manual atau impor dari file Excel/CSV.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: PARTICIPANTS MANUAL INPUT & GENERATOR (UP TO 500) */}
          {activeTab === 'participants' && (
            <div className="space-y-6">
              {/* Top Section: Tambah / Impor / Generate Akun Peserta */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
                  <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => setParticipantInputMode('manual')}
                      className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                        participantInputMode === 'manual'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Tambah Manual
                    </button>
                    <button
                      type="button"
                      onClick={() => setParticipantInputMode('import')}
                      className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                        participantInputMode === 'import'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Impor Excel
                    </button>
                    <button
                      type="button"
                      onClick={() => setParticipantInputMode('batch')}
                      className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                        participantInputMode === 'batch'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Generate Massal
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <label
                      htmlFor="participant-form-quiz"
                      className="text-xs font-semibold text-slate-700 whitespace-nowrap"
                    >
                      Paket Soal Tujuan:
                    </label>
                    <select
                      id="participant-form-quiz"
                      value={targetParticipantQuizId}
                      onChange={(e) => setParticipantFormQuizId(e.target.value)}
                      className="max-w-xs truncate rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
                    >
                      <option value={ALL_ACTIVE_QUIZZES_ID}>Semua (Paket Aktif)</option>
                      {quizzes.map((q) => (
                        <option key={q.id} value={q.id}>
                          {q.title} {q.isActive ? '(Aktif)' : '(Nonaktif)'}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {participantInputMode === 'manual' ? (
                  <form
                    onSubmit={handleAddManualParticipant}
                    className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end"
                  >
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Username
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="Masukkan username peserta"
                        value={manualLoginId}
                        onChange={(e) => setManualLoginId(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase focus:border-blue-700 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Password
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="Contoh: PASS1234"
                        value={manualPassword}
                        onChange={(e) => setManualPassword(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-700 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Nama Lengkap Peserta
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="Contoh: Andi Wijaya"
                        value={manualName}
                        onChange={(e) => setManualName(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={addingManual || !targetParticipantQuizId}
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Plus className="h-4 w-4" />
                      <span>{addingManual ? 'Menyimpan...' : 'Tambah Akun'}</span>
                    </button>
                  </form>
                ) : participantInputMode === 'import' ? (
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <p className="text-xs leading-relaxed text-slate-600 max-w-2xl">
                      Unduh template Excel, isi kolom <span className="font-mono font-semibold">LoginId</span>,{' '}
                      <span className="font-mono font-semibold">Password</span>, dan{' '}
                      <span className="font-mono font-semibold">Nama</span>, lalu unggah file (.xlsx / .csv) untuk menambahkan banyak akun sekaligus.
                    </p>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={downloadParticipantTemplate}
                        className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <FileSpreadsheet className="h-4 w-4" />
                        <span>Unduh Template Excel</span>
                      </button>

                      <input
                        ref={participantFileInputRef}
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        onChange={handleImportParticipants}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={!targetParticipantQuizId}
                        onClick={() => participantFileInputRef.current?.click()}
                        className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Upload className="h-4 w-4" />
                        <span>Unggah File Peserta (.xlsx / .csv)</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <form
                    onSubmit={handleGenerateParticipants}
                    className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
                  >
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Awalan ID (Prefix)
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={12}
                        placeholder="PESERTA"
                        value={genPrefix}
                        onChange={(e) => setGenPrefix(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase focus:border-blue-700 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Jumlah Akun (1 – 500)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        required
                        value={genCount}
                        onChange={(e) =>
                          setGenCount(Math.min(500, Math.max(1, Number(e.target.value) || 1)))
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-blue-700 focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={generating || !targetParticipantQuizId}
                      className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      {generating ? 'Membuat Akun...' : `Generate ${genCount} Akun Peserta`}
                    </button>
                  </form>
                )}
              </div>

              {/* Full-Width Participants List & Export */}
              <div className="min-w-0 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        placeholder="Cari username atau nama peserta..."
                        value={participantSearch}
                        onChange={(e) => setParticipantSearch(e.target.value)}
                        className="rounded-lg border border-slate-300 py-1.5 pl-9 pr-3 text-sm focus:border-blue-700 focus:outline-none"
                      />
                    </div>

                    <select
                      aria-label="Filter Paket Soal Peserta"
                      value={participantQuizFilter}
                      onChange={(e) => setParticipantQuizFilter(e.target.value)}
                      className="max-w-[240px] truncate rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 focus:border-blue-700 focus:outline-none"
                    >
                      <option value="all">Tampilkan Semua Akun</option>
                      <option value={ALL_ACTIVE_QUIZZES_ID}>Paket: Semua (Paket Aktif)</option>
                      {quizzes.map((q) => (
                        <option key={q.id} value={q.id}>
                          {q.title} {q.isActive ? '(Aktif)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      exportParticipantsToExcel(
                        filteredParticipants,
                        participantQuizFilter === 'all'
                          ? 'Semua-Akun'
                          : participantQuizFilter === ALL_ACTIVE_QUIZZES_ID
                            ? 'Semua-Paket-Aktif'
                            : quizzes.find((q) => q.id === participantQuizFilter)?.title ||
                                selectedQuiz?.title
                      )
                    }
                    disabled={filteredParticipants.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Ekspor Akun Excel ({filteredParticipants.length})</span>
                  </button>
                </div>

                {/* Bulk Actions Bar (Akun Peserta) */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <div className="flex items-center gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700 select-none">
                      <input
                        type="checkbox"
                        checked={allFilteredParticipantsSelected}
                        disabled={filteredParticipants.length === 0}
                        onChange={() => toggleAllFilteredParticipants(filteredParticipants)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                      />
                      <span>Pilih Semua ({filteredParticipants.length})</span>
                    </label>
                    <span className="font-mono text-xs font-semibold text-blue-700 tabular-nums">
                      {selectedParticipantRows.length} dipilih
                    </span>
                    {selectedParticipantRows.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedParticipantIds([])}
                        className="text-xs font-medium text-slate-500 hover:text-slate-800 underline"
                      >
                        Batal Pilih
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-stretch overflow-hidden rounded-lg border border-slate-300 bg-white">
                      <select
                        aria-label="Pilih paket soal tujuan untuk pindah massal"
                        value={bulkTargetQuizId || selectedQuizId}
                        disabled={selectedParticipantRows.length === 0 || bulkBusy}
                        onChange={(e) => setBulkTargetQuizId(e.target.value)}
                        className="max-w-[180px] truncate bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:outline-none disabled:opacity-50 border-r border-slate-200"
                      >
                        <option value={ALL_ACTIVE_QUIZZES_ID}>Semua (Paket Aktif)</option>
                        {quizzes.map((q) => (
                          <option key={q.id} value={q.id}>
                            {q.title}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={
                          selectedParticipantRows.length === 0 ||
                          bulkBusy ||
                          !(bulkTargetQuizId || selectedQuizId)
                        }
                        onClick={() => handleBulkMoveParticipantsQuiz(selectedParticipantRows)}
                        className="inline-flex items-center gap-1.5 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-45 whitespace-nowrap"
                      >
                        <Layers className="h-3.5 w-3.5" />
                        <span>Pindah Paket</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={selectedParticipantRows.length === 0}
                      onClick={() =>
                        exportParticipantsToExcel(
                          selectedParticipantRows,
                          participantQuizFilter === 'all'
                            ? 'Terpilih'
                            : participantQuizFilter === ALL_ACTIVE_QUIZZES_ID
                              ? 'Semua-Paket-Aktif-Terpilih'
                              : quizzes.find((q) => q.id === participantQuizFilter)?.title ||
                                  selectedQuiz?.title
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-45 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Ekspor Terpilih ({selectedParticipantRows.length})</span>
                    </button>

                    <button
                      type="button"
                      disabled={selectedParticipantRows.length === 0 || bulkBusy}
                      onClick={() =>
                        setBulkConfirmModal({
                          kind: 'participants_delete',
                          title: 'Hapus Massal Akun Peserta',
                          description: `Hapus permanen ${selectedParticipantRows.length} akun peserta terpilih beserta seluruh riwayat pengerjaan ujiannya? Tindakan ini tidak dapat dibatalkan.`,
                          confirmLabel: `Hapus Akun (${selectedParticipantRows.length})`,
                          tone: 'red',
                          ids: selectedParticipantRows.map((p) => p.id),
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-45 whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Hapus Massal</span>
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="w-10 px-3 py-3 text-center">
                          <input
                            type="checkbox"
                            aria-label="Pilih semua akun peserta"
                            checked={allFilteredParticipantsSelected}
                            disabled={filteredParticipants.length === 0}
                            onChange={() => toggleAllFilteredParticipants(filteredParticipants)}
                            className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                          />
                        </th>
                        <th className="px-3 py-3">Username</th>
                        <th className="px-3 py-3">Password</th>
                        <th className="px-3 py-3">Nama</th>
                        <th className="px-3 py-3">Status Login</th>
                        <th className="px-3 py-3">Paket Soal</th>
                        <th className="px-3 py-3 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredParticipants.map((p) => {
                        const isChecked = selectedParticipantSet.has(p.id);
                        return (
                        <tr
                          key={p.id}
                          className={
                            isChecked ? 'bg-blue-50/50 hover:bg-blue-50/70' : 'hover:bg-slate-50/80'
                          }
                        >
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              aria-label={`Pilih peserta ${p.loginId}`}
                              checked={isChecked}
                              onChange={() => toggleParticipantSelection(p.id)}
                              className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                            />
                          </td>
                          <td className="px-3 py-2.5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                            {p.loginId}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-xs text-slate-700 whitespace-nowrap">
                            {p.password}
                          </td>
                          <td className="px-3 py-2.5 text-sm font-medium text-slate-800">
                            {p.name}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            {p.isLoggedIn ? (
                              <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                                Aktif di Perangkat
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400">Belum Login</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <select
                              aria-label={`Paket soal untuk ${p.loginId}`}
                              value={p.quizId}
                              onChange={(e) => handleChangeParticipantQuiz(p, e.target.value)}
                              className="max-w-[240px] truncate rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
                            >
                              <option value={ALL_ACTIVE_QUIZZES_ID}>Semua (Paket Aktif)</option>
                              {quizzes.map((q) => (
                                <option key={q.id} value={q.id}>
                                  {q.title} {q.isActive ? '(Aktif)' : ''}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {p.isLoggedIn && (
                                <button
                                  type="button"
                                  title="Logout Paksa & Buka Kunci Perangkat"
                                  onClick={() => handleForceLogout(p.id, p.loginId)}
                                  className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
                                >
                                  <LogOut className="h-3 w-3" />
                                  <span>Lepas</span>
                                </button>
                              )}
                              <button
                                type="button"
                                title="Edit Pengaturan Peserta"
                                onClick={() =>
                                  setEditingParticipant({
                                    id: p.id,
                                    quizId: p.quizId,
                                    loginId: p.loginId,
                                    password: p.password,
                                    name: p.name,
                                  })
                                }
                                className="rounded border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                title="Hapus Akun Peserta"
                                onClick={() => handleDeleteParticipant(p.id)}
                                className="rounded border border-red-200 p-1.5 text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                      {filteredParticipants.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                            Belum ada akun peserta untuk filter ini.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'drive' && (
            <GoogleDrivePanel
              quizzes={quizzes}
              selectedQuizId={selectedQuizId}
              onSelectQuizId={setSelectedQuizId}
              onNotice={showNotice}
              onUseImageInQuestionForm={(imgUrl) => {
                setQImageUrl(imgUrl);
                setActiveTab('questions');
              }}
              onQuestionsImported={async () => {
                await Promise.all([
                  loadQuestions(selectedQuizId, questionLevel, selectedQuizMode === 'exam'),
                  loadQuizzes(),
                ]);
              }}
            />
          )}
        </main>
      </div>

      {/* Modal: Detail Jawaban Siswa untuk Analisis */}
      {inspectResult && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Detail Jawaban Peserta"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-6"
        >
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="font-display text-base sm:text-lg font-bold text-slate-900">
                  Analisis Jawaban:{' '}
                  {inspectResult.row.identitySubmitted &&
                  (inspectResult.row.identityMembers?.length || 0) > 0
                    ? inspectResult.row.identityMembers!
                        .map((m) => `${m.name} (${m.absen})`)
                        .join(', ')
                    : inspectResult.row.name}{' '}
                  ({inspectResult.row.loginId})
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {inspectResult.row.quizTitle}
                  {inspectResult.row.identitySubmitted && (
                    <>
                      {' · '}
                      {inspectResult.row.workMode === 'group' ? 'Kelompok' : 'Individu'}
                      {inspectResult.row.studentClass
                        ? ` Kelas ${inspectResult.row.studentClass}`
                        : ''}
                    </>
                  )}
                  {' · '}Total Skor:{' '}
                  <strong className="font-mono text-slate-900 tabular-nums">
                    {inspectResult.row.totalScore}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectResult(null)}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
                aria-label="Tutup modal jawaban"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
              {inspectResult.questions.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-500">
                  Belum ada soal pada kuis ini.
                </p>
              ) : (
                inspectResult.questions.map((q, idx) => {
                  const ans = getParticipantAnswerForQuestion(inspectResult.row, q);
                  const answered = isQuestionAnswered(q, ans);
                  const correct = answered && isAnswerCorrect(q, ans);
                  return (
                    <div
                      key={q.id}
                      className={`rounded-xl border p-4 space-y-2 ${
                        !answered
                          ? 'border-slate-200 bg-slate-50/70'
                          : correct
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : 'border-red-200 bg-red-50/40'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-mono font-semibold text-slate-700">
                          Soal #{idx + 1} ·{' '}
                          {inspectResult.row.assessmentMode === 'exam'
                            ? 'Ujian'
                            : `Level ${q.level}`}{' '}
                          · {QUESTION_TYPE_SHORT_LABELS[q.questionType]} ({q.points} poin)
                        </span>
                        <span
                          className={`font-semibold ${
                            !answered
                              ? 'text-slate-500'
                              : correct
                              ? 'text-emerald-700'
                              : 'text-red-700'
                          }`}
                        >
                          {!answered
                            ? 'Tidak Dijawab (0 poin)'
                            : correct
                            ? `Benar (+${q.points} poin)`
                            : 'Salah (0 poin)'}
                        </span>
                      </div>

                      <MathText
                        text={q.questionText}
                        className="text-sm font-medium text-slate-900"
                      />
                      {q.questionTextAfter && q.questionTextAfter.trim() && (
                        <MathText
                          text={q.questionTextAfter}
                          className="text-sm font-medium text-slate-900"
                        />
                      )}

                      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 pt-1 text-xs font-mono">
                        <span>
                          Jawaban Siswa:{' '}
                          <strong className={correct ? 'text-emerald-700' : 'text-red-700'}>
                            {answered ? ans : '-'}
                          </strong>
                        </span>
                        <span>
                          Kunci:{' '}
                          <strong className="text-slate-900">{q.correctAnswer}</strong>
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button
                type="button"
                onClick={() => setInspectResult(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Edit Pengaturan Akun & Paket Soal Peserta */}
      {editingParticipant && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit Pengaturan Peserta"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
        >
          <form
            onSubmit={handleSaveParticipantEdit}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                Pengaturan Akun Peserta
              </h3>
              <button
                type="button"
                onClick={() => setEditingParticipant(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                aria-label="Tutup modal edit peserta"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Paket Soal yang Dikerjakan
              </label>
              <select
                value={editingParticipant.quizId}
                onChange={(e) =>
                  setEditingParticipant((prev) =>
                    prev ? { ...prev, quizId: e.target.value } : prev
                  )
                }
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
              >
                <option value={ALL_ACTIVE_QUIZZES_ID}>Semua (Paket Aktif)</option>
                {quizzes.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.title} {q.isActive ? '(Aktif)' : '(Nonaktif)'}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                Riwayat hasil pekerjaan peserta dikelola terpisah di menu Hasil & Monitoring.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">Username</label>
              <input
                type="text"
                required
                value={editingParticipant.loginId}
                onChange={(e) =>
                  setEditingParticipant((prev) =>
                    prev ? { ...prev, loginId: e.target.value } : prev
                  )
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">Password</label>
              <input
                type="text"
                required
                value={editingParticipant.password}
                onChange={(e) =>
                  setEditingParticipant((prev) =>
                    prev ? { ...prev, password: e.target.value } : prev
                  )
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">Nama Akun</label>
              <input
                type="text"
                required
                value={editingParticipant.name}
                onChange={(e) =>
                  setEditingParticipant((prev) =>
                    prev ? { ...prev, name: e.target.value } : prev
                  )
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setEditingParticipant(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingParticipantEdit}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {savingParticipantEdit ? 'Menyimpan...' : 'Simpan Pengaturan'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Konfirmasi Bulk Action */}
      {bulkConfirmModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={bulkConfirmModal.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    bulkConfirmModal.tone === 'red'
                      ? 'bg-red-50 text-red-700'
                      : bulkConfirmModal.tone === 'amber'
                      ? 'bg-amber-50 text-amber-700'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  {bulkConfirmModal.title}
                </h3>
              </div>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setBulkConfirmModal(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                aria-label="Tutup konfirmasi"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-sm leading-relaxed text-slate-600">{bulkConfirmModal.description}</p>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setBulkConfirmModal(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={handleExecuteBulkConfirm}
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 ${
                  bulkConfirmModal.tone === 'red'
                    ? 'bg-red-700 hover:bg-red-800'
                    : bulkConfirmModal.tone === 'amber'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-slate-800 hover:bg-slate-900'
                }`}
              >
                {bulkBusy ? 'Memproses...' : bulkConfirmModal.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Konfirmasi Pilihan Reset Ujian (Teruskan Pengerjaan vs Reset Total) */}
      {resetChoiceModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Konfirmasi Reset Pengerjaan"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
                  <RotateCcw className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Konfirmasi Reset Pengerjaan
                  </h3>
                  <p className="text-xs font-medium text-slate-500">
                    Target: <span className="font-semibold text-slate-700">{resetChoiceModal.label}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={Boolean(resetActionBusy)}
                onClick={() => setResetChoiceModal(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50"
                aria-label="Tutup konfirmasi reset"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-sm leading-relaxed text-slate-600">
              Pilih tindakan reset yang diinginkan untuk{' '}
              {resetChoiceModal.mode === 'single' ? 'peserta ini' : resetChoiceModal.label}:
            </p>

            <div className="space-y-3">
              {/* Option 1: Continue Exam (Preserve Answers, Reset Violations to 0) */}
              <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-100 text-blue-700">
                    <ShieldCheck className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-slate-900">
                      Teruskan Pengerjaan (Jawaban Tetap Ada)
                    </h4>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                      Jawaban dan progres yang sudah tersimpan tidak dihapus. Status kembali aktif
                      agar peserta bisa melanjutkan ujian, sedangkan penghitung pelanggaran
                      kecurangan direset ke <strong>0</strong> dan pengawasan tetap berjalan aktif.
                    </p>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={Boolean(resetActionBusy)}
                    onClick={() => void handleExecuteResetChoice('resume')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>
                      {resetActionBusy === 'resume'
                        ? 'Membuka Kembali...'
                        : 'Teruskan Pengerjaan (Reset Pelanggaran ke 0)'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Option 2: Full Reset (Delete All Answers) */}
              <div className="rounded-xl border border-red-200 bg-red-50/40 p-4 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-red-100 text-red-700">
                    <AlertTriangle className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-slate-900">
                      Reset Total (Hapus Semua Jawaban)
                    </h4>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                      Menghapus permanen seluruh jawaban, skor, dan riwayat pengerjaan pada paket
                      soal ini sehingga peserta harus mengulang dari awal. Tindakan ini tidak dapat
                      dibatalkan.
                    </p>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={Boolean(resetActionBusy)}
                    onClick={() => void handleExecuteResetChoice('full')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>
                      {resetActionBusy === 'full'
                        ? 'Menghapus Data...'
                        : 'Reset Total & Hapus Semua Jawaban'}
                    </span>
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={Boolean(resetActionBusy)}
                onClick={() => setResetChoiceModal(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Batal
              </button>
            </div>
          </div>
        </div>
      )}

      <GoogleDrivePickerModal
        open={drivePickerOpen}
        onClose={() => setDrivePickerOpen(false)}
        onSelectImageUrl={(url, fileName) => {
          setQImageUrl(url);
          showNotice('success', `Gambar "${fileName}" dari Google Drive ditautkan ke soal.`);
        }}
      />
    </div>
  );
}
