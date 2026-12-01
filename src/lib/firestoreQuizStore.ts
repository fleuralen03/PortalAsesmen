import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { ADMIN_PRIMARY_EMAIL, OperationType, auth, db, handleFirestoreError } from './firebase.ts';
import {
  isAnswerCorrect,
  isQuestionAnswered,
  normalizeCorrectAnswerByType,
  normalizeQuestionPoints,
  normalizeQuestionType,
  roundDecimalScore,
} from './questionHelpers.ts';
import { normalizeQuestionImageUrl } from './imageUrl.ts';
import { formatQuizScheduleDateTime, getQuizAccessWindowStatus } from './scheduleHelper.ts';
import { shuffleWithSeed } from './shuffle.ts';
import type {
  AssessmentMode,
  AttemptStatus,
  IdentityMember,
  LevelConfig,
  ParticipantRecord,
  QuestionFull,
  QuestionPublic,
  QuestionType,
  QuizOptions,
  QuizStateResponse,
  QuizSummary,
  ResultRow,
  SubmitLevelResponse,
  WorkMode,
} from '../types.ts';

const QUIZ_SESSION_KEY = 'kuispro_fb_quiz_session';
const DEVICE_ID_KEY = 'kuispro_fb_device_id';
const SEED_CHECKED_SESSION_KEY = 'kuispro_seed_checked_v1';
const PUB_QUESTIONS_CACHE_PREFIX = 'kuispro_pubq_v1_';
export const ALL_ACTIVE_QUIZZES_ID = 'ALL';
export const DEFAULT_MAX_VIOLATIONS = 2;
const ALLOWED_CLASSES = new Set(['9A', '9B', '9C', '9D', '9E', '9F', '9G', '9H']);
const mediaDataUrlCache = new Map<string, string>();
let fallbackDeviceIdMemory: string | null = null;

// Read-optimization caches (short TTL + automatic invalidation on mutations)
const ADMIN_CACHE_TTL_MS = 60_000;
const PARTICIPANT_LIST_TTL_MS = 45_000;
const ACTIVE_QUIZZES_TTL_MS = 30_000;

let adminQuizzesCache: { ts: number; data: QuizSummary[] } | null = null;
const adminQuestionsCache = new Map<string, { ts: number; data: QuestionFull[] }>();
const adminParticipantsCache = new Map<string, { ts: number; data: ParticipantRecord[] }>();
let activeQuizzesForParticipantsCache: { ts: number; data: ActiveQuizOption[] } | null = null;
const publicQuestionsMemoryCache = new Map<
  string,
  { version: string; docs: QuestionPublicDoc[] }
>();

function invalidateAdminCaches(opts: {
  quizzes?: boolean;
  quizIdQuestions?: string | 'ALL';
  participants?: boolean;
}) {
  if (opts.quizzes) {
    adminQuizzesCache = null;
    activeQuizzesForParticipantsCache = null;
  }
  if (opts.quizIdQuestions === 'ALL') {
    adminQuestionsCache.clear();
    publicQuestionsMemoryCache.clear();
  } else if (opts.quizIdQuestions) {
    adminQuestionsCache.delete(opts.quizIdQuestions);
    publicQuestionsMemoryCache.delete(opts.quizIdQuestions);
  }
  if (opts.participants) {
    adminParticipantsCache.clear();
  }
}

async function getPublicQuestionsForQuizCached(
  quizId: string,
  versionKey: string
): Promise<QuestionPublicDoc[]> {
  const memHit = publicQuestionsMemoryCache.get(quizId);
  if (memHit && memHit.version === versionKey) {
    return memHit.docs;
  }

  try {
    const raw = sessionStorage.getItem(`${PUB_QUESTIONS_CACHE_PREFIX}${quizId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as { version?: string; docs?: QuestionPublicDoc[] };
      if (parsed && parsed.version === versionKey && Array.isArray(parsed.docs)) {
        publicQuestionsMemoryCache.set(quizId, { version: versionKey, docs: parsed.docs });
        return parsed.docs;
      }
    }
  } catch {
    // ignore storage errors
  }

  let snap;
  try {
    snap = await getDocs(
      query(
        collection(db, 'questions_public'),
        where('quizId', '==', quizId),
        where('isActiveQuiz', '==', true)
      )
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `questions_public/${quizId}`);
  }

  const docs: QuestionPublicDoc[] = snap.docs.map((d) => {
    const q = d.data() as QuestionPublicDoc;
    return {
      id: q.id || d.id,
      quizId: q.quizId,
      isActiveQuiz: Boolean(q.isActiveQuiz),
      level: Number(q.level) || 1,
      questionType: normalizeQuestionType(q.questionType),
      questionText: q.questionText || '',
      questionTextAfter: q.questionTextAfter || '',
      imageUrl: q.imageUrl || '',
      options: q.options || {},
      answerHash: q.answerHash || '',
      points: Number(q.points) || 10,
      sortOrder: Number(q.sortOrder) || 0,
    };
  });

  publicQuestionsMemoryCache.set(quizId, { version: versionKey, docs });
  try {
    sessionStorage.setItem(
      `${PUB_QUESTIONS_CACHE_PREFIX}${quizId}`,
      JSON.stringify({ version: versionKey, docs })
    );
  } catch {
    // ignore sessionStorage quota exceeded
  }
  return docs;
}

async function syncQuizCountsInFirestore(
  quizId: string,
  opts: { questions?: boolean; participants?: boolean }
) {
  if (!quizId || quizId === ALL_ACTIVE_QUIZZES_ID) return;
  try {
    const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (opts.questions) {
      const qSnap = await getDocs(query(collection(db, 'questions'), where('quizId', '==', quizId)));
      const counts: Record<string, number> = {};
      qSnap.forEach((d) => {
        const lvKey = String(Number(d.data().level) || 1);
        counts[lvKey] = (counts[lvKey] || 0) + 1;
      });
      patch.questionCounts = counts;
    }
    if (opts.participants) {
      const pSnap = await getDocs(
        query(collection(db, 'participants'), where('quizId', '==', quizId))
      );
      patch.participantCount = pSnap.size;
    }
    await updateDoc(doc(db, 'quizzes', quizId), patch);
  } catch {
    // Non-fatal metadata sync; quiz list will recompute if needed
  }
}

export function normalizeMaxViolations(val?: unknown): number {
  if (val === null || val === undefined || val === '') return DEFAULT_MAX_VIOLATIONS;
  const num = Number(val);
  if (!Number.isFinite(num)) return DEFAULT_MAX_VIOLATIONS;
  return Math.round(Math.min(20, Math.max(0, num)));
}

export interface StoredQuizSession {
  participantId: string;
  quizId: string;
  assignedQuizId?: string;
  loginId: string;
  participantName: string;
  sessionVersion: number;
  attemptId: string;
  credHash?: string;
  deviceId?: string;
}

export interface ActiveQuizOption {
  id: string;
  title: string;
  description: string;
  assessmentMode: AssessmentMode;
  totalLevels: number;
  globalDurationMinutes: number;
  maxViolations: number;
  questionCounts: Record<string, number>;
  totalQuestions: number;
  levelConfigs: LevelConfig[];
  accessStartAt?: string | null;
  accessEndAt?: string | null;
}

export interface ActiveQuizWithStatus extends ActiveQuizOption {
  attemptStatus: AttemptStatus | null;
  totalScore: number | null;
  currentLevel: number | null;
}

interface QuestionPublicDoc extends QuestionPublic {
  isActiveQuiz: boolean;
  answerHash: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface ParticipantDoc {
  id: string;
  quizId: string;
  loginId: string;
  password: string;
  name: string;
  credHash: string;
  sessionVersion: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface ParticipantAccessDoc {
  credHash: string;
  participantId: string;
  quizId: string;
  isActiveQuiz: boolean;
  loginId: string;
  name: string;
  sessionVersion: number;
  activeDeviceId?: string;
  activeSessionAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface AttemptDoc {
  id: string;
  ownerUid: string;
  credHash?: string;
  participantId: string;
  quizId: string;
  loginId: string;
  participantName: string;
  sessionVersion: number;
  currentLevel: number;
  status: AttemptStatus;
  levelScores: Record<string, number>;
  levelRetries: Record<string, number>;
  levelAnswers: Record<string, Record<string, string>>;
  totalScore: number;
  violations: number;
  lastViolationReason: string;
  workMode: WorkMode;
  studentClass: string;
  identityMembers: IdentityMember[];
  identitySubmitted: boolean;
  quizStarted: boolean;
  quizStartedAt: unknown;
  levelStartedAt: unknown;
  createdAt: unknown;
  updatedAt: unknown;
}

export function setQuizSessionState(session: StoredQuizSession) {
  try {
    sessionStorage.setItem(QUIZ_SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

export function getQuizSessionState(): StoredQuizSession | null {
  try {
    const raw = sessionStorage.getItem(QUIZ_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredQuizSession>;
    if (!parsed.participantId || !parsed.loginId) return null;
    return {
      participantId: parsed.participantId,
      quizId: parsed.quizId || '',
      assignedQuizId: parsed.assignedQuizId || undefined,
      loginId: parsed.loginId,
      participantName: parsed.participantName || parsed.loginId,
      sessionVersion: Number(parsed.sessionVersion) || 1,
      attemptId: parsed.attemptId || '',
      credHash: parsed.credHash,
      deviceId: parsed.deviceId,
    };
  } catch {
    return null;
  }
}

export function clearQuizSessionState() {
  try {
    sessionStorage.removeItem(QUIZ_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getOrCreateDeviceId(): string {
  const validPattern = /^[a-zA-Z0-9_-]{8,128}$/;
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && validPattern.test(existing)) {
      return existing;
    }
  } catch {
    // ignore storage read error
  }
  try {
    const existingSession = sessionStorage.getItem(DEVICE_ID_KEY);
    if (existingSession && validPattern.test(existingSession)) {
      return existingSession;
    }
  } catch {
    // ignore storage read error
  }
  if (fallbackDeviceIdMemory && validPattern.test(fallbackDeviceIdMemory)) {
    return fallbackDeviceIdMemory;
  }

  const rawId = `dev_${makeId().replace(/[^a-zA-Z0-9_-]/g, '')}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const deviceId = rawId.slice(0, 96);
  fallbackDeviceIdMemory = deviceId;

  try {
    localStorage.setItem(DEVICE_ID_KEY, deviceId);
  } catch {
    try {
      sessionStorage.setItem(DEVICE_ID_KEY, deviceId);
    } catch {
      // keep in-memory fallback
    }
  }
  return deviceId;
}

function clampStr(val: unknown, maxLen: number): string {
  const s = typeof val === 'string' ? val : val == null ? '' : String(val);
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function tsToIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    const fn = (val as { toDate?: () => Date }).toDate;
    if (typeof fn === 'function') {
      return fn.call(val).toISOString();
    }
  }
  return new Date().toISOString();
}

function optionalTsToIso(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'string') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.toISOString();
  }
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    const fn = (val as { toDate?: () => Date }).toDate;
    if (typeof fn === 'function') {
      const d = fn.call(val);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
  }
  return null;
}

function parseOptionalScheduleTimestamp(val?: string | null): Timestamp | null {
  if (!val || !val.trim()) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) {
    throw new Error('Format tanggal & jam jadwal akses tidak valid.');
  }
  return Timestamp.fromDate(d);
}

function sanitizeOptions(raw: QuizOptions | undefined): QuizOptions {
  const opts: QuizOptions = {};
  if (!raw || typeof raw !== 'object') return opts;
  (['A', 'B', 'C', 'D', 'E'] as const).forEach((k) => {
    if (typeof raw[k] === 'string' && raw[k]!.trim()) {
      opts[k] = clampStr(raw[k]!.trim(), 2000);
    }
  });
  if (Array.isArray(raw.statements)) {
    opts.statements = raw.statements.slice(0, 20).map((s) => clampStr(s, 2000));
  }
  if (Array.isArray(raw.leftItems)) {
    opts.leftItems = raw.leftItems.slice(0, 20).map((s) => clampStr(s, 2000));
  }
  if (raw.rightOptions && typeof raw.rightOptions === 'object') {
    const cleanRight: Record<string, string> = {};
    Object.entries(raw.rightOptions)
      .slice(0, 10)
      .forEach(([k, v]) => {
        if (typeof v === 'string' && v.trim()) {
          cleanRight[clampStr(k, 8)] = clampStr(v.trim(), 2000);
        }
      });
    opts.rightOptions = cleanRight;
  }
  return opts;
}

function getItemCountForQuestion(questionType: QuestionType, options: QuizOptions): number {
  if (questionType === 'true_false_statements') return options.statements?.length || 0;
  if (questionType === 'matching') return options.leftItems?.length || 0;
  return 0;
}

export async function sha256Hex(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computeParticipantCredHash(
  loginId: string,
  password: string
): Promise<string> {
  return sha256Hex(`${loginId.trim().toUpperCase()}:${password.trim()}`);
}

export async function computeQuestionAnswerHash(
  questionId: string,
  questionType: QuestionType,
  rawAnswer: string,
  options: QuizOptions
): Promise<string> {
  const itemCount = getItemCountForQuestion(questionType, options);
  const normalized = normalizeCorrectAnswerByType(questionType, rawAnswer, itemCount);
  return sha256Hex(`qkey:${questionId}:${normalized}`);
}

async function verifyQuestionAnswerHash(
  question: QuestionPublicDoc,
  studentAnswer: string | undefined
): Promise<boolean> {
  if (!isQuestionAnswered(question, studentAnswer)) return false;
  const computed = await computeQuestionAnswerHash(
    question.id,
    question.questionType,
    studentAnswer || '',
    question.options
  );
  return computed === question.answerHash;
}

function isPermissionOrAuthError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: string }).code || '';
  return (
    code === 'permission-denied' ||
    err.message.toLowerCase().includes('missing or insufficient permissions') ||
    err.message.toLowerCase().includes('permission-denied')
  );
}

async function commitBatchOps(
  ops: Array<(batch: ReturnType<typeof writeBatch>) => void>,
  opType: OperationType,
  path: string
) {
  const chunkSize = 400;
  for (let i = 0; i < ops.length; i += chunkSize) {
    const chunk = ops.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    chunk.forEach((fn) => fn(batch));
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, opType, path);
    }
  }
}

// ==========================
// Admin Verification & Seed
// ==========================

export async function checkIsCurrentUserAdmin(): Promise<{
  isAdmin: boolean;
  email: string;
  uid: string;
} | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;
  const email = (user.email || '').trim().toLowerCase();
  if (email === ADMIN_PRIMARY_EMAIL) {
    return { isAdmin: true, email: user.email || ADMIN_PRIMARY_EMAIL, uid: user.uid };
  }

  const adminRef = doc(db, 'admins', user.uid);
  try {
    const snap = await getDoc(adminRef);
    if (snap.exists()) {
      return { isAdmin: true, email: user.email || '', uid: user.uid };
    }
    return { isAdmin: false, email: user.email || '', uid: user.uid };
  } catch (err) {
    if (isPermissionOrAuthError(err)) {
      return { isAdmin: false, email: user.email || '', uid: user.uid };
    }
    handleFirestoreError(err, OperationType.GET, `admins/${user.uid}`);
  }
}

export async function ensureSeedDataIfEmpty(): Promise<boolean> {
  try {
    if (sessionStorage.getItem(SEED_CHECKED_SESSION_KEY) === '1') {
      return false;
    }
  } catch {
    // ignore storage errors
  }

  let existingQuizzesSnap;
  try {
    existingQuizzesSnap = await getDocs(query(collection(db, 'quizzes'), limit(1)));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'quizzes');
  }

  if (!existingQuizzesSnap.empty) {
    try {
      sessionStorage.setItem(SEED_CHECKED_SESSION_KEY, '1');
    } catch {
      // ignore storage errors
    }
    return false;
  }

  const quizId = makeId();
  const levelConfigs: LevelConfig[] = [
    { level: 1, title: 'Dasar & Logika Kuantitatif', minPassingScore: 20 },
    { level: 2, title: 'Analisis Aljabar & Geometri', minPassingScore: 20 },
    { level: 3, title: 'Pemecahan Masalah Tingkat Lanjut', minPassingScore: 0 },
  ];

  // Must commit quiz document first so rules `exists(/quizzes/$(quizId))` passes
  try {
    await setDoc(doc(db, 'quizzes', quizId), {
      id: quizId,
      title: 'Olimpiade Sains & Matematika Bertingkat',
      description: '',
      assessmentMode: 'level',
      totalLevels: 3,
      globalDurationMinutes: 45,
      maxViolations: DEFAULT_MAX_VIOLATIONS,
      levelConfigs,
      isActive: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `quizzes/${quizId}`);
  }

  const sampleQuestions: Array<{
    level: number;
    questionText: string;
    imageUrl: string;
    options: QuizOptions;
    correctAnswer: string;
    points: number;
    sortOrder: number;
  }> = [
    {
      level: 1,
      questionText: 'Jika $2x + 5 = 17$, berapakah nilai dari $3x - 4$?',
      imageUrl: '',
      options: { A: '$12$', B: '$14$', C: '$16$', D: '$18$', E: '$20$' },
      correctAnswer: 'B',
      points: 10,
      sortOrder: 1,
    },
    {
      level: 1,
      questionText:
        'Perhatikan gambar segitiga siku-siku $ABC$ dengan sudut siku-siku di $C$, dan garis tinggi $CD \\perp AB$. Jika panjang $AD = 9\\text{ cm}$ dan $DB = 16\\text{ cm}$, maka panjang garis tinggi $CD$ adalah...',
      imageUrl: '/src/assets/images/math_geometry_sample_1794715796645.jpg',
      options: { A: '$10\\text{ cm}$', B: '$12\\text{ cm}$', C: '$13\\text{ cm}$', D: '$14\\text{ cm}$', E: '$15\\text{ cm}$' },
      correctAnswer: 'B',
      points: 15,
      sortOrder: 2,
    },
    {
      level: 1,
      questionText: 'Himpunan penyelesaian dari pertidaksamaan kuadrat $x^2 - 5x + 6 \\le 0$ adalah...',
      imageUrl: '',
      options: {
        A: '$x \\le 2$ atau $x \\ge 3$',
        B: '$2 \\le x \\le 3$',
        C: '$-3 \\le x \\le -2$',
        D: '$x < 2$ atau $x > 3$',
        E: '$1 \\le x \\le 6$',
      },
      correctAnswer: 'B',
      points: 15,
      sortOrder: 3,
    },
    {
      level: 2,
      questionText: 'Nilai dari integral tentu $\\int_{0}^{2} (3x^2 + 2x)\\,dx$ adalah...',
      imageUrl: '',
      options: { A: '$8$', B: '$10$', C: '$12$', D: '$14$', E: '$16$' },
      correctAnswer: 'C',
      points: 20,
      sortOrder: 1,
    },
    {
      level: 2,
      questionText:
        'Diketahui matriks $A = \\begin{pmatrix} 2 & 1 \\\\ 5 & 3 \\end{pmatrix}$. Invers dari matriks $A$ adalah $A^{-1} = \\dots$',
      imageUrl: '',
      options: {
        A: '$\\begin{pmatrix} 3 & -1 \\\\ -5 & 2 \\end{pmatrix}$',
        B: '$\\begin{pmatrix} 3 & 1 \\\\ 5 & 2 \\end{pmatrix}$',
        C: '$\\begin{pmatrix} 2 & -1 \\\\ -5 & 3 \\end{pmatrix}$',
        D: '$\\begin{pmatrix} -3 & 1 \\\\ 5 & -2 \\end{pmatrix}$',
        E: '$\\begin{pmatrix} 1 & -3 \\\\ -2 & 5 \\end{pmatrix}$',
      },
      correctAnswer: 'A',
      points: 20,
      sortOrder: 2,
    },
    {
      level: 3,
      questionText: 'Tentukan nilai limit berikut: $$\\lim_{x \\to 0} \\frac{\\sin(4x)}{2x}$$',
      imageUrl: '',
      options: { A: '$0$', B: '$1$', C: '$2$', D: '$4$', E: '$\\infty$' },
      correctAnswer: 'C',
      points: 25,
      sortOrder: 1,
    },
    {
      level: 3,
      questionText:
        'Suatu deret geometri tak hingga memiliki suku pertama $a = 12$ dan rasio $r = \\frac{1}{3}$. Jumlah seluruh suku deret tersebut adalah...',
      imageUrl: '',
      options: { A: '$15$', B: '$16$', C: '$18$', D: '$24$', E: '$36$' },
      correctAnswer: 'C',
      points: 25,
      sortOrder: 2,
    },
  ];

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

  for (const q of sampleQuestions) {
    const qId = makeId();
    const answerHash = await computeQuestionAnswerHash(qId, 'single_choice', q.correctAnswer, q.options);
    const fullDoc = {
      id: qId,
      quizId,
      level: q.level,
      questionType: 'single_choice' as QuestionType,
      questionText: q.questionText,
      questionTextAfter: '',
      imageUrl: q.imageUrl,
      options: sanitizeOptions(q.options),
      correctAnswer: q.correctAnswer,
      points: q.points,
      sortOrder: q.sortOrder,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const publicDoc = {
      id: qId,
      quizId,
      isActiveQuiz: true,
      level: q.level,
      questionType: 'single_choice' as QuestionType,
      questionText: q.questionText,
      questionTextAfter: '',
      imageUrl: q.imageUrl,
      options: sanitizeOptions(q.options),
      answerHash,
      points: q.points,
      sortOrder: q.sortOrder,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    ops.push((b) => b.set(doc(db, 'questions', qId), fullDoc));
    ops.push((b) => b.set(doc(db, 'questions_public', qId), publicDoc));
  }

  const demoParticipants = [
    { loginId: 'PESERTA-001', password: 'KUIS2026A', name: 'Raka Pratama' },
    { loginId: 'PESERTA-002', password: 'KUIS2026B', name: 'Nadia Kusuma' },
    { loginId: 'PESERTA-003', password: 'KUIS2026C', name: 'Dimas Aditya' },
    { loginId: 'PESERTA-004', password: 'KUIS2026D', name: 'Siti Rahmawati' },
    { loginId: 'PESERTA-005', password: 'KUIS2026E', name: 'Bima Nugroho' },
  ];

  for (const p of demoParticipants) {
    const pId = makeId();
    const credHash = await computeParticipantCredHash(p.loginId, p.password);
    ops.push((b) =>
      b.set(doc(db, 'participants', pId), {
        id: pId,
        quizId,
        loginId: p.loginId,
        password: p.password,
        name: p.name,
        credHash,
        sessionVersion: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    ops.push((b) =>
      b.set(doc(db, 'participant_access', credHash), {
        credHash,
        participantId: pId,
        quizId,
        isActiveQuiz: true,
        loginId: p.loginId,
        name: p.name,
        sessionVersion: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  }

  await commitBatchOps(ops, OperationType.WRITE, 'quizzes/seed');
  return true;
}

// ==========================
// Media Upload & Resolution
// ==========================

async function compressDataUrlIfNeeded(dataUrl: string): Promise<{ dataUrl: string; mimeType: string }> {
  const mimeMatch = dataUrl.match(/^data:([^;]+);base64,/i);
  const originalMime = mimeMatch?.[1]?.toLowerCase() || 'image/jpeg';
  if (originalMime === 'image/svg+xml' || dataUrl.length <= 650000) {
    return { dataUrl, mimeType: originalMime };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ dataUrl, mimeType: originalMime });
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      for (const quality of [0.85, 0.72, 0.58, 0.45]) {
        const compressed = canvas.toDataURL('image/jpeg', quality);
        if (compressed.length <= 860000) {
          resolve({ dataUrl: compressed, mimeType: 'image/jpeg' });
          return;
        }
      }
      resolve({ dataUrl: canvas.toDataURL('image/jpeg', 0.35), mimeType: 'image/jpeg' });
    };
    img.onerror = () => resolve({ dataUrl, mimeType: originalMime });
    img.src = dataUrl;
  });
}

export async function uploadQuestionMediaToFirestore(rawDataUrl: string): Promise<string> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sesi Admin Google belum aktif.');
  }

  const { dataUrl, mimeType } = await compressDataUrlIfNeeded(rawDataUrl);
  if (dataUrl.length > 910000) {
    throw new Error('Ukuran gambar terlalu besar untuk disimpan permanen. Gunakan gambar di bawah 2 MB.');
  }

  const mediaId = `med_${makeId()}`;
  const path = `question_media/${mediaId}`;
  try {
    await setDoc(doc(db, 'question_media', mediaId), {
      id: mediaId,
      dataUrl,
      mimeType: clampStr(mimeType, 64),
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  const refUrl = `firestore-media://${mediaId}`;
  mediaDataUrlCache.set(mediaId, dataUrl);
  return refUrl;
}

export function extractFirestoreMediaId(src?: string | null): string | null {
  if (!src) return null;
  const trimmed = src.trim();
  if (!trimmed.startsWith('firestore-media://')) return null;
  const id = trimmed.slice('firestore-media://'.length).trim();
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : null;
}

export async function loadQuestionMediaDataUrl(src?: string | null): Promise<string | null> {
  const mediaId = extractFirestoreMediaId(src);
  if (!mediaId) return null;
  const cached = mediaDataUrlCache.get(mediaId);
  if (cached) return cached;

  const path = `question_media/${mediaId}`;
  try {
    const snap = await getDoc(doc(db, 'question_media', mediaId));
    if (!snap.exists()) return null;
    const data = snap.data() as { dataUrl?: string };
    if (data.dataUrl) {
      mediaDataUrlCache.set(mediaId, data.dataUrl);
      return data.dataUrl;
    }
    return null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

// ==========================
// Admin Quiz CRUD
// ==========================

export async function listQuizzesWithCounts(forceRefresh = false): Promise<QuizSummary[]> {
  if (
    !forceRefresh &&
    adminQuizzesCache &&
    Date.now() - adminQuizzesCache.ts < ADMIN_CACHE_TTL_MS
  ) {
    return adminQuizzesCache.data;
  }

  let quizSnap;
  try {
    quizSnap = await getDocs(collection(db, 'quizzes'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'quizzes');
  }

  const missingQuestionCountsIds: string[] = [];
  const missingParticipantCountIds: string[] = [];

  quizSnap.docs.forEach((docSnap) => {
    const d = docSnap.data() as {
      questionCounts?: Record<string, number>;
      participantCount?: number;
    };
    if (!d.questionCounts || typeof d.questionCounts !== 'object') {
      missingQuestionCountsIds.push(docSnap.id);
    }
    if (typeof d.participantCount !== 'number') {
      missingParticipantCountIds.push(docSnap.id);
    }
  });

  const questionCountsByQuiz: Record<string, Record<number, number>> = {};
  const participantCountsByQuiz: Record<string, number> = {};

  // Only scan legacy collections if some quiz docs don't yet store denormalized counts
  if (missingQuestionCountsIds.length > 0 || missingParticipantCountIds.length > 0) {
    const [qSnap, pSnap] = await Promise.all([
      missingQuestionCountsIds.length > 0
        ? getDocs(collection(db, 'questions')).catch(() => null)
        : Promise.resolve(null),
      missingParticipantCountIds.length > 0
        ? getDocs(collection(db, 'participants')).catch(() => null)
        : Promise.resolve(null),
    ]);

    if (qSnap) {
      qSnap.forEach((docSnap) => {
        const d = docSnap.data() as { quizId?: string; level?: number };
        if (!d.quizId) return;
        if (!questionCountsByQuiz[d.quizId]) questionCountsByQuiz[d.quizId] = {};
        const lv = Number(d.level) || 1;
        questionCountsByQuiz[d.quizId][lv] = (questionCountsByQuiz[d.quizId][lv] || 0) + 1;
      });
    }

    if (pSnap) {
      pSnap.forEach((docSnap) => {
        const d = docSnap.data() as { quizId?: string };
        if (!d.quizId) return;
        participantCountsByQuiz[d.quizId] = (participantCountsByQuiz[d.quizId] || 0) + 1;
      });
    }

    // Backfill denormalized counts onto legacy quiz docs so future loads only read `quizzes`
    const backfillIds = new Set([...missingQuestionCountsIds, ...missingParticipantCountIds]);
    backfillIds.forEach((qId) => {
      const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
      if (missingQuestionCountsIds.includes(qId)) {
        const rawMap = questionCountsByQuiz[qId] || {};
        const strMap: Record<string, number> = {};
        for (const [k, v] of Object.entries(rawMap)) {
          strMap[String(k)] = Number(v) || 0;
        }
        patch.questionCounts = strMap;
      }
      if (missingParticipantCountIds.includes(qId)) {
        patch.participantCount = participantCountsByQuiz[qId] || 0;
      }
      updateDoc(doc(db, 'quizzes', qId), patch).catch(() => {});
    });
  }

  const list: QuizSummary[] = quizSnap.docs.map((docSnap) => {
    const d = docSnap.data() as {
      id: string;
      title: string;
      description?: string;
      assessmentMode?: AssessmentMode;
      totalLevels?: number;
      globalDurationMinutes?: number;
      maxViolations?: number;
      levelConfigs?: LevelConfig[];
      isActive?: boolean;
      accessStartAt?: unknown;
      accessEndAt?: unknown;
      questionCounts?: Record<string, number>;
      participantCount?: number;
      createdAt?: unknown;
    };

    const resolvedQuestionCounts: Record<number, number> = {};
    if (d.questionCounts && typeof d.questionCounts === 'object') {
      for (const [k, v] of Object.entries(d.questionCounts)) {
        const lv = Number(k);
        if (lv >= 1 && lv <= 3) {
          resolvedQuestionCounts[lv] = Number(v) || 0;
        }
      }
    } else if (questionCountsByQuiz[docSnap.id]) {
      Object.assign(resolvedQuestionCounts, questionCountsByQuiz[docSnap.id]);
    }

    const resolvedParticipantCount =
      typeof d.participantCount === 'number'
        ? d.participantCount
        : participantCountsByQuiz[docSnap.id] || 0;

    return {
      id: d.id || docSnap.id,
      title: d.title || '',
      description: d.description || '',
      assessmentMode: d.assessmentMode === 'exam' ? 'exam' : 'level',
      totalLevels: Number(d.totalLevels) || 1,
      globalDurationMinutes: Number(d.globalDurationMinutes) || 45,
      maxViolations: normalizeMaxViolations(d.maxViolations),
      levelConfigs: Array.isArray(d.levelConfigs) ? d.levelConfigs : [],
      isActive: Boolean(d.isActive),
      accessStartAt: optionalTsToIso(d.accessStartAt),
      accessEndAt: optionalTsToIso(d.accessEndAt),
      createdAt: tsToIso(d.createdAt),
      questionCounts: resolvedQuestionCounts,
      participantCount: resolvedParticipantCount,
    };
  });

  list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  adminQuizzesCache = { ts: Date.now(), data: list };
  return list;
}

export async function saveQuizToFirestore(
  input: {
    title: string;
    description?: string;
    assessmentMode: AssessmentMode;
    totalLevels: number;
    globalDurationMinutes: number;
    maxViolations?: number;
    levelConfigs: LevelConfig[];
    isActive: boolean;
    accessStartAt?: string | null;
    accessEndAt?: string | null;
  },
  editingQuizId?: string | null
): Promise<string> {
  const cleanTitle = clampStr(input.title.trim(), 200);
  if (!cleanTitle) throw new Error('Judul kuis wajib diisi.');

  const accessStartTs = parseOptionalScheduleTimestamp(input.accessStartAt);
  const accessEndTs = parseOptionalScheduleTimestamp(input.accessEndAt);
  if (accessStartTs && accessEndTs && accessEndTs.toMillis() <= accessStartTs.toMillis()) {
    throw new Error('Batas akhir akses harus lebih lambat daripada waktu mulai akses.');
  }

  const mode: AssessmentMode = input.assessmentMode === 'exam' ? 'exam' : 'level';
  const levels =
    mode === 'exam' ? 1 : Math.round(Math.min(3, Math.max(1, Number(input.totalLevels) || 1)));
  const globalDuration = Math.round(
    Math.min(600, Math.max(1, Number(input.globalDurationMinutes) || 45))
  );
  const cleanMaxViolations = normalizeMaxViolations(input.maxViolations);
  const rawConfigs =
    mode === 'exam'
      ? [{ level: 1, title: 'Ujian', minPassingScore: 0 }]
      : Array.isArray(input.levelConfigs) && input.levelConfigs.length > 0
      ? input.levelConfigs.slice(0, levels)
      : Array.from({ length: levels }, (_, idx) => ({
          level: idx + 1,
          title: `Level ${idx + 1}`,
          minPassingScore: idx < levels - 1 ? 20 : 0,
        }));
  const cleanConfigs = rawConfigs.map((cfg, idx) => ({
    level: Math.round(Number(cfg.level) || idx + 1),
    title: clampStr(cfg.title || `Level ${idx + 1}`, 120),
    minPassingScore: roundDecimalScore(Math.max(0, Number(cfg.minPassingScore) || 0), 4),
  }));

  if (editingQuizId) {
    const ref = doc(db, 'quizzes', editingQuizId);
    let prevSnap;
    try {
      prevSnap = await getDoc(ref);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `quizzes/${editingQuizId}`);
    }
    if (!prevSnap.exists()) throw new Error('Kuis tidak ditemukan.');
    const prevActive = Boolean(prevSnap.data().isActive);

    try {
      await updateDoc(ref, {
        title: cleanTitle,
        description: clampStr((input.description || '').trim(), 2000),
        assessmentMode: mode,
        totalLevels: levels,
        globalDurationMinutes: globalDuration,
        maxViolations: cleanMaxViolations,
        levelConfigs: cleanConfigs,
        isActive: Boolean(input.isActive),
        accessStartAt: accessStartTs,
        accessEndAt: accessEndTs,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `quizzes/${editingQuizId}`);
    }

    if (prevActive !== Boolean(input.isActive)) {
      await syncQuizActiveFlags(editingQuizId, Boolean(input.isActive));
    }
    invalidateAdminCaches({ quizzes: true });
    return editingQuizId;
  }

  const newId = makeId();
  try {
    await setDoc(doc(db, 'quizzes', newId), {
      id: newId,
      title: cleanTitle,
      description: clampStr((input.description || '').trim(), 2000),
      assessmentMode: mode,
      totalLevels: levels,
      globalDurationMinutes: globalDuration,
      maxViolations: cleanMaxViolations,
      levelConfigs: cleanConfigs,
      isActive: Boolean(input.isActive),
      accessStartAt: accessStartTs,
      accessEndAt: accessEndTs,
      questionCounts: {},
      participantCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `quizzes/${newId}`);
  }
  invalidateAdminCaches({ quizzes: true });
  return newId;
}

async function syncQuizActiveFlags(quizId: string, isActive: boolean) {
  let qPubSnap, pSnap;
  try {
    [qPubSnap, pSnap] = await Promise.all([
      getDocs(query(collection(db, 'questions_public'), where('quizId', '==', quizId))),
      getDocs(query(collection(db, 'participants'), where('quizId', '==', quizId))),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `questions_public?quizId=${quizId}`);
  }

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  qPubSnap.docs.forEach((d) => {
    ops.push((b) =>
      b.update(d.ref, {
        isActiveQuiz: isActive,
        updatedAt: serverTimestamp(),
      })
    );
  });
  pSnap.docs.forEach((d) => {
    const pData = d.data() as Partial<ParticipantDoc>;
    if (pData.credHash && /^[a-f0-9]{64}$/.test(pData.credHash)) {
      ops.push((b) =>
        b.update(doc(db, 'participant_access', pData.credHash!), {
          isActiveQuiz: isActive,
          updatedAt: serverTimestamp(),
        })
      );
    }
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.UPDATE, `quizzes/${quizId}`);
  }
}

export async function toggleQuizActiveInFirestore(quizId: string, nextActive: boolean) {
  try {
    await updateDoc(doc(db, 'quizzes', quizId), {
      isActive: Boolean(nextActive),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `quizzes/${quizId}`);
  }
  await syncQuizActiveFlags(quizId, Boolean(nextActive));
  invalidateAdminCaches({ quizzes: true });
}

export async function deleteQuizFromFirestore(quizId: string) {
  let qSnap, qPubSnap, pSnap, aSnap;
  try {
    [qSnap, qPubSnap, pSnap, aSnap] = await Promise.all([
      getDocs(query(collection(db, 'questions'), where('quizId', '==', quizId))),
      getDocs(query(collection(db, 'questions_public'), where('quizId', '==', quizId))),
      getDocs(query(collection(db, 'participants'), where('quizId', '==', quizId))),
      getDocs(query(collection(db, 'attempts'), where('quizId', '==', quizId))),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `quizzes/${quizId}`);
  }

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  pSnap.docs.forEach((d) => {
    const pData = d.data() as Partial<ParticipantDoc>;
    if (pData.credHash && /^[a-f0-9]{64}$/.test(pData.credHash)) {
      ops.push((b) => b.delete(doc(db, 'participant_access', pData.credHash!)));
    }
  });
  [qSnap, qPubSnap, pSnap, aSnap].forEach((snap) => {
    snap.docs.forEach((d) => ops.push((b) => b.delete(d.ref)));
  });
  ops.push((b) => b.delete(doc(db, 'quizzes', quizId)));
  await commitBatchOps(ops, OperationType.DELETE, `quizzes/${quizId}`);
  invalidateAdminCaches({ quizzes: true, quizIdQuestions: quizId, participants: true });
}

// ==========================
// Admin Questions CRUD
// ==========================

export async function listQuestionsForAdmin(
  quizId: string,
  level?: number,
  allLevels = false,
  forceRefresh = false
): Promise<QuestionFull[]> {
  if (!quizId) return [];

  const cached = adminQuestionsCache.get(quizId);
  let allSorted: QuestionFull[];

  if (!forceRefresh && cached && Date.now() - cached.ts < ADMIN_CACHE_TTL_MS) {
    allSorted = cached.data;
  } else {
    let snap;
    try {
      snap = await getDocs(query(collection(db, 'questions'), where('quizId', '==', quizId)));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'questions');
    }

    const rows: Array<QuestionFull & { _createdAtMs: number }> = [];
    snap.forEach((d) => {
      const data = d.data() as {
        id: string;
        quizId: string;
        level: number;
        questionType: string;
        questionText: string;
        questionTextAfter?: string | null;
        imageUrl?: string | null;
        options: QuizOptions;
        correctAnswer: string;
        points: number;
        sortOrder: number;
        createdAt?: unknown;
      };
      const qLevel = Number(data.level) || 1;
      rows.push({
        id: data.id || d.id,
        quizId: data.quizId,
        level: qLevel,
        questionType: normalizeQuestionType(data.questionType),
        questionText: data.questionText || '',
        questionTextAfter: data.questionTextAfter || null,
        imageUrl: data.imageUrl || null,
        options: data.options || {},
        correctAnswer: data.correctAnswer || 'A',
        points: Number(data.points) || 10,
        sortOrder: Number(data.sortOrder) || 0,
        _createdAtMs: new Date(tsToIso(data.createdAt)).getTime(),
      });
    });

    rows.sort((a, b) => {
      if (a.level !== b.level) return a.level - b.level;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a._createdAtMs - b._createdAtMs;
    });

    allSorted = rows.map(({ _createdAtMs: _ignored, ...q }) => q);
    adminQuestionsCache.set(quizId, { ts: Date.now(), data: allSorted });
  }

  if (!allLevels && level) {
    return allSorted.filter((q) => q.level === level);
  }
  return allSorted;
}

export async function saveQuestionToFirestore(
  payload: {
    quizId: string;
    level: number;
    questionType: QuestionType;
    questionText: string;
    questionTextAfter?: string | null;
    imageUrl?: string | null;
    options: QuizOptions;
    correctAnswer: string;
    points: number;
  },
  editingQuestionId?: string | null
): Promise<string> {
  const qType = normalizeQuestionType(payload.questionType);
  const cleanOptions = sanitizeOptions(payload.options);
  const itemCount = getItemCountForQuestion(qType, cleanOptions);
  const normalizedCorrect = clampStr(
    normalizeCorrectAnswerByType(qType, payload.correctAnswer, itemCount) || 'A',
    500
  );
  const cleanText = clampStr(payload.questionText.trim(), 12000);
  if (!cleanText) throw new Error('Teks pertanyaan wajib diisi.');

  const cleanTextAfter = clampStr((payload.questionTextAfter || '').trim(), 12000);
  const cleanImg = clampStr(normalizeQuestionImageUrl(payload.imageUrl) || '', 2048);
  const cleanLevel = Math.round(Math.min(3, Math.max(1, Number(payload.level) || 1)));
  const cleanPoints = normalizeQuestionPoints(payload.points, 10);

  let quizSnap;
  try {
    quizSnap = await getDoc(doc(db, 'quizzes', payload.quizId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `quizzes/${payload.quizId}`);
  }
  if (!quizSnap.exists()) throw new Error('Paket kuis tidak ditemukan.');
  const isActiveQuiz = Boolean(quizSnap.data().isActive);

  if (editingQuestionId) {
    const answerHash = await computeQuestionAnswerHash(
      editingQuestionId,
      qType,
      normalizedCorrect,
      cleanOptions
    );
    const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [
      (b) =>
        b.update(doc(db, 'questions', editingQuestionId), {
          level: cleanLevel,
          questionType: qType,
          questionText: cleanText,
          questionTextAfter: cleanTextAfter,
          imageUrl: cleanImg,
          options: cleanOptions,
          correctAnswer: normalizedCorrect,
          points: cleanPoints,
          updatedAt: serverTimestamp(),
        }),
      (b) =>
        b.update(doc(db, 'questions_public', editingQuestionId), {
          isActiveQuiz,
          level: cleanLevel,
          questionType: qType,
          questionText: cleanText,
          questionTextAfter: cleanTextAfter,
          imageUrl: cleanImg,
          options: cleanOptions,
          answerHash,
          points: cleanPoints,
          updatedAt: serverTimestamp(),
        }),
    ];
    await commitBatchOps(ops, OperationType.UPDATE, `questions/${editingQuestionId}`);
    await syncQuizCountsInFirestore(payload.quizId, { questions: true });
    invalidateAdminCaches({ quizzes: true, quizIdQuestions: payload.quizId });
    return editingQuestionId;
  }

  const existingQuestions = await listQuestionsForAdmin(payload.quizId, undefined, true);
  const maxOrder = existingQuestions.reduce((m, q) => Math.max(m, q.sortOrder || 0), 0);
  const newId = makeId();
  const answerHash = await computeQuestionAnswerHash(newId, qType, normalizedCorrect, cleanOptions);

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [
    (b) =>
      b.set(doc(db, 'questions', newId), {
        id: newId,
        quizId: payload.quizId,
        level: cleanLevel,
        questionType: qType,
        questionText: cleanText,
        questionTextAfter: cleanTextAfter,
        imageUrl: cleanImg,
        options: cleanOptions,
        correctAnswer: normalizedCorrect,
        points: cleanPoints,
        sortOrder: maxOrder + 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    (b) =>
      b.set(doc(db, 'questions_public', newId), {
        id: newId,
        quizId: payload.quizId,
        isActiveQuiz,
        level: cleanLevel,
        questionType: qType,
        questionText: cleanText,
        questionTextAfter: cleanTextAfter,
        imageUrl: cleanImg,
        options: cleanOptions,
        answerHash,
        points: cleanPoints,
        sortOrder: maxOrder + 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
  ];
  await commitBatchOps(ops, OperationType.CREATE, `questions/${newId}`);
  await syncQuizCountsInFirestore(payload.quizId, { questions: true });
  invalidateAdminCaches({ quizzes: true, quizIdQuestions: payload.quizId });
  return newId;
}

export async function bulkImportQuestionsToFirestore(
  quizId: string,
  items: Array<{
    level?: number;
    questionType?: QuestionType;
    questionText: string;
    questionTextAfter?: string | null;
    imageUrl?: string | null;
    options: QuizOptions;
    correctAnswer: string;
    points?: number;
  }>
): Promise<number> {
  if (!quizId || items.length === 0) return 0;

  let quizSnap;
  try {
    quizSnap = await getDoc(doc(db, 'quizzes', quizId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `quizzes/${quizId}`);
  }
  if (!quizSnap.exists()) throw new Error('Paket kuis tujuan tidak ditemukan.');
  const isActiveQuiz = Boolean(quizSnap.data().isActive);

  const existing = await listQuestionsForAdmin(quizId, undefined, true);
  let nextOrder = existing.reduce((m, q) => Math.max(m, q.sortOrder || 0), 0);

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let inserted = 0;

  for (const item of items) {
    const cleanText = clampStr((item.questionText || '').trim(), 12000);
    if (!cleanText) continue;
    nextOrder += 1;
    const qId = makeId();
    const qType = normalizeQuestionType(item.questionType);
    const cleanOptions = sanitizeOptions(item.options);
    const itemCount = getItemCountForQuestion(qType, cleanOptions);
    const cleanCorrect = clampStr(
      normalizeCorrectAnswerByType(qType, item.correctAnswer || 'A', itemCount) || 'A',
      500
    );
    const cleanTextAfter = clampStr((item.questionTextAfter || '').trim(), 12000);
    const cleanImg = clampStr(normalizeQuestionImageUrl(item.imageUrl) || '', 2048);
    const cleanLevel = Math.round(Math.min(3, Math.max(1, Number(item.level) || 1)));
    const cleanPoints = normalizeQuestionPoints(item.points, 10);
    const answerHash = await computeQuestionAnswerHash(qId, qType, cleanCorrect, cleanOptions);

    const sortOrder = nextOrder;
    ops.push((b) =>
      b.set(doc(db, 'questions', qId), {
        id: qId,
        quizId,
        level: cleanLevel,
        questionType: qType,
        questionText: cleanText,
        questionTextAfter: cleanTextAfter,
        imageUrl: cleanImg,
        options: cleanOptions,
        correctAnswer: cleanCorrect,
        points: cleanPoints,
        sortOrder,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    ops.push((b) =>
      b.set(doc(db, 'questions_public', qId), {
        id: qId,
        quizId,
        isActiveQuiz,
        level: cleanLevel,
        questionType: qType,
        questionText: cleanText,
        questionTextAfter: cleanTextAfter,
        imageUrl: cleanImg,
        options: cleanOptions,
        answerHash,
        points: cleanPoints,
        sortOrder,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    inserted += 1;
  }

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.WRITE, 'questions/import');
    await syncQuizCountsInFirestore(quizId, { questions: true });
    invalidateAdminCaches({ quizzes: true, quizIdQuestions: quizId });
  }
  return inserted;
}

export async function deleteQuestionFromFirestore(questionId: string) {
  let targetQuizId = '';
  try {
    const qSnap = await getDoc(doc(db, 'questions', questionId));
    if (qSnap.exists()) {
      targetQuizId = String(qSnap.data().quizId || '');
    }
  } catch {
    // proceed with delete
  }
  await commitBatchOps(
    [
      (b) => b.delete(doc(db, 'questions', questionId)),
      (b) => b.delete(doc(db, 'questions_public', questionId)),
    ],
    OperationType.DELETE,
    `questions/${questionId}`
  );
  if (targetQuizId) {
    await syncQuizCountsInFirestore(targetQuizId, { questions: true });
  }
  invalidateAdminCaches({ quizzes: true, quizIdQuestions: targetQuizId || 'ALL' });
}

export async function bulkUpdateQuestionPointsInFirestore(
  questionIds: string[],
  points: number
): Promise<number> {
  const targetSet = new Set(questionIds.filter(Boolean));
  if (targetSet.size === 0) return 0;

  const cleanPoints = normalizeQuestionPoints(points, 10);

  let qSnap;
  try {
    qSnap = await getDocs(collection(db, 'questions'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'questions');
  }

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const affectedQuizIds = new Set<string>();
  let updatedCount = 0;

  qSnap.docs.forEach((d) => {
    if (!targetSet.has(d.id)) return;
    const data = d.data() as { points?: number; quizId?: string };
    if (Number(data.points) === cleanPoints) return;
    if (data.quizId) affectedQuizIds.add(data.quizId);

    ops.push((b) =>
      b.update(doc(db, 'questions', d.id), {
        points: cleanPoints,
        updatedAt: serverTimestamp(),
      })
    );
    ops.push((b) =>
      b.update(doc(db, 'questions_public', d.id), {
        points: cleanPoints,
        updatedAt: serverTimestamp(),
      })
    );
    updatedCount += 1;
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.UPDATE, 'questions/bulk-points');
    await Promise.all(
      Array.from(affectedQuizIds).map((qId) => syncQuizCountsInFirestore(qId, { questions: true }))
    );
    invalidateAdminCaches({ quizzes: true, quizIdQuestions: 'ALL' });
  }
  return updatedCount;
}

export async function bulkMoveQuestionLevelInFirestore(
  questionIds: string[],
  targetLevel: number
): Promise<number> {
  const targetSet = new Set(questionIds.filter(Boolean));
  if (targetSet.size === 0) return 0;

  const cleanLevel = Math.round(Math.min(3, Math.max(1, Number(targetLevel) || 1)));

  let qSnap, quizzesSnap;
  try {
    [qSnap, quizzesSnap] = await Promise.all([
      getDocs(collection(db, 'questions')),
      getDocs(collection(db, 'quizzes')),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'questions');
  }

  const quizMetaMap = new Map<string, { totalLevels: number; assessmentMode: AssessmentMode }>();
  quizzesSnap.docs.forEach((d) => {
    const qz = d.data() as { totalLevels?: number; assessmentMode?: AssessmentMode };
    quizMetaMap.set(d.id, {
      totalLevels: Math.min(3, Math.max(1, Number(qz.totalLevels) || 1)),
      assessmentMode: qz.assessmentMode === 'exam' ? 'exam' : 'level',
    });
  });

  const maxOrderByQuiz = new Map<string, number>();
  qSnap.docs.forEach((d) => {
    const data = d.data() as { quizId?: string; sortOrder?: number };
    if (!data.quizId) return;
    const prevMax = maxOrderByQuiz.get(data.quizId) || 0;
    const order = Number(data.sortOrder) || 0;
    if (order > prevMax) maxOrderByQuiz.set(data.quizId, order);
  });

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let movedCount = 0;

  qSnap.docs.forEach((d) => {
    if (!targetSet.has(d.id)) return;
    const data = d.data() as { quizId?: string; level?: number };
    const quizId = data.quizId || '';
    const quizMeta = quizMetaMap.get(quizId);
    if (quizMeta && (quizMeta.assessmentMode === 'exam' || cleanLevel > quizMeta.totalLevels)) {
      return;
    }
    if (Number(data.level) === cleanLevel) return;

    const nextOrder = (maxOrderByQuiz.get(quizId) || 0) + 1;
    maxOrderByQuiz.set(quizId, nextOrder);

    ops.push((b) =>
      b.update(doc(db, 'questions', d.id), {
        level: cleanLevel,
        sortOrder: nextOrder,
        updatedAt: serverTimestamp(),
      })
    );
    ops.push((b) =>
      b.update(doc(db, 'questions_public', d.id), {
        level: cleanLevel,
        sortOrder: nextOrder,
        updatedAt: serverTimestamp(),
      })
    );
    movedCount += 1;
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.UPDATE, 'questions/bulk-level');
    const affectedQuizIds = new Set<string>();
    qSnap.docs.forEach((d) => {
      if (targetSet.has(d.id)) {
        const qId = String(d.data().quizId || '');
        if (qId) affectedQuizIds.add(qId);
      }
    });
    await Promise.all(
      Array.from(affectedQuizIds).map((qId) => syncQuizCountsInFirestore(qId, { questions: true }))
    );
    invalidateAdminCaches({ quizzes: true, quizIdQuestions: 'ALL' });
  }
  return movedCount;
}

// ==========================
// Admin Participants CRUD
// ==========================

async function resolveTargetQuizActiveState(
  quizId: string
): Promise<{ isActiveQuiz: boolean }> {
  if (quizId === ALL_ACTIVE_QUIZZES_ID) {
    return { isActiveQuiz: true };
  }
  let quizSnap;
  try {
    quizSnap = await getDoc(doc(db, 'quizzes', quizId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `quizzes/${quizId}`);
  }
  if (!quizSnap.exists()) {
    throw new Error('Paket soal tujuan tidak ditemukan.');
  }
  return { isActiveQuiz: Boolean(quizSnap.data().isActive) };
}

export async function listParticipantsForAdmin(
  quizIdFilter?: string,
  forceRefresh = false
): Promise<ParticipantRecord[]> {
  const cacheKey = quizIdFilter || '__ALL__';
  const cached = adminParticipantsCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.ts < PARTICIPANT_LIST_TTL_MS) {
    return cached.data;
  }

  let pSnap, qSnap, accessSnap;
  const needQuizzesFetch = !adminQuizzesCache;
  try {
    [pSnap, qSnap, accessSnap] = await Promise.all([
      quizIdFilter
        ? getDocs(query(collection(db, 'participants'), where('quizId', '==', quizIdFilter)))
        : getDocs(collection(db, 'participants')),
      needQuizzesFetch ? getDocs(collection(db, 'quizzes')) : Promise.resolve(null),
      (quizIdFilter
        ? getDocs(query(collection(db, 'participant_access'), where('quizId', '==', quizIdFilter)))
        : getDocs(collection(db, 'participant_access'))
      ).catch(() => null),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'participants');
  }

  const quizTitles: Record<string, string> = {
    [ALL_ACTIVE_QUIZZES_ID]: 'Semua (Paket Aktif)',
  };
  if (qSnap) {
    qSnap.forEach((d) => {
      quizTitles[d.id] = String(d.data().title || '');
    });
  } else if (adminQuizzesCache) {
    adminQuizzesCache.data.forEach((q) => {
      quizTitles[q.id] = q.title;
    });
  }

  const accessByCredHash = new Map<string, ParticipantAccessDoc>();
  const accessByParticipantId = new Map<string, ParticipantAccessDoc>();
  if (accessSnap) {
    accessSnap.forEach((d) => {
      const acc = d.data() as ParticipantAccessDoc;
      accessByCredHash.set(d.id, acc);
      if (acc.participantId) {
        accessByParticipantId.set(acc.participantId, acc);
      }
    });
  }

  const rows: ParticipantRecord[] = [];
  pSnap.forEach((d) => {
    const p = d.data() as ParticipantDoc;
    if (quizIdFilter && p.quizId !== quizIdFilter) return;
    const pid = p.id || d.id;
    const access = (p.credHash ? accessByCredHash.get(p.credHash) : undefined) || accessByParticipantId.get(pid);
    const activeDeviceId = typeof access?.activeDeviceId === 'string' ? access.activeDeviceId.trim() : '';
    rows.push({
      id: pid,
      quizId: p.quizId,
      quizTitle: quizTitles[p.quizId] || '',
      loginId: p.loginId,
      password: p.password,
      name: p.name,
      createdAt: tsToIso(p.createdAt),
      isLoggedIn: Boolean(activeDeviceId),
      activeSessionAt: activeDeviceId ? optionalTsToIso(access?.activeSessionAt) : null,
    });
  });

  rows.sort((a, b) => a.loginId.localeCompare(b.loginId));
  adminParticipantsCache.set(cacheKey, { ts: Date.now(), data: rows });
  return rows;
}

export async function createParticipantManualInFirestore(input: {
  quizId: string;
  loginId: string;
  password: string;
  name?: string;
}): Promise<ParticipantRecord> {
  const cleanLoginId = clampStr(input.loginId.trim().toUpperCase(), 64);
  const cleanPass = clampStr(input.password.trim(), 128);
  const cleanName = clampStr((input.name || '').trim() || cleanLoginId, 160);

  if (cleanLoginId.length < 2 || !cleanPass) {
    throw new Error('Username (minimal 2 karakter) dan Password wajib diisi.');
  }

  let existingSnap;
  try {
    existingSnap = await getDocs(collection(db, 'participants'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'participants');
  }

  const { isActiveQuiz } = await resolveTargetQuizActiveState(input.quizId);

  const duplicate = existingSnap.docs.some(
    (d) => String(d.data().loginId || '').toUpperCase() === cleanLoginId
  );
  if (duplicate) {
    throw new Error(`Username "${cleanLoginId}" sudah terdaftar.`);
  }

  const id = makeId();
  const credHash = await computeParticipantCredHash(cleanLoginId, cleanPass);

  await commitBatchOps(
    [
      (b) =>
        b.set(doc(db, 'participants', id), {
          id,
          quizId: input.quizId,
          loginId: cleanLoginId,
          password: cleanPass,
          name: cleanName,
          credHash,
          sessionVersion: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      (b) =>
        b.set(doc(db, 'participant_access', credHash), {
          credHash,
          participantId: id,
          quizId: input.quizId,
          isActiveQuiz,
          loginId: cleanLoginId,
          name: cleanName,
          sessionVersion: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
    ],
    OperationType.CREATE,
    `participants/${id}`
  );

  await syncQuizCountsInFirestore(input.quizId, { participants: true });
  invalidateAdminCaches({ quizzes: true, participants: true });

  return {
    id,
    quizId: input.quizId,
    loginId: cleanLoginId,
    password: cleanPass,
    name: cleanName,
    createdAt: new Date().toISOString(),
  };
}

export async function generateParticipantsBatchInFirestore(input: {
  quizId: string;
  count: number;
  prefix: string;
}): Promise<number> {
  const safeCount = Math.min(200, Math.max(1, Number(input.count) || 10));
  const cleanPrefix =
    input.prefix
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '') || 'PESERTA';

  let existingSnap;
  try {
    existingSnap = await getDocs(collection(db, 'participants'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'participants');
  }
  const { isActiveQuiz } = await resolveTargetQuizActiveState(input.quizId);

  const usedLoginIds = new Set(
    existingSnap.docs.map((d) => String(d.data().loginId || '').toUpperCase())
  );

  let seq = 1;
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let created = 0;

  while (created < safeCount) {
    const candidateId = `${cleanPrefix}-${String(seq).padStart(3, '0')}`;
    seq += 1;
    if (usedLoginIds.has(candidateId)) continue;
    usedLoginIds.add(candidateId);

    const password = Math.random().toString(36).slice(2, 10).toUpperCase();
    const id = makeId();
    const name = `Peserta ${candidateId}`;
    const credHash = await computeParticipantCredHash(candidateId, password);

    ops.push((b) =>
      b.set(doc(db, 'participants', id), {
        id,
        quizId: input.quizId,
        loginId: candidateId,
        password,
        name,
        credHash,
        sessionVersion: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    ops.push((b) =>
      b.set(doc(db, 'participant_access', credHash), {
        credHash,
        participantId: id,
        quizId: input.quizId,
        isActiveQuiz,
        loginId: candidateId,
        name,
        sessionVersion: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    created += 1;
  }

  await commitBatchOps(ops, OperationType.WRITE, 'participants/generate');
  await syncQuizCountsInFirestore(input.quizId, { participants: true });
  invalidateAdminCaches({ quizzes: true, participants: true });
  return created;
}

export async function importParticipantsBatchInFirestore(input: {
  quizId: string;
  participants: Array<{ loginId: string; password: string; name?: string }>;
}): Promise<{ inserted: number; skipped: number }> {
  let existingSnap;
  try {
    existingSnap = await getDocs(collection(db, 'participants'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'participants');
  }
  const { isActiveQuiz } = await resolveTargetQuizActiveState(input.quizId);

  const usedLoginIds = new Set(
    existingSnap.docs.map((d) => String(d.data().loginId || '').toUpperCase())
  );

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let inserted = 0;
  let skipped = 0;

  for (const row of input.participants) {
    const cleanLogin = clampStr((row.loginId || '').trim().toUpperCase(), 64);
    const cleanPass = clampStr((row.password || '').trim(), 128);
    const cleanName = clampStr((row.name || '').trim() || cleanLogin, 160);
    if (cleanLogin.length < 2 || !cleanPass || usedLoginIds.has(cleanLogin)) {
      skipped += 1;
      continue;
    }
    usedLoginIds.add(cleanLogin);
    const id = makeId();
    const credHash = await computeParticipantCredHash(cleanLogin, cleanPass);

    ops.push((b) =>
      b.set(doc(db, 'participants', id), {
        id,
        quizId: input.quizId,
        loginId: cleanLogin,
        password: cleanPass,
        name: cleanName,
        credHash,
        sessionVersion: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    ops.push((b) =>
      b.set(doc(db, 'participant_access', credHash), {
        credHash,
        participantId: id,
        quizId: input.quizId,
        isActiveQuiz,
        loginId: cleanLogin,
        name: cleanName,
        sessionVersion: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    inserted += 1;
  }

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.WRITE, 'participants/import');
    await syncQuizCountsInFirestore(input.quizId, { participants: true });
    invalidateAdminCaches({ quizzes: true, participants: true });
  }
  return { inserted, skipped };
}

export async function updateParticipantInFirestore(
  participantId: string,
  updates: {
    quizId?: string;
    loginId?: string;
    password?: string;
    name?: string;
  }
): Promise<{ quizChanged: boolean }> {
  let existingSnap, allParticipantsSnap;
  try {
    [existingSnap, allParticipantsSnap] = await Promise.all([
      getDoc(doc(db, 'participants', participantId)),
      getDocs(collection(db, 'participants')),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `participants/${participantId}`);
  }

  if (!existingSnap.exists()) throw new Error('Akun peserta tidak ditemukan.');
  const existing = existingSnap.data() as ParticipantDoc;

  const nextQuizId = updates.quizId || existing.quizId;
  const quizChanged = nextQuizId !== existing.quizId;
  const nextLoginId = clampStr(
    (updates.loginId ?? existing.loginId).trim().toUpperCase(),
    64
  );
  const nextPassword = clampStr((updates.password ?? existing.password).trim(), 128);
  const nextName = clampStr((updates.name ?? existing.name).trim() || nextLoginId, 160);

  if (nextLoginId.length < 2 || !nextPassword) {
    throw new Error('Username dan Password wajib diisi.');
  }

  const conflict = allParticipantsSnap.docs.some(
    (d) =>
      d.id !== participantId &&
      String(d.data().loginId || '').toUpperCase() === nextLoginId
  );
  if (conflict) {
    throw new Error(`Username "${nextLoginId}" sudah digunakan peserta lain.`);
  }

  const { isActiveQuiz } = await resolveTargetQuizActiveState(nextQuizId);

  const nextCredHash = await computeParticipantCredHash(nextLoginId, nextPassword);
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [
    (b) =>
      b.update(doc(db, 'participants', participantId), {
        quizId: nextQuizId,
        loginId: nextLoginId,
        password: nextPassword,
        name: nextName,
        credHash: nextCredHash,
        updatedAt: serverTimestamp(),
      }),
  ];

  if (nextCredHash !== existing.credHash) {
    if (existing.credHash) {
      ops.push((b) => b.delete(doc(db, 'participant_access', existing.credHash)));
    }
    ops.push((b) =>
      b.set(doc(db, 'participant_access', nextCredHash), {
        credHash: nextCredHash,
        participantId,
        quizId: nextQuizId,
        isActiveQuiz,
        loginId: nextLoginId,
        name: nextName,
        sessionVersion: existing.sessionVersion || 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  } else {
    ops.push((b) =>
      b.update(doc(db, 'participant_access', nextCredHash), {
        quizId: nextQuizId,
        isActiveQuiz,
        loginId: nextLoginId,
        name: nextName,
        sessionVersion: existing.sessionVersion || 1,
        updatedAt: serverTimestamp(),
      })
    );
  }

  // Note: Existing attempts for prior quizId are deliberately NOT deleted so history is preserved
  await commitBatchOps(ops, OperationType.UPDATE, `participants/${participantId}`);
  if (quizChanged) {
    await Promise.all([
      syncQuizCountsInFirestore(existing.quizId, { participants: true }),
      syncQuizCountsInFirestore(nextQuizId, { participants: true }),
    ]);
  }
  invalidateAdminCaches({ quizzes: quizChanged, participants: true });
  return { quizChanged };
}

export async function deleteParticipantFromFirestore(participantId: string) {
  let pSnap, aSnap;
  try {
    [pSnap, aSnap] = await Promise.all([
      getDoc(doc(db, 'participants', participantId)),
      getDocs(query(collection(db, 'attempts'), where('participantId', '==', participantId))),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `participants/${participantId}`);
  }

  let deletedQuizId = '';
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  if (pSnap.exists()) {
    const pData = pSnap.data() as ParticipantDoc;
    deletedQuizId = pData.quizId || '';
    if (pData.credHash) {
      ops.push((b) => b.delete(doc(db, 'participant_access', pData.credHash)));
    }
    ops.push((b) => b.delete(pSnap.ref));
  }
  aSnap.docs.forEach((d) => ops.push((b) => b.delete(d.ref)));
  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.DELETE, `participants/${participantId}`);
    if (deletedQuizId) {
      await syncQuizCountsInFirestore(deletedQuizId, { participants: true });
    }
    invalidateAdminCaches({ quizzes: Boolean(deletedQuizId), participants: true });
  }
}

// ==========================
// Admin Results & Monitoring
// ==========================

export async function listResultsForAdmin(quizId?: string): Promise<ResultRow[]> {
  let aSnap;
  const quizzesMap = new Map<string, { title: string; assessmentMode: AssessmentMode }>();
  const questionsByQuiz = new Map<string, QuestionFull[]>();

  try {
    const needQuizzesFetch = !adminQuizzesCache;
    const cachedQuizQuestions = quizId ? adminQuestionsCache.get(quizId) : undefined;
    const hasFreshQuizQuestions = Boolean(
      cachedQuizQuestions && Date.now() - cachedQuizQuestions.ts < ADMIN_CACHE_TTL_MS
    );

    const [attemptsSnap, qSnap, questionsSnap] = await Promise.all([
      quizId
        ? getDocs(query(collection(db, 'attempts'), where('quizId', '==', quizId)))
        : getDocs(collection(db, 'attempts')),
      needQuizzesFetch ? getDocs(collection(db, 'quizzes')) : Promise.resolve(null),
      hasFreshQuizQuestions
        ? Promise.resolve(null)
        : quizId
        ? getDocs(query(collection(db, 'questions'), where('quizId', '==', quizId)))
        : getDocs(collection(db, 'questions')),
    ]);

    aSnap = attemptsSnap;

    if (qSnap) {
      qSnap.forEach((d) => {
        const q = d.data() as { title?: string; assessmentMode?: AssessmentMode };
        quizzesMap.set(d.id, {
          title: q.title || '',
          assessmentMode: q.assessmentMode === 'exam' ? 'exam' : 'level',
        });
      });
    } else if (adminQuizzesCache) {
      adminQuizzesCache.data.forEach((q) => {
        quizzesMap.set(q.id, {
          title: q.title,
          assessmentMode: q.assessmentMode,
        });
      });
    }

    if (hasFreshQuizQuestions && quizId && cachedQuizQuestions) {
      questionsByQuiz.set(quizId, cachedQuizQuestions.data);
    } else if (questionsSnap) {
      questionsSnap.forEach((d) => {
        const q = d.data() as QuestionFull;
        const list = questionsByQuiz.get(q.quizId) || [];
        list.push({
          ...q,
          id: q.id || d.id,
          questionType: normalizeQuestionType(q.questionType),
        });
        questionsByQuiz.set(q.quizId, list);
      });
      if (quizId) {
        const listForQuiz = (questionsByQuiz.get(quizId) || []).slice().sort((a, b) => {
          if (a.level !== b.level) return a.level - b.level;
          return (a.sortOrder || 0) - (b.sortOrder || 0);
        });
        adminQuestionsCache.set(quizId, { ts: Date.now(), data: listForQuiz });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'attempts');
  }

  const rows: ResultRow[] = [];
  aSnap.forEach((d) => {
    const a = d.data() as AttemptDoc;
    const quizMeta = quizzesMap.get(a.quizId);
    const mode: AssessmentMode = quizMeta?.assessmentMode || 'level';
    const levelAnswers = a.levelAnswers || {};
    const quizQs = questionsByQuiz.get(a.quizId) || [];

    // Recompute authoritative scores when questions are available and answers recorded
    const levelScores: Record<string, number> = { ...(a.levelScores || {}) };
    let totalScore = Number(a.totalScore) || 0;
    if (quizQs.length > 0 && a.status !== 'in_progress') {
      if (mode === 'exam') {
        const ans = levelAnswers['1'] || {};
        let s = 0;
        for (const q of quizQs) {
          if (isAnswerCorrect(q, ans[q.id])) s += q.points;
        }
        s = roundDecimalScore(s, 4);
        levelScores['1'] = s;
        totalScore = s;
      } else {
        let sum = 0;
        for (const lvKey of Object.keys(levelAnswers)) {
          if (levelScores[lvKey] !== undefined) {
            const ans = levelAnswers[lvKey] || {};
            let lvScore = 0;
            for (const q of quizQs.filter((qq) => String(qq.level) === lvKey)) {
              if (isAnswerCorrect(q, ans[q.id])) lvScore += q.points;
            }
            lvScore = roundDecimalScore(lvScore, 4);
            levelScores[lvKey] = lvScore;
            sum += lvScore;
          }
        }
        totalScore = roundDecimalScore(sum, 4);
      }
    }

    rows.push({
      attemptId: a.id || d.id,
      participantId: a.participantId,
      loginId: a.loginId,
      name: a.participantName,
      workMode: a.workMode === 'group' ? 'group' : 'individual',
      studentClass: a.studentClass || '',
      identityMembers: Array.isArray(a.identityMembers) ? a.identityMembers : [],
      identitySubmitted: Boolean(a.identitySubmitted),
      quizId: a.quizId,
      quizTitle: quizMeta?.title || '',
      assessmentMode: mode,
      currentLevel: Number(a.currentLevel) || 1,
      status: a.status || 'in_progress',
      levelScores,
      levelRetries: a.levelRetries || {},
      levelAnswers,
      totalScore,
      violations: Number(a.violations) || 0,
      lastViolationReason: a.lastViolationReason || null,
      updatedAt: tsToIso(a.updatedAt),
    });
  });

  rows.sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });

  return rows;
}

export async function forceLogoutParticipantInFirestore(participantId: string) {
  let pSnap, aSnap;
  try {
    [pSnap, aSnap] = await Promise.all([
      getDoc(doc(db, 'participants', participantId)),
      getDocs(query(collection(db, 'attempts'), where('participantId', '==', participantId))),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `participants/${participantId}`);
  }
  if (!pSnap.exists()) throw new Error('Peserta tidak ditemukan.');

  const p = pSnap.data() as ParticipantDoc;
  const nextVersion = (Number(p.sessionVersion) || 1) + 1;

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [
    (b) =>
      b.update(pSnap.ref, {
        sessionVersion: nextVersion,
        updatedAt: serverTimestamp(),
      }),
  ];
  if (p.credHash) {
    ops.push((b) =>
      b.update(doc(db, 'participant_access', p.credHash), {
        sessionVersion: nextVersion,
        activeDeviceId: '',
        activeSessionAt: null,
        updatedAt: serverTimestamp(),
      })
    );
  }
  aSnap.docs.forEach((attDoc) => {
    ops.push((b) =>
      b.update(attDoc.ref, {
        sessionVersion: nextVersion,
        updatedAt: serverTimestamp(),
      })
    );
  });

  await commitBatchOps(ops, OperationType.UPDATE, `participants/${participantId}`);
  invalidateAdminCaches({ participants: true });
}

export async function forceSubmitAttemptInFirestore(attemptId: string) {
  let attSnap;
  try {
    attSnap = await getDoc(doc(db, 'attempts', attemptId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
  }
  if (!attSnap.exists()) throw new Error('Data ujian peserta tidak ditemukan.');
  const att = attSnap.data() as AttemptDoc;
  if (att.status !== 'in_progress') return;

  let quizSnap;
  try {
    quizSnap = await getDoc(doc(db, 'quizzes', att.quizId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `quizzes/${att.quizId}`);
  }
  const quizData = quizSnap.data() as {
    assessmentMode?: AssessmentMode;
    totalLevels?: number;
    levelConfigs?: LevelConfig[];
  } | undefined;
  const isExamMode = quizData?.assessmentMode === 'exam';
  const totalLevels = Number(quizData?.totalLevels) || 1;
  const levelConfigs = quizData?.levelConfigs || [];

  const allQuestions = await listQuestionsForAdmin(att.quizId, undefined, true);
  const activeLevel = Number(att.currentLevel) || 1;
  const targetQuestions = isExamMode
    ? allQuestions
    : allQuestions.filter((q) => q.level === activeLevel);
  const levelAnswers = { ...(att.levelAnswers || {}) };
  const currentAnswers = levelAnswers[String(activeLevel)] || {};

  let levelScore = 0;
  for (const q of targetQuestions) {
    if (isAnswerCorrect(q, currentAnswers[q.id])) {
      levelScore += q.points;
    }
  }

  levelScore = roundDecimalScore(levelScore, 4);
  const levelScores = { ...(att.levelScores || {}), [String(activeLevel)]: levelScore };
  const totalScore = roundDecimalScore(
    Object.values(levelScores).reduce((sum, val) => sum + Number(val || 0), 0),
    4
  );
  const minPassing = levelConfigs.find((c) => c.level === activeLevel)?.minPassingScore ?? 0;
  const nextStatus: AttemptStatus =
    isExamMode || activeLevel >= totalLevels || levelScore >= minPassing
      ? 'completed'
      : 'stopped_at_level';

  try {
    await updateDoc(attSnap.ref, {
      status: nextStatus,
      levelScores,
      totalScore,
      lastViolationReason: 'Sesi dihentikan dan disubmit oleh Admin',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `attempts/${attemptId}`);
  }
}

export async function resetAttemptInFirestore(attemptId: string) {
  const attemptRef = doc(db, 'attempts', attemptId);
  let credHashToUnlock: string | null = null;
  try {
    const attSnap = await getDoc(attemptRef);
    if (attSnap.exists()) {
      const att = attSnap.data() as AttemptDoc;
      if (att.credHash && /^[a-f0-9]{64}$/.test(att.credHash)) {
        credHashToUnlock = att.credHash;
      } else if (att.participantId) {
        const pSnap = await getDoc(doc(db, 'participants', att.participantId));
        const pData = pSnap.exists() ? (pSnap.data() as Partial<ParticipantDoc>) : null;
        if (pData?.credHash && /^[a-f0-9]{64}$/.test(pData.credHash)) {
          credHashToUnlock = pData.credHash;
        }
      }
    }
  } catch {
    // proceed with attempt deletion even if lookup fails
  }

  try {
    await deleteDoc(attemptRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `attempts/${attemptId}`);
  }

  if (credHashToUnlock) {
    try {
      await updateDoc(doc(db, 'participant_access', credHashToUnlock), {
        activeDeviceId: '',
        activeSessionAt: null,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // ignore if participant_access document was already deleted
    }
  }
}

export async function resumeAttemptInFirestore(attemptId: string) {
  const attemptRef = doc(db, 'attempts', attemptId);
  let attSnap;
  try {
    attSnap = await getDoc(attemptRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
  }
  if (!attSnap.exists()) {
    throw new Error('Data pengerjaan peserta tidak ditemukan.');
  }

  const attempt = attSnap.data() as AttemptDoc;
  let globalDurationMinutes = 45;
  if (attempt.quizId) {
    try {
      const qSnap = await getDoc(doc(db, 'quizzes', attempt.quizId));
      if (qSnap.exists()) {
        globalDurationMinutes = Number(qSnap.data().globalDurationMinutes) || 45;
      }
    } catch {
      // fallback to default duration
    }
  }

  const startedMs = new Date(tsToIso(attempt.quizStartedAt || attempt.levelStartedAt)).getTime();
  const totalDurationSec = globalDurationMinutes * 60;
  const elapsedSec = attempt.quizStarted
    ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000))
    : 0;
  const remainingSec = Math.max(0, totalDurationSec - elapsedSec);

  const updates: Record<string, unknown> = {
    status: 'in_progress',
    violations: 0,
    lastViolationReason: '',
    updatedAt: serverTimestamp(),
  };

  // Refresh timer if time already ran out (or under 60s left) so student can actually continue
  if (remainingSec < 60) {
    updates.quizStartedAt = serverTimestamp();
    updates.levelStartedAt = serverTimestamp();
  }

  try {
    await updateDoc(attemptRef, updates);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `attempts/${attemptId}`);
  }
}

export async function bulkForceLogoutParticipantsInFirestore(participantIds: string[]): Promise<number> {
  const targetSet = new Set(participantIds.filter(Boolean));
  if (targetSet.size === 0) return 0;

  let pSnap, aSnap;
  try {
    [pSnap, aSnap] = await Promise.all([
      getDocs(collection(db, 'participants')),
      getDocs(collection(db, 'attempts')),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'participants');
  }

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let affectedParticipants = 0;

  pSnap.docs.forEach((pDoc) => {
    if (!targetSet.has(pDoc.id)) return;
    const p = pDoc.data() as ParticipantDoc;
    const nextVersion = (Number(p.sessionVersion) || 1) + 1;
    affectedParticipants += 1;

    ops.push((b) =>
      b.update(pDoc.ref, {
        sessionVersion: nextVersion,
        updatedAt: serverTimestamp(),
      })
    );
    if (p.credHash && /^[a-f0-9]{64}$/.test(p.credHash)) {
      ops.push((b) =>
        b.update(doc(db, 'participant_access', p.credHash), {
          sessionVersion: nextVersion,
          activeDeviceId: '',
          activeSessionAt: null,
          updatedAt: serverTimestamp(),
        })
      );
    }

    aSnap.docs.forEach((attDoc) => {
      const a = attDoc.data() as AttemptDoc;
      if (a.participantId === pDoc.id) {
        ops.push((b) =>
          b.update(attDoc.ref, {
            sessionVersion: nextVersion,
            updatedAt: serverTimestamp(),
          })
        );
      }
    });
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.UPDATE, 'participants/bulk-logout');
    invalidateAdminCaches({ participants: true });
  }
  return affectedParticipants;
}

export async function bulkForceSubmitAttemptsInFirestore(attemptIds: string[]): Promise<number> {
  const targetSet = new Set(attemptIds.filter(Boolean));
  if (targetSet.size === 0) return 0;

  let aSnap, qSnap, questionsSnap;
  try {
    [aSnap, qSnap, questionsSnap] = await Promise.all([
      getDocs(collection(db, 'attempts')),
      getDocs(collection(db, 'quizzes')),
      getDocs(collection(db, 'questions')),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'attempts');
  }

  const quizzesMap = new Map<
    string,
    { assessmentMode: AssessmentMode; totalLevels: number; levelConfigs: LevelConfig[] }
  >();
  qSnap.forEach((d) => {
    const q = d.data() as {
      assessmentMode?: AssessmentMode;
      totalLevels?: number;
      levelConfigs?: LevelConfig[];
    };
    quizzesMap.set(d.id, {
      assessmentMode: q.assessmentMode === 'exam' ? 'exam' : 'level',
      totalLevels: Number(q.totalLevels) || 1,
      levelConfigs: Array.isArray(q.levelConfigs) ? q.levelConfigs : [],
    });
  });

  const questionsByQuiz = new Map<string, QuestionFull[]>();
  questionsSnap.forEach((d) => {
    const q = d.data() as QuestionFull;
    const list = questionsByQuiz.get(q.quizId) || [];
    list.push({
      ...q,
      id: q.id || d.id,
      questionType: normalizeQuestionType(q.questionType),
    });
    questionsByQuiz.set(q.quizId, list);
  });

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let submittedCount = 0;

  aSnap.docs.forEach((attDoc) => {
    if (!targetSet.has(attDoc.id)) return;
    const att = attDoc.data() as AttemptDoc;
    if (att.status !== 'in_progress') return;

    const quizMeta = quizzesMap.get(att.quizId);
    const isExamMode = quizMeta?.assessmentMode === 'exam';
    const totalLevels = quizMeta?.totalLevels || 1;
    const levelConfigs = quizMeta?.levelConfigs || [];
    const allQuestions = questionsByQuiz.get(att.quizId) || [];

    const activeLevel = Number(att.currentLevel) || 1;
    const targetQuestions = isExamMode
      ? allQuestions
      : allQuestions.filter((q) => Number(q.level) === activeLevel);
    const levelAnswers = { ...(att.levelAnswers || {}) };
    const currentAnswers = levelAnswers[String(activeLevel)] || {};

    let levelScore = 0;
    for (const q of targetQuestions) {
      if (isAnswerCorrect(q, currentAnswers[q.id])) {
        levelScore += q.points;
      }
    }

    levelScore = roundDecimalScore(levelScore, 4);
    const levelScores = { ...(att.levelScores || {}), [String(activeLevel)]: levelScore };
    const totalScore = roundDecimalScore(
      Object.values(levelScores).reduce((sum, val) => sum + Number(val || 0), 0),
      4
    );
    const minPassing = levelConfigs.find((c) => c.level === activeLevel)?.minPassingScore ?? 0;
    const nextStatus: AttemptStatus =
      isExamMode || activeLevel >= totalLevels || levelScore >= minPassing
        ? 'completed'
        : 'stopped_at_level';

    ops.push((b) =>
      b.update(attDoc.ref, {
        status: nextStatus,
        levelScores,
        totalScore,
        lastViolationReason: 'Sesi dihentikan dan disubmit oleh Admin',
        updatedAt: serverTimestamp(),
      })
    );
    submittedCount += 1;
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.UPDATE, 'attempts/bulk-submit');
  }
  return submittedCount;
}

export async function bulkResetAttemptsInFirestore(attemptIds: string[]): Promise<number> {
  const uniqueIds = Array.from(new Set(attemptIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  let aSnap, pSnap;
  try {
    [aSnap, pSnap] = await Promise.all([
      getDocs(collection(db, 'attempts')),
      getDocs(collection(db, 'participants')).catch(() => null),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'attempts');
  }

  const credHashByParticipantId = new Map<string, string>();
  if (pSnap) {
    pSnap.docs.forEach((d) => {
      const p = d.data() as Partial<ParticipantDoc>;
      if (p.credHash && /^[a-f0-9]{64}$/.test(p.credHash)) {
        credHashByParticipantId.set(d.id, p.credHash);
      }
    });
  }

  const targetSet = new Set(uniqueIds);
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const credHashesToUnlock = new Set<string>();
  let deletedCount = 0;

  aSnap.docs.forEach((d) => {
    if (targetSet.has(d.id)) {
      const att = d.data() as AttemptDoc;
      if (att.credHash && /^[a-f0-9]{64}$/.test(att.credHash)) {
        credHashesToUnlock.add(att.credHash);
      } else if (att.participantId) {
        const ch = credHashByParticipantId.get(att.participantId);
        if (ch) credHashesToUnlock.add(ch);
      }
      ops.push((b) => b.delete(d.ref));
      deletedCount += 1;
    }
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.DELETE, 'attempts/bulk-reset');
  }

  if (credHashesToUnlock.size > 0) {
    await Promise.all(
      Array.from(credHashesToUnlock).map((credHash) =>
        updateDoc(doc(db, 'participant_access', credHash), {
          activeDeviceId: '',
          activeSessionAt: null,
          updatedAt: serverTimestamp(),
        }).catch(() => {})
      )
    );
  }
  return deletedCount;
}

export async function bulkResumeAttemptsInFirestore(attemptIds: string[]): Promise<number> {
  const uniqueIds = Array.from(new Set(attemptIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  let aSnap, qSnap;
  try {
    [aSnap, qSnap] = await Promise.all([
      getDocs(collection(db, 'attempts')),
      getDocs(collection(db, 'quizzes')),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'attempts');
  }

  const durationByQuiz = new Map<string, number>();
  qSnap.docs.forEach((d) => {
    durationByQuiz.set(d.id, Number(d.data().globalDurationMinutes) || 45);
  });

  const targetSet = new Set(uniqueIds);
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let resumedCount = 0;

  aSnap.docs.forEach((d) => {
    if (!targetSet.has(d.id)) return;
    const attempt = d.data() as AttemptDoc;
    const totalDurationSec = (durationByQuiz.get(attempt.quizId) || 45) * 60;
    const startedMs = new Date(tsToIso(attempt.quizStartedAt || attempt.levelStartedAt)).getTime();
    const elapsedSec = attempt.quizStarted
      ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000))
      : 0;
    const remainingSec = Math.max(0, totalDurationSec - elapsedSec);

    const updates: Record<string, unknown> = {
      status: 'in_progress',
      violations: 0,
      lastViolationReason: '',
      updatedAt: serverTimestamp(),
    };
    if (remainingSec < 60) {
      updates.quizStartedAt = serverTimestamp();
      updates.levelStartedAt = serverTimestamp();
    }

    ops.push((b) => b.update(d.ref, updates));
    resumedCount += 1;
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.UPDATE, 'attempts/bulk-resume');
  }
  return resumedCount;
}

export async function bulkMoveParticipantsQuizInFirestore(
  participantIds: string[],
  targetQuizId: string
): Promise<number> {
  const targetSet = new Set(participantIds.filter(Boolean));
  if (targetSet.size === 0 || !targetQuizId) return 0;

  const { isActiveQuiz } = await resolveTargetQuizActiveState(targetQuizId);

  let pSnap;
  try {
    pSnap = await getDocs(collection(db, 'participants'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'participants');
  }

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  let movedCount = 0;

  pSnap.docs.forEach((pDoc) => {
    if (!targetSet.has(pDoc.id)) return;
    const p = pDoc.data() as ParticipantDoc;
    if (p.quizId === targetQuizId) return;

    ops.push((b) =>
      b.update(pDoc.ref, {
        quizId: targetQuizId,
        updatedAt: serverTimestamp(),
      })
    );
    if (p.credHash && /^[a-f0-9]{64}$/.test(p.credHash)) {
      ops.push((b) =>
        b.update(doc(db, 'participant_access', p.credHash), {
          quizId: targetQuizId,
          isActiveQuiz,
          updatedAt: serverTimestamp(),
        })
      );
    }
    movedCount += 1;
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.UPDATE, 'participants/bulk-move');
    const affectedQuizIds = new Set<string>([targetQuizId]);
    pSnap.docs.forEach((pDoc) => {
      if (targetSet.has(pDoc.id)) {
        const prevQ = String((pDoc.data() as ParticipantDoc).quizId || '');
        if (prevQ) affectedQuizIds.add(prevQ);
      }
    });
    await Promise.all(
      Array.from(affectedQuizIds).map((qId) => syncQuizCountsInFirestore(qId, { participants: true }))
    );
    invalidateAdminCaches({ quizzes: true, participants: true });
  }
  return movedCount;
}

export async function bulkDeleteParticipantsFromFirestore(participantIds: string[]): Promise<number> {
  const targetSet = new Set(participantIds.filter(Boolean));
  if (targetSet.size === 0) return 0;

  let pSnap, aSnap;
  try {
    [pSnap, aSnap] = await Promise.all([
      getDocs(collection(db, 'participants')),
      getDocs(collection(db, 'attempts')),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'participants');
  }

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const affectedQuizIds = new Set<string>();
  let deletedCount = 0;

  pSnap.docs.forEach((pDoc) => {
    if (!targetSet.has(pDoc.id)) return;
    const p = pDoc.data() as ParticipantDoc;
    if (p.quizId) affectedQuizIds.add(p.quizId);
    if (p.credHash && /^[a-f0-9]{64}$/.test(p.credHash)) {
      ops.push((b) => b.delete(doc(db, 'participant_access', p.credHash)));
    }
    ops.push((b) => b.delete(pDoc.ref));
    deletedCount += 1;
  });

  aSnap.docs.forEach((attDoc) => {
    const a = attDoc.data() as AttemptDoc;
    if (targetSet.has(a.participantId)) {
      ops.push((b) => b.delete(attDoc.ref));
    }
  });

  if (ops.length > 0) {
    await commitBatchOps(ops, OperationType.DELETE, 'participants/bulk-delete');
    await Promise.all(
      Array.from(affectedQuizIds).map((qId) => syncQuizCountsInFirestore(qId, { participants: true }))
    );
    invalidateAdminCaches({ quizzes: true, participants: true });
  }
  return deletedCount;
}

// ==========================
// Participant & Quiz Portal
// ==========================

export async function listActiveQuizzesForParticipants(
  forceRefresh = false
): Promise<ActiveQuizOption[]> {
  if (
    !forceRefresh &&
    activeQuizzesForParticipantsCache &&
    Date.now() - activeQuizzesForParticipantsCache.ts < ACTIVE_QUIZZES_TTL_MS
  ) {
    return activeQuizzesForParticipantsCache.data;
  }

  let snap;
  try {
    snap = await getDocs(query(collection(db, 'quizzes'), where('isActive', '==', true)));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'quizzes');
  }

  // Only fetch questions_public for legacy quizzes missing denormalized questionCounts
  const rawQuizzes = snap.docs.map((d) => {
    const q = d.data() as {
      id?: string;
      title?: string;
      description?: string;
      assessmentMode?: AssessmentMode;
      totalLevels?: number;
      globalDurationMinutes?: number;
      maxViolations?: number;
      questionCounts?: Record<string, number>;
      levelConfigs?: LevelConfig[];
      accessStartAt?: unknown;
      accessEndAt?: unknown;
      createdAt?: unknown;
      updatedAt?: unknown;
    };
    const quizId = q.id || d.id;
    const updatedIso = tsToIso(q.updatedAt || q.createdAt);
    return { quizId, q, updatedIso };
  });

  const liveCountsByQuiz: Record<string, Record<string, number>> = {};
  const quizzesNeedingFallback = rawQuizzes.filter(
    ({ q }) => !q.questionCounts || Object.keys(q.questionCounts).length === 0
  );
  if (quizzesNeedingFallback.length > 0) {
    await Promise.all(
      quizzesNeedingFallback.map(async ({ quizId, updatedIso }) => {
        try {
          const pubDocs = await getPublicQuestionsForQuizCached(quizId, updatedIso);
          const counts: Record<string, number> = {};
          for (const docItem of pubDocs) {
            const lvKey = String(Number(docItem.level) || 1);
            counts[lvKey] = (counts[lvKey] || 0) + 1;
          }
          liveCountsByQuiz[quizId] = counts;
        } catch {
          // ignore fallback error
        }
      })
    );
  }

  const items: Array<ActiveQuizOption & { _sortTs: number }> = rawQuizzes.map(
    ({ quizId, q, updatedIso }) => {
      const liveCounts = liveCountsByQuiz[quizId];
      const counts =
        q.questionCounts && Object.keys(q.questionCounts).length > 0
          ? q.questionCounts
          : liveCounts || {};
      const totalQuestions = Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
      return {
        id: quizId,
        title: q.title || 'Paket Soal',
        description: q.description || '',
        assessmentMode: q.assessmentMode === 'exam' ? 'exam' : 'level',
        totalLevels: Number(q.totalLevels) || 1,
        globalDurationMinutes: Number(q.globalDurationMinutes) || 45,
        maxViolations: normalizeMaxViolations(q.maxViolations),
        questionCounts: counts,
        totalQuestions,
        levelConfigs: Array.isArray(q.levelConfigs) ? q.levelConfigs : [],
        accessStartAt: optionalTsToIso(q.accessStartAt),
        accessEndAt: optionalTsToIso(q.accessEndAt),
        _sortTs: new Date(updatedIso).getTime() || 0,
      };
    }
  );

  items.sort((a, b) => a.title.localeCompare(b.title, 'id', { numeric: true }));
  const result = items.map(({ _sortTs: _ignored, ...rest }) => rest);
  activeQuizzesForParticipantsCache = { ts: Date.now(), data: result };
  return result;
}

export async function listActiveQuizzesWithStudentStatus(
  participantId: string,
  assignedQuizId?: string,
  credHash?: string,
  forceRefresh = false
): Promise<ActiveQuizWithStatus[]> {
  let effectiveAssigned = assignedQuizId || '';
  if ((forceRefresh || !effectiveAssigned) && credHash && /^[a-f0-9]{64}$/.test(credHash)) {
    try {
      const accessSnap = await getDoc(doc(db, 'participant_access', credHash));
      if (accessSnap.exists()) {
        const access = accessSnap.data() as ParticipantAccessDoc;
        if (access.quizId) {
          effectiveAssigned = access.quizId;
        }
      }
    } catch {
      // fallback to session assignedQuizId
    }
  }

  const allActiveQuizzes = await listActiveQuizzesForParticipants(forceRefresh);
  const activeQuizzes =
    effectiveAssigned && effectiveAssigned !== ALL_ACTIVE_QUIZZES_ID
      ? allActiveQuizzes.filter((q) => q.id === effectiveAssigned)
      : allActiveQuizzes;

  if (!participantId || activeQuizzes.length === 0) {
    return activeQuizzes.map((q) => ({
      ...q,
      attemptStatus: null,
      totalScore: null,
      currentLevel: null,
    }));
  }

  const results = await Promise.all(
    activeQuizzes.map(async (q) => {
      const attemptId = `${participantId}__${q.id}`;
      try {
        const snap = await getDoc(doc(db, 'attempts', attemptId));
        if (!snap.exists()) {
          return {
            ...q,
            attemptStatus: null as AttemptStatus | null,
            totalScore: null,
            currentLevel: null,
          };
        }
        const att = snap.data() as AttemptDoc;
        return {
          ...q,
          attemptStatus: (att.status || 'in_progress') as AttemptStatus,
          totalScore: typeof att.totalScore === 'number' ? att.totalScore : 0,
          currentLevel: Number(att.currentLevel) || 1,
        };
      } catch {
        return {
          ...q,
          attemptStatus: null as AttemptStatus | null,
          totalScore: null,
          currentLevel: null,
        };
      }
    })
  );

  return results;
}

async function ensureParticipantAttemptForQuiz(params: {
  participantId: string;
  quizId: string;
  assignedQuizId?: string;
  loginId: string;
  participantName: string;
  sessionVersion: number;
  credHash: string;
  deviceId?: string;
}): Promise<StoredQuizSession> {
  const { participantId, quizId, loginId, participantName, sessionVersion, credHash, deviceId } = params;

  let effectiveAssigned = params.assignedQuizId || '';
  if (credHash && /^[a-f0-9]{64}$/.test(credHash)) {
    try {
      const accessSnap = await getDoc(doc(db, 'participant_access', credHash));
      if (accessSnap.exists()) {
        effectiveAssigned = (accessSnap.data() as ParticipantAccessDoc).quizId || effectiveAssigned;
      }
    } catch {
      // ignore fallback
    }
  }
  if (
    effectiveAssigned &&
    effectiveAssigned !== ALL_ACTIVE_QUIZZES_ID &&
    effectiveAssigned !== quizId
  ) {
    throw new Error(
      'Akun Anda hanya diizinkan mengerjakan paket soal yang ditetapkan oleh guru/admin.'
    );
  }

  let quizSnap;
  try {
    quizSnap = await getDoc(doc(db, 'quizzes', quizId));
  } catch (err) {
    if (isPermissionOrAuthError(err)) {
      throw new Error('Paket soal yang dipilih sedang tidak aktif.');
    }
    handleFirestoreError(err, OperationType.GET, `quizzes/${quizId}`);
  }
  const quizData = quizSnap.exists()
    ? (quizSnap.data() as {
        isActive?: boolean;
        title?: string;
        accessStartAt?: unknown;
        accessEndAt?: unknown;
      })
    : null;
  if (!quizData || !quizData.isActive) {
    throw new Error('Paket soal yang dipilih sedang tidak aktif atau tidak ditemukan.');
  }

  const accessStartAt = optionalTsToIso(quizData.accessStartAt);
  const accessEndAt = optionalTsToIso(quizData.accessEndAt);
  const windowStatus = getQuizAccessWindowStatus(accessStartAt, accessEndAt);

  const attemptId = `${participantId}__${quizId}`;
  const attemptRef = doc(db, 'attempts', attemptId);
  let attemptSnap;
  try {
    attemptSnap = await getDoc(attemptRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
  }

  if (attemptSnap.exists()) {
    const existingAttempt = attemptSnap.data() as AttemptDoc;
    if (existingAttempt.status === 'completed' || existingAttempt.status === 'stopped_at_level') {
      throw new Error(
        `Paket soal "${quizData.title || 'ini'}" sudah pernah Anda kerjakan dan tidak dapat dikerjakan lagi. Silakan pilih paket soal aktif lainnya.`
      );
    }
    if (!existingAttempt.quizStarted) {
      if (windowStatus === 'upcoming') {
        throw new Error(
          `Paket soal "${quizData.title || 'ini'}" belum dapat diakses. Jadwal buka: ${formatQuizScheduleDateTime(accessStartAt)}.`
        );
      }
      if (windowStatus === 'closed') {
        throw new Error(
          `Jadwal akses paket soal "${quizData.title || 'ini'}" telah berakhir pada ${formatQuizScheduleDateTime(accessEndAt)}.`
        );
      }
    }
  } else {
    if (windowStatus === 'upcoming') {
      throw new Error(
        `Paket soal "${quizData.title || 'ini'}" belum dapat diakses. Jadwal buka: ${formatQuizScheduleDateTime(accessStartAt)}.`
      );
    }
    if (windowStatus === 'closed') {
      throw new Error(
        `Jadwal akses paket soal "${quizData.title || 'ini'}" telah berakhir pada ${formatQuizScheduleDateTime(accessEndAt)}.`
      );
    }
    try {
      await setDoc(attemptRef, {
        id: attemptId,
        ownerUid: `participant_${participantId}`,
        credHash,
        participantId,
        quizId,
        loginId,
        participantName,
        sessionVersion: sessionVersion || 1,
        currentLevel: 1,
        status: 'in_progress',
        levelScores: {},
        levelRetries: {},
        levelAnswers: {},
        totalScore: 0,
        violations: 0,
        lastViolationReason: '',
        workMode: 'individual',
        studentClass: '',
        identityMembers: [],
        identitySubmitted: false,
        quizStarted: false,
        quizStartedAt: serverTimestamp(),
        levelStartedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionOrAuthError(err)) {
        throw new Error(
          'Tidak dapat memulai sesi kuis (pastikan paket soal sedang aktif, sesuai akun Anda, dan berada dalam jadwal akses yang ditentukan).'
        );
      }
      handleFirestoreError(err, OperationType.CREATE, `attempts/${attemptId}`);
    }
  }

  const session: StoredQuizSession = {
    participantId,
    quizId,
    assignedQuizId: effectiveAssigned || ALL_ACTIVE_QUIZZES_ID,
    loginId,
    participantName,
    sessionVersion: sessionVersion || 1,
    attemptId,
    credHash,
    deviceId: deviceId || getOrCreateDeviceId(),
  };
  setQuizSessionState(session);
  return session;
}

export async function loginParticipantWithFirestore(
  loginId: string,
  password: string,
  preferredQuizId?: string
): Promise<StoredQuizSession> {
  const cleanId = loginId.trim();
  const cleanPass = password.trim();
  if (!cleanId || !cleanPass) {
    throw new Error('Username dan Password wajib diisi.');
  }

  const credHash = await computeParticipantCredHash(cleanId, cleanPass);
  const deviceId = getOrCreateDeviceId();
  const accessPath = `participant_access/${credHash}`;
  const accessRef = doc(db, 'participant_access', credHash);

  // Fast pre-check so wrong username/password immediately shows a clear warning
  try {
    const preSnap = await getDoc(accessRef);
    if (!preSnap.exists()) {
      throw new Error('INVALID_CREDENTIALS');
    }
    const preData = preSnap.data() as ParticipantAccessDoc;
    const preDeviceId =
      typeof preData.activeDeviceId === 'string' ? preData.activeDeviceId.trim() : '';
    if (preDeviceId && preDeviceId !== deviceId) {
      throw new Error('ALREADY_LOGGED_IN_OTHER_DEVICE');
    }
  } catch (err) {
    if (err instanceof Error) {
      if (err.message === 'INVALID_CREDENTIALS') {
        throw new Error('Username atau Password salah! Silakan periksa kembali Username dan Password Anda.');
      }
      if (err.message === 'ALREADY_LOGGED_IN_OTHER_DEVICE') {
        throw new Error('Username sudah log in diperangkat lain');
      }
    }
    handleFirestoreError(err, OperationType.GET, accessPath);
  }

  let access: ParticipantAccessDoc;
  try {
    access = await runTransaction(db, async (tx) => {
      const accessSnap = await tx.get(accessRef);
      if (!accessSnap.exists()) {
        throw new Error('INVALID_CREDENTIALS');
      }
      const data = accessSnap.data() as ParticipantAccessDoc;
      const existingDeviceId =
        typeof data.activeDeviceId === 'string' ? data.activeDeviceId.trim() : '';

      if (existingDeviceId && existingDeviceId !== deviceId) {
        throw new Error('ALREADY_LOGGED_IN_OTHER_DEVICE');
      }

      tx.update(accessRef, {
        activeDeviceId: deviceId,
        activeSessionAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      return data;
    });
  } catch (err) {
    if (err instanceof Error) {
      if (err.message === 'INVALID_CREDENTIALS') {
        throw new Error('Username atau Password salah! Silakan periksa kembali Username dan Password Anda.');
      }
      if (err.message === 'ALREADY_LOGGED_IN_OTHER_DEVICE') {
        throw new Error('Username sudah log in diperangkat lain');
      }
    }
    if (isPermissionOrAuthError(err)) {
      try {
        const verifySnap = await getDoc(accessRef);
        if (!verifySnap.exists()) {
          throw new Error('Username atau Password salah! Silakan periksa kembali Username dan Password Anda.');
        }
        const vData = verifySnap.data() as ParticipantAccessDoc;
        const activeDev =
          typeof vData.activeDeviceId === 'string' ? vData.activeDeviceId.trim() : '';
        if (activeDev && activeDev !== deviceId) {
          throw new Error('Username sudah log in diperangkat lain');
        }
      } catch (innerErr) {
        if (
          innerErr instanceof Error &&
          (innerErr.message === 'Username sudah log in diperangkat lain' ||
            innerErr.message.startsWith('Username atau Password salah'))
        ) {
          throw innerErr;
        }
      }
    }
    handleFirestoreError(err, OperationType.UPDATE, accessPath);
  }

  const assignedQuizId = access.quizId || ALL_ACTIVE_QUIZZES_ID;
  const targetQuizId = (preferredQuizId || '').trim();

  if (targetQuizId) {
    return ensureParticipantAttemptForQuiz({
      participantId: access.participantId,
      quizId: targetQuizId,
      assignedQuizId,
      loginId: access.loginId,
      participantName: access.name,
      sessionVersion: access.sessionVersion || 1,
      credHash,
      deviceId,
    });
  }

  const session: StoredQuizSession = {
    participantId: access.participantId,
    quizId: '',
    assignedQuizId,
    loginId: access.loginId,
    participantName: access.name,
    sessionVersion: access.sessionVersion || 1,
    attemptId: '',
    credHash,
    deviceId,
  };
  setQuizSessionState(session);
  return session;
}

export async function logoutParticipantInFirestore(
  session?: StoredQuizSession | null
): Promise<void> {
  const activeSession = session ?? getQuizSessionState();
  try {
    if (activeSession?.credHash && /^[a-f0-9]{64}$/.test(activeSession.credHash)) {
      const accessRef = doc(db, 'participant_access', activeSession.credHash);
      const myDeviceId = activeSession.deviceId || getOrCreateDeviceId();
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(accessRef);
        if (!snap.exists()) return;
        const data = snap.data() as ParticipantAccessDoc;
        const currentDevice =
          typeof data.activeDeviceId === 'string' ? data.activeDeviceId.trim() : '';
        if (currentDevice && currentDevice === myDeviceId) {
          tx.update(accessRef, {
            activeDeviceId: '',
            activeSessionAt: null,
            updatedAt: serverTimestamp(),
          });
        }
      });
    }
  } catch {
    // Always proceed with local logout even if network fails
  } finally {
    clearQuizSessionState();
  }
}

export function subscribeParticipantAccessInFirestore(
  credHash: string,
  expectedSessionVersion: number,
  expectedDeviceId: string,
  onInvalidated: () => void
): Unsubscribe {
  if (!credHash || !/^[a-f0-9]{64}$/.test(credHash)) {
    return () => {};
  }
  return onSnapshot(
    doc(db, 'participant_access', credHash),
    (snap) => {
      if (!snap.exists()) {
        onInvalidated();
        return;
      }
      const data = snap.data() as ParticipantAccessDoc;
      if ((Number(data.sessionVersion) || 1) > expectedSessionVersion) {
        onInvalidated();
        return;
      }
      const activeDev =
        typeof data.activeDeviceId === 'string' ? data.activeDeviceId.trim() : '';
      if (expectedDeviceId && activeDev !== expectedDeviceId) {
        onInvalidated();
      }
    },
    () => {
      // Ignore transient listener errors; attempt listener & queries still enforce session state
    }
  );
}

export function clearSelectedQuizInSession(session: StoredQuizSession): StoredQuizSession {
  const nextSession: StoredQuizSession = {
    ...session,
    quizId: '',
    attemptId: '',
  };
  setQuizSessionState(nextSession);
  return nextSession;
}

export async function switchParticipantActiveQuizInFirestore(
  session: StoredQuizSession,
  targetQuizId: string
): Promise<StoredQuizSession> {
  const cleanQuizId = targetQuizId.trim();
  if (!cleanQuizId) {
    throw new Error('Pilih paket soal yang ingin dikerjakan.');
  }
  if (!session.credHash) {
    throw new Error('Sesi login perlu diperbarui. Silakan keluar dan login ulang untuk memilih paket soal.');
  }
  return ensureParticipantAttemptForQuiz({
    participantId: session.participantId,
    quizId: cleanQuizId,
    assignedQuizId: session.assignedQuizId,
    loginId: session.loginId,
    participantName: session.participantName,
    sessionVersion: session.sessionVersion,
    credHash: session.credHash,
    deviceId: session.deviceId,
  });
}

export async function fetchQuizStateFromFirestore(
  session: StoredQuizSession
): Promise<QuizStateResponse> {
  const { participantId, quizId, attemptId } = session;
  let attemptSnap, quizSnap;

  try {
    [attemptSnap, quizSnap] = await Promise.all([
      getDoc(doc(db, 'attempts', attemptId)),
      getDoc(doc(db, 'quizzes', quizId)),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
  }

  if (!attemptSnap.exists()) {
    throw new Error('SESSION_RESET');
  }
  if (!quizSnap.exists()) {
    throw new Error('Kuis tidak ditemukan.');
  }

  const attempt = attemptSnap.data() as AttemptDoc;
  if (
    attempt.sessionVersion &&
    session.sessionVersion &&
    attempt.sessionVersion > session.sessionVersion
  ) {
    throw new Error('FORCE_LOGOUT');
  }

  const quiz = quizSnap.data() as {
    id: string;
    title: string;
    description: string;
    assessmentMode: AssessmentMode;
    totalLevels: number;
    globalDurationMinutes: number;
    maxViolations?: number;
    levelConfigs: LevelConfig[];
    isActive: boolean;
    questionCounts?: Record<string, number>;
    accessStartAt?: unknown;
    accessEndAt?: unknown;
    createdAt?: unknown;
    updatedAt?: unknown;
  };

  const isActiveWorkspace =
    attempt.status === 'in_progress' && attempt.identitySubmitted && attempt.quizStarted;
  const quizVersionKey = tsToIso(quiz.updatedAt || quiz.createdAt);
  const storedCounts =
    quiz.questionCounts && Object.keys(quiz.questionCounts).length > 0
      ? quiz.questionCounts
      : null;

  // Skip reading questions_public during Identity/Briefing steps when quiz.questionCounts is already present
  let allQuizQuestions: QuestionPublic[] = [];
  let levelQuestionCounts: Record<string, number> = {};
  let totalQuestionsCount = 0;

  if (isActiveWorkspace || !storedCounts) {
    const publicDocs = await getPublicQuestionsForQuizCached(quizId, quizVersionKey);
    allQuizQuestions = publicDocs
      .map((q) => ({
        id: q.id,
        quizId: q.quizId,
        level: Number(q.level) || 1,
        questionType: normalizeQuestionType(q.questionType),
        questionText: q.questionText || '',
        questionTextAfter: q.questionTextAfter || null,
        imageUrl: q.imageUrl || null,
        options: q.options || {},
        points: Number(q.points) || 10,
        sortOrder: Number(q.sortOrder) || 0,
      }))
      .sort((a, b) => {
        if (a.level !== b.level) return a.level - b.level;
        return a.sortOrder - b.sortOrder;
      });

    for (const q of allQuizQuestions) {
      const key = String(q.level);
      levelQuestionCounts[key] = (levelQuestionCounts[key] || 0) + 1;
    }
    totalQuestionsCount = allQuizQuestions.length;
  } else {
    levelQuestionCounts = { ...storedCounts };
    totalQuestionsCount = Object.values(storedCounts).reduce(
      (sum, n) => sum + (Number(n) || 0),
      0
    );
  }

  const isExamMode = quiz.assessmentMode === 'exam';
  const currentLevel = Number(attempt.currentLevel) || 1;
  const levelConfig = isExamMode
    ? null
    : quiz.levelConfigs.find((c) => c.level === currentLevel) ||
      quiz.levelConfigs[0] || {
        level: currentLevel,
        title: `Level ${currentLevel}`,
        minPassingScore: 0,
      };

  const startedIso = tsToIso(attempt.quizStartedAt || attempt.levelStartedAt);
  const startedMs = new Date(startedIso).getTime();
  const totalDurationSec = (Number(quiz.globalDurationMinutes) || 45) * 60;
  const elapsedSec = attempt.quizStarted
    ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000))
    : 0;
  const remainingSeconds = Math.max(0, totalDurationSec - elapsedSec);

  const currentRetryCount = Number(attempt.levelRetries?.[String(currentLevel)] || 0);
  const shuffleSeed = `${participantId}:${quizId}:${startedIso}:${currentLevel}:r${currentRetryCount}`;
  const rawQuestions = isActiveWorkspace
    ? isExamMode
      ? allQuizQuestions
      : allQuizQuestions.filter((q) => q.level === currentLevel)
    : [];
  const questions = shuffleWithSeed(rawQuestions, `${shuffleSeed}:questions`);

  const questionsByLevel: Record<string, QuestionPublic[]> = {};
  const levelShuffleSeeds: Record<string, string> = {};
  const allLevelAnswers: Record<string, Record<string, string>> = {};

  if (isActiveWorkspace) {
    if (isExamMode) {
      questionsByLevel['1'] = questions;
      levelShuffleSeeds['1'] = shuffleSeed;
      allLevelAnswers['1'] = attempt.levelAnswers?.['1'] || {};
    } else {
      const totalLevelsNum = Number(quiz.totalLevels) || 1;
      const maxUnlocked = Math.min(totalLevelsNum, Math.max(1, currentLevel));
      for (let lv = 1; lv <= maxUnlocked; lv += 1) {
        const lvKey = String(lv);
        const lvRetry = Number(attempt.levelRetries?.[lvKey] || 0);
        const lvSeed = `${participantId}:${quizId}:${startedIso}:${lv}:r${lvRetry}`;
        const lvRaw = allQuizQuestions.filter((q) => q.level === lv);
        questionsByLevel[lvKey] = shuffleWithSeed(lvRaw, `${lvSeed}:questions`);
        levelShuffleSeeds[lvKey] = lvSeed;
        allLevelAnswers[lvKey] = attempt.levelAnswers?.[lvKey] || {};
      }
    }
  }

  const draftAnswers = attempt.levelAnswers?.[String(currentLevel)] || {};

  return {
    loginId: attempt.loginId || session.loginId,
    participantName: attempt.participantName || session.participantName,
    quizId,
    quizTitle: quiz.title,
    quizDescription: quiz.description || '',
    assessmentMode: isExamMode ? 'exam' : 'level',
    totalLevels: Number(quiz.totalLevels) || 1,
    globalDurationMinutes: Number(quiz.globalDurationMinutes) || 45,
    maxViolations: normalizeMaxViolations(quiz.maxViolations),
    accessStartAt: optionalTsToIso(quiz.accessStartAt),
    accessEndAt: optionalTsToIso(quiz.accessEndAt),
    totalQuestions: totalQuestionsCount,
    levelQuestionCounts,
    levelConfigs: isExamMode ? [] : quiz.levelConfigs,
    levelConfig,
    identity: {
      workMode: attempt.workMode === 'group' ? 'group' : 'individual',
      studentClass: attempt.studentClass || '',
      members: Array.isArray(attempt.identityMembers) ? attempt.identityMembers : [],
      submitted: Boolean(attempt.identitySubmitted),
    },
    attempt: {
      currentLevel,
      status: attempt.status,
      levelScores: isExamMode ? {} : attempt.levelScores || {},
      levelRetries: isExamMode ? {} : attempt.levelRetries || {},
      totalScore: isExamMode ? null : attempt.totalScore ?? 0,
      violations: Number(attempt.violations) || 0,
      lastViolationReason: attempt.lastViolationReason || null,
      levelStartedAt: tsToIso(attempt.levelStartedAt),
      remainingSeconds,
      quizStarted: Boolean(attempt.quizStarted),
      shuffleSeed,
    },
    questions,
    questionsByLevel,
    levelShuffleSeeds,
    draftAnswers,
    allLevelAnswers,
  };
}

export function subscribeAttemptInFirestore(
  attemptId: string,
  expectedSessionVersion: number,
  expectedStatus: AttemptStatus,
  onStatusChanged: () => void,
  onInvalidated: () => void,
  onViolationsReset?: () => void
): Unsubscribe {
  let lastSeenViolations: number | null = null;
  return onSnapshot(
    doc(db, 'attempts', attemptId),
    (snap) => {
      if (!snap.exists()) {
        onInvalidated();
        return;
      }
      const data = snap.data() as AttemptDoc;
      if (data.sessionVersion && data.sessionVersion > expectedSessionVersion) {
        onInvalidated();
        return;
      }
      const nextViolations = Number(data.violations) || 0;
      if (data.status !== expectedStatus) {
        onStatusChanged();
        return;
      }
      if (
        lastSeenViolations !== null &&
        lastSeenViolations > 0 &&
        nextViolations === 0
      ) {
        onViolationsReset?.();
      }
      lastSeenViolations = nextViolations;
    },
    (err) => {
      handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
    }
  );
}

export async function submitStudentIdentityToFirestore(
  attemptId: string,
  input: {
    workMode: WorkMode;
    studentClass: string;
    members: Array<{ name: string; absen: number }>;
  }
) {
  if (input.workMode !== 'individual' && input.workMode !== 'group') {
    throw new Error('Pilih terlebih dahulu opsi kerja Individu atau Kelompok.');
  }
  const cleanClass = input.studentClass.trim().toUpperCase();
  if (!ALLOWED_CLASSES.has(cleanClass)) {
    throw new Error('Pilih kelas yang valid (9A – 9H).');
  }
  const minRequired = input.workMode === 'group' ? 2 : 1;
  if (!Array.isArray(input.members) || input.members.length < minRequired) {
    throw new Error(
      input.workMode === 'group'
        ? 'Mode kelompok minimal harus mengisi 2 anggota.'
        : 'Identitas siswa wajib diisi.'
    );
  }
  const cleanMembers: IdentityMember[] = input.members.slice(0, 15).map((m, idx) => {
    const cleanName = clampStr((m.name || '').trim(), 120);
    const absenNum = Number(m.absen);
    if (!cleanName) throw new Error(`Nama lengkap anggota ke-${idx + 1} wajib diisi.`);
    if (!Number.isInteger(absenNum) || absenNum < 1 || absenNum > 32) {
      throw new Error(`Nomor urut anggota ke-${idx + 1} harus dipilih (1–32).`);
    }
    return { name: cleanName, absen: absenNum };
  });

  try {
    await updateDoc(doc(db, 'attempts', attemptId), {
      workMode: input.workMode,
      studentClass: cleanClass,
      identityMembers: cleanMembers,
      identitySubmitted: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `attempts/${attemptId}`);
  }
}

export async function startStudentQuizInFirestore(attemptId: string) {
  try {
    await updateDoc(doc(db, 'attempts', attemptId), {
      quizStarted: true,
      quizStartedAt: serverTimestamp(),
      levelStartedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionOrAuthError(err)) {
      throw new Error(
        'Paket soal ini sedang di luar jadwal akses yang ditentukan atau sudah dinonaktifkan oleh guru/admin.'
      );
    }
    handleFirestoreError(err, OperationType.UPDATE, `attempts/${attemptId}`);
  }
}

export async function saveStudentDraftToFirestore(
  attemptId: string,
  level: number,
  answers: Record<string, string>
) {
  const ref = doc(db, 'attempts', attemptId);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
  }
  if (!snap.exists()) return;
  const att = snap.data() as AttemptDoc;
  const maxUnlockedLevel = Number(att.currentLevel) || 1;
  const targetLevel = Number(level) || 1;
  if (att.status !== 'in_progress' || targetLevel < 1 || targetLevel > maxUnlockedLevel) return;

  const nextLevelAnswers = {
    ...(att.levelAnswers || {}),
    [String(targetLevel)]: answers,
  };

  try {
    await updateDoc(ref, {
      levelAnswers: nextLevelAnswers,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `attempts/${attemptId}`);
  }
}

export async function recordStudentViolationToFirestore(attemptId: string, reason: string) {
  const ref = doc(db, 'attempts', attemptId);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
  }
  if (!snap.exists()) return;
  const att = snap.data() as AttemptDoc;
  if (att.status !== 'in_progress' || !att.quizStarted) return;

  const nextViolations = Math.min(100, (Number(att.violations) || 0) + 1);
  try {
    await updateDoc(ref, {
      violations: nextViolations,
      lastViolationReason: clampStr(reason || 'Pelanggaran keamanan terdeteksi', 290),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `attempts/${attemptId}`);
  }
}

export async function submitStudentLevelToFirestore(
  session: StoredQuizSession,
  input: {
    level: number;
    answers: Record<string, string>;
    allLevelAnswers?: Record<string, Record<string, string>>;
    autoSubmitReason?: string;
    timeExpired?: boolean;
  }
): Promise<SubmitLevelResponse> {
  const { attemptId, quizId } = session;
  const attemptRef = doc(db, 'attempts', attemptId);
  let attSnap, quizSnap;

  try {
    [attSnap, quizSnap] = await Promise.all([
      getDoc(attemptRef),
      getDoc(doc(db, 'quizzes', quizId)),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
  }

  if (!attSnap.exists()) throw new Error('Data pengerjaan tidak ditemukan.');
  if (!quizSnap.exists()) throw new Error('Kuis tidak ditemukan.');

  const att = attSnap.data() as AttemptDoc;
  const quiz = quizSnap.data() as {
    assessmentMode: AssessmentMode;
    totalLevels: number;
    levelConfigs: LevelConfig[];
    createdAt?: unknown;
    updatedAt?: unknown;
  };

  const isExamMode = quiz.assessmentMode === 'exam';
  const totalLevels = Number(quiz.totalLevels) || 1;
  const levelRetries: Record<string, number> = { ...(att.levelRetries || {}) };

  if (att.status !== 'in_progress') {
    const scores = att.levelScores || {};
    return {
      status: att.status,
      assessmentMode: quiz.assessmentMode,
      levelScore: isExamMode ? null : scores[String(att.currentLevel)] ?? 0,
      passed: att.status === 'completed',
      levelRetries: isExamMode ? {} : levelRetries,
      totalScore: isExamMode ? null : att.totalScore,
      minPassingScore: 0,
    };
  }

  const activeLevel = Number(att.currentLevel) || 1;
  if (!isExamMode && input.level !== activeLevel) {
    return {
      status: att.status,
      assessmentMode: quiz.assessmentMode,
      levelScore: att.levelScores?.[String(activeLevel)] ?? 0,
      passed: true,
      levelRetries,
      nextLevel: activeLevel,
      totalScore: att.totalScore,
      minPassingScore: 0,
    };
  }

  const mergedLevelAnswers: Record<string, Record<string, string>> = {
    ...(att.levelAnswers || {}),
  };
  if (input.allLevelAnswers) {
    for (let lv = 1; lv <= activeLevel; lv += 1) {
      const lvKey = String(lv);
      if (input.allLevelAnswers[lvKey]) {
        mergedLevelAnswers[lvKey] = input.allLevelAnswers[lvKey];
      }
    }
  }
  mergedLevelAnswers[String(activeLevel)] = input.answers || mergedLevelAnswers[String(activeLevel)] || {};

  const quizVersionKey = tsToIso(quiz.updatedAt || quiz.createdAt);
  const allPublicQuestions = await getPublicQuestionsForQuizCached(quizId, quizVersionKey);
  const levelScores: Record<string, number> = { ...(att.levelScores || {}) };

  let levelScore = 0;
  if (isExamMode) {
    for (const q of allPublicQuestions) {
      const isCorrect = await verifyQuestionAnswerHash(q, mergedLevelAnswers[String(activeLevel)][q.id]);
      if (isCorrect) {
        levelScore += Number(q.points) || 0;
      }
    }
    levelScore = roundDecimalScore(levelScore, 4);
    levelScores[String(activeLevel)] = levelScore;
  } else {
    // Re-grade every unlocked level 1..activeLevel so edits made when returning to earlier levels are reflected
    for (let lv = 1; lv <= activeLevel; lv += 1) {
      const lvKey = String(lv);
      const lvQuestions = allPublicQuestions.filter((q) => Number(q.level) === lv);
      const lvAnswers = mergedLevelAnswers[lvKey] || {};
      let lvScore = 0;
      for (const q of lvQuestions) {
        const isCorrect = await verifyQuestionAnswerHash(q, lvAnswers[q.id]);
        if (isCorrect) {
          lvScore += Number(q.points) || 0;
        }
      }
      lvScore = roundDecimalScore(lvScore, 4);
      levelScores[lvKey] = lvScore;
      if (lv === activeLevel) {
        levelScore = lvScore;
      }
    }
  }

  const totalScore = roundDecimalScore(
    Object.values(levelScores).reduce((sum, val) => sum + Number(val || 0), 0),
    4
  );
  const levelConfig = (quiz.levelConfigs || []).find((c) => c.level === activeLevel);
  const minPassingScore = levelConfig?.minPassingScore ?? 0;

  let nextStatus: AttemptStatus = 'in_progress';
  let nextLevel = activeLevel;
  let passed = false;

  if (isExamMode) {
    passed = true;
    nextStatus = 'completed';
  } else if (input.timeExpired) {
    passed = levelScore >= minPassingScore;
    nextStatus = 'completed';
  } else if (input.autoSubmitReason) {
    passed = levelScore >= minPassingScore;
    nextStatus = activeLevel < totalLevels && !passed ? 'stopped_at_level' : 'completed';
  } else if (levelScore < minPassingScore) {
    passed = false;
    nextLevel = activeLevel;
    nextStatus = 'in_progress';
    levelRetries[String(activeLevel)] = (levelRetries[String(activeLevel)] || 0) + 1;
  } else if (activeLevel < totalLevels) {
    passed = true;
    nextLevel = activeLevel + 1;
    nextStatus = 'in_progress';
  } else {
    passed = true;
    nextStatus = 'completed';
  }

  const retrySameLevel = !isExamMode && nextStatus === 'in_progress' && !passed;
  const levelAnswers = mergedLevelAnswers;

  const updatePayload: Record<string, unknown> = {
    currentLevel: nextLevel,
    status: nextStatus,
    levelScores,
    levelRetries,
    levelAnswers,
    totalScore,
    updatedAt: serverTimestamp(),
  };
  if (input.autoSubmitReason) {
    updatePayload.lastViolationReason = clampStr(input.autoSubmitReason, 290);
  }
  if (!retrySameLevel) {
    updatePayload.levelStartedAt = serverTimestamp();
  }

  try {
    await updateDoc(attemptRef, updatePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `attempts/${attemptId}`);
  }

  return {
    status: nextStatus,
    assessmentMode: quiz.assessmentMode,
    levelScore: isExamMode ? null : levelScore,
    passed,
    retrySameLevel,
    levelRetries: isExamMode ? {} : levelRetries,
    nextLevel: nextStatus === 'in_progress' && passed ? nextLevel : undefined,
    totalScore: isExamMode ? null : totalScore,
    minPassingScore: isExamMode ? 0 : minPassingScore,
  };
}
