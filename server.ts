import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import db from './src/server/db.ts';
import {
  getActiveQuizzesCached,
  getAllQuizQuestionsFullCached,
  getAllQuizQuestionsPublicCached,
  getLevelQuestionsFullCached,
  getLevelQuestionsPublicCached,
  getQuizByIdCached,
  invalidateQuizCache,
} from './src/server/cache.ts';
import {
  signAdminToken,
  signParticipantToken,
  verifyAdminToken,
  verifyParticipantToken,
} from './src/server/auth.ts';
import type { ParticipantTokenPayload } from './src/server/auth.ts';
import {
  isAnswerCorrect,
  normalizeCorrectAnswerByType,
  normalizeQuestionType,
} from './src/lib/questionHelpers.ts';
import { shuffleWithSeed } from './src/lib/shuffle.ts';
import { extractGoogleDriveFileId, normalizeQuestionImageUrl } from './src/lib/imageUrl.ts';
import { parseQuestionDocumentBuffer } from './src/server/documentQuestionParser.ts';
import type {
  AssessmentMode,
  AttemptStatus,
  IdentityMember,
  LevelConfig,
  QuestionType,
  QuizOptions,
  QuizSummary,
  ResultRow,
  WorkMode,
} from './src/types.ts';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const uploadsDir = path.join(dataDir, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

app.set('trust proxy', 1);
app.use(express.json({ limit: '20mb' }));
app.use(cookieParser());

function getCookieOptions(req: Request, maxAgeMs: number) {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https';

  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? 'none' : 'lax') as 'none' | 'lax',
    maxAge: maxAgeMs,
    path: '/',
  };
}

interface AuthedParticipantRequest extends Request {
  participant?: ParticipantTokenPayload;
}

interface AuthedAdminRequest extends Request {
  adminUsername?: string;
}

function extractBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return undefined;
}

async function requireParticipant(req: AuthedParticipantRequest, res: Response, next: NextFunction) {
  const token = (req.cookies?.quiz_token as string | undefined) || extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Sesi peserta tidak ditemukan. Silakan login kembali.' });
    return;
  }
  const payload = await verifyParticipantToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Sesi peserta tidak valid atau telah berakhir.' });
    return;
  }
  const row = db
    .prepare('SELECT session_version FROM participants WHERE id = ?')
    .get(payload.participantId) as { session_version: number } | undefined;

  if (!row || row.session_version !== payload.sessionVersion) {
    res.status(401).json({ error: 'Sesi Anda telah diakhiri oleh Admin. Silakan login kembali.' });
    return;
  }
  req.participant = payload;
  next();
}

async function requireAdmin(req: AuthedAdminRequest, res: Response, next: NextFunction) {
  const token = (req.cookies?.admin_token as string | undefined) || extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const payload = await verifyAdminToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  req.adminUsername = payload.username;
  next();
}

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean.startsWith('::ffff:')) {
    return isPrivateIpAddress(clean.slice(7));
  }
  const ipType = net.isIP(clean);
  if (ipType === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ipType === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true;
    }
    if (clean.startsWith('ff')) return true;
    return false;
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  if (!rawUrl || rawUrl.length > 2048) {
    throw new Error('URL tidak valid.');
  }
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Hanya protokol HTTP/HTTPS yang didukung.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Host lokal tidak diizinkan.');
  }
  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) {
      throw new Error('Alamat IP privat tidak diizinkan.');
    }
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length || resolved.some((entry) => isPrivateIpAddress(entry.address))) {
    throw new Error('Host tujuan mengarah ke jaringan privat.');
  }
  return parsed;
}

function detectImageMimeFromBytes(buf: Buffer): string | null {
  if (buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return 'image/gif';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }
  return null;
}

function extractMetaOgImage(html: string, baseUrl: string): string | null {
  const patterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image)["']/i,
  ];
  for (const re of patterns) {
    const match = html.match(re);
    if (match?.[1]) {
      try {
        const decoded = match[1].replace(/&amp;/g, '&').trim();
        return new URL(decoded, baseUrl).toString();
      } catch {
        continue;
      }
    }
  }
  return null;
}

async function fetchExternalImageWithRedirects(
  targetUrl: string,
  allowHtmlOgLookup = true
): Promise<{ buffer: Buffer; contentType: string } | null> {
  let currentUrl = targetUrl;
  for (let hop = 0; hop < 5; hop++) {
    const safeUrl = await assertSafeExternalUrl(currentUrl);
    const res = await fetch(safeUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return null;
      currentUrl = new URL(location, safeUrl.toString()).toString();
      continue;
    }

    if (!res.ok) return null;

    const rawContentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const contentLength = Number(res.headers.get('content-length') || '0');
    if (contentLength > 10 * 1024 * 1024) {
      return null;
    }

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > 10 * 1024 * 1024) {
      return null;
    }
    const buffer = Buffer.from(arrayBuffer);

    if (rawContentType.startsWith('image/')) {
      return { buffer, contentType: rawContentType };
    }

    const magicMime = detectImageMimeFromBytes(buffer);
    if (magicMime) {
      return { buffer, contentType: magicMime };
    }

    if (allowHtmlOgLookup && rawContentType.includes('text/html')) {
      const htmlText = buffer.subarray(0, 200_000).toString('utf8');
      const ogImageUrl = extractMetaOgImage(htmlText, safeUrl.toString());
      if (ogImageUrl && ogImageUrl !== currentUrl) {
        return fetchExternalImageWithRedirects(ogImageUrl, false);
      }
    }

    return null;
  }
  return null;
}

// Public safe image proxy for external question illustrations (Google Drive, Dropbox, CORS-restricted sites)
app.get('/api/public/image-proxy', async (req: Request, res: Response) => {
  const rawUrl = String(req.query.url || '').trim();
  if (!rawUrl) {
    res.status(400).json({ error: 'Parameter url wajib diisi.' });
    return;
  }

  const normalized = normalizeQuestionImageUrl(rawUrl);
  const candidates: string[] = [];
  const driveId = extractGoogleDriveFileId(rawUrl) || extractGoogleDriveFileId(normalized);
  if (driveId) {
    candidates.push(
      `https://drive.google.com/thumbnail?id=${driveId}&sz=w1600`,
      `https://lh3.googleusercontent.com/d/${driveId}`,
      `https://drive.google.com/uc?export=download&id=${driveId}`
    );
  } else {
    candidates.push(normalized);
  }

  for (const candidate of candidates) {
    try {
      const result = await fetchExternalImageWithRedirects(candidate, !driveId);
      if (result) {
        res.setHeader('Content-Type', result.contentType);
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (result.contentType === 'image/svg+xml') {
          res.setHeader('Content-Security-Policy', 'sandbox');
        }
        res.send(result.buffer);
        return;
      }
    } catch {
      // Try next candidate
    }
  }

  res.status(404).json({ error: 'Gambar tidak dapat dimuat dari link yang diberikan.' });
});

// Uploaded question images
app.post('/api/admin/upload-image', requireAdmin, (req: Request, res: Response) => {
  const { dataUrl } = req.body as { dataUrl?: string };
  if (!dataUrl || typeof dataUrl !== 'string') {
    res.status(400).json({ error: 'File gambar wajib dikirim.' });
    return;
  }

  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    res.status(400).json({ error: 'Format gambar tidak valid. Gunakan PNG, JPG, GIF, WEBP, atau SVG.' });
    return;
  }

  const rawSubtype = match[1].toLowerCase();
  const ext = rawSubtype === 'jpeg' ? 'jpg' : rawSubtype === 'svg+xml' ? 'svg' : rawSubtype;
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');

  if (buffer.length === 0 || buffer.length > 8 * 1024 * 1024) {
    res.status(400).json({ error: 'Ukuran gambar maksimal 8 MB.' });
    return;
  }

  const filename = `q_${crypto.randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, filename), buffer);
  res.json({ ok: true, url: `/api/uploads/${filename}` });
});

app.get('/api/uploads/:filename', (req: Request, res: Response) => {
  const filename = String(req.params.filename || '');
  if (!/^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|gif|webp|svg)$/.test(filename)) {
    res.status(400).json({ error: 'Nama file tidak valid.' });
    return;
  }
  const filePath = path.join(uploadsDir, filename);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Gambar tidak ditemukan.' });
    return;
  }
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (filename.endsWith('.svg')) {
    res.setHeader('Content-Security-Policy', 'sandbox');
  }
  res.sendFile(filePath);
});

// Public active quizzes summary for participant login portal
app.get('/api/public/active-quiz', (_req: Request, res: Response) => {
  const activeQuizzes = getActiveQuizzesCached().map((quiz) => ({
    id: quiz.id,
    title: quiz.title,
    description: quiz.description,
    assessmentMode: quiz.assessmentMode,
    totalLevels: quiz.totalLevels,
    globalDurationMinutes: quiz.globalDurationMinutes,
    levelConfigs: quiz.levelConfigs,
  }));

  res.json({
    quiz: activeQuizzes[0] || null,
    quizzes: activeQuizzes,
  });
});

// Participant Login
app.post('/api/quiz/login', async (req: Request, res: Response) => {
  const { loginId, password } = req.body as { loginId?: string; password?: string };
  const cleanId = (loginId || '').trim();
  const cleanPass = (password || '').trim();

  if (!cleanId || !cleanPass) {
    res.status(400).json({ error: 'ID Peserta dan Password wajib diisi.' });
    return;
  }

  const participant = db
    .prepare(
      `SELECT p.id, p.quiz_id, p.login_id, p.password, p.name, p.session_version, q.is_active
       FROM participants p
       JOIN quizzes q ON q.id = p.quiz_id
       WHERE UPPER(p.login_id) = UPPER(?)`
    )
    .get(cleanId) as
    | {
        id: string;
        quiz_id: string;
        login_id: string;
        password: string;
        name: string;
        session_version: number;
        is_active: number;
      }
    | undefined;

  if (!participant || participant.password !== cleanPass) {
    res.status(401).json({ error: 'ID Peserta atau Password tidak sesuai.' });
    return;
  }

  if (participant.is_active !== 1) {
    res.status(403).json({ error: 'Sesi kuis untuk akun ini sedang tidak aktif.' });
    return;
  }

  const now = new Date().toISOString();
  const existingAttempt = db
    .prepare('SELECT id FROM attempts WHERE participant_id = ? AND quiz_id = ?')
    .get(participant.id, participant.quiz_id) as { id: string } | undefined;

  if (!existingAttempt) {
    db.prepare(
      `INSERT INTO attempts (id, participant_id, quiz_id, current_level, status, level_scores, level_answers, total_score, violations, quiz_started_at, level_started_at, updated_at)
       VALUES (?, ?, ?, 1, 'in_progress', '{}', '{}', 0, 0, ?, ?, ?)`
    ).run(crypto.randomUUID(), participant.id, participant.quiz_id, now, now, now);
  }

  const token = await signParticipantToken({
    participantId: participant.id,
    loginId: participant.login_id,
    name: participant.name,
    quizId: participant.quiz_id,
    sessionVersion: participant.session_version || 1,
  });

  res.cookie('quiz_token', token, getCookieOptions(req, 1000 * 60 * 60 * 8));
  res.json({
    ok: true,
    loginId: participant.login_id,
    name: participant.name,
    token,
  });
});

app.post('/api/quiz/logout', (req: Request, res: Response) => {
  res.clearCookie('quiz_token', getCookieOptions(req, 0));
  res.json({ ok: true });
});

// Quiz State for logged-in participant
app.get('/api/quiz/state', requireParticipant, (req: AuthedParticipantRequest, res: Response) => {
  const p = req.participant!;
  const attempt = db
    .prepare(
      `SELECT current_level, status, level_scores, level_retries, level_answers, total_score, violations, last_violation_reason,
              work_mode, student_class, identity_members, identity_submitted, quiz_started, quiz_started_at, level_started_at
       FROM attempts WHERE participant_id = ? AND quiz_id = ?`
    )
    .get(p.participantId, p.quizId) as
    | {
        current_level: number;
        status: AttemptStatus;
        level_scores: string;
        level_retries: string;
        level_answers: string;
        total_score: number;
        violations: number;
        last_violation_reason: string | null;
        work_mode: string;
        student_class: string;
        identity_members: string;
        identity_submitted: number;
        quiz_started: number;
        quiz_started_at: string | null;
        level_started_at: string;
      }
    | undefined;

  if (!attempt) {
    res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });
    return;
  }

  const quiz = getQuizByIdCached(p.quizId);
  if (!quiz) {
    res.status(404).json({ error: 'Kuis tidak ditemukan.' });
    return;
  }

  const identitySubmitted = attempt.identity_submitted === 1;
  const quizStarted = attempt.quiz_started === 1;
  let parsedMembers: IdentityMember[] = [];
  try {
    parsedMembers = JSON.parse(attempt.identity_members || '[]') as IdentityMember[];
  } catch {
    parsedMembers = [];
  }

  const isExamMode = quiz.assessmentMode === 'exam';
  const levelConfig = isExamMode
    ? null
    : quiz.levelConfigs.find((c) => c.level === attempt.current_level) ||
      quiz.levelConfigs[0] || {
        level: attempt.current_level,
        title: `Level ${attempt.current_level}`,
        minPassingScore: 0,
      };

  const allQuizQuestions = getAllQuizQuestionsPublicCached(quiz.id);
  const levelQuestionCounts: Record<string, number> = {};
  for (const q of allQuizQuestions) {
    const key = String(q.level);
    levelQuestionCounts[key] = (levelQuestionCounts[key] || 0) + 1;
  }

  const startedIso = attempt.quiz_started_at || attempt.level_started_at;
  const startedMs = new Date(startedIso).getTime();
  const totalDurationSec = (quiz.globalDurationMinutes || 45) * 60;
  const elapsedSec = quizStarted
    ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000))
    : 0;
  const remainingSeconds = Math.max(0, totalDurationSec - elapsedSec);

  const shuffleSeed = `${p.participantId}:${quiz.id}:${startedIso}:${attempt.current_level}`;
  const rawQuestions =
    attempt.status === 'in_progress' && identitySubmitted && quizStarted
      ? isExamMode
        ? allQuizQuestions
        : getLevelQuestionsPublicCached(quiz.id, attempt.current_level)
      : [];
  const questions = shuffleWithSeed(rawQuestions, `${shuffleSeed}:questions`);

  const parsedLevelAnswers = JSON.parse(attempt.level_answers || '{}') as Record<
    string,
    Record<string, string>
  >;
  const draftAnswers = parsedLevelAnswers[String(attempt.current_level)] || {};
  const levelRetries = JSON.parse(attempt.level_retries || '{}') as Record<string, number>;

  res.json({
    loginId: p.loginId,
    participantName: p.name,
    quizId: quiz.id,
    quizTitle: quiz.title,
    quizDescription: quiz.description || '',
    assessmentMode: quiz.assessmentMode,
    totalLevels: quiz.totalLevels,
    globalDurationMinutes: quiz.globalDurationMinutes,
    totalQuestions: allQuizQuestions.length,
    levelQuestionCounts,
    levelConfigs: isExamMode ? [] : quiz.levelConfigs,
    levelConfig,
    identity: {
      workMode: attempt.work_mode === 'group' ? 'group' : 'individual',
      studentClass: attempt.student_class || '',
      members: parsedMembers,
      submitted: identitySubmitted,
    },
    attempt: {
      currentLevel: attempt.current_level,
      status: attempt.status,
      levelScores: isExamMode ? {} : (JSON.parse(attempt.level_scores) as Record<string, number>),
      levelRetries: isExamMode ? {} : levelRetries,
      totalScore: isExamMode ? null : attempt.total_score,
      violations: attempt.violations,
      lastViolationReason: attempt.last_violation_reason,
      levelStartedAt: attempt.level_started_at,
      remainingSeconds,
      quizStarted,
      shuffleSeed,
    },
    questions,
    draftAnswers,
  });
});

// Submit Student Identity (Individu / Kelompok) right after login
const ALLOWED_CLASSES = new Set(['9A', '9B', '9C', '9D', '9E', '9F', '9G', '9H']);

app.post('/api/quiz/identity', requireParticipant, (req: AuthedParticipantRequest, res: Response) => {
  const p = req.participant!;
  const { workMode, studentClass, members } = req.body as {
    workMode?: WorkMode;
    studentClass?: string;
    members?: Array<{ name?: string; absen?: number | string }>;
  };

  if (workMode !== 'individual' && workMode !== 'group') {
    res.status(400).json({ error: 'Pilih terlebih dahulu opsi kerja Individu atau Kelompok.' });
    return;
  }

  const cleanClass = String(studentClass || '').trim().toUpperCase();
  if (!ALLOWED_CLASSES.has(cleanClass)) {
    res.status(400).json({ error: 'Pilih kelas yang valid (9A – 9H).' });
    return;
  }

  const rawMembers = Array.isArray(members) ? members : [];
  const minRequired = workMode === 'group' ? 2 : 1;
  if (rawMembers.length < minRequired) {
    res.status(400).json({
      error:
        workMode === 'group'
          ? 'Mode kelompok minimal harus mengisi 2 anggota.'
          : 'Identitas siswa wajib diisi.',
    });
    return;
  }

  const cleanMembers: IdentityMember[] = [];
  for (let i = 0; i < rawMembers.length; i += 1) {
    const m = rawMembers[i];
    const cleanName = String(m?.name || '').trim();
    const absenNum = Number(m?.absen);
    if (!cleanName) {
      res.status(400).json({ error: `Nama lengkap anggota ke-${i + 1} wajib diisi.` });
      return;
    }
    if (!Number.isInteger(absenNum) || absenNum < 1 || absenNum > 32) {
      res.status(400).json({ error: `Nomor urut anggota ke-${i + 1} harus dipilih (1–32).` });
      return;
    }
    cleanMembers.push({ name: cleanName, absen: absenNum });
  }

  const attempt = db
    .prepare('SELECT id FROM attempts WHERE participant_id = ? AND quiz_id = ?')
    .get(p.participantId, p.quizId) as { id: string } | undefined;

  if (!attempt) {
    res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE attempts
     SET work_mode = ?,
         student_class = ?,
         identity_members = ?,
         identity_submitted = 1,
         updated_at = ?
     WHERE id = ?`
  ).run(workMode, cleanClass, JSON.stringify(cleanMembers), now, attempt.id);

  res.json({ ok: true });
});

// Start quiz timer after reviewing paket soal details
app.post('/api/quiz/start', requireParticipant, (req: AuthedParticipantRequest, res: Response) => {
  const p = req.participant!;
  const attempt = db
    .prepare('SELECT id, status, identity_submitted, quiz_started FROM attempts WHERE participant_id = ? AND quiz_id = ?')
    .get(p.participantId, p.quizId) as
    | { id: string; status: AttemptStatus; identity_submitted: number; quiz_started: number }
    | undefined;

  if (!attempt) {
    res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });
    return;
  }
  if (attempt.identity_submitted !== 1) {
    res.status(400).json({ error: 'Silakan lengkapi identitas terlebih dahulu.' });
    return;
  }

  const now = new Date().toISOString();
  if (attempt.status === 'in_progress' && attempt.quiz_started !== 1) {
    db.prepare(
      `UPDATE attempts
       SET quiz_started = 1,
           quiz_started_at = ?,
           level_started_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(now, now, now, attempt.id);
  }

  res.json({ ok: true });
});

// Save draft answers for current level (used so admin force-submit grades latest answers)
app.post('/api/quiz/draft', requireParticipant, (req: AuthedParticipantRequest, res: Response) => {
  const p = req.participant!;
  const { level, answers } = req.body as {
    level?: number;
    answers?: Record<string, string>;
  };

  const attempt = db
    .prepare('SELECT current_level, status, level_answers FROM attempts WHERE participant_id = ? AND quiz_id = ?')
    .get(p.participantId, p.quizId) as
    | { current_level: number; status: AttemptStatus; level_answers: string }
    | undefined;

  if (!attempt || attempt.status !== 'in_progress') {
    res.json({ ok: false });
    return;
  }

  const targetLevel = Number(level) || attempt.current_level;
  if (targetLevel !== attempt.current_level) {
    res.json({ ok: false });
    return;
  }

  const levelAnswers = JSON.parse(attempt.level_answers) as Record<string, Record<string, string>>;
  levelAnswers[String(targetLevel)] = answers || {};

  db.prepare('UPDATE attempts SET level_answers = ?, updated_at = ? WHERE participant_id = ? AND quiz_id = ?').run(
    JSON.stringify(levelAnswers),
    new Date().toISOString(),
    p.participantId,
    p.quizId
  );

  res.json({ ok: true });
});

// Log security violation for live monitoring
app.post('/api/quiz/violation', requireParticipant, (req: AuthedParticipantRequest, res: Response) => {
  const p = req.participant!;
  const { reason } = req.body as { reason?: string };
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE attempts
     SET violations = violations + 1,
         last_violation_reason = ?,
         updated_at = ?
     WHERE participant_id = ? AND quiz_id = ?`
  ).run((reason || 'Pelanggaran keamanan terdeteksi').slice(0, 255), now, p.participantId, p.quizId);

  const updated = db
    .prepare('SELECT violations FROM attempts WHERE participant_id = ? AND quiz_id = ?')
    .get(p.participantId, p.quizId) as { violations: number } | undefined;

  res.json({ ok: true, violations: updated?.violations ?? 1 });
});

// Submit answers for current level
app.post('/api/quiz/submit-level', requireParticipant, (req: AuthedParticipantRequest, res: Response) => {
  const p = req.participant!;
  const { level, answers, autoSubmitReason, timeExpired } = req.body as {
    level?: number;
    answers?: Record<string, string>;
    autoSubmitReason?: string;
    timeExpired?: boolean;
  };

  const quiz = getQuizByIdCached(p.quizId);
  if (!quiz) {
    res.status(404).json({ error: 'Kuis tidak ditemukan.' });
    return;
  }

  const submitTx = db.transaction(() => {
    const attempt = db
      .prepare(
        `SELECT current_level, status, level_scores, level_retries, level_answers, total_score
         FROM attempts WHERE participant_id = ? AND quiz_id = ?`
      )
      .get(p.participantId, p.quizId) as
      | {
          current_level: number;
          status: AttemptStatus;
          level_scores: string;
          level_retries: string;
          level_answers: string;
          total_score: number;
        }
      | undefined;

    if (!attempt) {
      return { error: 'Data pengerjaan tidak ditemukan.', code: 404 };
    }

    const isExamMode = quiz.assessmentMode === 'exam';
    const levelRetries = JSON.parse(attempt.level_retries || '{}') as Record<string, number>;

    if (attempt.status !== 'in_progress') {
      const scores = JSON.parse(attempt.level_scores) as Record<string, number>;
      return {
        status: attempt.status,
        assessmentMode: quiz.assessmentMode,
        levelScore: isExamMode ? null : (scores[String(attempt.current_level)] ?? 0),
        passed: attempt.status === 'completed',
        levelRetries: isExamMode ? {} : levelRetries,
        totalScore: isExamMode ? null : attempt.total_score,
        minPassingScore: 0,
      };
    }

    const activeLevel = attempt.current_level;
    if (!isExamMode && level !== undefined && Number(level) !== activeLevel) {
      const scores = JSON.parse(attempt.level_scores) as Record<string, number>;
      return {
        status: attempt.status,
        assessmentMode: quiz.assessmentMode,
        levelScore: scores[String(activeLevel)] ?? 0,
        passed: true,
        levelRetries,
        nextLevel: activeLevel,
        totalScore: attempt.total_score,
        minPassingScore: 0,
      };
    }

    const fullQuestions = isExamMode
      ? getAllQuizQuestionsFullCached(quiz.id)
      : getLevelQuestionsFullCached(quiz.id, activeLevel);
    const submittedAnswers = answers || {};
    let levelScore = 0;

    for (const q of fullQuestions) {
      if (isAnswerCorrect(q, submittedAnswers[q.id])) {
        levelScore += q.points;
      }
    }

    const levelScores = JSON.parse(attempt.level_scores) as Record<string, number>;
    const levelAnswers = JSON.parse(attempt.level_answers) as Record<string, Record<string, string>>;
    levelScores[String(activeLevel)] = levelScore;
    levelAnswers[String(activeLevel)] = submittedAnswers;

    const totalScore = Object.values(levelScores).reduce((sum, val) => sum + Number(val || 0), 0);

    const levelConfig = quiz.levelConfigs.find((c) => c.level === activeLevel);
    const minPassingScore = levelConfig?.minPassingScore ?? 0;
    const now = new Date().toISOString();

    let nextStatus: AttemptStatus = 'in_progress';
    let nextLevel = activeLevel;
    let passed = false;

    if (isExamMode) {
      passed = true;
      nextStatus = 'completed';
    } else if (timeExpired) {
      passed = levelScore >= minPassingScore;
      nextStatus = 'completed';
    } else if (autoSubmitReason) {
      passed = levelScore >= minPassingScore;
      nextStatus = activeLevel < quiz.totalLevels && !passed ? 'stopped_at_level' : 'completed';
    } else if (levelScore < minPassingScore) {
      // Belum mencapai KKM: kembalikan ke soal yang sama dengan waktu tetap berjalan & catat perulangan
      passed = false;
      nextLevel = activeLevel;
      nextStatus = 'in_progress';
      levelRetries[String(activeLevel)] = (levelRetries[String(activeLevel)] || 0) + 1;
    } else if (activeLevel < quiz.totalLevels) {
      passed = true;
      nextLevel = activeLevel + 1;
      nextStatus = 'in_progress';
    } else {
      passed = true;
      nextStatus = 'completed';
    }

    const retrySameLevel = !isExamMode && nextStatus === 'in_progress' && !passed;

    db.prepare(
      `UPDATE attempts
       SET current_level = ?,
           status = ?,
           level_scores = ?,
           level_retries = ?,
           level_answers = ?,
           total_score = ?,
           last_violation_reason = COALESCE(?, last_violation_reason),
           level_started_at = CASE WHEN ? = 1 THEN level_started_at ELSE ? END,
           updated_at = ?
       WHERE participant_id = ? AND quiz_id = ?`
    ).run(
      nextLevel,
      nextStatus,
      JSON.stringify(levelScores),
      JSON.stringify(levelRetries),
      JSON.stringify(levelAnswers),
      totalScore,
      autoSubmitReason ? autoSubmitReason.slice(0, 255) : null,
      retrySameLevel ? 1 : 0,
      now,
      now,
      p.participantId,
      p.quizId
    );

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
  });

  const result = submitTx();
  if ('error' in result) {
    res.status(result.code || 400).json({ error: result.error });
    return;
  }

  res.json(result);
});

// ========================
// ADMIN AUTH & ROUTES
// ========================

app.post('/api/admin/login', async (req: Request, res: Response) => {
  const { username, password } = req.body as { username?: string; password?: string };
  const expectedUser = process.env.ADMIN_USERNAME || 'admin';
  const configuredPass = process.env.ADMIN_PASSWORD;
  const isPasswordValid = configuredPass
    ? password === configuredPass
    : password === 'admin123' || password === 'PasswordAdminKuat123!';

  if (username?.trim() === expectedUser && isPasswordValid) {
    const token = await signAdminToken(expectedUser);
    res.cookie('admin_token', token, getCookieOptions(req, 1000 * 60 * 60 * 12));
    res.json({ message: 'Login admin berhasil', username: expectedUser, token });
    return;
  }

  res.status(401).json({ error: 'Username atau password admin salah' });
});

app.post('/api/admin/logout', (req: Request, res: Response) => {
  res.clearCookie('admin_token', getCookieOptions(req, 0));
  res.json({ ok: true });
});

app.get('/api/admin/me', requireAdmin, (req: AuthedAdminRequest, res: Response) => {
  res.json({ authenticated: true, username: req.adminUsername });
});

// List Quizzes with stats
app.get('/api/admin/quizzes', requireAdmin, (_req: Request, res: Response) => {
  const rows = db
    .prepare(
      'SELECT id, title, description, assessment_mode, total_levels, global_duration_minutes, level_configs, is_active, created_at FROM quizzes ORDER BY created_at DESC'
    )
    .all() as Array<{
    id: string;
    title: string;
    description: string;
    assessment_mode: string;
    total_levels: number;
    global_duration_minutes: number;
    level_configs: string;
    is_active: number;
    created_at: string;
  }>;

  const qCountStmt = db.prepare('SELECT level, COUNT(*) as cnt FROM questions WHERE quiz_id = ? GROUP BY level');
  const pCountStmt = db.prepare('SELECT COUNT(*) as cnt FROM participants WHERE quiz_id = ?');

  const quizzes: QuizSummary[] = rows.map((r) => {
    const qCounts = qCountStmt.all(r.id) as Array<{ level: number; cnt: number }>;
    const pCount = pCountStmt.get(r.id) as { cnt: number };
    const questionCounts: Record<number, number> = {};
    for (const qc of qCounts) {
      questionCounts[qc.level] = qc.cnt;
    }

    return {
      id: r.id,
      title: r.title,
      description: r.description,
      assessmentMode: r.assessment_mode === 'exam' ? 'exam' : 'level',
      totalLevels: r.total_levels,
      globalDurationMinutes: r.global_duration_minutes || 45,
      levelConfigs: JSON.parse(r.level_configs) as LevelConfig[],
      isActive: r.is_active === 1,
      createdAt: r.created_at,
      questionCounts,
      participantCount: pCount.cnt,
    };
  });

  res.json({ quizzes });
});

// Create Quiz
app.post('/api/admin/quizzes', requireAdmin, (req: Request, res: Response) => {
  const {
    title,
    description,
    assessmentMode,
    totalLevels,
    globalDurationMinutes,
    levelConfigs,
    isActive,
  } = req.body as {
    title?: string;
    description?: string;
    assessmentMode?: AssessmentMode;
    totalLevels?: number;
    globalDurationMinutes?: number;
    levelConfigs?: LevelConfig[];
    isActive?: boolean;
  };

  if (!title || !title.trim()) {
    res.status(400).json({ error: 'Judul kuis wajib diisi.' });
    return;
  }

  const mode: AssessmentMode = assessmentMode === 'exam' ? 'exam' : 'level';
  const levels = mode === 'exam' ? 1 : Math.min(3, Math.max(1, Number(totalLevels) || 1));
  const globalDuration = Math.max(1, Number(globalDurationMinutes) || 45);
  const configs: LevelConfig[] =
    mode === 'exam'
      ? [{ level: 1, title: 'Ujian', minPassingScore: 0 }]
      : Array.isArray(levelConfigs) && levelConfigs.length > 0
      ? levelConfigs.slice(0, levels)
      : Array.from({ length: levels }, (_, idx) => ({
          level: idx + 1,
          title: `Level ${idx + 1}`,
          minPassingScore: idx < levels - 1 ? 20 : 0,
        }));

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO quizzes (id, title, description, assessment_mode, total_levels, global_duration_minutes, level_configs, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      title.trim(),
      (description || '').trim(),
      mode,
      levels,
      globalDuration,
      JSON.stringify(configs),
      isActive ? 1 : 0,
      now
    );
  });

  tx();
  invalidateQuizCache();
  res.json({ ok: true, id });
});

// Update Quiz
app.put('/api/admin/quizzes/:id', requireAdmin, (req: Request, res: Response) => {
  const { id } = req.params;
  const {
    title,
    description,
    assessmentMode,
    totalLevels,
    globalDurationMinutes,
    levelConfigs,
    isActive,
  } = req.body as {
    title?: string;
    description?: string;
    assessmentMode?: AssessmentMode;
    totalLevels?: number;
    globalDurationMinutes?: number;
    levelConfigs?: LevelConfig[];
    isActive?: boolean;
  };

  const existing = db.prepare('SELECT id, assessment_mode FROM quizzes WHERE id = ?').get(id) as
    | { id: string; assessment_mode: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Kuis tidak ditemukan.' });
    return;
  }

  const effectiveMode: AssessmentMode =
    assessmentMode === 'exam'
      ? 'exam'
      : assessmentMode === 'level'
      ? 'level'
      : existing.assessment_mode === 'exam'
      ? 'exam'
      : 'level';

  const levels =
    effectiveMode === 'exam' ? 1 : Math.min(3, Math.max(1, Number(totalLevels) || 1));
  const globalDuration =
    globalDurationMinutes !== undefined ? Math.max(1, Number(globalDurationMinutes) || 45) : null;

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE quizzes
       SET title = COALESCE(?, title),
           description = COALESCE(?, description),
           assessment_mode = COALESCE(?, assessment_mode),
           total_levels = COALESCE(?, total_levels),
           global_duration_minutes = COALESCE(?, global_duration_minutes),
           level_configs = COALESCE(?, level_configs),
           is_active = COALESCE(?, is_active)
       WHERE id = ?`
    ).run(
      title?.trim() ?? null,
      description?.trim() ?? null,
      assessmentMode ? effectiveMode : null,
      effectiveMode === 'exam' ? 1 : totalLevels ? levels : null,
      globalDuration,
      levelConfigs ? JSON.stringify(levelConfigs.slice(0, levels)) : null,
      typeof isActive === 'boolean' ? (isActive ? 1 : 0) : null,
      id
    );
  });

  tx();
  invalidateQuizCache();
  res.json({ ok: true });
});

// Delete Quiz
app.delete('/api/admin/quizzes/:id', requireAdmin, (req: Request, res: Response) => {
  const { id } = req.params;
  db.prepare('DELETE FROM quizzes WHERE id = ?').run(id);
  invalidateQuizCache();
  res.json({ ok: true });
});

// List Questions for Admin
app.get('/api/admin/questions', requireAdmin, (req: Request, res: Response) => {
  const quizId = String(req.query.quizId || '');
  const allLevels = req.query.allLevels === '1';
  const level = !allLevels && req.query.level ? Number(req.query.level) : null;

  if (!quizId) {
    res.status(400).json({ error: 'quizId wajib diisi' });
    return;
  }

  const rows = level
    ? (db
        .prepare(
          `SELECT id, quiz_id, level, question_type, question_text, question_text_after, image_url, options, correct_answer, points, sort_order
           FROM questions WHERE quiz_id = ? AND level = ? ORDER BY sort_order ASC, created_at ASC`
        )
        .all(quizId, level) as Array<{
        id: string;
        quiz_id: string;
        level: number;
        question_type: string;
        question_text: string;
        question_text_after: string | null;
        image_url: string | null;
        options: string;
        correct_answer: string;
        points: number;
        sort_order: number;
      }>)
    : (db
        .prepare(
          `SELECT id, quiz_id, level, question_type, question_text, question_text_after, image_url, options, correct_answer, points, sort_order
           FROM questions WHERE quiz_id = ? ORDER BY level ASC, sort_order ASC, created_at ASC`
        )
        .all(quizId) as Array<{
        id: string;
        quiz_id: string;
        level: number;
        question_type: string;
        question_text: string;
        question_text_after: string | null;
        image_url: string | null;
        options: string;
        correct_answer: string;
        points: number;
        sort_order: number;
      }>);

  const questions = rows.map((r) => ({
    id: r.id,
    quizId: r.quiz_id,
    level: r.level,
    questionType: normalizeQuestionType(r.question_type),
    questionText: r.question_text,
    questionTextAfter: r.question_text_after,
    imageUrl: r.image_url,
    options: JSON.parse(r.options) as QuizOptions,
    correctAnswer: r.correct_answer,
    points: r.points,
    sortOrder: r.sort_order,
  }));

  res.json({ questions });
});

// Parse Word (.docx) Document into Questions
app.post('/api/admin/questions/parse-document', requireAdmin, async (req: Request, res: Response) => {
  const { filename, contentBase64, defaultLevel } = req.body as {
    filename?: string;
    contentBase64?: string;
    defaultLevel?: number;
  };

  if (!filename || !contentBase64) {
    res.status(400).json({ error: 'Nama file dan isi dokumen wajib dikirim.' });
    return;
  }

  try {
    const cleanBase64 = contentBase64.includes(',') ? contentBase64.split(',')[1] : contentBase64;
    const buffer = Buffer.from(cleanBase64, 'base64');
    const questions = await parseQuestionDocumentBuffer(
      buffer,
      filename,
      Math.min(3, Math.max(1, Number(defaultLevel) || 1))
    );
    res.json({ questions });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal membaca dokumen Word (.docx).';
    res.status(400).json({ error: msg });
  }
});

// Create Single or Bulk Import Questions
app.post('/api/admin/questions', requireAdmin, (req: Request, res: Response) => {
  const body = req.body as {
    quizId?: string;
    level?: number;
    questionType?: QuestionType;
    questionText?: string;
    questionTextAfter?: string | null;
    imageUrl?: string | null;
    options?: QuizOptions;
    correctAnswer?: string;
    points?: number;
    questions?: Array<{
      level?: number;
      questionType?: QuestionType;
      questionText: string;
      questionTextAfter?: string | null;
      imageUrl?: string | null;
      options: QuizOptions;
      correctAnswer: string;
      points?: number;
    }>;
  };

  const quizId = body.quizId;
  if (!quizId) {
    res.status(400).json({ error: 'quizId wajib diisi' });
    return;
  }

  const now = new Date().toISOString();
  const insertStmt = db.prepare(`
    INSERT INTO questions (id, quiz_id, level, question_type, question_text, question_text_after, image_url, options, correct_answer, points, sort_order, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const items = Array.isArray(body.questions)
    ? body.questions
    : body.questionText
    ? [
        {
          level: body.level || 1,
          questionType: body.questionType || 'single_choice',
          questionText: body.questionText,
          questionTextAfter: body.questionTextAfter || null,
          imageUrl: body.imageUrl || null,
          options: body.options || { A: '', B: '', C: '', D: '' },
          correctAnswer: body.correctAnswer || 'A',
          points: body.points || 10,
        },
      ]
    : [];

  if (items.length === 0) {
    res.status(400).json({ error: 'Tidak ada data soal yang dikirim.' });
    return;
  }

  const maxOrderRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) as maxOrder FROM questions WHERE quiz_id = ?')
    .get(quizId) as { maxOrder: number };

  let orderCounter = maxOrderRow.maxOrder;

  const tx = db.transaction(() => {
    for (const item of items) {
      orderCounter += 1;
      const qType = normalizeQuestionType(item.questionType || body.questionType);
      const itemCount =
        qType === 'true_false_statements'
          ? item.options?.statements?.length || 0
          : qType === 'matching'
          ? item.options?.leftItems?.length || 0
          : 0;
      const normalizedKey = normalizeCorrectAnswerByType(
        qType,
        String(item.correctAnswer || 'A'),
        itemCount
      );
      insertStmt.run(
        crypto.randomUUID(),
        quizId,
        Math.min(3, Math.max(1, Number(item.level || body.level || 1))),
        qType,
        String(item.questionText || '').trim(),
        item.questionTextAfter ? String(item.questionTextAfter).trim() || null : null,
        item.imageUrl ? normalizeQuestionImageUrl(String(item.imageUrl)) || null : null,
        JSON.stringify(item.options),
        normalizedKey,
        Math.max(1, Number(item.points) || 10),
        orderCounter,
        now
      );
    }
  });

  tx();
  invalidateQuizCache(quizId);
  res.json({ ok: true, inserted: items.length });
});

app.put('/api/admin/questions/:id', requireAdmin, (req: Request, res: Response) => {
  const { id } = req.params;
  const { level, questionType, questionText, questionTextAfter, imageUrl, options, correctAnswer, points } = req.body as {
    level?: number;
    questionType?: QuestionType;
    questionText?: string;
    questionTextAfter?: string | null;
    imageUrl?: string | null;
    options?: QuizOptions;
    correctAnswer?: string;
    points?: number;
  };

  const existing = db
    .prepare('SELECT quiz_id, question_type, question_text_after, image_url, options FROM questions WHERE id = ?')
    .get(id) as
    | {
        quiz_id: string;
        question_type: string;
        question_text_after: string | null;
        image_url: string | null;
        options: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Soal tidak ditemukan.' });
    return;
  }

  const effectiveType = normalizeQuestionType(questionType || existing.question_type);
  const effectiveOptions = options || (JSON.parse(existing.options) as QuizOptions);
  const itemCount =
    effectiveType === 'true_false_statements'
      ? effectiveOptions.statements?.length || 0
      : effectiveType === 'matching'
      ? effectiveOptions.leftItems?.length || 0
      : 0;

  const normalizedKey =
    correctAnswer !== undefined
      ? normalizeCorrectAnswerByType(effectiveType, correctAnswer, itemCount)
      : null;

  const nextQuestionTextAfter =
    questionTextAfter === undefined
      ? existing.question_text_after
      : String(questionTextAfter || '').trim() || null;

  const nextImageUrl =
    imageUrl === undefined
      ? existing.image_url
      : normalizeQuestionImageUrl(String(imageUrl || '')) || null;

  db.prepare(
    `UPDATE questions
     SET level = COALESCE(?, level),
         question_type = COALESCE(?, question_type),
         question_text = COALESCE(?, question_text),
         question_text_after = ?,
         image_url = ?,
         options = COALESCE(?, options),
         correct_answer = COALESCE(?, correct_answer),
         points = COALESCE(?, points)
     WHERE id = ?`
  ).run(
    level ? Math.min(3, Math.max(1, Number(level))) : null,
    questionType ? effectiveType : null,
    questionText?.trim() ?? null,
    nextQuestionTextAfter,
    nextImageUrl,
    options ? JSON.stringify(options) : null,
    normalizedKey,
    points ? Math.max(1, Number(points)) : null,
    id
  );

  invalidateQuizCache(existing.quiz_id);
  res.json({ ok: true });
});

app.delete('/api/admin/questions/:id', requireAdmin, (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT quiz_id FROM questions WHERE id = ?').get(id) as
    | { quiz_id: string }
    | undefined;
  if (existing) {
    db.prepare('DELETE FROM questions WHERE id = ?').run(id);
    invalidateQuizCache(existing.quiz_id);
  }
  res.json({ ok: true });
});

// Participants List
app.get('/api/admin/participants', requireAdmin, (req: Request, res: Response) => {
  const quizId = req.query.quizId ? String(req.query.quizId) : null;
  const rows = (quizId
    ? db
        .prepare(
          `SELECT p.id, p.quiz_id, q.title as quiz_title, p.login_id, p.password, p.name, p.created_at,
                  a.status as attempt_status, a.current_level, a.total_score, a.violations
           FROM participants p
           LEFT JOIN quizzes q ON q.id = p.quiz_id
           LEFT JOIN attempts a ON a.participant_id = p.id AND a.quiz_id = p.quiz_id
           WHERE p.quiz_id = ?
           ORDER BY p.created_at DESC, p.login_id ASC`
        )
        .all(quizId)
    : db
        .prepare(
          `SELECT p.id, p.quiz_id, q.title as quiz_title, p.login_id, p.password, p.name, p.created_at,
                  a.status as attempt_status, a.current_level, a.total_score, a.violations
           FROM participants p
           LEFT JOIN quizzes q ON q.id = p.quiz_id
           LEFT JOIN attempts a ON a.participant_id = p.id AND a.quiz_id = p.quiz_id
           ORDER BY p.created_at DESC, p.login_id ASC`
        )
        .all()) as Array<{
    id: string;
    quiz_id: string;
    quiz_title: string | null;
    login_id: string;
    password: string;
    name: string;
    created_at: string;
    attempt_status: AttemptStatus | null;
    current_level: number | null;
    total_score: number | null;
    violations: number | null;
  }>;

  res.json({
    participants: rows.map((r) => ({
      id: r.id,
      quizId: r.quiz_id,
      quizTitle: r.quiz_title || '',
      loginId: r.login_id,
      password: r.password,
      name: r.name,
      createdAt: r.created_at,
      attemptStatus: r.attempt_status,
      currentLevel: r.current_level,
      totalScore: r.total_score,
      violations: r.violations,
    })),
  });
});

function randomPassword(len = 8): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

// Create Single Participant Manually
app.post('/api/admin/participants', requireAdmin, (req: Request, res: Response) => {
  const { quizId, loginId, password, name } = req.body as {
    quizId?: string;
    loginId?: string;
    password?: string;
    name?: string;
  };

  const cleanId = (loginId || '').trim().toUpperCase();
  const cleanPass = (password || '').trim();
  const cleanName = (name || '').trim();

  if (!quizId || !cleanId || !cleanPass || !cleanName) {
    res.status(400).json({ error: 'Kuis, ID Peserta, Password, dan Nama wajib diisi.' });
    return;
  }

  const duplicate = db
    .prepare('SELECT id FROM participants WHERE UPPER(login_id) = UPPER(?)')
    .get(cleanId) as { id: string } | undefined;

  if (duplicate) {
    res.status(409).json({ error: `ID Peserta "${cleanId}" sudah digunakan.` });
    return;
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO participants (id, quiz_id, login_id, password, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, quizId, cleanId, cleanPass, cleanName, now);

  res.json({
    ok: true,
    participant: { id, quizId, loginId: cleanId, password: cleanPass, name: cleanName, createdAt: now },
  });
});

// Bulk Import Participants from Excel/CSV Template
app.post('/api/admin/participants/import', requireAdmin, (req: Request, res: Response) => {
  const { quizId, participants: rows } = req.body as {
    quizId?: string;
    participants?: Array<{ loginId: string; password: string; name: string }>;
  };

  if (!quizId) {
    res.status(400).json({ error: 'quizId wajib dipilih.' });
    return;
  }

  if (!Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ error: 'Tidak ada data akun peserta yang dikirim.' });
    return;
  }

  const existingIds = new Set(
    (db.prepare('SELECT login_id FROM participants').all() as Array<{ login_id: string }>).map((r) =>
      r.login_id.toUpperCase()
    )
  );

  const insertStmt = db.prepare(`
    INSERT INTO participants (id, quiz_id, login_id, password, name, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const now = new Date().toISOString();
  let inserted = 0;
  let skipped = 0;

  const tx = db.transaction(() => {
    for (const row of rows) {
      const cleanId = String(row.loginId || '').trim().toUpperCase();
      const cleanPass = String(row.password || '').trim();
      const cleanName = String(row.name || '').trim() || `Peserta ${cleanId}`;

      if (!cleanId || !cleanPass) {
        skipped += 1;
        continue;
      }
      if (existingIds.has(cleanId)) {
        skipped += 1;
        continue;
      }
      existingIds.add(cleanId);
      insertStmt.run(crypto.randomUUID(), quizId, cleanId, cleanPass, cleanName, now);
      inserted += 1;
    }
  });

  tx();
  res.json({ ok: true, inserted, skipped });
});

// Generate 1..500 Participants
app.post('/api/admin/participants/generate', requireAdmin, (req: Request, res: Response) => {
  const { quizId, count, prefix, names } = req.body as {
    quizId?: string;
    count?: number;
    prefix?: string;
    names?: string[];
  };

  if (!quizId) {
    res.status(400).json({ error: 'quizId wajib dipilih.' });
    return;
  }

  const totalToCreate = Math.min(500, Math.max(1, Number(count) || 10));
  const cleanPrefix = (prefix || 'USR').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const now = new Date().toISOString();

  const existingIds = new Set(
    (db.prepare('SELECT login_id FROM participants').all() as Array<{ login_id: string }>).map((r) =>
      r.login_id.toUpperCase()
    )
  );

  const insertStmt = db.prepare(`
    INSERT INTO participants (id, quiz_id, login_id, password, name, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const created: Array<{ id: string; loginId: string; password: string; name: string }> = [];

  const tx = db.transaction(() => {
    let seq = 1;
    for (let i = 0; i < totalToCreate; i += 1) {
      let candidateId = '';
      while (true) {
        const padded = String(seq).padStart(3, '0');
        candidateId = `${cleanPrefix}-${padded}`;
        seq += 1;
        if (!existingIds.has(candidateId.toUpperCase())) {
          existingIds.add(candidateId.toUpperCase());
          break;
        }
      }
      const password = randomPassword(8);
      const name = names && names[i] ? names[i].trim() : `Peserta ${candidateId}`;
      const id = crypto.randomUUID();
      insertStmt.run(id, quizId, candidateId, password, name, now);
      created.push({ id, loginId: candidateId, password, name });
    }
  });

  tx();
  res.json({ ok: true, count: created.length, created });
});

app.post('/api/admin/participants/reset-attempt', requireAdmin, (req: Request, res: Response) => {
  const { participantId, quizId, attemptId } = req.body as {
    participantId?: string;
    quizId?: string;
    attemptId?: string;
  };
  if (!participantId && !attemptId) {
    res.status(400).json({ error: 'participantId atau attemptId wajib diisi' });
    return;
  }
  const tx = db.transaction(() => {
    if (attemptId) {
      const att = db.prepare('SELECT participant_id FROM attempts WHERE id = ?').get(attemptId) as
        | { participant_id: string }
        | undefined;
      db.prepare('DELETE FROM attempts WHERE id = ?').run(attemptId);
      if (att) {
        db.prepare('UPDATE participants SET session_version = session_version + 1 WHERE id = ?').run(
          att.participant_id
        );
      }
    } else if (participantId && quizId) {
      db.prepare('DELETE FROM attempts WHERE participant_id = ? AND quiz_id = ?').run(
        participantId,
        quizId
      );
      db.prepare('UPDATE participants SET session_version = session_version + 1 WHERE id = ?').run(
        participantId
      );
    } else if (participantId) {
      const pRow = db.prepare('SELECT quiz_id FROM participants WHERE id = ?').get(participantId) as
        | { quiz_id: string }
        | undefined;
      if (pRow) {
        db.prepare('DELETE FROM attempts WHERE participant_id = ? AND quiz_id = ?').run(
          participantId,
          pRow.quiz_id
        );
      }
      db.prepare('UPDATE participants SET session_version = session_version + 1 WHERE id = ?').run(
        participantId
      );
    }
  });
  tx();
  res.json({ ok: true });
});

app.post('/api/admin/results/force-logout', requireAdmin, (req: Request, res: Response) => {
  const { participantId } = req.body as { participantId?: string };
  if (!participantId) {
    res.status(400).json({ error: 'participantId wajib diisi' });
    return;
  }
  db.prepare('UPDATE participants SET session_version = session_version + 1 WHERE id = ?').run(participantId);
  res.json({ ok: true });
});

app.post('/api/admin/results/force-submit', requireAdmin, (req: Request, res: Response) => {
  const { participantId, quizId, attemptId } = req.body as {
    participantId?: string;
    quizId?: string;
    attemptId?: string;
  };
  if (!participantId && !attemptId) {
    res.status(400).json({ error: 'participantId atau attemptId wajib diisi' });
    return;
  }

  type ForceAttemptRow = {
    id: string;
    quiz_id: string;
    current_level: number;
    status: AttemptStatus;
    level_scores: string;
    level_answers: string;
    total_score: number;
  };

  let attempt: ForceAttemptRow | undefined;
  if (attemptId) {
    attempt = db
      .prepare(
        `SELECT id, quiz_id, current_level, status, level_scores, level_answers, total_score
         FROM attempts WHERE id = ?`
      )
      .get(attemptId) as ForceAttemptRow | undefined;
  } else if (participantId && quizId) {
    attempt = db
      .prepare(
        `SELECT id, quiz_id, current_level, status, level_scores, level_answers, total_score
         FROM attempts WHERE participant_id = ? AND quiz_id = ?`
      )
      .get(participantId, quizId) as ForceAttemptRow | undefined;
  } else if (participantId) {
    attempt = db
      .prepare(
        `SELECT a.id, a.quiz_id, a.current_level, a.status, a.level_scores, a.level_answers, a.total_score
         FROM attempts a
         JOIN participants p ON p.id = a.participant_id AND p.quiz_id = a.quiz_id
         WHERE a.participant_id = ?`
      )
      .get(participantId) as ForceAttemptRow | undefined;
  }

  if (!attempt) {
    res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });
    return;
  }

  if (attempt.status !== 'in_progress') {
    res.json({ ok: true, alreadyFinished: true });
    return;
  }

  const quiz = getQuizByIdCached(attempt.quiz_id);
  const fullQuestions =
    quiz?.assessmentMode === 'exam'
      ? getAllQuizQuestionsFullCached(attempt.quiz_id)
      : getLevelQuestionsFullCached(attempt.quiz_id, attempt.current_level);
  const levelScores = JSON.parse(attempt.level_scores) as Record<string, number>;
  const levelAnswers = JSON.parse(attempt.level_answers) as Record<string, Record<string, string>>;
  const currentAnswers = levelAnswers[String(attempt.current_level)] || {};

  let levelScore = 0;
  for (const q of fullQuestions) {
    if (isAnswerCorrect(q, currentAnswers[q.id])) {
      levelScore += q.points;
    }
  }

  levelScores[String(attempt.current_level)] = levelScore;
  const totalScore = Object.values(levelScores).reduce((sum, val) => sum + Number(val || 0), 0);
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE attempts
     SET status = 'completed',
         level_scores = ?,
         total_score = ?,
         last_violation_reason = COALESCE(last_violation_reason, 'Disubmit paksa oleh Admin'),
         updated_at = ?
     WHERE id = ?`
  ).run(JSON.stringify(levelScores), totalScore, now, attempt.id);

  res.json({ ok: true, totalScore });
});

// Update Participant Settings (including assigned paket soal / quizId)
app.put('/api/admin/participants/:id', requireAdmin, (req: Request, res: Response) => {
  const { id } = req.params;
  const { quizId, loginId, password, name } = req.body as {
    quizId?: string;
    loginId?: string;
    password?: string;
    name?: string;
  };

  const existing = db
    .prepare('SELECT id, quiz_id, login_id, password, name FROM participants WHERE id = ?')
    .get(id) as
    | { id: string; quiz_id: string; login_id: string; password: string; name: string }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Akun peserta tidak ditemukan.' });
    return;
  }

  const nextQuizId = quizId !== undefined ? quizId.trim() : existing.quiz_id;
  if (nextQuizId) {
    const targetQuiz = db.prepare('SELECT id FROM quizzes WHERE id = ?').get(nextQuizId) as
      | { id: string }
      | undefined;
    if (!targetQuiz) {
      res.status(400).json({ error: 'Paket soal tujuan tidak ditemukan.' });
      return;
    }
  }

  const nextLoginId =
    loginId !== undefined ? loginId.trim().toUpperCase() : existing.login_id;
  const nextPassword = password !== undefined ? password.trim() : existing.password;
  const nextName = name !== undefined ? name.trim() : existing.name;

  if (!nextLoginId || !nextPassword || !nextName) {
    res.status(400).json({ error: 'ID Peserta, Password, dan Nama wajib diisi.' });
    return;
  }

  if (nextLoginId.toUpperCase() !== existing.login_id.toUpperCase()) {
    const duplicate = db
      .prepare('SELECT id FROM participants WHERE UPPER(login_id) = UPPER(?) AND id != ?')
      .get(nextLoginId, id) as { id: string } | undefined;
    if (duplicate) {
      res.status(409).json({ error: `ID Peserta "${nextLoginId}" sudah digunakan.` });
      return;
    }
  }

  const quizChanged = nextQuizId !== existing.quiz_id;

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE participants
       SET quiz_id = ?, login_id = ?, password = ?, name = ?,
           session_version = CASE WHEN ? = 1 THEN session_version + 1 ELSE session_version END
       WHERE id = ?`
    ).run(nextQuizId, nextLoginId, nextPassword, nextName, quizChanged ? 1 : 0, id);
  });

  tx();
  res.json({ ok: true, quizChanged });
});

app.delete('/api/admin/participants/:id', requireAdmin, (req: Request, res: Response) => {
  const { id } = req.params;
  db.prepare('DELETE FROM participants WHERE id = ?').run(id);
  res.json({ ok: true });
});

// Results Monitoring
app.get('/api/admin/results', requireAdmin, (req: Request, res: Response) => {
  const quizId = req.query.quizId ? String(req.query.quizId) : null;
  const rows = (quizId
    ? db
        .prepare(
          `SELECT a.id as attempt_id, p.id as participant_id, p.login_id, p.name,
                  a.work_mode, a.student_class, a.identity_members, a.identity_submitted,
                  q.id as quiz_id, q.title as quiz_title, q.assessment_mode,
                  a.current_level, a.status, a.level_scores, a.level_retries, a.level_answers,
                  a.total_score, a.violations, a.last_violation_reason, a.updated_at
           FROM attempts a
           JOIN participants p ON p.id = a.participant_id
           JOIN quizzes q ON q.id = a.quiz_id
           WHERE a.quiz_id = ?
           ORDER BY a.total_score DESC, a.updated_at DESC`
        )
        .all(quizId)
    : db
        .prepare(
          `SELECT a.id as attempt_id, p.id as participant_id, p.login_id, p.name,
                  a.work_mode, a.student_class, a.identity_members, a.identity_submitted,
                  q.id as quiz_id, q.title as quiz_title, q.assessment_mode,
                  a.current_level, a.status, a.level_scores, a.level_retries, a.level_answers,
                  a.total_score, a.violations, a.last_violation_reason, a.updated_at
           FROM attempts a
           JOIN participants p ON p.id = a.participant_id
           JOIN quizzes q ON q.id = a.quiz_id
           ORDER BY a.total_score DESC, a.updated_at DESC`
        )
        .all()) as Array<{
    attempt_id: string;
    participant_id: string;
    login_id: string;
    name: string;
    work_mode: string;
    student_class: string;
    identity_members: string;
    identity_submitted: number;
    quiz_id: string;
    quiz_title: string;
    assessment_mode: string;
    current_level: number;
    status: AttemptStatus;
    level_scores: string;
    level_retries: string;
    level_answers: string;
    total_score: number;
    violations: number;
    last_violation_reason: string | null;
    updated_at: string;
  }>;

  const results: ResultRow[] = rows.map((r) => {
    let members: IdentityMember[] = [];
    try {
      members = JSON.parse(r.identity_members || '[]') as IdentityMember[];
    } catch {
      members = [];
    }
    return {
      attemptId: r.attempt_id,
      participantId: r.participant_id,
      loginId: r.login_id,
      name: r.name,
      workMode: r.work_mode === 'group' ? 'group' : 'individual',
      studentClass: r.student_class || '',
      identityMembers: members,
      identitySubmitted: r.identity_submitted === 1,
      quizId: r.quiz_id,
      quizTitle: r.quiz_title,
      assessmentMode: r.assessment_mode === 'exam' ? 'exam' : 'level',
      currentLevel: r.current_level,
      status: r.status,
      levelScores: JSON.parse(r.level_scores) as Record<string, number>,
      levelRetries: JSON.parse(r.level_retries || '{}') as Record<string, number>,
      levelAnswers: JSON.parse(r.level_answers || '{}') as Record<string, Record<string, string>>,
      totalScore: r.total_score,
      violations: r.violations,
      lastViolationReason: r.last_violation_reason,
      updatedAt: r.updated_at,
    };
  });

  res.json({ results });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use('/src/assets', express.static(path.resolve(process.cwd(), 'src/assets')));
    app.use(express.static(distDir));
    app.use('/api', (_req: Request, res: Response) => {
      res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
    });
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Portal Asesmen server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
