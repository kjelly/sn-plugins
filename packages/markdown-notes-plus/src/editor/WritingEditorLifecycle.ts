import { normalizeBareUrls } from "../document/normalizeBareUrls.ts";
import type { WritingCommandName } from "./WritingCommandPlan.ts";
import type { Transaction } from "@milkdown/prose/state";
import type { Node as ProseNode } from "@milkdown/prose/model";
import {
  proveWritingNormalization,
  scanWritingNormalization,
  writingAstEquivalent,
  type WritingCodec,
  type WritingNormalizationChange,
} from "../markdown/writingNormalization.ts";
import { isInOpaqueFencedRange, scanMarkdownStructure, type MarkdownLine, type MarkdownRange } from "../markdown/structureScanner.ts";

export const WRITING_TRANSACTION_ORIGIN_META = "markdown-notes-plus/writing-origin";
export const WRITING_STRUCTURAL_CONTEXT_META = "markdown-notes-plus/writing-structural-context";
export type WritingStructuralContext = "table" | "code" | "divider";
export type WritingStructuralProvenance = { context: WritingStructuralContext; version: number };
export type WritingExternalReplacement = { kind: "external-replace"; generation: number; version: number };
export type WritingMutationOrigin = "user" | { kind: "command"; command: WritingCommandName } | WritingExternalReplacement;
export type WritingOriginState = { origin: WritingMutationOrigin; structural?: WritingStructuralProvenance };

let nextStructuralContextVersion = 0;

/** Structural commands must publish provenance before their transaction dispatch. */
export function structuralProvenanceForCommand(command: WritingCommandName): WritingStructuralProvenance | undefined {
  if (command !== "table" && command !== "code" && command !== "divider") return undefined;
  return { context: command, version: ++nextStructuralContextVersion };
}

function isStructuralProvenance(value: unknown): value is WritingStructuralProvenance {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<WritingStructuralProvenance>;
  return (candidate.context === "table" || candidate.context === "code" || candidate.context === "divider")
    && typeof candidate.version === "number";
}

/** Preserve a command's structural proof when Milkdown coalesces later user transactions. */
export function applyWritingOriginTransaction(transaction: Transaction, previous: WritingOriginState): WritingOriginState {
  if (!transaction.docChanged) return previous;
  const origin = transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META) ?? "user";
  if (origin !== "user" && origin.kind === "external-replace") return { origin };
  if (origin !== "user" && origin.kind === "command") {
    const structural = transaction.getMeta(WRITING_STRUCTURAL_CONTEXT_META);
    return { origin, ...(isStructuralProvenance(structural) ? { structural } : {}) };
  }
  return { origin: "user", ...(previous.structural ? { structural: previous.structural } : {}) };
}

/**
 * Guards Milkdown's markdownUpdated stream. Creating/parsing an editor is not
 * a user edit, while the first update after the editor is ready is.
 */
export class WritingEditorChangeGate {
  private ready = false;
  private externalUpdateVersion = 0;
  private pendingExternalReplacement: WritingExternalReplacement | undefined;
  private generation = 0;
  private rendered = "";

  begin(initial: string): number {
    this.generation += 1;
    this.ready = false;
    this.pendingExternalReplacement = undefined;
    this.rendered = initial;
    return this.generation;
  }

  finish(generation: number, rendered: string): void {
    if (generation !== this.generation) return;
    this.rendered = rendered;
    this.ready = true;
  }

  /** Tag a programmatic replacement so its serializer callback cannot become a local edit. */
  suppressExternalUpdate(generation: number, target?: string): WritingExternalReplacement | undefined {
    if (generation !== this.generation) return undefined;
    if (target !== undefined) this.rendered = target;
    const replacement = { kind: "external-replace" as const, generation, version: ++this.externalUpdateVersion };
    this.pendingExternalReplacement = replacement;
    return replacement;
  }

  /**
   * Kept as a compatibility alias for callers that do not yet know the
   * replacement text. New callers should use suppressExternalUpdate. An
   * unknown target is intentionally ignored; provenance is required for
   * suppression.
   */
  suppressNextExternalUpdate(generation: number, _target?: string): WritingExternalReplacement | undefined {
    return this.suppressExternalUpdate(generation);
  }

  markdownUpdated(generation: number, markdown: string, origin: WritingMutationOrigin = "user"): boolean {
    if (generation !== this.generation) return false;
    this.rendered = markdown;
    if (!this.ready) return false;
    if (origin !== "user" && origin.kind === "external-replace" && origin.generation === generation) {
      if (this.pendingExternalReplacement?.version === origin.version) this.pendingExternalReplacement = undefined;
      return false;
    }
    if (origin === "user") this.pendingExternalReplacement = undefined;
    return true;
  }

  get hasPendingExternalUpdate(): boolean { return this.pendingExternalReplacement !== undefined; }

  get renderedMarkdown(): string { return this.rendered; }
}

export type WritingCapability =
  | { kind: "lossless"; editable: true }
  | {
    kind: "normalizable";
    editable: false;
    proofSource: string;
    normalizedMarkdown: string;
    changes: WritingNormalizationChange[];
    reason: string;
  }
  | { kind: "unsupported"; editable: false; reason: string };

export type WritingRoundTripResult = WritingCapability;

export type WritingMutationCodecProof = {
  codec: WritingCodec;
  document: ProseNode;
};

/** Identifies the document/editor instance that produced a capability proof. */
export type WritingCapabilityProof = {
  documentInstanceId: string;
  documentRevision: number;
  documentGeneration: number;
  editorGeneration: number;
};

function losslessCapability(): WritingCapability {
  return { kind: "lossless", editable: true };
}

function unsupportedCapability(reason: string): WritingCapability {
  return { kind: "unsupported", editable: false, reason };
}

function normalizationCapability(source: string, normalizedMarkdown: string, changes: WritingNormalizationChange[]): WritingCapability {
  return {
    kind: "normalizable",
    editable: false,
    proofSource: source,
    normalizedMarkdown,
    changes,
    reason: "Writing needs format normalization before editing.",
  };
}

function serializerNormalizationCapability(
  source: string,
  normalizedMarkdown: string,
  existingChanges: WritingNormalizationChange[] = [],
): WritingCapability {
  const changes = [...existingChanges];
  if (hasGfmStructure(source)) changes.push({ category: "gfm-structure", count: 1 });
  if (hasHardBreak(source)) changes.push({ category: "hard-break", count: 1 });
  return normalizationCapability(source, normalizedMarkdown, changes);
}

function hasFencedCodeBlock(markdown: string): boolean {
  const lines = markdown.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const opening = lines[index].match(/^ {0,3}(`{3,}|~{3,})[^\r\n]*$/);
    if (!opening) continue;
    const fence = opening[1][0];
    const length = opening[1].length;
    for (let close = index + 1; close < lines.length; close += 1) {
      if (new RegExp(`^ {0,3}${fence}{${length},}[ \\t]*$`).test(lines[close])) return true;
    }
  }
  return false;
}

function hasTable(markdown: string): boolean {
  const lines = markdown.split("\n");
  return lines.some((line, index) => {
    if (index === 0 || !line.includes("|")) return false;
    const delimiter = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    const cells = delimiter.split("|").map((cell) => cell.trim());
    return cells.length >= 2 && cells.every((cell) => /^:?-+:?$/.test(cell)) && lines[index - 1].includes("|");
  });
}

function hasThematicBreak(markdown: string): boolean {
  return markdown.split("\n").some((line) => /^ {0,3}(?:\*\s*){3,}$/.test(line) || /^ {0,3}(?:-\s*){3,}$/.test(line) || /^ {0,3}(?:_\s*){3,}$/.test(line));
}

function hasHardBreak(markdown: string): boolean {
  return markdown.split("\n").some((line) => /(?: {2,}|\\)$/.test(line));
}

function hasGfmStructure(markdown: string): boolean {
  return hasTable(markdown) || hasFencedCodeBlock(markdown) || hasThematicBreak(markdown);
}

function hasSerializerOwnedSyntax(markdown: string): boolean {
  return hasGfmStructure(markdown) || hasHardBreak(markdown);
}

function hasUnsupportedTrailingWhitespace(lines: MarkdownLine[], opaqueFencedRanges: MarkdownRange[]): boolean {
  return lines.some((line) => {
    if (isInOpaqueFencedRange(line.start, opaqueFencedRanges)) return false;
    const trailing = line.text.match(/[ \t]+$/)?.[0];
    if (!trailing) return false;
    // Two or more spaces after visible text are CommonMark's hard-break
    // spelling. The live codec still has to prove the exact normalized form.
    if (/^ {2,}$/.test(trailing) && line.text.length > trailing.length) return false;
    return /(?:[^ \t\r\n])[ \t]+$/.test(line.text);
  });
}

/** Structural outputs that are intentionally introduced by an explicit command. */
function isCommandOutputSafe(command: WritingCommandName, markdown: string): boolean {
  switch (command) {
    case "table": return hasTable(markdown);
    case "code": return hasFencedCodeBlock(markdown);
    case "divider": return hasThematicBreak(markdown);
    case "task": return /(?:^|\n) {0,3}[-+*][ \t]+\[[ xX]\](?:\s+|$)/.test(markdown);
    default: return isWritingLexicallySafe(markdown);
  }
}

function newlineKind(markdown: string): "lf" | "crlf" | "cr" | "none" | "mixed" {
  const kinds = new Set<string>();
  for (let index = 0; index < markdown.length; index += 1) {
    if (markdown[index] !== "\r" && markdown[index] !== "\n") continue;
    if (markdown[index] === "\r" && markdown[index + 1] === "\n") { kinds.add("crlf"); index += 1; }
    else kinds.add(markdown[index] === "\r" ? "cr" : "lf");
  }
  if (kinds.size === 0) return "none";
  if (kinds.size > 1) return "mixed";
  return [...kinds][0] as "lf" | "crlf" | "cr";
}

function stripTerminalLineEndings(markdown: string): string {
  return markdown.replace(/(?:\r\n|\r|\n)+$/, "");
}

function withoutBlankLines(markdown: string): string {
  return markdown.split("\n").filter((line) => line !== "").join("\n");
}

/**
 * Milkdown is a structural editor, not a lossless Markdown editor. This
 * conservative profile is the explicit proof boundary for Writing mode.
 * Anything outside it remains editable in Source mode, where raw text is
 * canonical and no serializer is involved.
 */
export function isWritingLexicallySafe(markdown: string): boolean {
  if (markdown.includes("\r")) return false;
  // GFM structures and hard breaks are serializer-owned Writing syntax.
  // Initial documents still need the exact live codec proof in
  // assessWritingRoundTrip; later mutations are already serializer output.
  // Four spaces may be either an indented code block or a nested list. The
  // former is Source-only, but the latter is safe when the shared Markdown
  // scanner proves the item belongs to an active list container.
  const structure = scanMarkdownStructure(markdown);
  if (hasUnsupportedTrailingWhitespace(structure.lines, structure.opaqueFencedRanges)) return false;
  if (structure.lines.some((line) => !isInOpaqueFencedRange(line.start, structure.opaqueFencedRanges) && /^[ \t]{0,3}(?:\+|\*)[ \t]+/.test(line.text))) return false;
  if (structure.lines.some((line) => !isInOpaqueFencedRange(line.start, structure.opaqueFencedRanges) && /^[ \t]{0,3}(?:<|>\s*<|<\/?[A-Za-z])/.test(line.text))) return false;
  if (structure.lines.some((line, index) => !isInOpaqueFencedRange(line.start, structure.opaqueFencedRanges) && /^[ \t]{4,}(?:[-+*]|\d+[.)])[ \t]+/.test(line.text) && !structure.taskEligible[index])) return false;
  return true;
}

export function structuralContextForCommand(command: WritingCommandName, markdown: string): WritingStructuralContext | undefined {
  if (command === "table" && hasTable(markdown)) return "table";
  if (command === "code" && hasFencedCodeBlock(markdown)) return "code";
  if (command === "divider" && hasThematicBreak(markdown)) return "divider";
  return undefined;
}

export function preservesWritingStructuralContext(context: WritingStructuralContext, markdown: string): boolean {
  if (context === "table") return hasTable(markdown);
  if (context === "code") return hasFencedCodeBlock(markdown);
  return hasThematicBreak(markdown);
}

/** Prove that the initial document survived Milkdown's actual serializer. */
export function assessWritingRoundTrip(source: string, serialized: string, codec?: WritingCodec): WritingRoundTripResult {
  let scan = scanWritingNormalization(source);
  if (scan.unsupportedReason) return unsupportedCapability(scan.unsupportedReason);
  if (!codec) return unsupportedCapability("Writing codec proof is unavailable; use Source mode.");
  // The live codec can preserve Writing's intentional empty paragraphs even
  // though the generic whitespace scanner proposes collapsing them. Admit
  // only an exact round trip; opening the note must never rewrite its source.
  const onlyBlankSpacing = scan.changes.every(({ category }) => category === "blank-line" || category === "final-newline");
  if (source === serialized && onlyBlankSpacing) {
    if (!isWritingLexicallySafe(source)) return unsupportedCapability("Writing cannot prove this Markdown is lossless; use Source mode.");
    return losslessCapability();
  }
  // Only propose GFM-confirmed literal URLs. Keep the original source for
  // the live document comparison and the user's confirmation below.
  if (source !== serialized && /https?:\/\//i.test(source) && withoutBlankLines(serialized) !== withoutBlankLines(scan.markdown)) {
    const links = normalizeBareUrls(source);
    if (links.changeSet) {
      const linked = scanWritingNormalization(links.markdown);
      if (linked.unsupportedReason) return unsupportedCapability(linked.unsupportedReason);
      scan = {
        markdown: linked.markdown,
        changes: [...linked.changes, { category: "bare-url", count: links.changeSet.changes.length }],
      };
    }
  }
  if (scan.changes.length === 0) {
    const sourceBody = stripTerminalLineEndings(source);
    const serializedBody = stripTerminalLineEndings(serialized);
    if (sourceBody !== serializedBody) {
      // GFM structures and hard breaks can have an equivalent serializer
      // spelling. Retain the source until the user explicitly accepts the
      // live codec's AST-equivalent normalized result.
      if (hasSerializerOwnedSyntax(source)) {
        const proofFailure = proveWritingNormalization(source, serialized, codec);
        if (proofFailure) return unsupportedCapability(proofFailure);
        return serializerNormalizationCapability(source, serialized);
      }
      return unsupportedCapability("Writing serializer changed the source; use Source mode for exact Markdown.");
    }
    const proofFailure = proveWritingNormalization(source, serialized, codec);
    if (proofFailure) return unsupportedCapability(proofFailure);
    return losslessCapability();
  }
  // The live codec may retain empty paragraphs that the generic scanner
  // collapses. Compare the remaining lines and still require AST equivalence
  // and serializer idempotence below, including all literal code whitespace.
  // A body mismatch from a proven serializer-owned syntax is an explicit normalization; other
  // differences (such as a javascript: link serializer change) remain
  // Source-only.
  if (withoutBlankLines(serialized) !== withoutBlankLines(scan.markdown)) {
    if (hasSerializerOwnedSyntax(source)) {
      const proofFailure = proveWritingNormalization(source, serialized, codec);
      if (proofFailure) return unsupportedCapability(proofFailure);
      return serializerNormalizationCapability(source, serialized, scan.changes);
    }
    return unsupportedCapability("Writing serializer changed the source; use Source mode for exact Markdown.");
  }
  const proofFailure = proveWritingNormalization(source, serialized, codec);
  if (proofFailure) return unsupportedCapability(proofFailure);
  return normalizationCapability(source, serialized, scan.changes);
}

/**
 * Prove a subsequent serializer result is still inside the same lossless
 * profile. The serializer itself supplied `next`; this check prevents a
 * mutation from introducing syntax whose spelling cannot be preserved.
 */
export function assessWritingMutation(
  previous: string,
  next: string,
  origin: WritingMutationOrigin = "user",
  structuralContext?: WritingStructuralContext,
  codecProof?: WritingMutationCodecProof,
): WritingRoundTripResult {
  // Structural command proofs must not admit serializer output containing CR
  // or CRLF. The only line-ending exception is LF-only blank-note materialization.
  if (next.includes("\r")) return unsupportedCapability("Writing changed line endings; use Source mode for exact Markdown.");
  // The text-only gate deliberately rejects ambiguous source spellings. A
  // live local transaction may additionally prove that its serializer output
  // reparses to the exact editor AST and is byte-stable when serialized again.
  let codecProven: boolean | undefined;
  const hasCodecProof = () => {
    if (codecProven !== undefined) return codecProven;
    if (!codecProof) return (codecProven = false);
    try {
      const reparsed = codecProof.codec.parse(next);
      return (codecProven = reparsed !== undefined &&
        writingAstEquivalent(codecProof.document, reparsed) &&
        codecProof.codec.serialize(reparsed) === next);
    } catch {
      return (codecProven = false);
    }
  };
  const safe = origin !== "user"
    ? origin.kind === "external-replace" ? false : isCommandOutputSafe(origin.command, next)
    : isWritingLexicallySafe(next) ||
      (structuralContext !== undefined && preservesWritingStructuralContext(structuralContext, next)) ||
      hasCodecProof();
  if (!safe) return unsupportedCapability("This edit cannot be preserved exactly in Writing; use Source mode.");
  // A structural command is allowed to introduce the line breaks required by
  // its output (for example a new table in a one-line paragraph). Once the
  // source already contains line endings, preserve their exact kind too.
  // Milkdown materializes an empty document as a single LF-terminated
  // paragraph on the first real edit. That transition is safe; other none ->
  // LF changes require the live AST/idempotence proof above rather than a
  // generic line-ending relaxation.
  const isEmptyInitialMaterialization = previous === "" && newlineKind(next) === "lf";
  if ((origin === "user" && !isEmptyInitialMaterialization) || newlineKind(previous) !== "none") {
    if (newlineKind(previous) !== newlineKind(next) && !hasCodecProof()) return unsupportedCapability("Writing changed line endings; use Source mode for exact Markdown.");
  }
  return losslessCapability();
}
