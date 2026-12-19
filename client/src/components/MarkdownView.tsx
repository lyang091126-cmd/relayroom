import React from 'react';
import { CopyButton } from './CopyButton';

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  // Matches `code`, **bold**, [REDACTED_*], and @mentions
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\[REDACTED_[A-Z_]+\]|@[\u4e00-\u9fa5A-Za-z0-9_.-]+)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="font-mono-code rounded px-1.5 py-0.5 text-[0.85em]"
          style={{ backgroundColor: 'var(--bg-code)', border: '1px solid var(--border-hairline)' }}
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold" style={{ color: 'var(--text-primary)' }}>
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('[REDACTED_')) {
      parts.push(
        <span
          key={key++}
          className="font-mono-code inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium"
          style={{
            backgroundColor: 'var(--emerald-bg)',
            color: 'var(--emerald-fg)',
            border: '1px solid var(--emerald-border)',
          }}
        >
          {token}
        </span>
      );
    } else if (token.startsWith('@')) {
      parts.push(
        <span
          key={key++}
          className="rounded px-1 py-0.5 font-medium"
          style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)' }}
        >
          {token}
        </span>
      );
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

interface MarkdownViewProps {
  content: string;
  className?: string;
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({ content, className = '' }) => {
  if (!content) return null;

  // Split by fenced code blocks first
  const segments = content.split(/(```[\s\S]*?```)/g);

  return (
    <div className={`space-y-2 text-[14px] leading-[1.65] break-words ${className}`}>
      {segments.map((seg, idx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const inner = seg.slice(3, -3);
          const firstNl = inner.indexOf('\n');
          const lang = firstNl > -1 ? inner.slice(0, firstNl).trim() : '';
          const code = firstNl > -1 ? inner.slice(firstNl + 1).replace(/\n$/, '') : inner.trim();
          return (
            <div
              key={idx}
              className="overflow-hidden rounded-lg"
              style={{ backgroundColor: 'var(--bg-code)', border: '1px solid var(--border-hairline)' }}
            >
              <div
                className="flex items-center justify-between px-3 py-1.5 text-[11px]"
                style={{
                  borderBottom: '1px solid var(--border-hairline)',
                  color: 'var(--text-tertiary)',
                }}
              >
                <span className="font-mono-code uppercase">{lang || 'code'}</span>
                <CopyButton text={code} label="复制" className="btn-ghost !px-1.5 !py-0.5" />
              </div>
              <pre className="font-mono-code m-0 overflow-x-auto p-3 text-[12.5px] leading-relaxed">
                <code>{code}</code>
              </pre>
            </div>
          );
        }

        const lines = seg.split('\n');
        const blocks: React.ReactNode[] = [];
        let listItems: string[] = [];

        const flushList = (keyBase: string) => {
          if (listItems.length === 0) return;
          blocks.push(
            <ul key={keyBase} className="my-1 list-disc space-y-1 pl-5">
              {listItems.map((item, i) => (
                <li key={i}>{renderInline(item)}</li>
              ))}
            </ul>
          );
          listItems = [];
        };

        lines.forEach((line, lIdx) => {
          const trimmed = line.trim();
          if (!trimmed) {
            flushList(`${idx}-l-${lIdx}`);
            return;
          }
          if (/^[-*]\s+/.test(trimmed)) {
            listItems.push(trimmed.replace(/^[-*]\s+/, ''));
            return;
          }
          flushList(`${idx}-l-${lIdx}`);

          if (trimmed.startsWith('### ')) {
            blocks.push(
              <h4 key={`${idx}-${lIdx}`} className="mt-2 text-sm font-semibold tracking-tight">
                {renderInline(trimmed.slice(4))}
              </h4>
            );
          } else if (trimmed.startsWith('## ')) {
            blocks.push(
              <h3 key={`${idx}-${lIdx}`} className="mt-2.5 text-[15px] font-semibold tracking-tight">
                {renderInline(trimmed.slice(3))}
              </h3>
            );
          } else if (trimmed.startsWith('# ')) {
            blocks.push(
              <h2 key={`${idx}-${lIdx}`} className="mt-2 text-base font-semibold tracking-tight">
                {renderInline(trimmed.slice(2))}
              </h2>
            );
          } else if (trimmed === '---') {
            blocks.push(
              <hr
                key={`${idx}-${lIdx}`}
                className="my-2 border-0 border-t"
                style={{ borderColor: 'var(--border-hairline)' }}
              />
            );
          } else {
            blocks.push(
              <p key={`${idx}-${lIdx}`} className="m-0">
                {renderInline(line)}
              </p>
            );
          }
        });
        flushList(`${idx}-end`);
        return <React.Fragment key={idx}>{blocks}</React.Fragment>;
      })}
    </div>
  );
};
