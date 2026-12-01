import { TextRun } from 'docx';

const LATEX_SYMBOLS: Array<[RegExp, string]> = [
  [/\\infty/g, '∞'],
  [/\\perp/g, '⊥'],
  [/\\parallel/g, '∥'],
  [/\\angle/g, '∠'],
  [/\\triangle/g, '△'],
  [/\\circ/g, '°'],
  [/\\times/g, '×'],
  [/\\cdot/g, '·'],
  [/\\div/g, '÷'],
  [/\\pm/g, '±'],
  [/\\mp/g, '∓'],
  [/\\leq|\\le/g, '≤'],
  [/\\geq|\\ge/g, '≥'],
  [/\\neq|\\ne/g, '≠'],
  [/\\approx/g, '≈'],
  [/\\equiv/g, '≡'],
  [/\\propto/g, '∝'],
  [/\\rightarrow|\\to/g, '→'],
  [/\\leftarrow/g, '←'],
  [/\\leftrightarrow/g, '↔'],
  [/\\Rightarrow/g, '⇒'],
  [/\\Leftarrow/g, '⇐'],
  [/\\Leftrightarrow/g, '⇔'],
  [/\\in(?![a-zA-Z])/g, '∈'],
  [/\\notin(?![a-zA-Z])/g, '∉'],
  [/\\subset(?![a-zA-Z])/g, '⊂'],
  [/\\subseteq(?![a-zA-Z])/g, '⊆'],
  [/\\cup(?![a-zA-Z])/g, '∪'],
  [/\\cap(?![a-zA-Z])/g, '∩'],
  [/\\emptyset(?![a-zA-Z])/g, '∅'],
  [/\\forall(?![a-zA-Z])/g, '∀'],
  [/\\exists(?![a-zA-Z])/g, '∃'],
  [/\\int(?![a-zA-Z])/g, '∫'],
  [/\\sum(?![a-zA-Z])/g, '∑'],
  [/\\prod(?![a-zA-Z])/g, '∏'],
  [/\\sqrt(?![a-zA-Z])/g, '√'],
  [/\\pi(?![a-zA-Z])/g, 'π'],
  [/\\alpha(?![a-zA-Z])/g, 'α'],
  [/\\beta(?![a-zA-Z])/g, 'β'],
  [/\\gamma(?![a-zA-Z])/g, 'γ'],
  [/\\delta(?![a-zA-Z])/g, 'δ'],
  [/\\Delta(?![a-zA-Z])/g, 'Δ'],
  [/\\theta(?![a-zA-Z])/g, 'θ'],
  [/\\lambda(?![a-zA-Z])/g, 'λ'],
  [/\\mu(?![a-zA-Z])/g, 'μ'],
  [/\\sigma(?![a-zA-Z])/g, 'σ'],
  [/\\omega(?![a-zA-Z])/g, 'ω'],
  [/\\Omega(?![a-zA-Z])/g, 'Ω'],
  [/\\sin(?![a-zA-Z])/g, 'sin'],
  [/\\cos(?![a-zA-Z])/g, 'cos'],
  [/\\tan(?![a-zA-Z])/g, 'tan'],
  [/\\cot(?![a-zA-Z])/g, 'cot'],
  [/\\sec(?![a-zA-Z])/g, 'sec'],
  [/\\csc(?![a-zA-Z])/g, 'csc'],
  [/\\log(?![a-zA-Z])/g, 'log'],
  [/\\ln(?![a-zA-Z])/g, 'ln'],
  [/\\lim(?![a-zA-Z])/g, 'lim'],
  [/\\dots|\\cdots|\\ldots/g, '...'],
  [/\\left\s*\(/g, '('],
  [/\\right\s*\)/g, ')'],
  [/\\left\s*\[/g, '['],
  [/\\right\s*\]/g, ']'],
  [/\\left\s*\{/g, '{'],
  [/\\right\s*\}/g, '}'],
  [/\\left\s*\|/g, '|'],
  [/\\right\s*\|/g, '|'],
  [/\\,|\\;|\\:|\\!/g, ' '],
  [/\\quad|\\qquad/g, '  '],
];

function extractBalancedGroup(str: string, startIdx: number): { content: string; endIdx: number } | null {
  if (str[startIdx] !== '{') return null;
  let depth = 0;
  for (let i = startIdx; i < str.length; i += 1) {
    if (str[i] === '{') depth += 1;
    else if (str[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return { content: str.slice(startIdx + 1, i), endIdx: i };
      }
    }
  }
  return null;
}

function replaceLatexCommandWithArg(
  input: string,
  commandRegex: RegExp,
  argCount: 1 | 2,
  formatter: (...args: string[]) => string
): string {
  let result = input;
  let safety = 0;
  while (safety < 40) {
    safety += 1;
    const match = commandRegex.exec(result);
    if (!match) break;
    const cmdStart = match.index;
    let cursor = cmdStart + match[0].length;
    while (cursor < result.length && /\s/.test(result[cursor])) cursor += 1;

    const args: string[] = [];
    let valid = true;
    for (let a = 0; a < argCount; a += 1) {
      while (cursor < result.length && /\s/.test(result[cursor])) cursor += 1;
      const grp = extractBalancedGroup(result, cursor);
      if (!grp) {
        valid = false;
        break;
      }
      args.push(grp.content);
      cursor = grp.endIdx + 1;
    }

    if (!valid) break;
    const replacement = formatter(...args);
    result = result.slice(0, cmdStart) + replacement + result.slice(cursor);
  }
  return result;
}

function needsFractionParens(expr: string): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return false;
  return /[+\-*/\s]/.test(trimmed) && !(/^\(.*\)$/.test(trimmed));
}

function preprocessLatexExpression(expr: string): string {
  let out = expr.trim();

  // Replace matrix environments e.g. \begin{pmatrix} 2 & 1 \\ 5 & 3 \end{pmatrix}
  out = out.replace(
    /\\begin\{(?:p|b|v|V)?matrix\}([\s\S]*?)\\end\{(?:p|b|v|V)?matrix\}/g,
    (_m, body: string) => {
      const rows = body
        .split(/\\\\/)
        .map((r) =>
          r
            .split('&')
            .map((cell) => cell.trim())
            .filter(Boolean)
            .join('  ')
        )
        .filter(Boolean);
      return `[ ${rows.join(' ; ')} ]`;
    }
  );

  // Replace \text{...}, \mathrm{...}, \mathbf{...}
  out = replaceLatexCommandWithArg(out, /\\(?:text|mathrm|mathbf|mathit|operatorname)/, 1, (a) => a);

  // Replace \frac{a}{b} / \dfrac{a}{b}
  out = replaceLatexCommandWithArg(out, /\\(?:d|t)?frac/, 2, (num, den) => {
    const cleanNum = preprocessLatexExpression(num);
    const cleanDen = preprocessLatexExpression(den);
    const left = needsFractionParens(cleanNum) ? `(${cleanNum})` : cleanNum;
    const right = needsFractionParens(cleanDen) ? `(${cleanDen})` : cleanDen;
    return `${left}/${right}`;
  });

  // Replace \sqrt{x}
  out = replaceLatexCommandWithArg(out, /\\sqrt/, 1, (inner) => `√(${preprocessLatexExpression(inner)})`);

  // Replace LaTeX symbol commands
  for (const [pattern, replacement] of LATEX_SYMBOLS) {
    out = out.replace(pattern, replacement);
  }

  // Replace ^{\circ} or ^\circ before general superscripts
  out = out.replace(/\^\s*\{?\s*°\s*\}?/g, '°');

  // Remove stray backslash before spaces/braces
  out = out.replace(/\\([{}])/g, '$1');
  out = out.replace(/\s{2,}/g, ' ').trim();

  return out;
}

interface TextSegment {
  type: 'text' | 'math';
  content: string;
}

function splitLatexSegments(input: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const regex = /(\$\$[\s\S]+?\$\$|\$(?:\\.|[^$\n])+?\$)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', content: input.slice(lastIndex, match.index) });
    }
    const token = match[0];
    const inner =
      token.startsWith('$$') && token.endsWith('$$')
        ? token.slice(2, -2)
        : token.slice(1, -1);
    segments.push({ type: 'math', content: inner });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push({ type: 'text', content: input.slice(lastIndex) });
  }

  return segments;
}

interface ScriptPiece {
  text: string;
  superScript?: boolean;
  subScript?: boolean;
}

function parseMathScripts(mathStr: string): ScriptPiece[] {
  const pieces: ScriptPiece[] = [];
  let buffer = '';
  let i = 0;

  const flush = () => {
    if (buffer) {
      pieces.push({ text: buffer });
      buffer = '';
    }
  };

  while (i < mathStr.length) {
    const ch = mathStr[i];
    if ((ch === '^' || ch === '_') && i + 1 < mathStr.length) {
      const isSuper = ch === '^';
      let nextIdx = i + 1;
      while (nextIdx < mathStr.length && mathStr[nextIdx] === ' ') nextIdx += 1;

      if (mathStr[nextIdx] === '{') {
        const grp = extractBalancedGroup(mathStr, nextIdx);
        if (grp) {
          flush();
          pieces.push({
            text: grp.content,
            superScript: isSuper,
            subScript: !isSuper,
          });
          i = grp.endIdx + 1;
          continue;
        }
      } else if (nextIdx < mathStr.length) {
        flush();
        pieces.push({
          text: mathStr[nextIdx],
          superScript: isSuper,
          subScript: !isSuper,
        });
        i = nextIdx + 1;
        continue;
      }
    }
    buffer += ch;
    i += 1;
  }

  flush();
  return pieces;
}

export interface WordRunStyle {
  bold?: boolean;
  italics?: boolean;
  color?: string;
  size?: number;
}

export function latexStringToWordRuns(
  input: string,
  style: WordRunStyle = {}
): TextRun[] {
  if (!input) return [new TextRun({ text: '', ...style })];
  const segments = splitLatexSegments(input);
  const runs: TextRun[] = [];

  for (const seg of segments) {
    if (seg.type === 'text') {
      if (seg.content) {
        runs.push(new TextRun({ text: seg.content, ...style }));
      }
      continue;
    }

    const cleaned = preprocessLatexExpression(seg.content);
    const scriptPieces = parseMathScripts(cleaned);
    for (const piece of scriptPieces) {
      runs.push(
        new TextRun({
          text: piece.text,
          ...style,
          superScript: piece.superScript,
          subScript: piece.subScript,
        })
      );
    }
  }

  return runs.length > 0 ? runs : [new TextRun({ text: input, ...style })];
}

const UNICODE_SUPERSCRIPTS: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
};

const UNICODE_SUBSCRIPTS: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
};

function toUnicodeScript(text: string, map: Record<string, string>, fallbackPrefix: string): string {
  const chars = [...text];
  if (chars.every((c) => c in map)) {
    return chars.map((c) => map[c]).join('');
  }
  return `${fallbackPrefix}${text.length > 1 ? `(${text})` : text}`;
}

export function latexToPlainText(input: string): string {
  if (!input) return '';
  const segments = splitLatexSegments(input);
  return segments
    .map((seg) => {
      if (seg.type === 'text') return seg.content;
      const cleaned = preprocessLatexExpression(seg.content);
      const pieces = parseMathScripts(cleaned);
      return pieces
        .map((p) => {
          if (p.superScript) return toUnicodeScript(p.text, UNICODE_SUPERSCRIPTS, '^');
          if (p.subScript) return toUnicodeScript(p.text, UNICODE_SUBSCRIPTS, '_');
          return p.text;
        })
        .join('');
    })
    .join('');
}
