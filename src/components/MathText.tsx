import React, { useMemo } from 'react';
import katex from 'katex';
import { parseRichMathText, type RichNode } from '../lib/richText.ts';

interface MathTextProps {
  text: string;
  className?: string;
}

function renderRichNode(node: RichNode, key: React.Key): React.ReactNode {
  switch (node.type) {
    case 'text':
      return (
        <span key={key} className="whitespace-pre-wrap">
          {node.content}
        </span>
      );
    case 'math': {
      try {
        const html = katex.renderToString(node.content, {
          displayMode: node.displayMode,
          throwOnError: false,
          strict: false,
        });
        if (node.displayMode) {
          return (
            <div
              key={key}
              className="my-2 overflow-x-auto"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        }
        return (
          <span
            key={key}
            className="inline-block align-baseline"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      } catch {
        return (
          <span key={key} className="whitespace-pre-wrap">
            {node.content}
          </span>
        );
      }
    }
    case 'bold':
      return (
        <strong key={key} className="font-bold">
          {node.children.map((child, idx) => renderRichNode(child, idx))}
        </strong>
      );
    case 'italic':
      return (
        <em key={key} className="italic">
          {node.children.map((child, idx) => renderRichNode(child, idx))}
        </em>
      );
    case 'underline':
      return (
        <span key={key} className="underline decoration-current underline-offset-2">
          {node.children.map((child, idx) => renderRichNode(child, idx))}
        </span>
      );
    case 'strike':
      return (
        <span key={key} className="line-through decoration-current">
          {node.children.map((child, idx) => renderRichNode(child, idx))}
        </span>
      );
  }
}

export default function MathText({ text, className = '' }: MathTextProps) {
  const nodes = useMemo(() => {
    if (!text) return [];
    return parseRichMathText(text);
  }, [text]);

  return (
    <div className={`leading-relaxed break-words ${className}`}>
      {nodes.map((node, idx) => renderRichNode(node, idx))}
    </div>
  );
}
