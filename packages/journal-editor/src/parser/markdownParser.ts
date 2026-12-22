import { isValidLocalDate, parseInterval } from "../model/dates.ts";
import {
  DECISION_H3_FIELDS,
  EXPERIMENT_H3_FIELDS,
  INSIGHT_H3_FIELDS,
  MISTAKE_H3_FIELDS,
  RECORD_TYPES,
  REVIEW_H3_FIELDS,
  SINGLE_VALUE_KEYS,
  VALID_CONCLUSIONS,
  VALID_DIRECTIONS,
  VALID_ID_PATTERN,
  VALID_OUTCOMES,
  VALID_PREDICTION_RESULTS,
  VALID_STATUSES,
  type BinaryPrediction,
  type DecisionOutcome,
  type Diagnostic,
  type ExperimentConclusion,
  type FreeSection,
  type JournalHeader,
  type JournalRecord,
  type LineEnding,
  type MetadataToken,
  type MetricDefinition,
  type MetricDirection,
  type ParsedDocument,
  type ParsedEvent,
  type ParsedH3Section,
  type ParsedObservation,
  type PredictionResult,
  type RecordType,
  type TextRange,
} from "../model/types.ts";

interface LineInfo {
  index: number; // 0-based
  lineNumber: number; // 1-based
  startOffset: number;
  contentEndOffset: number; // excludes line ending
  endOffset: number; // includes line ending
  text: string;
}

const MANAGED_H3_BY_TYPE: Record<RecordType, ReadonlySet<string>> = {
  decision: new Set(DECISION_H3_FIELDS),
  experiment: new Set(EXPERIMENT_H3_FIELDS),
  review: new Set(REVIEW_H3_FIELDS),
  mistake: new Set(MISTAKE_H3_FIELDS),
  insight: new Set(INSIGHT_H3_FIELDS),
};

function detectLineEnding(text: string): LineEnding {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function splitLinesWithOffsets(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let offset = 0;
  let index = 0;
  while (offset < text.length) {
    const nl = text.indexOf("\n", offset);
    if (nl === -1) {
      const contentEnd = text.endsWith("\r") ? text.length - 1 : text.length;
      lines.push({
        index,
        lineNumber: index + 1,
        startOffset: offset,
        contentEndOffset: contentEnd,
        endOffset: text.length,
        text: text.slice(offset, contentEnd),
      });
      break;
    }
    const hasCr = nl > offset && text.charCodeAt(nl - 1) === 13;
    const contentEnd = hasCr ? nl - 1 : nl;
    lines.push({
      index,
      lineNumber: index + 1,
      startOffset: offset,
      contentEndOffset: contentEnd,
      endOffset: nl + 1,
      text: text.slice(offset, contentEnd),
    });
    offset = nl + 1;
    index += 1;
  }
  return lines;
}

function makeRange(lines: LineInfo[], startIdx: number, endIdxExclusive: number): TextRange {
  if (lines.length === 0 || endIdxExclusive <= startIdx) {
    const startOffset = lines[startIdx]?.startOffset ?? lines[lines.length - 1]?.endOffset ?? 0;
    const startLine = startIdx + 1;
    return { startOffset, endOffset: startOffset, startLine, endLine: startLine };
  }
  const first = lines[startIdx];
  const last = lines[Math.min(endIdxExclusive - 1, lines.length - 1)];
  return {
    startOffset: first.startOffset,
    endOffset: last.endOffset,
    startLine: first.lineNumber,
    endLine: last.lineNumber,
  };
}

function isHtmlBlockStart(line: string): boolean {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("<")) return false;
  if (/^<!--/.test(trimmed)) return true;
  if (/^<(?:pre|script|style|textarea|div|table|section|article|header|footer|blockquote|ul|ol|p|details|summary|h[1-6])(?:\s|>|\/|$)/i.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Classifies each line as belonging to top-level prose (not inside fenced code,
 * indented code, HTML block, blockquote, or list item).
 */
export function computeTopLevelMask(lines: { text: string }[], includeLists = false): boolean[] {
  const topLevel = new Array<boolean>(lines.length).fill(false);
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let htmlEnd: RegExp | undefined;
  let previousBlank = true;
  let inList = false;

  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i].text;
    const trimmed = text.trim();

    if (fenceChar !== null) {
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(text)) {
        fenceChar = null;
        fenceLen = 0;
      }
      previousBlank = false;
      continue;
    }

    if (htmlEnd) {
      if (htmlEnd.test(text)) htmlEnd = undefined;
      previousBlank = trimmed === "";
      continue;
    }

    if (trimmed === "") {
      previousBlank = true;
      continue;
    }

    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    // CommonMark permits backticks in tilde fence info only.
    if (fenceMatch && (fenceMatch[1][0] === "~" || !fenceMatch[2].includes("`"))) {
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      previousBlank = false;
      inList = false;
      continue;
    }

    // Indented code block (4 spaces or tab) when not continuing a list.
    if (/^(?: {4}|\t)/.test(text)) {
      previousBlank = false;
      continue;
    }

    // Blockquote
    if (/^\s{0,3}>/.test(text)) {
      previousBlank = false;
      continue;
    }

    // HTML block
    if (isHtmlBlockStart(text) && !/^https?:/.test(trimmed)) {
      const rawTag = /^<(pre|script|style|textarea)(?:\s|>)/i.exec(trimmed);
      htmlEnd = trimmed.startsWith("<!--") ? /-->/
        : rawTag ? new RegExp("</" + rawTag[1] + ">", "i") : /^\s*$/;
      if (htmlEnd.test(text)) htmlEnd = undefined;
      previousBlank = false;
      inList = false;
      continue;
    }

    // List item at column 0..3
    if (/^\s{0,3}(?:[-*+]|\d+[.)])\s+/.test(text)) {
      topLevel[i] = includeLists;
      inList = true;
      previousBlank = false;
      continue;
    }

    if (inList && !previousBlank && !/^ {0,3}#{1,6}(?:\s|$)/.test(text)) {
      continue;
    }

    inList = false;
    topLevel[i] = true;
    previousBlank = false;
  }

  return topLevel;
}

function matchAtxHeading(text: string): { level: number; title: string } | undefined {
  const match = /^(#{1,6})\s+(.*?)\s*$/.exec(text);
  if (!match) return undefined;
  const title = match[2].replace(/\s+#+\s*$/, "").trim();
  return { level: match[1].length, title };
}

interface TokenizeResult {
  tokens: MetadataToken[];
  diagnostics: Diagnostic[];
  remainder: string;
}

function parseMetadataLine(
  lineText: string,
  lineNumber: number,
  lineStartOffset: number,
  recordId?: string,
  onlyLeading = false,
): TokenizeResult {
  const tokens: MetadataToken[] = [];
  const diagnostics: Diagnostic[] = [];
  let i = 0;

  while (i < lineText.length) {
    while (i < lineText.length && /\s/.test(lineText[i])) i += 1;
    if (i >= lineText.length) break;

    if (lineText[i] !== "@") {
      if (onlyLeading) {
        return { tokens, diagnostics, remainder: lineText.slice(i) };
      }
      // Consume non-token word so we can check remaining tokens in metadata paragraph.
      while (i < lineText.length && !/\s/.test(lineText[i])) i += 1;
      continue;
    }

    const tokenStart = i;
    i += 1;
    const keyStart = i;
    while (i < lineText.length && /[A-Za-z0-9_-]/.test(lineText[i])) i += 1;
    const key = lineText.slice(keyStart, i);

    if (!key) {
      if (onlyLeading) return { tokens, diagnostics, remainder: lineText.slice(tokenStart) };
      continue;
    }

    if (i >= lineText.length || lineText[i] !== "(") {
      if (onlyLeading) return { tokens, diagnostics, remainder: lineText.slice(tokenStart) };
      diagnostics.push({
        code: "truncated-metadata",
        severity: "error",
        message: `中繼資料欄位 @${key} 缺少括號值`,
        line: lineNumber,
        range: {
          startOffset: lineStartOffset + tokenStart,
          endOffset: lineStartOffset + i,
          startLine: lineNumber,
          endLine: lineNumber,
        },
        recordId,
        blocking: true,
      });
      while (i < lineText.length && !/\s/.test(lineText[i])) i += 1;
      continue;
    }

    const valueStart = i + 1;
    const closeIdx = lineText.indexOf(")", valueStart);
    if (closeIdx === -1) {
      diagnostics.push({
        code: "truncated-metadata",
        severity: "error",
        message: `中繼資料欄位 @${key}( 缺少右括號`,
        line: lineNumber,
        range: {
          startOffset: lineStartOffset + tokenStart,
          endOffset: lineStartOffset + lineText.length,
          startLine: lineNumber,
          endLine: lineNumber,
        },
        recordId,
        blocking: true,
      });
      return { tokens, diagnostics, remainder: "" };
    }

    const value = lineText.slice(valueStart, closeIdx);
    const tokenEnd = closeIdx + 1;
    tokens.push({
      key,
      value,
      range: {
        startOffset: lineStartOffset + tokenStart,
        endOffset: lineStartOffset + tokenEnd,
        startLine: lineNumber,
        endLine: lineNumber,
      },
    });
    i = tokenEnd;
  }

  return { tokens, diagnostics, remainder: "" };
}

function isMetadataOnlyParagraph(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("@")) return false;
  return /^@[A-Za-z0-9_-]+(?:\([^)]*\)|\([^)]*)?(?:\s+@[A-Za-z0-9_-]+(?:\([^)]*\)|\([^)]*)?)*\s*$/.test(trimmed);
}

function parseHeader(lines: LineInfo[], topLevel: boolean[]): {
  header?: JournalHeader;
  unknownVersion?: boolean;
  headerDiagnostics: Diagnostic[];
  h1Idx: number;
} {
  const headerDiagnostics: Diagnostic[] = [];
  let h1Idx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (!topLevel[i]) continue;
    const heading = matchAtxHeading(lines[i].text);
    if (heading && heading.level === 1) {
      h1Idx = i;
      break;
    }
  }
  if (h1Idx === -1) {
    return { headerDiagnostics, h1Idx: -1 };
  }

  const h1Heading = matchAtxHeading(lines[h1Idx].text)!;
  let metaIdx = -1;
  for (let i = h1Idx + 1; i < lines.length; i += 1) {
    if (!topLevel[i]) continue;
    if (lines[i].text.trim() === "") continue;
    const heading = matchAtxHeading(lines[i].text);
    if (heading) break;
    metaIdx = i;
    break;
  }

  if (metaIdx === -1) {
    return { headerDiagnostics, h1Idx };
  }

  const metaLine = lines[metaIdx];
  if (!metaLine.text.trim().includes("@journal(")) {
    return { headerDiagnostics, h1Idx };
  }

  const parsed = parseMetadataLine(metaLine.text, metaLine.lineNumber, metaLine.startOffset);
  const journalToken = parsed.tokens.find((t) => t.key === "journal");
  if (!journalToken) {
    headerDiagnostics.push(...parsed.diagnostics);
    return { headerDiagnostics, h1Idx };
  }

  const yearToken = parsed.tokens.find((t) => t.key === "year");
  const rawVersion = journalToken.value.trim();
  const version = /^\d+$/.test(rawVersion) ? Number(rawVersion) : NaN;
  const rawYear = yearToken?.value.trim();
  const year = rawYear && /^\d{4}$/.test(rawYear) ? Number(rawYear) : undefined;

  headerDiagnostics.push(...parsed.diagnostics);

  const header: JournalHeader = {
    version,
    rawVersion,
    year,
    rawYear,
    title: h1Heading.title,
    h1Line: lines[h1Idx].lineNumber,
    metaLine: metaLine.lineNumber,
    metaRange: {
      startOffset: metaLine.startOffset,
      endOffset: metaLine.contentEndOffset,
      startLine: metaLine.lineNumber,
      endLine: metaLine.lineNumber,
    },
  };

  if (version !== 1) {
    headerDiagnostics.push({
      code: "unknown-version",
      severity: "error",
      message: `不支援的日誌格式版本 @journal(${rawVersion})，已停用結構化寫入`,
      line: metaLine.lineNumber,
      range: header.metaRange,
      blocking: true,
    });
    return { header, unknownVersion: true, headerDiagnostics, h1Idx };
  }

  if (yearToken && year === undefined) {
    headerDiagnostics.push({
      code: "invalid-header",
      severity: "warning",
      message: `年度格式無效 @year(${rawYear ?? ""})，應為四位西元年`,
      line: metaLine.lineNumber,
      range: yearToken.range,
      blocking: false,
    });
  }

  return { header, unknownVersion: false, headerDiagnostics, h1Idx };
}

function parseMetricDefinitions(body: string): Map<string, MetricDefinition> {
  const defs = new Map<string, MetricDefinition>();
  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("- ")) continue;
    const content = trimmed.slice(2).trim();
    const { tokens } = parseMetadataLine(content, 1, 0, undefined, false);
    const metric = tokens.find((t) => t.key === "metric")?.value.trim();
    if (!metric) continue;
    const unit = tokens.find((t) => t.key === "unit")?.value.trim() || undefined;
    const dirRaw = tokens.find((t) => t.key === "direction")?.value.trim();
    const direction: MetricDirection | undefined = dirRaw && VALID_DIRECTIONS.has(dirRaw) ? (dirRaw as MetricDirection) : undefined;
    defs.set(metric, { name: metric, unit, direction });
  }
  return defs;
}

function parseBinaryPrediction(source: LineInfo[], section: ParsedH3Section | undefined, recordId: string, diagnostics: Diagnostic[]): BinaryPrediction | undefined {
  if (!section) return undefined;
  const rawLines = source.slice(section.headingRange.startLine, section.bodyRange.endLine).map(line => line.text);
  let firstNonEmpty = -1;
  for (let i = 0; i < rawLines.length; i += 1) {
    if (rawLines[i].trim() !== "") {
      firstNonEmpty = i;
      break;
    }
  }
  if (firstNonEmpty === -1) return undefined;

  const firstLine = rawLines[firstNonEmpty].trim();
  const firstLineNum = section.headingRange.startLine + 1 + firstNonEmpty;
  let confidence: number | undefined;
  let deadline: string | undefined;
  let rawConfidence: string | undefined;
  let rawDeadline: string | undefined;
  let bodyStartIdx = firstNonEmpty;

  if (firstLine.startsWith("@")) {
    const parsed = parseMetadataLine(firstLine, firstLineNum, source[firstLineNum - 1].startOffset + rawLines[firstNonEmpty].indexOf(firstLine), recordId);
    diagnostics.push(...parsed.diagnostics);
    const confTok = parsed.tokens.find((t) => t.key === "confidence");
    const dlTok = parsed.tokens.find((t) => t.key === "deadline");
    if (confTok) {
      rawConfidence = confTok.value.trim();
      const num = /^\d+$/.test(rawConfidence) ? Number(rawConfidence) : NaN;
      if (Number.isInteger(num) && num >= 0 && num <= 100) {
        confidence = num;
      } else {
        diagnostics.push({
          code: "invalid-confidence",
          severity: "error",
          message: `二元預測信心值無效 @confidence(${rawConfidence})，應為 0–100 整數`,
          line: firstLineNum,
          recordId,
          blocking: true,
        });
      }
    }
    if (dlTok) {
      rawDeadline = dlTok.value.trim();
      if (isValidLocalDate(rawDeadline)) {
        deadline = rawDeadline;
      } else {
        diagnostics.push({
          code: "invalid-date",
          severity: "error",
          message: `二元預測截止日無效 @deadline(${rawDeadline})`,
          line: firstLineNum,
          recordId,
          blocking: true,
        });
      }
    }
    bodyStartIdx = firstNonEmpty + 1;
  }

  const bodyText = rawLines.slice(bodyStartIdx).join("\n").trim();
  let proposition = bodyText;
  let criteria = "";
  const lines = bodyText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2) {
    const criteriaIdx = lines.findIndex((l) => /^(?:判定(?:標準|方式)|標準)[:：]/.test(l));
    if (criteriaIdx !== -1) {
      criteria = lines[criteriaIdx].replace(/^(?:判定(?:標準|方式)|標準)[:：]\s*/, "").trim();
      proposition = lines.filter((_, idx) => idx !== criteriaIdx).join("\n").trim();
    } else {
      proposition = lines[0];
      criteria = lines.slice(1).join("\n").trim();
    }
  } else if (lines.length === 1) {
    const inlineMatch = /^(.*?[？?])\s*(.+)$/.exec(lines[0]);
    if (inlineMatch) {
      proposition = inlineMatch[1].trim();
      criteria = inlineMatch[2].trim();
    }
  }

  return {
    confidence,
    deadline,
    rawConfidence,
    rawDeadline,
    proposition,
    criteria,
    bodyText,
  };
}

function parseObservationsSection(
  lines: LineInfo[],
  startIdx: number,
  endIdx: number,
  recordId: string,
  metricDefs: Map<string, MetricDefinition>,
  diagnostics: Diagnostic[],
): ParsedObservation[] {
  const observations: ParsedObservation[] = [];
  const inferredUnits = new Map<string, string>();
  for (const [metric, def] of metricDefs) {
    if (def.unit) inferredUnits.set(metric, def.unit);
  }

  const allowed = computeTopLevelMask(lines.slice(startIdx, endIdx), true);
  for (let i = startIdx; i < endIdx; i += 1) {
    const line = lines[i];
    if (!allowed[i - startIdx]) continue;
    const match = /^-\s+(\S+)\s+(.*)$/.exec(line.text);
    if (!match) continue;
    const dateRaw = match[1];
    const rest = match[2];
    const restOffset = line.startOffset + line.text.indexOf(rest);
    const parsed = parseMetadataLine(rest, line.lineNumber, restOffset, recordId, true);
    const obsTok = parsed.tokens.find((t) => t.key === "obs");
    if (!obsTok) continue;

    let hasError = parsed.diagnostics.length > 0;
    diagnostics.push(...parsed.diagnostics);

    if (!isValidLocalDate(dateRaw)) {
      hasError = true;
      diagnostics.push({
        code: "invalid-date",
        severity: "error",
        message: `觀察日期無效：${dateRaw}`,
        line: line.lineNumber,
        recordId,
        blocking: false,
      });
    }

    const obsId = obsTok.value.trim();
    if (!VALID_ID_PATTERN.test(obsId)) {
      hasError = true;
      diagnostics.push({
        code: "invalid-id",
        severity: "error",
        message: `觀察 ID 格式無效：${obsId}`,
        line: line.lineNumber,
        recordId,
        blocking: true,
      });
    }

    const group = parsed.tokens.find((t) => t.key === "group")?.value.trim() || undefined;
    const metric = parsed.tokens.find((t) => t.key === "metric")?.value.trim() || undefined;
    const rawValue = parsed.tokens.find((t) => t.key === "value")?.value.trim();
    const unit = parsed.tokens.find((t) => t.key === "unit")?.value.trim() || undefined;

    let value: number | undefined;
    if (rawValue !== undefined && rawValue !== "") {
      const num = Number(rawValue);
      if (!Number.isFinite(num)) {
        hasError = true;
        diagnostics.push({
          code: "invalid-number",
          severity: "error",
          message: `觀察數值無效或非有限數：@value(${rawValue})`,
          line: line.lineNumber,
          recordId,
          blocking: false,
        });
      } else {
        value = num;
        if (metric) {
          const expectedUnit = inferredUnits.get(metric);
          if (expectedUnit && unit && unit !== expectedUnit) {
            hasError = true;
            diagnostics.push({
              code: "unit-mismatch",
              severity: "error",
              message: `指標 ${metric} 單位不一致：預期 ${expectedUnit}，實際 ${unit}`,
              line: line.lineNumber,
              recordId,
              blocking: false,
            });
          } else if (!expectedUnit && unit) {
            inferredUnits.set(metric, unit);
          }
        }
      }
    }

    observations.push({
      id: obsId,
      observedAt: dateRaw,
      group,
      metric,
      value,
      rawValue,
      unit,
      note: parsed.remainder.trim(),
      line: line.lineNumber,
      range: {
        startOffset: line.startOffset,
        endOffset: line.endOffset,
        startLine: line.lineNumber,
        endLine: line.lineNumber,
      },
      rawLine: line.text,
      hasError,
    });
  }

  return observations;
}

function parseEventsSection(
  lines: LineInfo[],
  startIdx: number,
  endIdx: number,
  recordId: string,
  diagnostics: Diagnostic[],
): ParsedEvent[] {
  const events: ParsedEvent[] = [];
  let i = startIdx;
  const allowed = computeTopLevelMask(lines.slice(startIdx, endIdx), true);
  while (i < endIdx) {
    const line = lines[i];
    if (!allowed[i - startIdx]) { i += 1; continue; }
    const match = /^-\s+(\S+)\s+(.*)$/.exec(line.text);
    if (!match) {
      i += 1;
      continue;
    }

    const dateRaw = match[1];
    const rest = match[2];
    const restOffset = line.startOffset + line.text.indexOf(rest);
    const parsed = parseMetadataLine(rest, line.lineNumber, restOffset, recordId, true);
    const eventTok = parsed.tokens.find((t) => t.key === "event");
    if (!eventTok) {
      i += 1;
      continue;
    }

    diagnostics.push(...parsed.diagnostics);
    if (!isValidLocalDate(dateRaw) || !VALID_ID_PATTERN.test(eventTok.value.trim())) {
      diagnostics.push({
        code: !isValidLocalDate(dateRaw) ? "invalid-date" : "invalid-id",
        severity: "error", message: "事件日期或 ID 無效", line: line.lineNumber, recordId, blocking: true,
      });
      i += 1;
      continue;
    }
    const actionTok = parsed.tokens.find((t) => t.key === "action");
    const atTok = parsed.tokens.find((t) => t.key === "at");

    const details: string[] = [];
    const fields: Record<string, string> = {};
    let field: string | undefined;
    let j = i + 1;
    while (j < endIdx) {
      // Offline editors may strip the indentation on empty lines. Only
      // consume those blanks when a field continuation follows them.
      let next = j;
      while (next < endIdx && !lines[next].text.trim()) next += 1;
      if (next === endIdx) break;
      const nextText = lines[next].text;
      if (field && nextText.startsWith("    ")) {
        const continuation = "\n".repeat(next - j + 1) + nextText.slice(4);
        fields[field] += continuation;
        details[details.length - 1] += continuation;
        j = next + 1;
      } else if (next !== j) {
        break;
      } else if (/^(?: {2,}|\t)\S/.test(nextText)) {
        const trimmed = nextText.trim();
        details.push(trimmed);
        const kv = /^([A-Za-z0-9_.-]+)\s*[:=]\s*(.*)$/.exec(trimmed);
        field = kv?.[1];
        if (kv) {
          fields[kv[1]] = kv[2].trim();
        }
        j += 1;
      } else {
        break;
      }
    }

    const range = makeRange(lines, i, j);
    const rawText = lines.slice(i, j).map((l) => l.text).join("\n");
    events.push({
      date: dateRaw,
      at: atTok?.value.trim() || undefined,
      id: eventTok.value.trim(),
      action: actionTok?.value.trim() || "note",
      summary: parsed.remainder.trim(),
      details,
      fields,
      line: line.lineNumber,
      range,
      rawText,
    });
    i = j;
  }

  return events;
}

export function parseJournalDocument(rawText: string): ParsedDocument {
  const lineEnding = detectLineEnding(rawText);
  const hasTrailingNewline = rawText.endsWith("\n");
  const lines = splitLinesWithOffsets(rawText);
  const diagnostics: Diagnostic[] = [];

  if (rawText.trim() === "") {
    return {
      rawText,
      lineEnding,
      hasTrailingNewline,
      kind: "empty",
      records: [],
      recordsById: new Map(),
      freeSections: [],
      diagnostics,
      backlinks: new Map(),
      allTags: [],
      lineCount: lines.length,
    };
  }

  const topLevel = computeTopLevelMask(lines);
  const { header, unknownVersion, headerDiagnostics, h1Idx } = parseHeader(lines, topLevel);
  diagnostics.push(...headerDiagnostics);

  if (!header) {
    return {
      rawText,
      lineEnding,
      hasTrailingNewline,
      kind: "plain-markdown",
      records: [],
      recordsById: new Map(),
      freeSections: [],
      diagnostics,
      backlinks: new Map(),
      allTags: [],
      lineCount: lines.length,
    };
  }

  const kind = unknownVersion ? "unknown-version" : "journal";

  // Find all top-level H1 and H2 boundaries after the journal H1.
  const sectionStarts: Array<{ idx: number; level: number; title: string }> = [];
  for (let i = Math.max(0, h1Idx + 1); i < lines.length; i += 1) {
    if (!topLevel[i]) continue;
    const heading = matchAtxHeading(lines[i].text);
    if (heading && (heading.level === 1 || heading.level === 2)) {
      sectionStarts.push({ idx: i, level: heading.level, title: heading.title });
    }
  }

  const records: JournalRecord[] = [];
  const freeSections: FreeSection[] = [];
  const tagSet = new Set<string>();

  for (let s = 0; s < sectionStarts.length; s += 1) {
    const start = sectionStarts[s];
    const endIdx = s + 1 < sectionStarts.length ? sectionStarts[s + 1].idx : lines.length;
    const range = makeRange(lines, start.idx, endIdx);
    const secRawText = rawText.slice(range.startOffset, range.endOffset);

    if (start.level === 1) {
      freeSections.push({ title: start.title, range, rawText: secRawText });
      continue;
    }

    // Find first non-empty line in the H2 section (metadata paragraph).
    let metaStartIdx = -1;
    let metaEndIdx = -1;
    for (let i = start.idx + 1; i < endIdx; i += 1) {
      if (lines[i].text.trim() === "") continue;
      if (topLevel[i] && matchAtxHeading(lines[i].text)) break;
      metaStartIdx = i;
      let j = i + 1;
      while (j < endIdx && lines[j].text.trim() !== "" && !(topLevel[j] && matchAtxHeading(lines[j].text))) {
        j += 1;
      }
      metaEndIdx = j;
      break;
    }

    if (metaStartIdx === -1) {
      freeSections.push({ title: start.title, range, rawText: secRawText });
      continue;
    }

    const metaLines = lines.slice(metaStartIdx, metaEndIdx);
    const metaParagraphText = metaLines.map((l) => l.text).join(" ");
    if (!isMetadataOnlyParagraph(metaParagraphText)) {
      freeSections.push({ title: start.title, range, rawText: secRawText });
      continue;
    }

    const tokens: MetadataToken[] = [];
    const recDiagnostics: Diagnostic[] = [];
    for (const ml of metaLines) {
      const parsedMeta = parseMetadataLine(ml.text, ml.lineNumber, ml.startOffset);
      tokens.push(...parsedMeta.tokens);
      recDiagnostics.push(...parsedMeta.diagnostics);
    }

    const typeToken = tokens.find((t) => t.key === "type");
    if (!typeToken) {
      freeSections.push({ title: start.title, range, rawText: secRawText });
      continue;
    }

    const typeRaw = typeToken.value.trim();
    if (!RECORD_TYPES.has(typeRaw)) {
      recDiagnostics.push({
        code: "missing-field",
        severity: "warning",
        message: `未知紀錄類型 @type(${typeRaw})`,
        line: lines[metaStartIdx].lineNumber,
        range: typeToken.range,
        blocking: false,
      });
      freeSections.push({ title: start.title, range, rawText: secRawText });
      diagnostics.push(...recDiagnostics);
      continue;
    }

    const recordType = typeRaw as RecordType;
    const seenSingleKeys = new Map<string, number>();
    const tags: string[] = [];
    const refs: string[] = [];
    const singleValues: Record<string, string> = {};

    for (const tok of tokens) {
      if (tok.key === "tag") {
        const tagVal = tok.value.trim();
        if (tagVal) {
          tags.push(tagVal);
          tagSet.add(tagVal);
        }
        continue;
      }
      if (tok.key === "ref") {
        const refVal = tok.value.trim();
        if (refVal) refs.push(refVal);
        continue;
      }
      if (SINGLE_VALUE_KEYS.has(tok.key)) {
        const count = (seenSingleKeys.get(tok.key) ?? 0) + 1;
        seenSingleKeys.set(tok.key, count);
        if (count > 1) {
          recDiagnostics.push({
            code: "duplicate-key",
            severity: "error",
            message: `重複的單值欄位 @${tok.key}`,
            line: tok.range.startLine,
            range: tok.range,
            blocking: true,
          });
        } else {
          singleValues[tok.key] = tok.value.trim();
        }
      }
    }

    const rawId = singleValues.id ?? "";
    const hasExplicitId = rawId !== "";
    const recordId = hasExplicitId ? rawId : "";
    // Explicit IDs are the record's stable identity across edits to other records.
    // Missing IDs fall back to the heading line because no stable key exists yet.
    const parseKey = hasExplicitId ? `id:${rawId}` : `missing:${lines[start.idx].lineNumber}`;

    if (!hasExplicitId) {
      recDiagnostics.push({
        code: "missing-id",
        severity: "error",
        message: `紀錄「${start.title}」缺少 @id(...)`,
        line: lines[metaStartIdx].lineNumber,
        recordId: undefined,
        blocking: true,
      });
    } else if (!VALID_ID_PATTERN.test(rawId)) {
      recDiagnostics.push({
        code: "invalid-id",
        severity: "error",
        message: `紀錄 ID「${rawId}」包含無效字元（僅允許英數、底線、連字號）`,
        line: lines[metaStartIdx].lineNumber,
        recordId: rawId,
        blocking: true,
      });
    }

    const status = singleValues.status ?? "";
    if (!status) {
      recDiagnostics.push({
        code: "missing-field",
        severity: "error",
        message: `紀錄「${start.title}」缺少 @status(...)`,
        line: lines[metaStartIdx].lineNumber,
        recordId: recordId || undefined,
        blocking: true,
      });
    } else if (!VALID_STATUSES[recordType].has(status)) {
      recDiagnostics.push({
        code: "invalid-status",
        severity: "error",
        message: `${recordType} 不支援的狀態 @status(${status})`,
        line: lines[metaStartIdx].lineNumber,
        recordId: recordId || undefined,
        blocking: true,
      });
    }

    const validateDateField = (key: string): string | undefined => {
      const value = singleValues[key];
      if (value === undefined) return undefined;
      if (!isValidLocalDate(value)) {
        recDiagnostics.push({
          code: "invalid-date",
          severity: "error",
          message: `日期欄位無效 @${key}(${value})`,
          line: lines[metaStartIdx].lineNumber,
          recordId: recordId || undefined,
          blocking: true,
        });
        return undefined;
      }
      return value;
    };

    const reviewDate = validateDateField("review");
    const snoozeDate = validateDateField("snooze");
    const startDate = validateDateField("start");
    const endDate = validateDateField("end");
    const anchorDate = validateDateField("anchor");
    const archivedDate = validateDateField("archived");
    const createdDate = validateDateField("created");
    const updatedDate = validateDateField("updated");

    let interval: string | undefined;
    if (singleValues.interval !== undefined) {
      const parsedInterval = parseInterval(singleValues.interval);
      if (!parsedInterval) {
        recDiagnostics.push({
          code: "invalid-interval",
          severity: "error",
          message: `週期格式無效 @interval(${singleValues.interval})，應為 Nd/Nw/Nm/Ny`,
          line: lines[metaStartIdx].lineNumber,
          recordId: recordId || undefined,
          blocking: true,
        });
      } else {
        interval = parsedInterval.raw;
      }
    }

    if (startDate && endDate && endDate < startDate) {
      recDiagnostics.push({
        code: "invalid-date",
        severity: "error",
        message: `結束日 ${endDate} 不得早於開始日 ${startDate}`,
        line: lines[metaStartIdx].lineNumber,
        recordId: recordId || undefined,
        blocking: true,
      });
    }

    let outcome: DecisionOutcome | undefined;
    if (singleValues.outcome !== undefined) {
      if (VALID_OUTCOMES.has(singleValues.outcome)) {
        outcome = singleValues.outcome as DecisionOutcome;
      } else {
        recDiagnostics.push({
          code: "invalid-outcome",
          severity: "error",
          message: `無效的決策結果 @outcome(${singleValues.outcome})`,
          line: lines[metaStartIdx].lineNumber,
          recordId: recordId || undefined,
          blocking: true,
        });
      }
    }

    let predictionResult: PredictionResult | undefined;
    if (singleValues.predictionResult !== undefined) {
      if (VALID_PREDICTION_RESULTS.has(singleValues.predictionResult)) {
        predictionResult = singleValues.predictionResult as PredictionResult;
      } else {
        recDiagnostics.push({
          code: "invalid-prediction-result",
          severity: "error",
          message: `無效的預測結果 @predictionResult(${singleValues.predictionResult})`,
          line: lines[metaStartIdx].lineNumber,
          recordId: recordId || undefined,
          blocking: true,
        });
      }
    }

    let conclusion: ExperimentConclusion | undefined;
    if (singleValues.conclusion !== undefined) {
      if (VALID_CONCLUSIONS.has(singleValues.conclusion)) {
        conclusion = singleValues.conclusion as ExperimentConclusion;
      } else {
        recDiagnostics.push({
          code: "invalid-conclusion",
          severity: "error",
          message: `無效的實驗結論 @conclusion(${singleValues.conclusion})`,
          line: lines[metaStartIdx].lineNumber,
          recordId: recordId || undefined,
          blocking: true,
        });
      }
    }

    // Parse top-level H3 sections within this record.
    const h3Indices: Array<{ idx: number; name: string }> = [];
    for (let i = metaEndIdx; i < endIdx; i += 1) {
      if (!topLevel[i]) continue;
      const heading = matchAtxHeading(lines[i].text);
      if (heading && heading.level === 3) {
        h3Indices.push({ idx: i, name: heading.title });
      }
    }

    const freeBodyEnd = h3Indices.length > 0 ? h3Indices[0].idx : endIdx;
    const freeBody = lines.slice(metaEndIdx, freeBodyEnd).map((l) => l.text).join("\n").trim();

    const sections = new Map<string, ParsedH3Section>();
    const duplicateSections: string[] = [];
    const managedSet = MANAGED_H3_BY_TYPE[recordType];
    let obsSlice: { start: number; end: number } | undefined;
    let evSlice: { start: number; end: number } | undefined;

    for (let h = 0; h < h3Indices.length; h += 1) {
      const hEntry = h3Indices[h];
      const hEnd = h + 1 < h3Indices.length ? h3Indices[h + 1].idx : endIdx;
      const headingRange = makeRange(lines, hEntry.idx, hEntry.idx + 1);
      const bodyRange = makeRange(lines, hEntry.idx + 1, hEnd);
      const body = rawText.slice(bodyRange.startOffset, bodyRange.endOffset).replace(/\r\n/g, "\n").trim();

      if (managedSet.has(hEntry.name)) {
        if (sections.has(hEntry.name)) {
          duplicateSections.push(hEntry.name);
          recDiagnostics.push({
            code: "duplicate-h3",
            severity: "error",
            message: `重複的受管欄位 ### ${hEntry.name}`,
            line: headingRange.startLine,
            range: headingRange,
            recordId: recordId || undefined,
            blocking: true,
          });
          continue;
        }
        sections.set(hEntry.name, { name: hEntry.name, headingRange, bodyRange, body });
        if (hEntry.name === "觀察") obsSlice = { start: hEntry.idx + 1, end: hEnd };
        if (hEntry.name === "回顧歷史") evSlice = { start: hEntry.idx + 1, end: hEnd };
      } else if (!sections.has(hEntry.name)) {
        sections.set(hEntry.name, { name: hEntry.name, headingRange, bodyRange, body });
      }
    }

    const metricSection = sections.get("指標");
    const metricDefs = metricSection ? parseMetricDefinitions(metricSection.body) : new Map<string, MetricDefinition>();

    const prediction = recordType === "decision"
      ? parseBinaryPrediction(lines, sections.get("二元預測"), recordId, recDiagnostics)
      : undefined;

    const observations = recordType === "experiment" && obsSlice
      ? parseObservationsSection(lines, obsSlice.start, obsSlice.end, recordId, metricDefs, recDiagnostics)
      : [];

    const events = evSlice
      ? parseEventsSection(lines, evSlice.start, evSlice.end, recordId, recDiagnostics)
      : [];

    // Warn (non-blocking) if reviewed/running records lack submit/start history snapshot.
    let unverifiedHistory = false;
    if (recordType === "decision" && (status === "pending" || status === "reviewed")) {
      const hasSubmit = events.some((ev) => ev.action === "submit");
      if (!hasSubmit) {
        unverifiedHistory = true;
        recDiagnostics.push({
          code: "unverified-history",
          severity: "warning",
          message: `決策「${start.title}」缺乏提交快照事件（不影響閱讀）`,
          line: lines[start.idx].lineNumber,
          recordId: recordId || undefined,
          blocking: false,
        });
      }
    }
    if (recordType === "experiment" && (status === "running" || status === "paused" || status === "completed")) {
      const hasStart = events.some((ev) => ev.action === "start");
      if (!hasStart) {
        unverifiedHistory = true;
        recDiagnostics.push({
          code: "unverified-history",
          severity: "warning",
          message: `實驗「${start.title}」缺乏開始設計快照事件（不影響閱讀）`,
          line: lines[start.idx].lineNumber,
          recordId: recordId || undefined,
          blocking: false,
        });
      }
    }

    // Attach recordId to any diagnostic produced before id was resolved.
    for (const d of recDiagnostics) {
      if (!d.recordId && recordId) d.recordId = recordId;
    }

    const metaParagraphRange = makeRange(lines, metaStartIdx, metaEndIdx);
    const hasBlockingError = recDiagnostics.some((d) => d.blocking);

    records.push({
      parseKey,
      type: recordType,
      id: recordId,
      hasExplicitId,
      title: start.title,
      status,
      reviewDate,
      snoozeDate,
      startDate,
      endDate,
      interval,
      anchorDate,
      archivedDate,
      createdDate,
      updatedDate,
      outcome,
      predictionResult,
      conclusion,
      tags,
      refs,
      metadataTokens: tokens,
      range,
      headingLine: lines[start.idx].lineNumber,
      metaParagraphRange,
      sections,
      duplicateSections,
      freeBody,
      prediction,
      observations,
      events,
      metricDefs,
      hasBlockingError,
      unverifiedHistory,
      diagnostics: recDiagnostics,
      rawText: secRawText,
    });
    diagnostics.push(...recDiagnostics);
  }

  // Document-wide uniqueness checks for id, event id, and obs id.
  const idOccurrences = new Map<string, JournalRecord[]>();
  const eventOccurrences = new Map<string, Array<{ record: JournalRecord; ev: ParsedEvent }>>();
  const obsOccurrences = new Map<string, Array<{ record: JournalRecord; obs: ParsedObservation }>>();

  for (const rec of records) {
    if (rec.hasExplicitId && VALID_ID_PATTERN.test(rec.id)) {
      const list = idOccurrences.get(rec.id) ?? [];
      list.push(rec);
      idOccurrences.set(rec.id, list);
    }
    for (const ev of rec.events) {
      const list = eventOccurrences.get(ev.id) ?? [];
      list.push({ record: rec, ev });
      eventOccurrences.set(ev.id, list);
    }
    for (const obs of rec.observations) {
      const list = obsOccurrences.get(obs.id) ?? [];
      list.push({ record: rec, obs });
      obsOccurrences.set(obs.id, list);
    }
  }

  for (const [id, list] of idOccurrences) {
    if (list.length <= 1) continue;
    // Duplicate IDs are invalid and blocking; keep their render keys unique.
    for (const rec of list) {
      rec.parseKey = `${rec.parseKey}@${rec.headingLine}`;
    }
    for (const rec of list) {
      const diag: Diagnostic = {
        code: "duplicate-id",
        severity: "error",
        message: `重複的紀錄 ID「${id}」（共出現 ${list.length} 次）`,
        line: rec.headingLine,
        range: rec.metaParagraphRange,
        recordId: id,
        blocking: true,
      };
      rec.diagnostics.push(diag);
      rec.hasBlockingError = true;
      diagnostics.push(diag);
    }
  }

  for (const [evId, list] of eventOccurrences) {
    if (list.length <= 1) continue;
    for (const { record, ev } of list) {
      const diag: Diagnostic = {
        code: "duplicate-event-id",
        severity: "error",
        message: `重複的事件 ID「${evId}」（共出現 ${list.length} 次）`,
        line: ev.line,
        range: ev.range,
        recordId: record.id || undefined,
        blocking: true,
      };
      record.diagnostics.push(diag);
      record.hasBlockingError = true;
      diagnostics.push(diag);
    }
  }

  for (const [obsId, list] of obsOccurrences) {
    if (list.length <= 1) continue;
    for (const { record, obs } of list) {
      const diag: Diagnostic = {
        code: "duplicate-obs-id",
        severity: "error",
        message: `重複的觀察 ID「${obsId}」（共出現 ${list.length} 次）`,
        line: obs.line,
        range: obs.range,
        recordId: record.id || undefined,
        blocking: true,
      };
      record.diagnostics.push(diag);
      record.hasBlockingError = true;
      diagnostics.push(diag);
    }
  }

  const recordsById = new Map<string, JournalRecord>();
  for (const rec of records) {
    if (rec.hasExplicitId && (idOccurrences.get(rec.id)?.length ?? 0) === 1) {
      recordsById.set(rec.id, rec);
    }
  }

  // Compute backlinks and detect broken @ref(ID) links.
  const backlinks = new Map<string, string[]>();
  for (const rec of records) {
    for (const refId of rec.refs) {
      if (!recordsById.has(refId)) {
        const diag: Diagnostic = {
          code: "broken-ref",
          severity: "warning",
          message: `失效的引用 @ref(${refId})（本篇筆記找不到此 ID）`,
          line: rec.metaParagraphRange?.startLine ?? rec.headingLine,
          recordId: rec.id || undefined,
          blocking: false,
        };
        rec.diagnostics.push(diag);
        diagnostics.push(diag);
      } else if (rec.id) {
        const list = backlinks.get(refId) ?? [];
        if (!list.includes(rec.id)) list.push(rec.id);
        backlinks.set(refId, list);
      }
    }
  }

  return {
    rawText,
    lineEnding,
    hasTrailingNewline,
    kind,
    header,
    records,
    recordsById,
    freeSections,
    diagnostics,
    backlinks,
    allTags: Array.from(tagSet).sort(),
    lineCount: lines.length,
  };
}
