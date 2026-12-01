export type RichNode =
  | { type: 'text'; content: string }
  | { type: 'math'; displayMode: boolean; content: string }
  | { type: 'bold'; children: RichNode[] }
  | { type: 'italic'; children: RichNode[] }
  | { type: 'underline'; children: RichNode[] }
  | { type: 'strike'; children: RichNode[] };

interface MathToken {
  displayMode: boolean;
  content: string;
}

const MATH_REGEX = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?:\\.|[^$\n])+?\$)/g;
const SENTINEL_REGEX = /\uE000M(\d+)\uE001/g;

function expandSentinels(text: string, mathTokens: MathToken[]): RichNode[] {
  if (!text) return [];
  const nodes: RichNode[] = [];
  SENTINEL_REGEX.lastIndex = 0;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = SENTINEL_REGEX.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push({ type: 'text', content: text.slice(lastIdx, match.index) });
    }
    const token = mathTokens[Number(match[1])];
    if (token) {
      nodes.push({ type: 'math', displayMode: token.displayMode, content: token.content });
    }
    lastIdx = SENTINEL_REGEX.lastIndex;
  }

  if (lastIdx < text.length) {
    nodes.push({ type: 'text', content: text.slice(lastIdx) });
  }
  return nodes;
}

function findClosingDoubleDelimiter(str: string, fromIdx: number, delim: string): number {
  let idx = fromIdx;
  while (idx < str.length) {
    const found = str.indexOf(delim, idx);
    if (found === -1) return -1;
    // Skip triple+ run start if inner would be empty, or step to the end of run so ***a*** works cleanly
    if (delim === '**' && str[found + 2] === '*') {
      // e.g. ***bold italic***: let the inner * close first, so closing ** is at found + 1
      return found + 1;
    }
    if (found > fromIdx && !/\s/.test(str[found - 1])) {
      return found;
    }
    idx = found + delim.length;
  }
  return -1;
}

function findClosingSingleItalic(str: string, fromIdx: number): number {
  let idx = fromIdx;
  while (idx < str.length) {
    if (str[idx] === '\n' && str[idx + 1] === '\n') return -1;
    if (str[idx] === '*') {
      // Skip ** runs when scanning for single *
      if (str[idx + 1] === '*') {
        idx += 2;
        continue;
      }
      if (idx > fromIdx && !/\s/.test(str[idx - 1])) {
        return idx;
      }
    }
    idx += 1;
  }
  return -1;
}

const TAG_MAP: Array<{ open: RegExp; closeTag: string; type: 'bold' | 'italic' | 'underline' | 'strike' }> = [
  { open: /^<(b|strong)>/i, closeTag: 'b', type: 'bold' },
  { open: /^<(i|em)>/i, closeTag: 'i', type: 'italic' },
  { open: /^<u>/i, closeTag: 'u', type: 'underline' },
  { open: /^<(s|del)>/i, closeTag: 's', type: 'strike' },
];

function parseFormatting(str: string, mathTokens: MathToken[]): RichNode[] {
  const result: RichNode[] = [];
  let plainStart = 0;
  let i = 0;

  const flushPlain = (endIdx: number) => {
    if (endIdx > plainStart) {
      result.push(...expandSentinels(str.slice(plainStart, endIdx), mathTokens));
    }
  };

  while (i < str.length) {
    // 1. Bold **...**
    if (str.startsWith('**', i) && i + 2 < str.length && !/\s/.test(str[i + 2])) {
      const closeIdx = findClosingDoubleDelimiter(str, i + 2, '**');
      if (closeIdx !== -1) {
        flushPlain(i);
        result.push({
          type: 'bold',
          children: parseFormatting(str.slice(i + 2, closeIdx), mathTokens),
        });
        i = closeIdx + 2;
        plainStart = i;
        continue;
      }
    }

    // 2. Strikethrough ~~...~~
    if (str.startsWith('~~', i) && i + 2 < str.length && !/\s/.test(str[i + 2])) {
      const closeIdx = findClosingDoubleDelimiter(str, i + 2, '~~');
      if (closeIdx !== -1) {
        flushPlain(i);
        result.push({
          type: 'strike',
          children: parseFormatting(str.slice(i + 2, closeIdx), mathTokens),
        });
        i = closeIdx + 2;
        plainStart = i;
        continue;
      }
    }

    // 3. Italic *...* (single asterisk only)
    if (
      str[i] === '*' &&
      str[i + 1] !== '*' &&
      i + 1 < str.length &&
      !/\s/.test(str[i + 1])
    ) {
      const closeIdx = findClosingSingleItalic(str, i + 1);
      if (closeIdx !== -1) {
        flushPlain(i);
        result.push({
          type: 'italic',
          children: parseFormatting(str.slice(i + 1, closeIdx), mathTokens),
        });
        i = closeIdx + 1;
        plainStart = i;
        continue;
      }
    }

    // 4. Inline formatting tags: <u>...</u>, <b>...</b>, <strong>...</strong>, <i>...</i>, <em>...</em>, <s>...</s>, <del>...</del>
    if (str[i] === '<') {
      let matchedTag = false;
      const sliceFromI = str.slice(i);
      for (const spec of TAG_MAP) {
        const openMatch = spec.open.exec(sliceFromI);
        if (openMatch) {
          const tagName = openMatch[1] || spec.closeTag;
          const closeRe = new RegExp(`</${tagName}>`, 'i');
          const afterOpenIdx = i + openMatch[0].length;
          const closeMatch = closeRe.exec(str.slice(afterOpenIdx));
          if (closeMatch) {
            const inner = str.slice(afterOpenIdx, afterOpenIdx + closeMatch.index);
            flushPlain(i);
            result.push({
              type: spec.type,
              children: parseFormatting(inner, mathTokens),
            });
            i = afterOpenIdx + closeMatch.index + closeMatch[0].length;
            plainStart = i;
            matchedTag = true;
            break;
          }
        }
      }
      if (matchedTag) continue;
    }

    i += 1;
  }

  flushPlain(str.length);
  return result;
}

export function parseRichMathText(input: string): RichNode[] {
  if (!input) return [];
  const mathTokens: MathToken[] = [];
  const cleanInput = input.replace(/\uE000|\uE001/g, '');
  MATH_REGEX.lastIndex = 0;

  const tokenized = cleanInput.replace(MATH_REGEX, (token) => {
    const isBlock =
      (token.startsWith('$$') && token.endsWith('$$')) ||
      (token.startsWith('\\[') && token.endsWith('\\]'));
    const sliceOffset = isBlock || token.startsWith('\\(') ? 2 : 1;
    const content = token.slice(sliceOffset, -sliceOffset).trim();
    const idx = mathTokens.length;
    mathTokens.push({ displayMode: isBlock, content });
    return `\uE000M${idx}\uE001`;
  });

  return parseFormatting(tokenized, mathTokens);
}

export function hasRichOrMathSyntax(input: string): boolean {
  if (!input) return false;
  const nodes = parseRichMathText(input);
  return !(nodes.length === 1 && nodes[0].type === 'text');
}
