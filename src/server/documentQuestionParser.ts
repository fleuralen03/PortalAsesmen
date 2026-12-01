import mammoth from 'mammoth';
import {
  normalizeCorrectAnswerByType,
  normalizeQuestionPoints,
  normalizeQuestionType,
} from '../lib/questionHelpers.ts';
import type { QuestionType, QuizOptions } from '../types.ts';

export interface ParsedDocumentQuestion {
  level: number;
  questionType: QuestionType;
  questionText: string;
  options: QuizOptions;
  correctAnswer: string;
  points: number;
  imageUrl?: string | null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/\u00a0/g, ' ');
}

function stripHtmlCell(cellHtml: string): string {
  return decodeHtmlEntities(
    cellHtml
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function parseDocxHtmlTables(html: string, defaultLevel: number): ParsedDocumentQuestion[] {
  const tables = html.match(/<table[\s\S]*?<\/table>/gi);
  if (!tables || tables.length === 0) return [];

  const parsed: ParsedDocumentQuestion[] = [];

  for (const tableHtml of tables) {
    const rowMatches = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi);
    if (!rowMatches || rowMatches.length < 2) continue;

    const matrix = rowMatches.map((tr) => {
      const cells = tr.match(/<(th|td)[\s\S]*?<\/\1>/gi) || [];
      return cells.map((cell) => stripHtmlCell(cell));
    });

    const headers = matrix[0].map((h) => h.trim().toLowerCase());
    const findCol = (aliases: string[]): number =>
      headers.findIndex((h) => aliases.some((a) => h === a.toLowerCase()));

    const textCol = findCol(['questiontext', 'pertanyaan', 'soal', 'question_text']);
    if (textCol === -1) continue;

    const typeCol = findCol(['questiontype', 'jenissoal', 'jenis', 'tipe', 'question_type']);
    const levelCol = findCol(['level', 'tingkat']);
    const optACol = findCol(['optiona', 'opsia', 'a', 'option_a']);
    const optBCol = findCol(['optionb', 'opsib', 'b', 'option_b']);
    const optCCol = findCol(['optionc', 'opsic', 'c', 'option_c']);
    const optDCol = findCol(['optiond', 'opsid', 'd', 'option_d']);
    const optECol = findCol(['optione', 'opsie', 'e', 'option_e']);
    const optFCol = findCol(['optionf', 'opsif', 'f', 'option_f']);
    const stmtCol = findCol(['statements', 'pernyataan']);
    const leftCol = findCol(['leftitems', 'itemkiri', 'premis', 'left_items']);
    const keyCol = findCol(['correctanswer', 'kunci', 'jawaban', 'correct_answer']);
    const ptsCol = findCol(['points', 'bobot', 'poin', 'skor']);
    const imgCol = findCol(['imageurl', 'gambar', 'image_url']);

    for (let r = 1; r < matrix.length; r += 1) {
      const row = matrix[r];
      const questionText = (row[textCol] || '').trim();
      if (!questionText) continue;

      const qType = normalizeQuestionType(typeCol >= 0 ? row[typeCol] : '');
      const optA = optACol >= 0 ? (row[optACol] || '').trim() : '';
      const optB = optBCol >= 0 ? (row[optBCol] || '').trim() : '';
      const optC = optCCol >= 0 ? (row[optCCol] || '').trim() : '';
      const optD = optDCol >= 0 ? (row[optDCol] || '').trim() : '';
      const optE = optECol >= 0 ? (row[optECol] || '').trim() : '';
      const optF = optFCol >= 0 ? (row[optFCol] || '').trim() : '';
      const stmtRaw = stmtCol >= 0 ? (row[stmtCol] || '').trim() : '';
      const leftRaw = leftCol >= 0 ? (row[leftCol] || '').trim() : '';
      const keyRaw = (keyCol >= 0 ? row[keyCol] || '' : '').trim().toUpperCase();
      const levelVal = Number(levelCol >= 0 ? row[levelCol] : '') || defaultLevel;
      const ptsVal = normalizeQuestionPoints(ptsCol >= 0 ? row[ptsCol] : '', 10);
      const imgVal = imgCol >= 0 ? (row[imgCol] || '').trim() : '';

      let options: QuizOptions;
      let itemCount = 0;

      if (qType === 'true_false_statements') {
        const stmts = stmtRaw
          ? stmtRaw.split('|').map((s) => s.trim()).filter(Boolean)
          : [optA, optB, optC, optD, optE].filter(Boolean);
        const finalStmts = stmts.length >= 2 ? stmts : ['Pernyataan 1', 'Pernyataan 2'];
        options = { statements: finalStmts };
        itemCount = finalStmts.length;
      } else if (qType === 'matching') {
        const leftItems = leftRaw
          ? leftRaw.split('|').map((s) => s.trim()).filter(Boolean)
          : [optA || 'Item 1', optB || 'Item 2'];
        const rightOptions: Record<string, string> = {};
        if (optA) rightOptions.A = optA;
        if (optB) rightOptions.B = optB;
        if (optC) rightOptions.C = optC;
        if (optD) rightOptions.D = optD;
        if (optE) rightOptions.E = optE;
        if (optF) rightOptions.F = optF;
        if (Object.keys(rightOptions).length === 0) {
          rightOptions.A = 'Pilihan A';
          rightOptions.B = 'Pilihan B';
        }
        options = { leftItems, rightOptions };
        itemCount = leftItems.length;
      } else {
        options = {
          A: optA || 'Pilihan A',
          B: optB || 'Pilihan B',
          C: optC || 'Pilihan C',
          D: optD || 'Pilihan D',
        };
        if (optE) options.E = optE;
      }

      const correctAnswer =
        normalizeCorrectAnswerByType(qType, keyRaw || (qType === 'single_choice' ? 'A' : ''), itemCount) ||
        (qType === 'single_choice' ? 'A' : '');

      parsed.push({
        level: Math.min(3, Math.max(1, levelVal)),
        questionType: qType,
        questionText,
        options,
        correctAnswer,
        points: ptsVal,
        imageUrl: imgVal || null,
      });
    }
  }

  return parsed;
}

function expandInlineOptions(line: string): string[] {
  // Split lines such as "A. 10   B. 20" into ["A. 10", "B. 20"] when multiple option markers appear
  if (/^\s*\(?[A-F][.)]\s+/i.test(line)) {
    const parts = line.split(/\s{2,}(?=\(?[B-F][.)]\s+)/);
    if (parts.length > 1) {
      return parts.map((p) => p.trim()).filter(Boolean);
    }
  }
  return [line];
}

export function parseQuestionsFromPlainText(
  rawText: string,
  defaultLevel = 1
): ParsedDocumentQuestion[] {
  const rawLines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const lines: string[] = [];
  for (const line of rawLines) {
    lines.push(...expandInlineOptions(line));
  }

  interface RawBlock {
    questionLines: string[];
    options: Record<string, string>;
    statements: string[];
    leftItems: string[];
    correctRaw: string;
    typeRaw: string;
    levelRaw: string;
    pointsRaw: string;
    imageRaw: string;
    subSection: 'none' | 'statements' | 'leftItems';
    sawOptionsOrKey: boolean;
  }

  const createBlock = (firstLine: string): RawBlock => ({
    questionLines: firstLine ? [firstLine] : [],
    options: {},
    statements: [],
    leftItems: [],
    correctRaw: '',
    typeRaw: '',
    levelRaw: '',
    pointsRaw: '',
    imageRaw: '',
    subSection: 'none',
    sawOptionsOrKey: false,
  });

  const blocks: RawBlock[] = [];
  let current: RawBlock | null = null;
  let expectedQuestionNumber = 1;

  for (const line of lines) {
    const explicitStart = line.match(/^(?:soal|no\.?)\s*(\d+)\s*[:.)-]?\s*(.*)$/i);
    const numStart = line.match(/^(\d{1,3})\s*[.)]\s+(.+)$/);

    let isNewQuestion = false;
    let firstQuestionText = '';
    let matchedNum = 0;

    if (explicitStart) {
      matchedNum = Number(explicitStart[1]);
      firstQuestionText = explicitStart[2].trim();
      isNewQuestion = true;
    } else if (numStart) {
      matchedNum = Number(numStart[1]);
      firstQuestionText = numStart[2].trim();
      if (!current) {
        isNewQuestion = true;
      } else if (current.subSection === 'none' && (matchedNum === expectedQuestionNumber || current.sawOptionsOrKey)) {
        isNewQuestion = true;
      }
    }

    if (isNewQuestion) {
      if (current) blocks.push(current);
      current = createBlock(firstQuestionText);
      expectedQuestionNumber = matchedNum > 0 ? matchedNum + 1 : expectedQuestionNumber + 1;
      continue;
    }

    if (!current) {
      continue;
    }

    // Metadata lines
    const keyMatch = line.match(/^(?:kunci(?:\s+jawaban)?|jawaban|jaw)\s*[:=]\s*(.+)$/i);
    if (keyMatch) {
      current.correctRaw = keyMatch[1].trim();
      current.sawOptionsOrKey = true;
      current.subSection = 'none';
      continue;
    }

    const typeMatch = line.match(/^(?:jenis(?:\s+soal)?|tipe(?:\s+soal)?|questiontype)\s*[:=]\s*(.+)$/i);
    if (typeMatch) {
      current.typeRaw = typeMatch[1].trim();
      current.subSection = 'none';
      continue;
    }

    const levelMatch = line.match(/^(?:level|tingkat)\s*[:=]\s*(\d+)/i);
    if (levelMatch) {
      current.levelRaw = levelMatch[1].trim();
      continue;
    }

    const ptsMatch = line.match(/^(?:bobot|poin|skor|points?)\s*[:=]\s*([\d.,]+)/i);
    if (ptsMatch) {
      current.pointsRaw = ptsMatch[1].trim();
      continue;
    }

    const imgMatch = line.match(/^(?:gambar|image(?:\s*url)?)\s*[:=]\s*(.+)$/i);
    if (imgMatch) {
      current.imageRaw = imgMatch[1].trim();
      continue;
    }

    const stmtHeader = line.match(/^(?:pernyataan|statements?)\s*[:=]\s*(.*)$/i);
    if (stmtHeader) {
      current.subSection = 'statements';
      if (stmtHeader[1].trim()) {
        const items = stmtHeader[1]
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean);
        current.statements.push(...items);
      }
      continue;
    }

    const leftHeader = line.match(/^(?:item\s*kiri|leftitems?|premis)\s*[:=]\s*(.*)$/i);
    if (leftHeader) {
      current.subSection = 'leftItems';
      if (leftHeader[1].trim()) {
        const items = leftHeader[1]
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean);
        current.leftItems.push(...items);
      }
      continue;
    }

    const rightHeader = line.match(/^(?:pilihan\s*kanan|rightoptions?)\s*[:=]\s*(.*)$/i);
    if (rightHeader) {
      current.subSection = 'none';
      continue;
    }

    // Option lines A..F
    const optMatch = line.match(/^\(?([A-F])\s*[.)]\s+(.+)$/i);
    if (optMatch) {
      const letter = optMatch[1].toUpperCase();
      current.options[letter] = optMatch[2].trim();
      current.sawOptionsOrKey = true;
      current.subSection = 'none';
      continue;
    }

    // Sub-items for statements or leftItems
    if (current.subSection === 'statements' || current.subSection === 'leftItems') {
      const subItem = line.replace(/^(?:\d+[.)]|[-*•])\s*/, '').trim();
      if (subItem) {
        if (current.subSection === 'statements') {
          current.statements.push(subItem);
        } else {
          current.leftItems.push(subItem);
        }
        current.sawOptionsOrKey = true;
      }
      continue;
    }

    // Append continuation to last option or question text
    const optKeys = Object.keys(current.options);
    if (optKeys.length > 0 && !current.correctRaw) {
      const lastKey = optKeys[optKeys.length - 1];
      current.options[lastKey] = `${current.options[lastKey]} ${line}`.trim();
    } else if (!current.sawOptionsOrKey) {
      current.questionLines.push(line);
    }
  }

  if (current) blocks.push(current);

  const results: ParsedDocumentQuestion[] = [];

  for (const block of blocks) {
    const questionText = block.questionLines.join('\n').trim();
    if (!questionText) continue;

    const cleanKey = block.correctRaw.toUpperCase().replace(/\s+/g, '');
    let qType: QuestionType;

    if (block.typeRaw) {
      qType = normalizeQuestionType(block.typeRaw);
    } else if (block.leftItems.length >= 2) {
      qType = 'matching';
    } else if (block.statements.length >= 2 || /\d+\s*:\s*[BS]/i.test(cleanKey)) {
      qType = 'true_false_statements';
    } else if (/^[A-E](,[A-E])+$/.test(cleanKey)) {
      qType = 'multiple_choice';
    } else {
      qType = 'single_choice';
    }

    // Require at least options, statements, leftItems, or an explicit key to skip non-question headers
    const hasOptions = Object.keys(block.options).length >= 2;
    const hasSubItems = block.statements.length >= 2 || block.leftItems.length >= 2;
    if (!hasOptions && !hasSubItems && !cleanKey) continue;

    let options: QuizOptions;
    let itemCount = 0;

    if (qType === 'true_false_statements') {
      const stmts =
        block.statements.length >= 2
          ? block.statements
          : ['A', 'B', 'C', 'D', 'E'].map((k) => block.options[k]).filter(Boolean);
      const finalStmts = stmts.length >= 2 ? stmts : ['Pernyataan 1', 'Pernyataan 2'];
      options = { statements: finalStmts };
      itemCount = finalStmts.length;
    } else if (qType === 'matching') {
      const leftItems =
        block.leftItems.length >= 2 ? block.leftItems : ['Item 1', 'Item 2'];
      const rightOptions: Record<string, string> = { ...block.options };
      if (Object.keys(rightOptions).length === 0) {
        rightOptions.A = 'Pilihan A';
        rightOptions.B = 'Pilihan B';
      }
      options = { leftItems, rightOptions };
      itemCount = leftItems.length;
    } else {
      options = {
        A: block.options.A || 'Pilihan A',
        B: block.options.B || 'Pilihan B',
        C: block.options.C || 'Pilihan C',
        D: block.options.D || 'Pilihan D',
      };
      if (block.options.E) options.E = block.options.E;
    }

    const correctAnswer =
      normalizeCorrectAnswerByType(
        qType,
        cleanKey || (qType === 'single_choice' ? 'A' : ''),
        itemCount
      ) || (qType === 'single_choice' ? 'A' : '');

    const levelVal = Number(block.levelRaw) || defaultLevel;
    const ptsVal = normalizeQuestionPoints(block.pointsRaw, 10);

    results.push({
      level: Math.min(3, Math.max(1, levelVal)),
      questionType: qType,
      questionText,
      options,
      correctAnswer,
      points: ptsVal,
      imageUrl: block.imageRaw || null,
    });
  }

  return results;
}

export async function parseQuestionDocumentBuffer(
  buffer: Buffer,
  filename: string,
  defaultLevel = 1
): Promise<ParsedDocumentQuestion[]> {
  const lower = filename.toLowerCase();

  if (lower.endsWith('.docx')) {
    const htmlRes = await mammoth.convertToHtml({ buffer });
    const tableQuestions = parseDocxHtmlTables(htmlRes.value || '', defaultLevel);
    if (tableQuestions.length > 0) {
      return tableQuestions;
    }
    const textRes = await mammoth.extractRawText({ buffer });
    return parseQuestionsFromPlainText(textRes.value || '', defaultLevel);
  }

  throw new Error('Format dokumen tidak didukung untuk impor. Gunakan file Word (.docx).');
}
