import * as XLSX from 'xlsx';
import {
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas-pro';
import katex from 'katex';
import { parseRichMathText, type RichNode } from './richText.ts';
import { getProxyImageUrl, isExternalHttpUrl, normalizeQuestionImageUrl } from './imageUrl.ts';
import { extractFirestoreMediaId, loadQuestionMediaDataUrl } from './firestoreQuizStore.ts';
import {
  QUESTION_TYPE_SHORT_LABELS,
  isAnswerCorrect,
  isQuestionAnswered,
  normalizeCorrectAnswerByType,
  normalizeQuestionPoints,
  normalizeQuestionType,
} from './questionHelpers.ts';
import { latexStringToWordRuns, latexToPlainText } from './latexToReadable.ts';
import type {
  ParticipantRecord,
  QuestionFull,
  QuestionType,
  QuizOptions,
  ResultRow,
} from '../types.ts';

export function getParticipantAnswerForQuestion(
  row: ResultRow,
  question: QuestionFull
): string {
  const answersByLevel = row.levelAnswers || {};
  if (row.assessmentMode === 'exam') {
    const direct = answersByLevel['1']?.[question.id];
    if (direct !== undefined) return direct;
  } else {
    const direct = answersByLevel[String(question.level)]?.[question.id];
    if (direct !== undefined) return direct;
  }
  for (const lvKey of Object.keys(answersByLevel)) {
    const fallback = answersByLevel[lvKey]?.[question.id];
    if (fallback !== undefined) return fallback;
  }
  return '';
}

export function buildResultsWorkbook(
  results: ResultRow[],
  questions: QuestionFull[] = []
): XLSX.WorkBook {
  const formatIdentityInfo = (r: ResultRow) => {
    const submitted = Boolean(r.identitySubmitted);
    const workModeLabel = !submitted
      ? '-'
      : r.workMode === 'group'
      ? 'Kelompok'
      : 'Individu';
    const classLabel = submitted && r.studentClass ? r.studentClass : '-';
    const members = r.identityMembers || [];
    const membersNameLabel =
      submitted && members.length > 0
        ? members.map((m) => m.name).join(', ')
        : r.name;
    const absenLabel =
      submitted && members.length > 0
        ? members.map((m) => String(m.absen)).join(', ')
        : '-';
    return { workModeLabel, classLabel, membersNameLabel, absenLabel };
  };

  const summaryRows = results.map((r, index) => {
    const idInfo = formatIdentityInfo(r);
    const baseRow: Record<string, string | number> = {
      No: index + 1,
      Username: r.loginId,
      'Nama Akun': r.name,
      'Mode Kerja': idInfo.workModeLabel,
      Kelas: idInfo.classLabel,
      'Nama Lengkap (Identitas)': idInfo.membersNameLabel,
      'Nomor Urut': idInfo.absenLabel,
      Kuis: r.quizTitle,
      Mode: r.assessmentMode === 'exam' ? 'Mode Ujian' : 'Mode Level',
      'Level Saat Ini': r.assessmentMode === 'exam' ? 'Ujian' : r.currentLevel,
      Status:
        r.status === 'completed'
          ? 'Selesai'
          : r.status === 'stopped_at_level'
          ? 'Terhenti di Level'
          : 'Sedang Mengerjakan',
      'Skor Level 1': r.levelScores['1'] ?? 0,
      'Skor Level 2': r.levelScores['2'] ?? 0,
      'Skor Level 3': r.levelScores['3'] ?? 0,
      'Total Skor': r.totalScore,
      'Pengulangan L1': r.levelRetries?.['1'] ?? 0,
      'Pengulangan L2': r.levelRetries?.['2'] ?? 0,
      'Pengulangan L3': r.levelRetries?.['3'] ?? 0,
      'Jumlah Pelanggaran': r.violations,
      'Catatan Pelanggaran': r.lastViolationReason || '-',
      'Terakhir Diperbarui': new Date(r.updatedAt).toLocaleString('id-ID'),
    };

    questions.forEach((q, qIdx) => {
      const ans = getParticipantAnswerForQuestion(r, q);
      const answered = isQuestionAnswered(q, ans);
      const colLabel =
        r.assessmentMode === 'exam'
          ? `S${qIdx + 1} [Kunci: ${q.correctAnswer}]`
          : `L${q.level}-S${qIdx + 1} [Kunci: ${q.correctAnswer}]`;
      baseRow[colLabel] = answered ? ans : '-';
    });

    return baseRow;
  });

  const workbook = XLSX.utils.book_new();
  const summarySheet = XLSX.utils.json_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(workbook, summarySheet, 'Hasil & Jawaban');

  if (questions.length > 0) {
    const detailRows: Array<Record<string, string | number>> = [];
    let detailNo = 1;

    for (const r of results) {
      const idInfo = formatIdentityInfo(r);
      questions.forEach((q, qIdx) => {
        const ans = getParticipantAnswerForQuestion(r, q);
        const answered = isQuestionAnswered(q, ans);
        const correct = answered && isAnswerCorrect(q, ans);
        detailRows.push({
          No: detailNo,
          Username: r.loginId,
          'Mode Kerja': idInfo.workModeLabel,
          Kelas: idInfo.classLabel,
          'Nama Lengkap (Identitas)': idInfo.membersNameLabel,
          'Nomor Urut': idInfo.absenLabel,
          Level: r.assessmentMode === 'exam' ? 'Ujian' : q.level,
          'No Soal': qIdx + 1,
          'Jenis Soal': QUESTION_TYPE_SHORT_LABELS[q.questionType],
          Pertanyaan: q.questionText,
          'Jawaban Siswa': answered ? ans : '-',
          'Kunci Jawaban': q.correctAnswer,
          'Poin Diperoleh': correct ? q.points : 0,
          'Bobot Soal': q.points,
        });
        detailNo += 1;
      });
    }

    const detailSheet = XLSX.utils.json_to_sheet(detailRows);
    XLSX.utils.book_append_sheet(workbook, detailSheet, 'Detail Jawaban Siswa');

    const itemAnalysisRows = questions.map((q, qIdx) => {
      let correctCount = 0;
      let wrongCount = 0;
      let blankCount = 0;

      for (const r of results) {
        const ans = getParticipantAnswerForQuestion(r, q);
        if (!isQuestionAnswered(q, ans)) {
          blankCount += 1;
        } else if (isAnswerCorrect(q, ans)) {
          correctCount += 1;
        } else {
          wrongCount += 1;
        }
      }

      const total = results.length;
      const pct = total > 0 ? Math.round((correctCount / total) * 100) : 0;

      return {
        'No Soal': qIdx + 1,
        Level: q.level,
        'Jenis Soal': QUESTION_TYPE_SHORT_LABELS[q.questionType],
        Pertanyaan: q.questionText,
        'Kunci Jawaban': q.correctAnswer,
        Bobot: q.points,
        'Total Peserta': total,
        'Menjawab Benar': correctCount,
        'Menjawab Salah': wrongCount,
        'Tidak Dijawab': blankCount,
        'Ketuntasan (%)': pct,
      };
    });

    const analysisSheet = XLSX.utils.json_to_sheet(itemAnalysisRows);
    XLSX.utils.book_append_sheet(workbook, analysisSheet, 'Analisis Butir Soal');
  }

  return workbook;
}

export function buildResultsExcelBlob(
  results: ResultRow[],
  questions: QuestionFull[] = []
): Blob {
  const workbook = buildResultsWorkbook(results, questions);
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function exportResultsToExcel(
  results: ResultRow[],
  questions: QuestionFull[] = [],
  filename = 'hasil-kuis-peserta.xlsx'
) {
  const workbook = buildResultsWorkbook(results, questions);
  XLSX.writeFile(workbook, filename);
}

export function exportParticipantsToExcel(
  participants: ParticipantRecord[],
  quizTitle = 'Peserta'
) {
  const rows = participants.map((p, index) => ({
    No: index + 1,
    Username: p.loginId,
    Password: p.password,
    'Nama Peserta': p.name,
    'Paket Soal': p.quizTitle || quizTitle || '-',
  }));

  const safeName = quizTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30);
  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Akun Peserta');
  XLSX.writeFile(workbook, `akun-peserta-${safeName || 'kuis'}.xlsx`);
}

export function downloadQuestionTemplate() {
  const sampleRows = [
    {
      Level: 1,
      QuestionType: 'single_choice',
      QuestionText: 'Jika $3x - 7 = 11$, berapakah nilai $x$?',
      LeftItems: '',
      OptionA: '$4$',
      OptionB: '$5$',
      OptionC: '$6$',
      OptionD: '$7$',
      OptionE: '$8$',
      CorrectAnswer: 'C',
      Points: 10,
      ImageUrl: '',
    },
    {
      Level: 1,
      QuestionType: 'multiple_choice',
      QuestionText: 'Manakah di antara bilangan berikut yang merupakan bilangan prima?',
      LeftItems: '',
      OptionA: '2',
      OptionB: '4',
      OptionC: '5',
      OptionD: '9',
      OptionE: '11',
      CorrectAnswer: 'A,C,E',
      Points: 15,
      ImageUrl: '',
    },
    {
      Level: 2,
      QuestionType: 'true_false_statements',
      QuestionText: 'Tentukan Benar (B) atau Salah (S) untuk setiap pernyataan mengenai segitiga siku-siku berikut:',
      LeftItems: '',
      OptionA: 'Jumlah ketiga sudut dalam segitiga adalah $180^\\circ$',
      OptionB: 'Sisi miring selalu merupakan sisi terpendek',
      OptionC: 'Berlaku rumus Pythagoras $a^2 + b^2 = c^2$',
      OptionD: '',
      OptionE: '',
      CorrectAnswer: '1:B,2:S,3:B',
      Points: 15,
      ImageUrl: '',
    },
    {
      Level: 2,
      QuestionType: 'matching',
      QuestionText: 'Jodohkan ekspresi aljabar di kolom kiri dengan hasil penyederhanaan yang tepat di kolom kanan:',
      LeftItems: '$2x + 3x$ | $4(x - 1)$ | $x^2 - 9$',
      OptionA: '$(x - 3)(x + 3)$',
      OptionB: '$5x$',
      OptionC: '$4x - 4$',
      OptionD: '$6x$',
      OptionE: '',
      CorrectAnswer: '1:B,2:C,3:A',
      Points: 20,
      ImageUrl: '',
    },
  ];

  const worksheet = XLSX.utils.json_to_sheet(sampleRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Template Soal');
  XLSX.writeFile(workbook, 'template-impor-soal-kuis.xlsx');
}

export type QuestionExportFormat = 'xlsx' | 'csv' | 'docx' | 'pdf';

function sanitizeFilenameSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30) || 'kuis';
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildQuestionSpreadsheetRows(questions: QuestionFull[]) {
  return questions.map((q) => {
    const isTF = q.questionType === 'true_false_statements';
    const isMatch = q.questionType === 'matching';
    const statements = isTF ? q.options.statements || [] : [];
    const rightOpts = isMatch ? q.options.rightOptions || {} : {};

    return {
      Level: q.level,
      QuestionType: q.questionType,
      QuestionText: q.questionText,
      QuestionTextAfter: q.questionTextAfter || '',
      LeftItems: isMatch ? (q.options.leftItems || []).join(' | ') : '',
      Statements: isTF ? statements.join(' | ') : '',
      OptionA: isMatch ? rightOpts.A || '' : isTF ? statements[0] || '' : q.options.A || '',
      OptionB: isMatch ? rightOpts.B || '' : isTF ? statements[1] || '' : q.options.B || '',
      OptionC: isMatch ? rightOpts.C || '' : isTF ? statements[2] || '' : q.options.C || '',
      OptionD: isMatch ? rightOpts.D || '' : isTF ? statements[3] || '' : q.options.D || '',
      OptionE: isMatch ? rightOpts.E || '' : isTF ? statements[4] || '' : q.options.E || '',
      OptionF: isMatch ? rightOpts.F || '' : '',
      CorrectAnswer: q.correctAnswer,
      Points: q.points,
      ImageUrl: q.imageUrl || '',
    };
  });
}

function buildQuestionFallbackLines(q: QuestionFull, index: number): string[] {
  const lines: string[] = [`${index + 1}. ${latexToPlainText(q.questionText)}`];
  if (q.questionTextAfter?.trim()) {
    lines.push(`   ${latexToPlainText(q.questionTextAfter)}`);
  }

  if (q.questionType === 'true_false_statements') {
    lines.push('  Tentukan Benar atau Salah:');
    (q.options.statements || []).forEach((stmt, idx) => {
      lines.push(`   ${idx + 1}. ${latexToPlainText(stmt)}   [  ] Benar   [  ] Salah`);
    });
  } else if (q.questionType === 'matching') {
    lines.push('  Pasangkan item kiri dengan pilihan kanan:');
    (q.options.leftItems || []).forEach((leftText, idx) => {
      lines.push(`   ${idx + 1}. ${latexToPlainText(leftText)}   ( ... )`);
    });
    lines.push('  Pilihan Kanan:');
    Object.entries(q.options.rightOptions || {}).forEach(([k, val]) => {
      if (val) lines.push(`   ${k}. ${latexToPlainText(val)}`);
    });
  } else {
    if (q.questionType === 'multiple_choice') {
      lines.push('  (Pilih lebih dari satu jawaban yang benar)');
    }
    (['A', 'B', 'C', 'D', 'E'] as const).forEach((k) => {
      const val = q.options[k];
      if (val) {
        const prefix = q.questionType === 'multiple_choice' ? '[ ] ' : '';
        lines.push(`  ${prefix}${k}. ${latexToPlainText(val)}`);
      }
    });
  }

  return lines;
}

export function buildQuestionsExcelBlob(questions: QuestionFull[]): Blob {
  const rows = buildQuestionSpreadsheetRows(questions);
  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Bank Soal');
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function exportQuestionsToExcel(questions: QuestionFull[], quizTitle = 'Bank Soal') {
  const rows = buildQuestionSpreadsheetRows(questions);
  const safeName = sanitizeFilenameSlug(quizTitle);
  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Bank Soal');
  XLSX.writeFile(workbook, `bank-soal-${safeName}.xlsx`);
}

export function exportQuestionsToCsv(questions: QuestionFull[], quizTitle = 'Bank Soal') {
  const rows = buildQuestionSpreadsheetRows(questions);
  const safeName = sanitizeFilenameSlug(quizTitle);
  const worksheet = XLSX.utils.json_to_sheet(rows);
  const csvContent = XLSX.utils.sheet_to_csv(worksheet);
  const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, `bank-soal-${safeName}.csv`);
}

async function fetchImageForWord(
  url: string
): Promise<{ data: Uint8Array; type: 'png' | 'jpg' | 'gif' | 'bmp'; width: number; height: number } | null> {
  try {
    const mediaDataUrl = extractFirestoreMediaId(url)
      ? await loadQuestionMediaDataUrl(url)
      : null;
    const normalized = mediaDataUrl || normalizeQuestionImageUrl(url);
    if (!normalized) return null;

    let res: Response | null = null;
    try {
      const directRes = await fetch(normalized);
      if (directRes.ok) res = directRes;
    } catch {
      res = null;
    }

    if (!res && isExternalHttpUrl(normalized)) {
      const proxyRes = await fetch(getProxyImageUrl(normalized));
      if (proxyRes.ok) res = proxyRes;
    }

    if (!res) return null;
    const blob = await res.blob();
    const mime = blob.type.toLowerCase();
    const imgType: 'png' | 'jpg' | 'gif' | 'bmp' = mime.includes('png')
      ? 'png'
      : mime.includes('gif')
      ? 'gif'
      : mime.includes('bmp')
      ? 'bmp'
      : 'jpg';

    const dims = await new Promise<{ width: number; height: number }>((resolve) => {
      const objUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const ratio = img.naturalWidth > 0 ? img.naturalHeight / img.naturalWidth : 0.6;
        const targetW = Math.min(340, img.naturalWidth || 340);
        const targetH = Math.max(60, Math.round(targetW * ratio));
        URL.revokeObjectURL(objUrl);
        resolve({ width: targetW, height: targetH });
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        resolve({ width: 300, height: 180 });
      };
      img.src = objUrl;
    });

    const buf = new Uint8Array(await blob.arrayBuffer());
    return { data: buf, type: imgType, width: dims.width, height: dims.height };
  } catch {
    return null;
  }
}

const WORD_CELL_BORDERS = {
  top: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
  left: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
  right: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
};

export async function exportQuestionsToWord(
  questions: QuestionFull[],
  quizTitle = 'Bank Soal'
) {
  const safeName = sanitizeFilenameSlug(quizTitle);
  const children: Array<Paragraph | Table> = [
    new Paragraph({
      text: quizTitle || 'Lembar Soal Asesmen',
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 80 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `Total ${questions.length} Soal`,
          italics: true,
          color: '475569',
          size: 20,
        }),
      ],
      spacing: { after: 280 },
    }),
  ];

  for (let idx = 0; idx < questions.length; idx += 1) {
    const q = questions[idx];

    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: `${idx + 1}. `, bold: true, size: 22, color: '0F172A' }),
          ...latexStringToWordRuns(q.questionText, { size: 22, color: '0F172A' }),
        ],
        spacing: { before: 120, after: 100 },
      })
    );

    if (q.imageUrl) {
      const imgData = await fetchImageForWord(q.imageUrl);
      if (imgData) {
        children.push(
          new Paragraph({
            children: [
              new ImageRun({
                type: imgData.type,
                data: imgData.data,
                transformation: { width: imgData.width, height: imgData.height },
              }),
            ],
            spacing: { after: 100 },
          })
        );
      }
    }

    if (q.questionTextAfter?.trim()) {
      children.push(
        new Paragraph({
          children: latexStringToWordRuns(q.questionTextAfter, { size: 22, color: '0F172A' }),
          indent: { left: 260 },
          spacing: { after: 100 },
        })
      );
    }

    if (q.questionType === 'single_choice' || q.questionType === 'multiple_choice') {
      if (q.questionType === 'multiple_choice') {
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: 'Pilih lebih dari satu jawaban yang benar.',
                italics: true,
                color: '1D4ED8',
                size: 19,
              }),
            ],
            indent: { left: 320 },
            spacing: { after: 60 },
          })
        );
      }

      (['A', 'B', 'C', 'D', 'E'] as const).forEach((key) => {
        const val = q.options[key];
        if (!val) return;
        const prefix = q.questionType === 'multiple_choice' ? `☐  ${key}. ` : `${key}. `;
        children.push(
          new Paragraph({
            children: [
              new TextRun({ text: prefix, bold: true, size: 21, color: '334155' }),
              ...latexStringToWordRuns(val, { size: 21, color: '0F172A' }),
            ],
            indent: { left: 360 },
            spacing: { after: 60 },
          })
        );
      });
    } else if (q.questionType === 'true_false_statements') {
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: 'Tentukan Benar atau Salah untuk setiap pernyataan berikut.',
              italics: true,
              color: '1D4ED8',
              size: 19,
            }),
          ],
          indent: { left: 320 },
          spacing: { after: 80 },
        })
      );

      const rows = [
        new TableRow({
          children: [
            new TableCell({
              width: { size: 8, type: WidthType.PERCENTAGE },
              borders: WORD_CELL_BORDERS,
              children: [new Paragraph({ children: [new TextRun({ text: 'No', bold: true, size: 19 })] })],
            }),
            new TableCell({
              width: { size: 64, type: WidthType.PERCENTAGE },
              borders: WORD_CELL_BORDERS,
              children: [new Paragraph({ children: [new TextRun({ text: 'Pernyataan', bold: true, size: 19 })] })],
            }),
            new TableCell({
              width: { size: 14, type: WidthType.PERCENTAGE },
              borders: WORD_CELL_BORDERS,
              children: [new Paragraph({ children: [new TextRun({ text: 'Benar', bold: true, size: 19 })] })],
            }),
            new TableCell({
              width: { size: 14, type: WidthType.PERCENTAGE },
              borders: WORD_CELL_BORDERS,
              children: [new Paragraph({ children: [new TextRun({ text: 'Salah', bold: true, size: 19 })] })],
            }),
          ],
        }),
        ...(q.options.statements || []).map(
          (stmt, sIdx) =>
            new TableRow({
              children: [
                new TableCell({
                  borders: WORD_CELL_BORDERS,
                  children: [new Paragraph({ children: [new TextRun({ text: `${sIdx + 1}.`, size: 20 })] })],
                }),
                new TableCell({
                  borders: WORD_CELL_BORDERS,
                  children: [new Paragraph({ children: latexStringToWordRuns(stmt, { size: 20 }) })],
                }),
                new TableCell({
                  borders: WORD_CELL_BORDERS,
                  children: [new Paragraph({ children: [new TextRun({ text: '☐ Benar', size: 19 })] })],
                }),
                new TableCell({
                  borders: WORD_CELL_BORDERS,
                  children: [new Paragraph({ children: [new TextRun({ text: '☐ Salah', size: 19 })] })],
                }),
              ],
            })
        ),
      ];

      children.push(
        new Table({
          width: { size: 95, type: WidthType.PERCENTAGE },
          rows,
        })
      );
    } else if (q.questionType === 'matching') {
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: 'Pilih huruf pasangan (A, B, C, ...) yang sesuai untuk setiap item berikut.',
              italics: true,
              color: '1D4ED8',
              size: 19,
            }),
          ],
          indent: { left: 320 },
          spacing: { after: 80 },
        })
      );

      const leftList = q.options.leftItems || [];
      const rightList = Object.entries(q.options.rightOptions || {});
      const rowCount = Math.max(leftList.length, rightList.length);

      const rows = [
        new TableRow({
          children: [
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              borders: WORD_CELL_BORDERS,
              children: [new Paragraph({ children: [new TextRun({ text: 'Item Pertanyaan', bold: true, size: 19 })] })],
            }),
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              borders: WORD_CELL_BORDERS,
              children: [new Paragraph({ children: [new TextRun({ text: 'Pilihan Pasangan', bold: true, size: 19 })] })],
            }),
          ],
        }),
      ];

      for (let r = 0; r < rowCount; r += 1) {
        const leftText = leftList[r];
        const rightPair = rightList[r];
        rows.push(
          new TableRow({
            children: [
              new TableCell({
                borders: WORD_CELL_BORDERS,
                children: [
                  new Paragraph({
                    children: leftText
                      ? [
                          new TextRun({ text: `${r + 1}. `, bold: true, size: 20 }),
                          ...latexStringToWordRuns(leftText, { size: 20 }),
                          new TextRun({ text: '   ( ___ )', color: '64748B', size: 19 }),
                        ]
                      : [new TextRun({ text: '' })],
                  }),
                ],
              }),
              new TableCell({
                borders: WORD_CELL_BORDERS,
                children: [
                  new Paragraph({
                    children: rightPair
                      ? [
                          new TextRun({ text: `${rightPair[0]}. `, bold: true, size: 20, color: '1D4ED8' }),
                          ...latexStringToWordRuns(rightPair[1], { size: 20 }),
                        ]
                      : [new TextRun({ text: '' })],
                  }),
                ],
              }),
            ],
          })
        );
      }

      children.push(
        new Table({
          width: { size: 95, type: WidthType.PERCENTAGE },
          rows,
        })
      );
    }

    children.push(new Paragraph({ text: '', spacing: { after: 120 } }));
  }

  // Separate Answer Key page at the end
  children.push(new Paragraph({ children: [new PageBreak()] }));
  children.push(
    new Paragraph({
      text: 'Kunci Jawaban & Bobot Penilaian',
      heading: HeadingLevel.HEADING_2,
      spacing: { after: 160 },
    })
  );

  const keyTableRows = [
    new TableRow({
      children: ['No', 'Level', 'Jenis Soal', 'Kunci Jawaban', 'Bobot'].map(
        (label) =>
          new TableCell({
            borders: WORD_CELL_BORDERS,
            children: [new Paragraph({ children: [new TextRun({ text: label, bold: true, size: 19 })] })],
          })
      ),
    }),
    ...questions.map(
      (q, idx) =>
        new TableRow({
          children: [
            String(idx + 1),
            `Level ${q.level}`,
            QUESTION_TYPE_SHORT_LABELS[q.questionType],
            q.correctAnswer,
            `${q.points} poin`,
          ].map(
            (cellText, cIdx) =>
              new TableCell({
                borders: WORD_CELL_BORDERS,
                children: [
                  new Paragraph({
                    children: [
                      new TextRun({
                        text: cellText,
                        bold: cIdx === 3,
                        size: 19,
                      }),
                    ],
                  }),
                ],
              })
          ),
        })
    ),
  ];

  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: keyTableRows,
    })
  );

  const doc = new Document({
    sections: [{ children }],
  });

  const blob = await Packer.toBlob(doc);
  triggerBlobDownload(blob, `bank-soal-${safeName}.docx`);
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\n/g, '<br/>');
}

function renderRichNodeToHtml(node: RichNode): string {
  switch (node.type) {
    case 'text':
      return escapeHtmlText(node.content);
    case 'math':
      try {
        const rendered = katex.renderToString(node.content, {
          displayMode: node.displayMode,
          throwOnError: false,
          strict: false,
        });
        return node.displayMode
          ? `<div style="margin:6px 0;">${rendered}</div>`
          : `<span style="display:inline-block;vertical-align:baseline;">${rendered}</span>`;
      } catch {
        return escapeHtmlText(node.content);
      }
    case 'bold':
      return `<strong>${node.children.map(renderRichNodeToHtml).join('')}</strong>`;
    case 'italic':
      return `<em>${node.children.map(renderRichNodeToHtml).join('')}</em>`;
    case 'underline':
      return `<u>${node.children.map(renderRichNodeToHtml).join('')}</u>`;
    case 'strike':
      return `<s>${node.children.map(renderRichNodeToHtml).join('')}</s>`;
  }
}

function renderLatexToHtmlString(input: string): string {
  if (!input) return '';
  return parseRichMathText(input).map(renderRichNodeToHtml).join('');
}

function buildPrintableQuestionHtml(q: QuestionFull, idx: number, total: number): string {
  const normalizedImg = normalizeQuestionImageUrl(q.imageUrl);
  const printableImgSrc =
    normalizedImg && isExternalHttpUrl(normalizedImg)
      ? getProxyImageUrl(normalizedImg)
      : normalizedImg;
  const imageHtml = printableImgSrc
    ? `<div style="margin:10px 0 14px 0;padding:8px;border:1px solid #e2e8f0;border-radius:8px;text-align:center;background:#ffffff;">
         <img src="${escapeHtmlText(printableImgSrc)}" style="max-height:220px;max-width:100%;object-fit:contain;margin:0 auto;display:block;" />
       </div>`
    : '';

  let bodyHtml = '';

  if (q.questionType === 'single_choice') {
    const items = (['A', 'B', 'C', 'D', 'E'] as const)
      .filter((k) => Boolean(q.options[k]))
      .map(
        (k) => `
        <div style="display:flex;align-items:flex-start;gap:12px;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px;background:#ffffff;margin-bottom:8px;">
          <span style="display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:6px;background:#f1f5f9;color:#334155;font-family:monospace;font-size:12px;font-weight:700;flex-shrink:0;">${k}</span>
          <div style="font-size:14px;line-height:1.55;color:#1e293b;padding-top:2px;">${renderLatexToHtmlString(q.options[k] || '')}</div>
        </div>`
      )
      .join('');
    bodyHtml = `<div>${items}</div>`;
  } else if (q.questionType === 'multiple_choice') {
    const items = (['A', 'B', 'C', 'D', 'E'] as const)
      .filter((k) => Boolean(q.options[k]))
      .map(
        (k) => `
        <div style="display:flex;align-items:flex-start;gap:12px;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px;background:#ffffff;margin-bottom:8px;">
          <span style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:5px;border:1.5px solid #94a3b8;background:#ffffff;color:#334155;font-family:monospace;font-size:12px;font-weight:700;flex-shrink:0;">${k}</span>
          <div style="font-size:14px;line-height:1.55;color:#1e293b;padding-top:1px;">${renderLatexToHtmlString(q.options[k] || '')}</div>
        </div>`
      )
      .join('');
    bodyHtml = `
      <div style="font-size:12px;font-weight:600;color:#1d4ed8;margin-bottom:8px;">Pilih lebih dari satu jawaban yang benar.</div>
      <div>${items}</div>
    `;
  } else if (q.questionType === 'true_false_statements') {
    const rows = (q.options.statements || [])
      .map(
        (stmt, sIdx) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;padding:10px 14px;${
          sIdx > 0 ? 'border-top:1px solid #e2e8f0;' : ''
        }">
          <div style="display:flex;align-items:flex-start;gap:8px;font-size:14px;line-height:1.5;color:#1e293b;">
            <span style="font-family:monospace;font-size:12px;font-weight:700;color:#64748b;margin-top:2px;">${sIdx + 1}.</span>
            <div>${renderLatexToHtmlString(stmt)}</div>
          </div>
          <div style="display:flex;gap:8px;flex-shrink:0;">
            <span style="border:1px solid #cbd5e1;border-radius:6px;padding:4px 12px;font-size:12px;font-weight:600;color:#334155;background:#ffffff;">Benar</span>
            <span style="border:1px solid #cbd5e1;border-radius:6px;padding:4px 12px;font-size:12px;font-weight:600;color:#334155;background:#ffffff;">Salah</span>
          </div>
        </div>`
      )
      .join('');
    bodyHtml = `
      <div style="font-size:12px;font-weight:600;color:#1d4ed8;margin-bottom:8px;">Tentukan Benar atau Salah untuk setiap pernyataan berikut.</div>
      <div style="border:1px solid #e2e8f0;border-radius:10px;background:#ffffff;overflow:hidden;">${rows}</div>
    `;
  } else if (q.questionType === 'matching') {
    const rightEntries = Object.entries(q.options.rightOptions || {})
      .map(
        ([rKey, rVal]) => `
        <div style="display:flex;align-items:flex-start;gap:8px;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;background:#ffffff;font-size:13px;color:#1e293b;">
          <span style="font-family:monospace;font-weight:700;color:#1d4ed8;">${rKey}.</span>
          <div>${renderLatexToHtmlString(rVal)}</div>
        </div>`
      )
      .join('');

    const leftRows = (q.options.leftItems || [])
      .map(
        (leftText, lIdx) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;${
          lIdx > 0 ? 'border-top:1px solid #e2e8f0;' : ''
        }">
          <div style="display:flex;align-items:flex-start;gap:8px;font-size:14px;color:#1e293b;">
            <span style="font-family:monospace;font-size:12px;font-weight:700;color:#64748b;margin-top:2px;">${lIdx + 1}.</span>
            <div>${renderLatexToHtmlString(leftText)}</div>
          </div>
          <span style="font-family:monospace;font-size:12px;color:#64748b;border:1px solid #cbd5e1;border-radius:6px;padding:4px 10px;flex-shrink:0;">Pasangan: ( ___ )</span>
        </div>`
      )
      .join('');

    bodyHtml = `
      <div style="font-size:12px;font-weight:600;color:#1d4ed8;margin-bottom:8px;">Pilih huruf pasangan yang sesuai untuk setiap item di sebelah kiri.</div>
      <div style="border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;padding:10px 12px;margin-bottom:10px;">
        <div style="font-size:11px;font-weight:700;color:#475569;margin-bottom:6px;">Pilihan Pasangan (Kolom Kanan):</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">${rightEntries}</div>
      </div>
      <div style="border:1px solid #e2e8f0;border-radius:10px;background:#ffffff;overflow:hidden;">${leftRows}</div>
    `;
  }

  return `
    <div style="border:1px solid #cbd5e1;border-radius:12px;background:#ffffff;padding:18px 20px;">
      <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #f1f5f9;padding-bottom:8px;margin-bottom:12px;font-size:12px;color:#64748b;">
        <span>Soal ${idx + 1} dari ${total} &middot; <strong style="color:#1d4ed8;">${escapeHtmlText(
    QUESTION_TYPE_SHORT_LABELS[q.questionType]
  )}</strong></span>
        <span style="font-family:monospace;">Level ${q.level} &middot; Bobot: ${q.points} poin</span>
      </div>
      <div style="font-size:15px;font-weight:500;line-height:1.65;color:#0f172a;margin-bottom:14px;">
        ${renderLatexToHtmlString(q.questionText)}
      </div>
      ${imageHtml}
      ${
        q.questionTextAfter?.trim()
          ? `<div style="font-size:15px;font-weight:500;line-height:1.65;color:#0f172a;margin-bottom:14px;">${renderLatexToHtmlString(
              q.questionTextAfter
            )}</div>`
          : ''
      }
      ${bodyHtml}
    </div>
  `;
}

function exportQuestionsToPdfFallback(questions: QuestionFull[], quizTitle: string, safeName: string) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const maxWidth = pageWidth - margin * 2;
  let y = margin;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - margin) {
      doc.addPage();
      y = margin;
    }
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  (doc.splitTextToSize(quizTitle || 'Lembar Soal Asesmen', maxWidth) as string[]).forEach((tl) => {
    ensureSpace(7);
    doc.text(tl, margin, y);
    y += 6.5;
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  ensureSpace(6);
  doc.text(`Total ${questions.length} Soal`, margin, y);
  y += 8;

  questions.forEach((q, idx) => {
    const lines = buildQuestionFallbackLines(q, idx);
    lines.forEach((rawLine, lineIdx) => {
      doc.setFont('helvetica', lineIdx === 0 ? 'bold' : 'normal');
      doc.setFontSize(10.5);
      doc.setTextColor(15, 23, 42);
      const wrapped = doc.splitTextToSize(rawLine, maxWidth) as string[];
      wrapped.forEach((wl) => {
        ensureSpace(5.5);
        doc.text(wl, margin, y);
        y += 5;
      });
    });
    y += 4;
  });

  doc.addPage();
  y = margin;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('Kunci Jawaban & Bobot', margin, y);
  y += 8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  questions.forEach((q, idx) => {
    ensureSpace(6);
    doc.text(
      `No. ${idx + 1} (Level ${q.level} | ${QUESTION_TYPE_SHORT_LABELS[q.questionType]}) : ${q.correctAnswer} [${q.points} poin]`,
      margin,
      y
    );
    y += 5.5;
  });

  doc.save(`bank-soal-${safeName}.pdf`);
}

export async function exportQuestionsToPdf(questions: QuestionFull[], quizTitle = 'Bank Soal') {
  const safeName = sanitizeFilenameSlug(quizTitle);
  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-99999px';
  host.style.top = '0';
  host.style.width = '760px';
  host.style.backgroundColor = '#ffffff';
  host.style.color = '#0f172a';
  host.style.fontFamily = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  host.style.padding = '12px';

  const blockElements: HTMLElement[] = [];

  const headerEl = document.createElement('div');
  headerEl.style.padding = '14px 18px';
  headerEl.style.border = '1px solid #cbd5e1';
  headerEl.style.borderRadius = '12px';
  headerEl.style.backgroundColor = '#f8fafc';
  headerEl.innerHTML = `
    <div style="font-size:20px;font-weight:700;color:#0f172a;">${escapeHtmlText(
      quizTitle || 'Lembar Soal Asesmen'
    )}</div>
    <div style="margin-top:4px;font-size:12px;color:#475569;">Total ${questions.length} Soal &middot; Tampilan Lembar Pengerjaan</div>
  `;
  host.appendChild(headerEl);
  blockElements.push(headerEl);

  const resolvedQuestions = await Promise.all(
    questions.map(async (q) => {
      if (q.imageUrl && extractFirestoreMediaId(q.imageUrl)) {
        const dataUrl = await loadQuestionMediaDataUrl(q.imageUrl);
        return { ...q, imageUrl: dataUrl || null };
      }
      return q;
    })
  );

  resolvedQuestions.forEach((q, idx) => {
    const wrapper = document.createElement('div');
    wrapper.style.marginTop = '12px';
    wrapper.innerHTML = buildPrintableQuestionHtml(q, idx, resolvedQuestions.length);
    host.appendChild(wrapper);
    blockElements.push(wrapper);
  });

  const keyBlock = document.createElement('div');
  keyBlock.style.marginTop = '16px';
  keyBlock.style.border = '1px solid #cbd5e1';
  keyBlock.style.borderRadius = '12px';
  keyBlock.style.padding = '16px';
  keyBlock.style.backgroundColor = '#ffffff';
  const keyRows = questions
    .map(
      (q, idx) => `
      <tr style="border-top:1px solid #e2e8f0;">
        <td style="padding:7px 10px;font-family:monospace;font-size:12px;">${idx + 1}</td>
        <td style="padding:7px 10px;font-size:12px;">Level ${q.level}</td>
        <td style="padding:7px 10px;font-size:12px;">${escapeHtmlText(QUESTION_TYPE_SHORT_LABELS[q.questionType])}</td>
        <td style="padding:7px 10px;font-family:monospace;font-size:12px;font-weight:700;color:#047857;">${escapeHtmlText(q.correctAnswer)}</td>
        <td style="padding:7px 10px;font-family:monospace;font-size:12px;text-align:right;">${q.points} poin</td>
      </tr>`
    )
    .join('');

  keyBlock.innerHTML = `
    <div style="font-size:15px;font-weight:700;color:#0f172a;margin-bottom:10px;">Kunci Jawaban &amp; Bobot Penilaian</div>
    <table style="width:100%;border-collapse:collapse;text-align:left;border:1px solid #e2e8f0;">
      <thead>
        <tr style="background:#f8fafc;font-size:12px;color:#475569;">
          <th style="padding:8px 10px;">No</th>
          <th style="padding:8px 10px;">Level</th>
          <th style="padding:8px 10px;">Jenis Soal</th>
          <th style="padding:8px 10px;">Kunci</th>
          <th style="padding:8px 10px;text-align:right;">Bobot</th>
        </tr>
      </thead>
      <tbody>${keyRows}</tbody>
    </table>
  `;
  host.appendChild(keyBlock);
  blockElements.push(keyBlock);

  document.body.appendChild(host);

  try {
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }

    const imgs = Array.from(host.querySelectorAll('img'));
    await Promise.all(
      imgs.map(
        (img) =>
          new Promise<void>((resolve) => {
            if (img.complete) {
              resolve();
              return;
            }
            const timer = window.setTimeout(resolve, 3000);
            img.onload = () => {
              window.clearTimeout(timer);
              resolve();
            };
            img.onerror = () => {
              window.clearTimeout(timer);
              resolve();
            };
          })
      )
    );

    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 12;
    const contentWidthMm = pageWidth - margin * 2;
    let y = margin;

    for (let i = 0; i < blockElements.length; i += 1) {
      const el = blockElements[i];
      const isKeySection = i === blockElements.length - 1;
      const canvas = await html2canvas(el, {
        scale: 2,
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false,
      });

      const imgWidthMm = contentWidthMm;
      const imgHeightMm = (canvas.height * imgWidthMm) / canvas.width;

      if (isKeySection && y > margin) {
        doc.addPage();
        y = margin;
      } else if (y + imgHeightMm > pageHeight - margin && y > margin) {
        doc.addPage();
        y = margin;
      }

      const dataUrl = canvas.toDataURL('image/png');
      doc.addImage(dataUrl, 'PNG', margin, y, imgWidthMm, imgHeightMm);
      y += imgHeightMm + 3;
    }

    doc.save(`bank-soal-${safeName}.pdf`);
  } catch {
    exportQuestionsToPdfFallback(questions, quizTitle, safeName);
  } finally {
    document.body.removeChild(host);
  }
}

export async function exportQuestions(
  questions: QuestionFull[],
  format: QuestionExportFormat,
  quizTitle = 'Bank Soal'
) {
  if (format === 'xlsx') {
    exportQuestionsToExcel(questions, quizTitle);
  } else if (format === 'csv') {
    exportQuestionsToCsv(questions, quizTitle);
  } else if (format === 'docx') {
    await exportQuestionsToWord(questions, quizTitle);
  } else if (format === 'pdf') {
    await exportQuestionsToPdf(questions, quizTitle);
  }
}

export interface ImportedQuestionRow {
  level: number;
  questionType: QuestionType;
  questionText: string;
  questionTextAfter?: string | null;
  options: QuizOptions;
  correctAnswer: string;
  points: number;
  imageUrl?: string | null;
}

export async function parseQuestionFile(file: File): Promise<ImportedQuestionRow[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  const normalized: ImportedQuestionRow[] = [];

  for (const row of rawRows) {
    const getField = (keys: string[]): string => {
      for (const k of keys) {
        for (const rowKey of Object.keys(row)) {
          if (rowKey.trim().toLowerCase() === k.toLowerCase()) {
            return String(row[rowKey] ?? '').trim();
          }
        }
      }
      return '';
    };

    const questionText = getField(['QuestionText', 'Pertanyaan', 'Soal', 'question_text']);
    if (!questionText) continue;
    const questionTextAfter = getField([
      'QuestionTextAfter',
      'PertanyaanLanjutan',
      'TeksSetelahGambar',
      'question_text_after',
    ]);

    const qType = normalizeQuestionType(
      getField(['QuestionType', 'JenisSoal', 'Jenis', 'Tipe', 'question_type'])
    );
    const optA = getField(['OptionA', 'OpsiA', 'A', 'option_a']);
    const optB = getField(['OptionB', 'OpsiB', 'B', 'option_b']);
    const optC = getField(['OptionC', 'OpsiC', 'C', 'option_c']);
    const optD = getField(['OptionD', 'OpsiD', 'D', 'option_d']);
    const optE = getField(['OptionE', 'OpsiE', 'E', 'option_e']);
    const optF = getField(['OptionF', 'OpsiF', 'F', 'option_f']);
    const statementsRaw = getField(['Statements', 'Pernyataan', 'statements']);
    const leftItemsRaw = getField(['LeftItems', 'ItemKiri', 'Premis', 'left_items']);

    const levelVal = Number(getField(['Level', 'Tingkat', 'level'])) || 1;
    const pointsVal = normalizeQuestionPoints(getField(['Points', 'Bobot', 'Poin', 'points']), 10);
    const correctRaw = getField(['CorrectAnswer', 'Kunci', 'Jawaban', 'correct_answer']).toUpperCase();
    const imageUrl = getField(['ImageUrl', 'Gambar', 'image_url']);

    let options: QuizOptions;
    let itemCount = 0;

    if (qType === 'true_false_statements') {
      const statements = statementsRaw
        ? statementsRaw
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean)
        : [optA, optB, optC, optD, optE].filter(Boolean);
      const finalStatements =
        statements.length >= 2 ? statements : ['Pernyataan 1', 'Pernyataan 2'];
      options = { statements: finalStatements };
      itemCount = finalStatements.length;
    } else if (qType === 'matching') {
      const leftItems = leftItemsRaw
        ? leftItemsRaw
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean)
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

    const correctAnswer = normalizeCorrectAnswerByType(
      qType,
      correctRaw || (qType === 'single_choice' ? 'A' : ''),
      itemCount
    );

    normalized.push({
      level: Math.min(3, Math.max(1, levelVal)),
      questionType: qType,
      questionText,
      questionTextAfter: questionTextAfter || null,
      options,
      correctAnswer: correctAnswer || (qType === 'single_choice' ? 'A' : ''),
      points: pointsVal,
      imageUrl: imageUrl || null,
    });
  }

  return normalized;
}

export function downloadParticipantTemplate() {
  const sampleRows = [
    {
      LoginId: 'SISWA-101',
      Password: 'PASS101',
      Nama: 'Andi Wijaya',
    },
    {
      LoginId: 'SISWA-102',
      Password: 'PASS102',
      Nama: 'Siti Nurhaliza',
    },
  ];

  const worksheet = XLSX.utils.json_to_sheet(sampleRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Template Peserta');
  XLSX.writeFile(workbook, 'template-impor-akun-peserta.xlsx');
}

export interface ImportedParticipantRow {
  loginId: string;
  password: string;
  name: string;
}

export async function parseParticipantFile(file: File): Promise<ImportedParticipantRow[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  const normalized: ImportedParticipantRow[] = [];

  for (const row of rawRows) {
    const getField = (keys: string[]): string => {
      for (const k of keys) {
        for (const rowKey of Object.keys(row)) {
          if (rowKey.trim().toLowerCase() === k.toLowerCase()) {
            return String(row[rowKey] ?? '').trim();
          }
        }
      }
      return '';
    };

    const loginId = getField(['Username', 'NISN', 'LoginId', 'ID Peserta', 'ID', 'login_id']).toUpperCase();
    const password = getField(['Password', 'Kata Sandi', 'Pass', 'password']);
    const name = getField(['Nama', 'Nama Lengkap', 'Nama Peserta', 'Name', 'name']);

    if (!loginId || !password) continue;

    normalized.push({
      loginId,
      password,
      name: name || `Peserta ${loginId}`,
    });
  }

  return normalized;
}

