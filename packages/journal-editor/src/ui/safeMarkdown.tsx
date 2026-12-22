import React from "react";

const SAFE_LINK_PROTOCOL = /^(?:https?:|mailto:|#)/i;

export function sanitizeLinkUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Block javascript:, data:, vbscript:, file:, and protocol-relative URLs.
  if (trimmed.startsWith("//")) return undefined;
  if (!SAFE_LINK_PROTOCOL.test(trimmed)) return undefined;
  return trimmed;
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Match inline code, bold, or Markdown links; raw HTML stays literal text.
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[([^\]]+)\]\(([^)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const full = match[0];
    if (full.startsWith("`")) {
      nodes.push(<code key={`${keyPrefix}-c-${tokenIdx}`}>{full.slice(1, -1)}</code>);
    } else if (full.startsWith("**")) {
      nodes.push(<strong key={`${keyPrefix}-b-${tokenIdx}`}>{full.slice(2, -2)}</strong>);
    } else {
      const label = match[2];
      const href = sanitizeLinkUrl(match[3]);
      if (href) {
        nodes.push(
          <a key={`${keyPrefix}-a-${tokenIdx}`} href={href} target="_blank" rel="noopener noreferrer">
            {label}
          </a>,
        );
      } else {
        nodes.push(<span key={`${keyPrefix}-u-${tokenIdx}`} title="已停用不安全連結">{label}</span>);
      }
    }
    lastIndex = pattern.lastIndex;
    tokenIdx += 1;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Renders untrusted Markdown as safe React elements.
 * Raw HTML is rendered as escaped text; images are never auto-fetched.
 */
export function SafeMarkdownPreview({ text }: { text: string }): React.ReactElement {
  const lines = text.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre key={`pre-${i}`} className="je-md-code">
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="je-md-list">
          {items.map((item, idx) => (
            <li key={`li-${i}-${idx}`}>{renderInline(item, `li-${i}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote key={`bq-${i}`} className="je-md-quote">
          {renderInline(quoteLines.join(" "), `bq-${i}`)}
        </blockquote>,
      );
      continue;
    }
    blocks.push(
      <p key={`p-${i}`} className="je-md-para">
        {renderInline(line, `p-${i}`)}
      </p>,
    );
    i += 1;
  }

  return <div className="je-md-preview">{blocks}</div>;
}
