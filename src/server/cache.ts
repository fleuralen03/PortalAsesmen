import db from './db.ts';
import { normalizeQuestionType } from '../lib/questionHelpers.ts';
import type { AssessmentMode, LevelConfig, QuestionFull, QuestionPublic, QuizOptions } from '../types.ts';

interface CachedQuiz {
  id: string;
  title: string;
  description: string;
  assessmentMode: AssessmentMode;
  totalLevels: number;
  globalDurationMinutes: number;
  levelConfigs: LevelConfig[];
  isActive: boolean;
}

const quizCache = new Map<string, CachedQuiz>();
const levelQuestionsFullCache = new Map<string, QuestionFull[]>();
const levelQuestionsPublicCache = new Map<string, QuestionPublic[]>();
let activeQuizzesCache: CachedQuiz[] | null = null;

function normalizeAssessmentMode(raw?: string | null): AssessmentMode {
  return raw === 'exam' ? 'exam' : 'level';
}

export function invalidateQuizCache(quizId?: string) {
  activeQuizzesCache = null;
  if (quizId) {
    quizCache.delete(quizId);
    for (const key of levelQuestionsFullCache.keys()) {
      if (key.startsWith(`${quizId}:`)) {
        levelQuestionsFullCache.delete(key);
        levelQuestionsPublicCache.delete(key);
      }
    }
  } else {
    quizCache.clear();
    levelQuestionsFullCache.clear();
    levelQuestionsPublicCache.clear();
  }
}

export function getActiveQuizzesCached(): CachedQuiz[] {
  if (activeQuizzesCache) return activeQuizzesCache;
  const rows = db
    .prepare(
      'SELECT id, title, description, assessment_mode, total_levels, global_duration_minutes, level_configs, is_active FROM quizzes WHERE is_active = 1 ORDER BY created_at DESC'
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
  }>;

  const parsed: CachedQuiz[] = rows.map((row) => {
    const item: CachedQuiz = {
      id: row.id,
      title: row.title,
      description: row.description,
      assessmentMode: normalizeAssessmentMode(row.assessment_mode),
      totalLevels: row.total_levels,
      globalDurationMinutes: row.global_duration_minutes || 45,
      levelConfigs: JSON.parse(row.level_configs) as LevelConfig[],
      isActive: row.is_active === 1,
    };
    quizCache.set(item.id, item);
    return item;
  });

  activeQuizzesCache = parsed;
  return parsed;
}

export function getActiveQuizCached(): CachedQuiz | null {
  const list = getActiveQuizzesCached();
  return list[0] || null;
}

export function getQuizByIdCached(quizId: string): CachedQuiz | null {
  const hit = quizCache.get(quizId);
  if (hit) return hit;
  const row = db
    .prepare(
      'SELECT id, title, description, assessment_mode, total_levels, global_duration_minutes, level_configs, is_active FROM quizzes WHERE id = ?'
    )
    .get(quizId) as
    | {
        id: string;
        title: string;
        description: string;
        assessment_mode: string;
        total_levels: number;
        global_duration_minutes: number;
        level_configs: string;
        is_active: number;
      }
    | undefined;

  if (!row) return null;
  const parsed: CachedQuiz = {
    id: row.id,
    title: row.title,
    description: row.description,
    assessmentMode: normalizeAssessmentMode(row.assessment_mode),
    totalLevels: row.total_levels,
    globalDurationMinutes: row.global_duration_minutes || 45,
    levelConfigs: JSON.parse(row.level_configs) as LevelConfig[],
    isActive: row.is_active === 1,
  };
  quizCache.set(quizId, parsed);
  return parsed;
}

function mapQuestionRows(
  rows: Array<{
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
  }>
): QuestionFull[] {
  return rows.map((r) => ({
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
}

function loadLevelQuestions(quizId: string, level: number): void {
  const key = `${quizId}:${level}`;
  const rows = db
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
  }>;

  const fullList = mapQuestionRows(rows);
  const publicList: QuestionPublic[] = fullList.map(({ correctAnswer: _omit, ...rest }) => rest);

  levelQuestionsFullCache.set(key, fullList);
  levelQuestionsPublicCache.set(key, publicList);
}

function loadAllQuizQuestions(quizId: string): void {
  const key = `${quizId}:all`;
  const rows = db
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
  }>;

  const fullList = mapQuestionRows(rows);
  const publicList: QuestionPublic[] = fullList.map(({ correctAnswer: _omit, ...rest }) => rest);

  levelQuestionsFullCache.set(key, fullList);
  levelQuestionsPublicCache.set(key, publicList);
}

export function getLevelQuestionsPublicCached(quizId: string, level: number): QuestionPublic[] {
  const key = `${quizId}:${level}`;
  if (!levelQuestionsPublicCache.has(key)) {
    loadLevelQuestions(quizId, level);
  }
  return levelQuestionsPublicCache.get(key) || [];
}

export function getLevelQuestionsFullCached(quizId: string, level: number): QuestionFull[] {
  const key = `${quizId}:${level}`;
  if (!levelQuestionsFullCache.has(key)) {
    loadLevelQuestions(quizId, level);
  }
  return levelQuestionsFullCache.get(key) || [];
}

export function getAllQuizQuestionsPublicCached(quizId: string): QuestionPublic[] {
  const key = `${quizId}:all`;
  if (!levelQuestionsPublicCache.has(key)) {
    loadAllQuizQuestions(quizId);
  }
  return levelQuestionsPublicCache.get(key) || [];
}

export function getAllQuizQuestionsFullCached(quizId: string): QuestionFull[] {
  const key = `${quizId}:all`;
  if (!levelQuestionsFullCache.has(key)) {
    loadAllQuizQuestions(quizId);
  }
  return levelQuestionsFullCache.get(key) || [];
}
