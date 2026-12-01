import React, { useState } from 'react';
import {
  Bold,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Italic,
  Strikethrough,
  Underline,
} from 'lucide-react';
import MathText from './MathText.tsx';
import { hasRichOrMathSyntax } from '../lib/richText.ts';

export type LatexInsertMode =
  | 'math'
  | 'wrap_inline'
  | 'wrap_block'
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike';

interface LatexButtonItem {
  label: string;
  title: string;
  snippet: string;
  mode?: LatexInsertMode;
  isMono?: boolean;
}

const LATEX_BUTTONS: LatexButtonItem[] = [
  { label: '$...$', title: 'Rumus sebaris ($...$)', snippet: '', mode: 'wrap_inline', isMono: true },
  { label: '$$...$$', title: 'Rumus blok rata tengah ($$...$$)', snippet: '', mode: 'wrap_block', isMono: true },
  { label: 'a/b', title: 'Pecahan (\\frac{a}{b})', snippet: '\\frac{a}{b}' },
  { label: 'x²', title: 'Pangkat (x^{2})', snippet: 'x^{2}' },
  { label: 'x₁', title: 'Indeks / Subskrip (x_{1})', snippet: 'x_{1}' },
  { label: '√x', title: 'Akar kuadrat (\\sqrt{x})', snippet: '\\sqrt{x}' },
  { label: 'ⁿ√x', title: 'Akar pangkat n (\\sqrt[n]{x})', snippet: '\\sqrt[n]{x}' },
  { label: '×', title: 'Perkalian (\\times)', snippet: '\\times' },
  { label: '÷', title: 'Pembagian (\\div)', snippet: '\\div' },
  { label: '±', title: 'Plus-minus (\\pm)', snippet: '\\pm' },
  { label: '≤', title: 'Kurang dari sama dengan (\\le)', snippet: '\\le' },
  { label: '≥', title: 'Lebih dari sama dengan (\\ge)', snippet: '\\ge' },
  { label: '≠', title: 'Tidak sama dengan (\\neq)', snippet: '\\neq' },
  { label: '≈', title: 'Kira-kira (\\approx)', snippet: '\\approx' },
  { label: '°', title: 'Derajat (^\\circ)', snippet: '^\\circ' },
  { label: '∠', title: 'Sudut (\\angle)', snippet: '\\angle' },
  { label: '△', title: 'Segitiga (\\triangle)', snippet: '\\triangle' },
  { label: 'π', title: 'Pi (\\pi)', snippet: '\\pi' },
  { label: '∈', title: 'Anggota himpunan (\\in)', snippet: '\\in' },
  { label: '∪', title: 'Gabungan himpunan (\\cup)', snippet: '\\cup' },
  { label: '∩', title: 'Irisan himpunan (\\cap)', snippet: '\\cap' },
  { label: '( )', title: 'Kurung besar (\\left( x \\right))', snippet: '\\left( x \\right)' },
  {
    label: '{ Sistem',
    title: 'Sistem persamaan (\\begin{cases}...\\end{cases})',
    snippet: '\\begin{cases} x + y = 5 \\\\ x - y = 1 \\end{cases}',
  },
];

const LATEX_EXAMPLES = [
  { desc: 'Bold / Italic', raw: '**Tebal** dan *Miring*' },
  { desc: 'Underline / Coret', raw: '<u>Garis bawah</u> dan ~~Coret~~' },
  { desc: 'Rumus sebaris', raw: 'Nilai $2x + 3 = 11$' },
  { desc: 'Pecahan & Akar', raw: '$\\frac{3}{4} + \\sqrt{16}$' },
  { desc: 'Pangkat & Derajat', raw: '$x^{2} + y^{2}$ dan $90^\\circ$' },
  { desc: 'Rumus blok tengah', raw: '$$x = \\frac{-b \\pm \\sqrt{b^{2}-4ac}}{2a}$$' },
];

export function hasLatexSyntax(text: string): boolean {
  return hasRichOrMathSyntax(text);
}

function isCursorInsideMath(text: string, cursorPos: number): boolean {
  const before = text.slice(0, cursorPos);
  const blockMatches = before.match(/\$\$/g);
  if (blockMatches && blockMatches.length % 2 === 1) return true;
  const withoutBlocks = before.replace(/\$\$[\s\S]*?\$\$/g, '');
  let singleCount = 0;
  for (let i = 0; i < withoutBlocks.length; i += 1) {
    if (withoutBlocks[i] === '$' && (i === 0 || withoutBlocks[i - 1] !== '\\')) {
      singleCount += 1;
    }
  }
  if (singleCount % 2 === 1) return true;
  const lastOpenParen = before.lastIndexOf('\\(');
  const lastCloseParen = before.lastIndexOf('\\)');
  if (lastOpenParen > lastCloseParen) return true;
  const lastOpenBracket = before.lastIndexOf('\\[');
  const lastCloseBracket = before.lastIndexOf('\\]');
  if (lastOpenBracket > lastCloseBracket) return true;
  return false;
}

function applyWrapperToggle(
  currentValue: string,
  start: number,
  end: number,
  open: string,
  close: string,
  placeholder: string
): { nextValue: string; cursorStart: number; cursorEnd: number } {
  const selected = currentValue.slice(start, end);
  const isSingleStar = open === '*' && close === '*';

  // 1. Check if selection itself is wrapped by open...close
  if (
    selected.length >= open.length + close.length &&
    selected.startsWith(open) &&
    selected.endsWith(close) &&
    (!isSingleStar || (!selected.startsWith('**') && !selected.endsWith('**')))
  ) {
    const unwrapped = selected.slice(open.length, selected.length - close.length);
    const nextValue = currentValue.slice(0, start) + unwrapped + currentValue.slice(end);
    return {
      nextValue,
      cursorStart: start,
      cursorEnd: start + unwrapped.length,
    };
  }

  // 2. Check if surrounding text immediately before/after selection is open...close
  const before = currentValue.slice(0, start);
  const after = currentValue.slice(end);
  const surrounded =
    before.endsWith(open) &&
    after.startsWith(close) &&
    (!isSingleStar || (!before.endsWith('**') && !after.startsWith('**')));

  if (surrounded) {
    const nextValue =
      before.slice(0, before.length - open.length) +
      selected +
      after.slice(close.length);
    const nextStart = start - open.length;
    return {
      nextValue,
      cursorStart: nextStart,
      cursorEnd: nextStart + selected.length,
    };
  }

  // 3. Wrap selected text (or insert placeholder selected)
  const content = selected || placeholder;
  const nextValue = before + open + content + close + after;
  return {
    nextValue,
    cursorStart: start + open.length,
    cursorEnd: start + open.length + content.length,
  };
}

export function applyLatexSnippet(
  currentValue: string,
  selStart: number,
  selEnd: number,
  snippet: string,
  mode: LatexInsertMode = 'math'
): { nextValue: string; cursorStart: number; cursorEnd: number } {
  const start = Math.max(0, Math.min(selStart, currentValue.length));
  const end = Math.max(start, Math.min(selEnd, currentValue.length));
  const selected = currentValue.slice(start, end);

  if (mode === 'bold') {
    return applyWrapperToggle(currentValue, start, end, '**', '**', 'teks tebal');
  }
  if (mode === 'italic') {
    return applyWrapperToggle(currentValue, start, end, '*', '*', 'teks miring');
  }
  if (mode === 'underline') {
    return applyWrapperToggle(currentValue, start, end, '<u>', '</u>', 'garis bawah');
  }
  if (mode === 'strike') {
    return applyWrapperToggle(currentValue, start, end, '~~', '~~', 'teks coret');
  }

  let inserted = '';
  let offsetStart = 0;
  let offsetEnd = 0;

  if (mode === 'wrap_inline') {
    if (selected) {
      inserted = `$${selected}$`;
      offsetStart = 1;
      offsetEnd = 1 + selected.length;
    } else {
      inserted = '$  $';
      offsetStart = 2;
      offsetEnd = 2;
    }
  } else if (mode === 'wrap_block') {
    if (selected) {
      inserted = `$$${selected}$$`;
      offsetStart = 2;
      offsetEnd = 2 + selected.length;
    } else {
      inserted = '$$  $$';
      offsetStart = 3;
      offsetEnd = 3;
    }
  } else {
    const insideMath = isCursorInsideMath(currentValue, start);
    if (insideMath) {
      const prevChar = start > 0 ? currentValue[start - 1] : '';
      const prefix = prevChar && !/[\s$({[]/.test(prevChar) ? ' ' : '';
      inserted = `${prefix}${snippet}`;
      offsetStart = inserted.length;
      offsetEnd = inserted.length;
    } else {
      const prevChar = start > 0 ? currentValue[start - 1] : '';
      const nextChar = end < currentValue.length ? currentValue[end] : '';
      const lead = prevChar && !/\s/.test(prevChar) ? ' ' : '';
      const trail = nextChar && !/\s/.test(nextChar) ? ' ' : '';
      inserted = `${lead}$${snippet}$${trail}`;
      offsetStart = lead.length + 1;
      offsetEnd = lead.length + 1 + snippet.length;
    }
  }

  const nextValue = currentValue.slice(0, start) + inserted + currentValue.slice(end);
  return {
    nextValue,
    cursorStart: start + offsetStart,
    cursorEnd: start + offsetEnd,
  };
}

interface LatexHelperBarProps {
  activeFieldLabel: string;
  onInsert: (snippet: string, mode?: LatexInsertMode) => void;
}

export default function LatexHelperBar({
  activeFieldLabel,
  onInsert,
}: LatexHelperBarProps) {
  const [showGuide, setShowGuide] = useState(false);

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/90 p-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px]">
          <span className="font-bold uppercase tracking-wide text-slate-700">
            Format Teks &amp; LaTeX
          </span>
          <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-medium text-blue-800">
            Target: {activeFieldLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowGuide((prev) => !prev)}
          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
        >
          <HelpCircle className="h-3 w-3 text-blue-700" />
          <span>Panduan</span>
          {showGuide ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
      </div>

      {/* Text Formatting + Math LaTeX Toolbar */}
      <div className="flex flex-wrap items-center gap-1">
        <div className="flex items-center gap-1 pr-1.5 mr-1 border-r border-slate-300">
          <button
            type="button"
            title="Bold / Tebal (**teks** · Ctrl+B)"
            aria-label="Bold"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onInsert('', 'bold')}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-800 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 transition-colors"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Italic / Miring (*teks* · Ctrl+I)"
            aria-label="Italic"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onInsert('', 'italic')}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-800 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 transition-colors"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Underline / Garis Bawah (<u>teks</u> · Ctrl+U)"
            aria-label="Underline"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onInsert('', 'underline')}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-800 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 transition-colors"
          >
            <Underline className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Strikethrough / Coret (~~teks~~)"
            aria-label="Strikethrough"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onInsert('', 'strike')}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-800 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 transition-colors"
          >
            <Strikethrough className="h-3.5 w-3.5" />
          </button>
        </div>

        {LATEX_BUTTONS.map((btn) => (
          <button
            key={btn.label}
            type="button"
            title={btn.title}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onInsert(btn.snippet, btn.mode || 'math')}
            className={`rounded border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-800 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 transition-colors ${
              btn.isMono ? 'font-mono text-[11px]' : ''
            }`}
          >
            {btn.label}
          </button>
        ))}
      </div>

      {showGuide && (
        <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs space-y-2">
          <p className="text-slate-600 leading-relaxed">
            Blok teks lalu klik tombol <strong>B</strong>, <em>I</em>, <u>U</u>, <s>S</s> (atau{' '}
            <code className="rounded bg-slate-100 px-1 font-mono text-slate-900">Ctrl+B/I/U</code>). Untuk rumus matematika, gunakan{' '}
            <code className="rounded bg-slate-100 px-1 font-mono text-slate-900">$...$</code> atau{' '}
            <code className="rounded bg-slate-100 px-1 font-mono text-slate-900">$$...$$</code>. Mendukung <strong>Teks Soal</strong>, <strong>Pilihan Jawaban</strong>, <strong>Pernyataan</strong>, dan <strong>Menjodohkan</strong>.
          </p>
          <div className="divide-y divide-slate-100 rounded border border-slate-100">
            {LATEX_EXAMPLES.map((ex) => (
              <div
                key={ex.desc}
                className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 px-2.5 py-1.5 items-center"
              >
                <span className="sm:col-span-3 font-medium text-slate-600">{ex.desc}</span>
                <code className="sm:col-span-5 font-mono text-[11px] text-slate-700 break-all">
                  {ex.raw}
                </code>
                <div className="sm:col-span-4 text-slate-900">
                  <MathText text={ex.raw} className="text-xs" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
