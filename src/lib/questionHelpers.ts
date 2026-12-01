import type { QuestionFull, QuestionPublic, QuestionType } from '../types.ts';

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  single_choice: 'Pilihan Ganda (1 Jawaban)',
  multiple_choice: 'Pilihan Ganda (>1 Jawaban)',
  true_false_statements: 'Pilihan Ganda Pernyataan (Benar / Salah)',
  matching: 'Pilihan Menjodohkan',
};

export const QUESTION_TYPE_SHORT_LABELS: Record<QuestionType, string> = {
  single_choice: 'PG Tunggal',
  multiple_choice: 'PG >1 Jawaban',
  true_false_statements: 'Benar / Salah',
  matching: 'Menjodohkan',
};

export function normalizeQuestionType(raw?: string | null): QuestionType {
  const val = (raw || '').trim().toLowerCase();
  if (
    val === 'multiple_choice' ||
    val === 'pg_kompleks' ||
    val === 'multi' ||
    val === 'multiple'
  ) {
    return 'multiple_choice';
  }
  if (
    val === 'true_false_statements' ||
    val === 'true_false' ||
    val === 'benar_salah' ||
    val === 'bs'
  ) {
    return 'true_false_statements';
  }
  if (val === 'matching' || val === 'menjodohkan' || val === 'jodoh') {
    return 'matching';
  }
  return 'single_choice';
}

export function normalizeMultipleChoiceAnswer(raw: string): string {
  if (!raw) return '';
  const parts = raw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^[A-E]$/.test(s));
  return Array.from(new Set(parts)).sort().join(',');
}

function normalizeTFToken(token: string): 'B' | 'S' | '' {
  const t = token.trim().toUpperCase();
  if (t === 'B' || t === 'BENAR' || t === 'T' || t === 'TRUE') return 'B';
  if (t === 'S' || t === 'SALAH' || t === 'F' || t === 'FALSE') return 'S';
  return '';
}

export function parseIndexedAnswerMap(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!raw) return map;
  const parts = raw
    .split(/[,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  parts.forEach((part, idx) => {
    const colonMatch = part.match(/^(\d+)\s*[:=]\s*([A-Za-z]+)$/);
    if (colonMatch) {
      map[colonMatch[1]] = colonMatch[2].toUpperCase();
    } else {
      map[String(idx + 1)] = part.toUpperCase();
    }
  });
  return map;
}

export function serializeIndexedAnswerMap(map: Record<string, string>, count: number): string {
  const entries: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    const key = String(i);
    const val = (map[key] || '').trim().toUpperCase();
    if (val) {
      entries.push(`${key}:${val}`);
    }
  }
  return entries.join(',');
}

export function normalizeTrueFalseAnswer(raw: string, statementCount: number): string {
  const parsed = parseIndexedAnswerMap(raw);
  const normalized: Record<string, string> = {};
  for (let i = 1; i <= statementCount; i += 1) {
    const key = String(i);
    const tok = normalizeTFToken(parsed[key] || '');
    if (tok) {
      normalized[key] = tok;
    }
  }
  return serializeIndexedAnswerMap(normalized, statementCount);
}

export function normalizeMatchingAnswer(raw: string, leftCount: number): string {
  const parsed = parseIndexedAnswerMap(raw);
  const normalized: Record<string, string> = {};
  for (let i = 1; i <= leftCount; i += 1) {
    const key = String(i);
    const val = (parsed[key] || '').trim().toUpperCase();
    if (/^[A-Z]$/.test(val)) {
      normalized[key] = val;
    }
  }
  return serializeIndexedAnswerMap(normalized, leftCount);
}

export function normalizeCorrectAnswerByType(
  questionType: QuestionType,
  rawAnswer: string,
  itemCount = 0
): string {
  switch (questionType) {
    case 'multiple_choice':
      return normalizeMultipleChoiceAnswer(rawAnswer);
    case 'true_false_statements':
      return itemCount > 0
        ? normalizeTrueFalseAnswer(rawAnswer, itemCount)
        : rawAnswer.trim().toUpperCase();
    case 'matching':
      return itemCount > 0
        ? normalizeMatchingAnswer(rawAnswer, itemCount)
        : rawAnswer.trim().toUpperCase();
    case 'single_choice':
    default:
      return (rawAnswer || '').trim().toUpperCase();
  }
}

export function isQuestionAnswered(
  question: Pick<QuestionPublic, 'questionType' | 'options'>,
  rawAnswer: string | undefined
): boolean {
  const ans = (rawAnswer || '').trim();
  if (!ans) return false;

  switch (question.questionType) {
    case 'multiple_choice':
      return normalizeMultipleChoiceAnswer(ans).length > 0;
    case 'true_false_statements': {
      const count = question.options.statements?.length || 0;
      if (count === 0) return false;
      const map = parseIndexedAnswerMap(ans);
      for (let i = 1; i <= count; i += 1) {
        if (!normalizeTFToken(map[String(i)] || '')) return false;
      }
      return true;
    }
    case 'matching': {
      const count = question.options.leftItems?.length || 0;
      if (count === 0) return false;
      const map = parseIndexedAnswerMap(ans);
      for (let i = 1; i <= count; i += 1) {
        if (!/^[A-Z]$/.test((map[String(i)] || '').trim().toUpperCase())) return false;
      }
      return true;
    }
    case 'single_choice':
    default:
      return ans.length > 0;
  }
}

export function isAnswerCorrect(
  question: Pick<QuestionFull, 'questionType' | 'options' | 'correctAnswer'>,
  rawAnswer: string | undefined
): boolean {
  const ans = (rawAnswer || '').trim();
  if (!ans) return false;

  switch (question.questionType) {
    case 'multiple_choice': {
      const chosen = normalizeMultipleChoiceAnswer(ans);
      const expected = normalizeMultipleChoiceAnswer(question.correctAnswer);
      return chosen.length > 0 && chosen === expected;
    }
    case 'true_false_statements': {
      const count = question.options.statements?.length || 0;
      if (count === 0) return false;
      const chosenMap = parseIndexedAnswerMap(ans);
      for (let i = 1; i <= count; i += 1) {
        if (!normalizeTFToken(chosenMap[String(i)] || '')) return false;
      }
      const chosen = normalizeTrueFalseAnswer(ans, count);
      const expected = normalizeTrueFalseAnswer(question.correctAnswer, count);
      return chosen.length > 0 && chosen === expected;
    }
    case 'matching': {
      const count = question.options.leftItems?.length || 0;
      if (count === 0) return false;
      const chosenMap = parseIndexedAnswerMap(ans);
      for (let i = 1; i <= count; i += 1) {
        if (!/^[A-Z]$/.test((chosenMap[String(i)] || '').trim().toUpperCase())) return false;
      }
      const chosen = normalizeMatchingAnswer(ans, count);
      const expected = normalizeMatchingAnswer(question.correctAnswer, count);
      return chosen.length > 0 && chosen === expected;
    }
    case 'single_choice':
    default:
      return ans.toUpperCase() === question.correctAnswer.trim().toUpperCase();
  }
}

export function roundDecimalScore(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function parseDecimalInput(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/\s+/g, '').replace(/,/g, '.');
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function normalizeQuestionPoints(raw: unknown, fallback = 10): number {
  const parsed = parseDecimalInput(raw);
  if (parsed === null || parsed <= 0) {
    return fallback;
  }
  const clamped = Math.min(1000, Math.max(0.01, parsed));
  return roundDecimalScore(clamped, 4);
}
