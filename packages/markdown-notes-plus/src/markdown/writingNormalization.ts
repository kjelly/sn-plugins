import type { Node as ProseNode } from "@milkdown/prose/model";
import { isInOpaqueFencedRange, scanMarkdownStructure } from "./structureScanner.ts";

/** The stringify settings shared by the Writing editor and its proof tests. */
export const WRITING_CODEC_OPTIONS = {
  bullet: "-",
  bulletOther: "*",
  listItemIndent: "one",
  resourceLink: true,
} as const;

export type WritingNormalizationCategory =
  | "line-ending"
  | "bullet"
  | "bare-url"
  | "blank-line"
  | "trailing-space"
  | "final-newline"
  | "hard-break"
  | "gfm-structure";

export type WritingNormalizationChange = {
  category: WritingNormalizationCategory;
  count: number;
};

export type WritingCodec = {
  parse: (markdown: string) => ProseNode | undefined;
  serialize: (document: ProseNode) => string;
};

export type WritingNormalizationScan = {
  markdown: string;
  changes: WritingNormalizationChange[];
  unsupportedReason?: string;
  /** First actionable problem, with LF-based UTF-16 offsets for CodeMirror. */
  issue?: { line: number; from: number; to: number; suggestion: string };
};

type LineToken = { start: number; text: string; newline: string };
type NormalizedLine = { text: string; opaque: boolean };

const unsupported = {
  html: "Raw HTML",
  reference: "reference links",
  unknown: "unsupported Markdown extension",
} as const;

function addChange(changes: Map<WritingNormalizationCategory, number>, category: WritingNormalizationCategory, count = 1): void {
  changes.set(category, (changes.get(category) ?? 0) + count);
}

function tokenizeLines(markdown: string): LineToken[] {
  const lines: LineToken[] = [];
  let start = 0;
  for (let index = 0; index < markdown.length; index += 1) {
    const character = markdown[index];
    if (character !== "\r" && character !== "\n") continue;
    const newline = character === "\r" && markdown[index + 1] === "\n" ? "\r\n" : character;
    lines.push({ start, text: markdown.slice(start, index), newline });
    index += newline.length - 1;
    start = index + 1;
  }
  if (start < markdown.length || lines.length === 0) lines.push({ start, text: markdown.slice(start), newline: "" });
  return lines;
}

/** Ignore literal inline code and escaped punctuation when screening syntax. */
function syntaxOutsideInlineCode(line: string): string {
  const visible = line.split("");
  for (let index = 0; index < line.length;) {
    if (line[index] === "\\" && index + 1 < line.length && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(line[index + 1])) {
      visible[index] = " ";
      visible[index + 1] = " ";
      index += 2;
      continue;
    }
    if (line[index] !== "`") { index += 1; continue; }
    let openingEnd = index + 1;
    while (line[openingEnd] === "`") openingEnd += 1;
    const delimiterLength = openingEnd - index;
    let closingStart = openingEnd;
    while (closingStart < line.length) {
      if (line[closingStart] !== "`") { closingStart += 1; continue; }
      let closingEnd = closingStart + 1;
      while (line[closingEnd] === "`") closingEnd += 1;
      if (closingEnd - closingStart === delimiterLength) {
        visible.fill(" ", index, closingEnd);
        index = closingEnd;
        break;
      }
      closingStart = closingEnd;
    }
    if (closingStart >= line.length) index = openingEnd;
  }
  return visible.join("");
}

function isRawHtml(line: string): boolean {
  const withoutAutolinks = line.replace(/<(?:https?|mailto):[^>]+>/gi, "");
  return /<!--|<\/?[A-Za-z][^>]*>|<![A-Z]|<\?[A-Za-z]/.test(withoutAutolinks);
}

function isReferenceSyntax(line: string): boolean {
  return /^ {0,3}\[[^\]]+\]:\s*\S/.test(line) || /\[[^\]]+\]\[[^\]]*\]/.test(line);
}

function isUnknownExtension(line: string): boolean {
  return /^ {0,3}:{3,}/.test(line) || /^ {0,3}\[\^[^\]]+\](?::|\s)/.test(line) || /(^|\s)\?\?[^?]+\?\?(?=\s|$)/.test(line);
}

function isAtxHeading(line: string): boolean {
  return /^ {0,3}#{1,6}(?:[ \t]+|$)/.test(line);
}

function makeChanges(changes: Map<WritingNormalizationCategory, number>): WritingNormalizationChange[] {
  return [...changes.entries()].filter(([, count]) => count > 0).map(([category, count]) => ({ category, count }));
}

function unsupportedScanReason(reason: string): string {
  return `${reason} are not supported in Writing mode; use Source mode.`;
}

const MAX_SCAN_CACHE = 16;
const scanCache = new Map<string, WritingNormalizationScan>();

function setScanCache(markdown: string, result: WritingNormalizationScan): WritingNormalizationScan {
  if (scanCache.size >= MAX_SCAN_CACHE) {
    const firstKey = scanCache.keys().next().value;
    if (firstKey !== undefined) scanCache.delete(firstKey);
  }
  scanCache.set(markdown, result);
  return result;
}

/**
 * Scan and normalize only the deliberately small whitespace surface owned by
 * Writing. Every newline is retained as a token until the policy has made its
 * decision, so tabs and protected Markdown are never lost accidentally.
 */
export function scanWritingNormalization(markdown: string): WritingNormalizationScan {
  const cached = scanCache.get(markdown);
  if (cached) return cached;

  const sourceLines = tokenizeLines(markdown);
  const structure = scanMarkdownStructure(markdown.replace(/\r(?!\n)/g, "\n"));
  const changes = new Map<WritingNormalizationCategory, number>();
  const lines: NormalizedLine[] = [];
  let sourceOffset = 0;
  for (let index = 0; index < sourceLines.length; index += 1) {
    const sourceLine = sourceLines[index];
    const line = sourceLine.text;
    const opaque = isInOpaqueFencedRange(sourceLine.start, structure.opaqueFencedRanges);
    const from = sourceOffset;
    sourceOffset += line.length + 1;
    const blocked = (unsupportedReason: string, suggestion: string) => setScanCache(markdown, {
      markdown, changes: [], unsupportedReason,
      issue: { line: index + 1, from, to: from + line.length, suggestion },
    });
    if (structure.unclosedFence?.from === sourceLine.start) {
      return blocked("Unclosed code fence; use Source mode.", `程式碼區塊尚未結束。請在區塊末尾另起一行補上 ${structure.unclosedFence.delimiter}。`);
    }
    if (!opaque) {
      const syntax = syntaxOutsideInlineCode(line);
      if (isRawHtml(syntax)) return blocked(unsupportedScanReason(unsupported.html), "Writing 不支援原始 HTML。請改用 Markdown，或用反引號包住要顯示的 HTML 範例。");
      if (/^ {0,3}\[\^[^\]]+\]:/.test(syntax)) return blocked(unsupportedScanReason(unsupported.reference), "Writing 不支援註腳定義。請把註腳內容移至正文，並更新對應的註腳標記。");
      if (isReferenceSyntax(syntax)) return blocked(unsupportedScanReason(unsupported.reference), "Writing 不支援參照式連結。請改用行內連結 [文字](網址)，再移除未使用的定義。");
      if (isUnknownExtension(syntax)) return blocked(unsupportedScanReason(unsupported.unknown), "Writing 不支援此擴充語法。請改用一般段落，或將範例放入程式碼區塊。");
    }

    // Tables and fenced code blocks are first-class GFM nodes in the Writing
    // preset. Their exact spelling is admitted later only when the live
    // Milkdown parser and serializer prove an AST-equivalent, idempotent
    // normalized result.

    let normalized = line;
    // The structure scanner distinguishes deeply nested items from indented code.
    if (!opaque && structure.taskEligible[index]) {
      normalized = line.replace(/^( *)[+*](?=[ \t])/, "$1-");
      if (normalized !== line) addChange(changes, "bullet");
    }
    if (!opaque && normalized.endsWith(" ") && !normalized.endsWith("  ") && !normalized.endsWith("\\ ")) {
      normalized = normalized.slice(0, -1);
      addChange(changes, "trailing-space");
    }
    lines.push({ text: normalized, opaque });
    const newline = sourceLine.newline;
    if (newline !== "" && newline !== "\n") addChange(changes, "line-ending");
  }

  // Empty lines are structural whitespace. Collapse only truly empty lines
  // outside fenced code; opaque fenced content must remain byte-for-byte
  // stable until the live codec proves an explicit normalization.
  const compacted: NormalizedLine[] = [];
  let emptyRun = 0;
  for (const line of lines) {
    if (line.text === "" && !line.opaque) {
      emptyRun += 1;
      if (emptyRun > 1) addChange(changes, "blank-line");
      if (emptyRun > 1) continue;
    } else {
      emptyRun = 0;
    }
    compacted.push(line);
  }

  // Milkdown emits a separating blank line after an ATX heading before the
  // next block. Add it only at this verified heading boundary.
  const spaced: NormalizedLine[] = [];
  for (const line of compacted) {
    const previous = spaced[spaced.length - 1];
    if (previous !== undefined && !previous.opaque && previous.text !== "" && isAtxHeading(previous.text) && line.text !== "") {
      spaced.push({ text: "", opaque: false });
      addChange(changes, "blank-line");
    }
    spaced.push(line);
  }

  while (spaced.length > 0 && spaced[0].text === "" && !spaced[0].opaque) {
    spaced.shift();
    addChange(changes, "blank-line");
  }
  while (spaced.length > 0 && spaced[spaced.length - 1].text === "" && !spaced[spaced.length - 1].opaque) spaced.pop();

  let normalizedMarkdown = spaced.map((line) => line.text).join("\n");
  if (normalizedMarkdown !== "" && !normalizedMarkdown.endsWith("\n")) {
    normalizedMarkdown += "\n";
    addChange(changes, "final-newline");
  } else if (normalizedMarkdown === "" && markdown !== "") {
    normalizedMarkdown = "\n";
    addChange(changes, "final-newline");
  }

  if (normalizedMarkdown === markdown) return setScanCache(markdown, { markdown: normalizedMarkdown, changes: [] });
  if (changes.size === 0) return setScanCache(markdown, { markdown: normalizedMarkdown, changes: [{ category: "final-newline", count: 1 }] });
  return setScanCache(markdown, { markdown: normalizedMarkdown, changes: makeChanges(changes) });
}

export function writingAstEquivalent(left: ProseNode, right: ProseNode): boolean {
  return left.eq(right);
}

export function proveWritingNormalization(source: string, candidate: string, codec: WritingCodec): string | undefined {
  // Markdown line endings are a transport spelling difference. Parse the
  // source with the same LF tokenization used by the candidate while still
  // requiring the live serializer to emit the exact candidate text below.
  const sourceDocument = codec.parse(source.replace(/\r\n?/g, "\n"));
  const candidateDocument = codec.parse(candidate);
  if (!sourceDocument || !candidateDocument || !writingAstEquivalent(sourceDocument, candidateDocument)) return "Milkdown changed the Markdown structure; use Source mode.";
  if (codec.serialize(candidateDocument) !== candidate) return "Writing serializer could not prove the normalized Markdown; use Source mode.";
  return undefined;
}
