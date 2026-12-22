import { compareDates, generateUuid, getLocalToday, isValidLocalDate, parseInterval } from "../model/dates.ts";
import {
  SINGLE_VALUE_KEYS,
  VALID_CONCLUSIONS,
  VALID_ID_PATTERN,
  VALID_OUTCOMES,
  VALID_PREDICTION_RESULTS,
  type BinaryPrediction,
  type DecisionOutcome,
  type ExperimentConclusion,
  type JournalRecord,
  type LineEnding,
  type ParsedDocument,
  type PredictionResult,
  type RecordType,
} from "../model/types.ts";
import { computeNextRecurringDate, computeSnoozeDate } from "../scheduler/reviewQueue.ts";
import { previewCarryOverPaste } from "../carryover/carryOver.ts";

export interface TextEdit {
  startOffset: number;
  endOffset: number;
  expectedSlice: string;
  replacement: string;
  description: string;
  recordId?: string;
  eventId?: string;
}

export type CommandResult =
  | { ok: true; edit: TextEdit; noop?: boolean }
  | { ok: false; error: string };

export function applyMinimalEdit(text: string, edit: TextEdit): string {
  const actual = text.slice(edit.startOffset, edit.endOffset);
  if (actual !== edit.expectedSlice) {
    throw new Error("目標文字範圍已變更，已中止寫入以避免覆寫新內容");
  }
  return text.slice(0, edit.startOffset) + edit.replacement + text.slice(edit.endOffset);
}

export function createJournalDocument(year: number, lineEnding: LineEnding = "\n"): string {
  return `# ${year} 年度日誌${lineEnding}${lineEnding}@journal(1) @year(${year})${lineEnding}`;
}

export function previewInsertJournalHeader(text: string, year: number): TextEdit {
  const le: LineEnding = text.includes("\r\n") ? "\r\n" : "\n";
  const header = `# ${year} 年度日誌${le}${le}@journal(1) @year(${year})${le}${le}`;
  return {
    startOffset: 0,
    endOffset: 0,
    expectedSlice: "",
    replacement: header,
    description: `插入 ${year} 年度日誌標頭`,
  };
}

function getRecordOrFail(doc: ParsedDocument, recordId: string): { ok: true; record: JournalRecord } | { ok: false; error: string } {
  if (doc.kind !== "journal") {
    return { ok: false, error: "目前文件不是受支援的 @journal(1) 日誌，已停用結構化寫入" };
  }
  const record = doc.recordsById.get(recordId);
  if (!record) {
    return { ok: false, error: `找不到紀錄 ID「${recordId}」（可能已被移除或存在重複 ID）` };
  }
  if (record.hasBlockingError) {
    return { ok: false, error: `紀錄「${record.title}」含阻斷性格式錯誤，請先於原文修復` };
  }
  return { ok: true, record };
}

function hasEventId(record: JournalRecord, eventId: string | undefined): boolean {
  if (!eventId) return false;
  return record.events.some((ev) => ev.id === eventId);
}

function makeEventId(provided?: string): string {
  return provided && VALID_ID_PATTERN.test(provided) ? provided : `ev-${generateUuid()}`;
}

function formatEventBlock(
  date: string,
  eventId: string,
  action: string,
  summary: string,
  details: string[],
  le: LineEnding,
  at?: string,
): string {
  const atPart = at ? ` @at(${at})` : "";
  const first = `- ${date}${atPart} @event(${eventId}) @action(${action}) ${summary}`;
  if (details.length === 0) return first;
  return [first, ...details.map((d) => `  ${d}`)].join(le);
}

function nowIso(now: Date): string {
  return now.toISOString();
}

/**
 * Updates metadata tokens inside an H2 record's raw text while preserving unknown keys
 * and token order wherever possible.
 */
function updateMetadataInRecordBlock(
  recordRaw: string,
  le: LineEnding,
  updates: {
    set?: Record<string, string | undefined>;
    tags?: string[];
    refs?: string[];
    title?: string;
  },
): string {
  const lines = recordRaw.split(/\r?\n/);
  // Line 0 is the H2 heading.
  if (updates.title !== undefined && /^##\s+/.test(lines[0])) {
    lines[0] = `## ${updates.title.trim()}`;
  }

  let metaIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() !== "") {
      metaIdx = i;
      break;
    }
  }
  if (metaIdx === -1) return recordRaw;

  const existingTokens: Array<{ key: string; value: string }> = [];
  const tokenRe = /@([A-Za-z0-9_-]+)\(([^)]*)\)/g;
  // Handle single or multi-line metadata paragraph.
  let metaEndIdx = metaIdx + 1;
  while (metaEndIdx < lines.length && lines[metaEndIdx].trim() !== "" && !/^#{1,6}\s+/.test(lines[metaEndIdx])) {
    metaEndIdx += 1;
  }
  const metaJoined = lines.slice(metaIdx, metaEndIdx).join(" ");
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(metaJoined)) !== null) {
    existingTokens.push({ key: match[1], value: match[2] });
  }

  const nextTokens: Array<{ key: string; value: string }> = [];
  const appliedKeys = new Set<string>();
  const setMap = updates.set ?? {};

  for (const tok of existingTokens) {
    if (tok.key === "tag" && updates.tags !== undefined) continue;
    if (tok.key === "ref" && updates.refs !== undefined) continue;
    if (Object.prototype.hasOwnProperty.call(setMap, tok.key)) {
      const nextVal = setMap[tok.key];
      appliedKeys.add(tok.key);
      if (nextVal !== undefined && nextVal !== "") {
        nextTokens.push({ key: tok.key, value: nextVal });
      }
      continue;
    }
    nextTokens.push(tok);
  }

  for (const [key, val] of Object.entries(setMap)) {
    if (!appliedKeys.has(key) && val !== undefined && val !== "" && SINGLE_VALUE_KEYS.has(key)) {
      nextTokens.push({ key, value: val });
    }
  }

  if (updates.tags !== undefined) {
    for (const tag of updates.tags) {
      const cleaned = tag.trim();
      if (cleaned) nextTokens.push({ key: "tag", value: cleaned });
    }
  }
  if (updates.refs !== undefined) {
    for (const ref of updates.refs) {
      const cleaned = ref.trim();
      if (cleaned) nextTokens.push({ key: "ref", value: cleaned });
    }
  }

  const newMetaLine = nextTokens.map((t) => `@${t.key}(${t.value})`).join(" ");
  const hasTrailingEmpty = recordRaw.endsWith("\r\n") || recordRaw.endsWith("\n");
  lines.splice(metaIdx, metaEndIdx - metaIdx, newMetaLine);
  let rebuilt = lines.join(le);
  if (hasTrailingEmpty && !rebuilt.endsWith(le)) rebuilt += le;
  return rebuilt;
}

/**
 * Sets or inserts a managed H3 section body inside an H2 record block,
 * preserving every other section (including unknown H3/H4+ and free paragraphs).
 */
function upsertH3Section(
  recordRaw: string,
  sectionName: string,
  newBody: string,
  le: LineEnding,
): string {
  const lines = recordRaw.split(/\r?\n/);
  // Remove trailing split artifact if recordRaw ends with newline.
  const trailingNewline = recordRaw.endsWith("\n");
  if (trailingNewline && lines[lines.length - 1] === "") lines.pop();

  let inFence = false;
  let foundIdx = -1;
  let endIdx = lines.length;

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s{0,3}(?:`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const h3Match = /^###\s+(.*?)\s*$/.exec(line);
    if (h3Match) {
      if (foundIdx !== -1) {
        endIdx = i;
        break;
      }
      if (h3Match[1].trim() === sectionName) {
        foundIdx = i;
      }
    }
  }

  const bodyLines = newBody.replace(/\r?\n/g, le).split(le);
  const replacementLines = [`### ${sectionName}`, ...bodyLines, ""];

  if (foundIdx !== -1) {
    lines.splice(foundIdx, endIdx - foundIdx, ...replacementLines);
  } else {
    // Insert before ### 回顧歷史 if present, else at end of record block.
    let historyIdx = -1;
    inFence = false;
    if (sectionName !== "回顧歷史") {
      for (let i = 1; i < lines.length; i += 1) {
        if (/^\s{0,3}(?:`{3,}|~{3,})/.test(lines[i])) {
          inFence = !inFence;
          continue;
        }
        if (!inFence && /^###\s+回顧歷史\s*$/.test(lines[i])) {
          historyIdx = i;
          break;
        }
      }
    }
    if (historyIdx !== -1) {
      lines.splice(historyIdx, 0, ...replacementLines);
    } else {
      while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
      lines.push("", ...replacementLines);
    }
  }

  // Ensure exactly one trailing blank line separator if record had trailing newline.
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  const suffix = trailingNewline ? le + le : "";
  return lines.join(le) + (lines.length > 0 && trailingNewline ? (recordRaw.endsWith(le + le) ? le + le : le) : (suffix ? le : ""));
}

function appendLineToH3List(
  recordRaw: string,
  sectionName: string,
  entryBlock: string,
  le: LineEnding,
): string {
  const lines = recordRaw.split(/\r?\n/);
  const trailingNewline = recordRaw.endsWith("\n");
  const hadDoubleTrailing = recordRaw.endsWith("\n\n") || recordRaw.endsWith("\r\n\r\n");
  if (trailingNewline && lines[lines.length - 1] === "") lines.pop();

  let inFence = false;
  let foundIdx = -1;
  let endIdx = lines.length;
  for (let i = 1; i < lines.length; i += 1) {
    if (/^\s{0,3}(?:`{3,}|~{3,})/.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h3 = /^###\s+(.*?)\s*$/.exec(lines[i]);
    if (h3) {
      if (foundIdx !== -1) {
        endIdx = i;
        break;
      }
      if (h3[1].trim() === sectionName) foundIdx = i;
    }
  }

  const entryLines = entryBlock.split(/\r?\n/);
  if (foundIdx !== -1) {
    let insertAt = endIdx;
    while (insertAt > foundIdx + 1 && lines[insertAt - 1].trim() === "") {
      insertAt -= 1;
    }
    lines.splice(insertAt, 0, ...entryLines);
  } else {
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
    lines.push("", `### ${sectionName}`, ...entryLines);
  }

  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  const tail = hadDoubleTrailing ? le + le : trailingNewline ? le : "";
  return lines.join(le) + tail;
}

function updateFreeBody(recordRaw: string, newFreeBody: string, le: LineEnding): string {
  const lines = recordRaw.split(/\r?\n/);
  const trailingNewline = recordRaw.endsWith("\n");
  const hadDoubleTrailing = recordRaw.endsWith("\n\n") || recordRaw.endsWith("\r\n\r\n");
  if (trailingNewline && lines[lines.length - 1] === "") lines.pop();

  let metaIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() !== "") {
      metaIdx = i;
      break;
    }
  }
  if (metaIdx === -1) return recordRaw;
  let metaEndIdx = metaIdx + 1;
  while (metaEndIdx < lines.length && lines[metaEndIdx].trim() !== "" && !/^#{1,6}\s+/.test(lines[metaEndIdx])) {
    metaEndIdx += 1;
  }

  let firstH3 = lines.length;
  let inFence = false;
  for (let i = metaEndIdx; i < lines.length; i += 1) {
    if (/^\s{0,3}(?:`{3,}|~{3,})/.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^###\s+/.test(lines[i])) {
      firstH3 = i;
      break;
    }
  }

  const bodyLines = newFreeBody.trim() ? ["", ...newFreeBody.replace(/\r?\n/g, le).split(le), ""] : [""];
  lines.splice(metaEndIdx, firstH3 - metaEndIdx, ...bodyLines);
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  const tail = hadDoubleTrailing ? le + le : trailingNewline ? le : "";
  return lines.join(le) + tail;
}

function formatBinaryPredictionMeta(pred: BinaryPrediction): string {
  const metaParts: string[] = [];
  if (pred.confidence !== undefined) metaParts.push(`@confidence(${pred.confidence})`);
  if (pred.deadline) metaParts.push(`@deadline(${pred.deadline})`);
  return metaParts.join(" ");
}

function formatBinaryPredictionBody(pred: BinaryPrediction, le: LineEnding): string {
  const meta = formatBinaryPredictionMeta(pred);
  const lines: string[] = [];
  if (meta) lines.push(meta, "");
  if (pred.proposition.trim()) lines.push(pred.proposition.trim());
  if (pred.criteria.trim()) lines.push(`判定標準：${pred.criteria.trim()}`);
  return lines.join(le);
}

/**
 * Rewrites only the prediction tokens the form owns. Unknown tokens such as
 * @source(...) stay byte-identical.
 */
function patchBinaryPredictionMetadataLine(line: string, pred: BinaryPrediction): string {
  const replaceToken = (key: "confidence" | "deadline", value: string | undefined) => {
    const token = new RegExp(`@${key}\\([^)]*\\)`);
    if (value === undefined) {
      line = line.replace(new RegExp(`\\s*@${key}\\([^)]*\\)`), "");
      return;
    }
    if (token.test(line)) {
      line = line.replace(token, `@${key}(${value})`);
      return;
    }
    const trimmed = line.trimEnd();
    line = `${trimmed}${trimmed ? " " : ""}@${key}(${value})`;
  };
  replaceToken("confidence", pred.confidence !== undefined ? String(pred.confidence) : undefined);
  replaceToken("deadline", pred.deadline);
  return line.trim();
}

/**
 * Applies the prediction form to an existing section without rebuilding it:
 * unchanged managed values leave the whole section untouched, and a managed
 * token edit keeps unknown metadata tokens plus untouched prose bytes.
 */
function patchBinaryPredictionBody(
  existingBody: string,
  pred: BinaryPrediction,
  parsed: BinaryPrediction | undefined,
): string {
  const lines = existingBody.split("\n");
  let metaIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() !== "") {
      metaIdx = i;
      break;
    }
  }
  const hasMeta = metaIdx !== -1 && lines[metaIdx].trimStart().startsWith("@");
  const proseUnchanged = Boolean(
    parsed &&
      parsed.proposition === pred.proposition &&
      parsed.criteria === pred.criteria,
  );
  const metaLine = hasMeta
    ? patchBinaryPredictionMetadataLine(lines[metaIdx], pred)
    : formatBinaryPredictionMeta(pred);
  const prose = proseUnchanged
    ? lines.slice(hasMeta ? metaIdx + 1 : Math.max(metaIdx, 0))
    : [
        ...(pred.proposition.trim() ? [pred.proposition.trim()] : []),
        ...(pred.criteria.trim() ? [`判定標準：${pred.criteria.trim()}`] : []),
      ];
  const nextLines = proseUnchanged
    ? metaLine
      ? hasMeta
        ? [metaLine, ...prose]
        : [metaLine, "", ...prose]
      : prose
    : metaLine
      ? [metaLine, ...(prose.length ? ["", ...prose] : [])]
      : prose;
  return nextLines.join("\n").trim();
}

function replaceRecordSlice(record: JournalRecord, updatedRaw: string, description: string, eventId?: string, today = getLocalToday()): CommandResult {
  // The parser verified a single metadata token. Skip the title and
  // replace only that first occurrence, leaving body examples untouched.
  if (record.updatedDate && updatedRaw !== record.rawText) {
    const token = `@updated(${record.updatedDate})`;
    const at = updatedRaw.indexOf(token, updatedRaw.indexOf("\n") + 1);
    if (at >= 0) updatedRaw = updatedRaw.slice(0, at) + `@updated(${today})` + updatedRaw.slice(at + token.length);
  }
  return {
    ok: true,
    edit: {
      startOffset: record.range.startOffset,
      endOffset: record.range.endOffset,
      expectedSlice: record.rawText,
      replacement: updatedRaw,
      description,
      recordId: record.id,
      eventId,
    },
  };
}

function appendRecordAtEof(doc: ParsedDocument, block: string, description: string, recordId?: string): CommandResult {
  const le = doc.lineEnding;
  const raw = doc.rawText;
  let prefix = "";
  if (raw.length === 0) {
    prefix = "";
  } else if (raw.endsWith("\n\n") || raw.endsWith("\r\n\r\n")) {
    prefix = "";
  } else if (raw.endsWith("\n")) {
    prefix = le;
  } else {
    prefix = le + le;
  }
  const suffix = doc.hasTrailingNewline ? le : "";
  return {
    ok: true,
    edit: {
      startOffset: raw.length,
      endOffset: raw.length,
      expectedSlice: "",
      replacement: `${prefix}${block}${suffix}`,
      description,
      recordId,
    },
  };
}

export interface CreateRecordInput {
  type: RecordType;
  title: string;
  id?: string;
  reviewDate?: string;
  startDate?: string;
  interval?: string;
  tags?: string[];
  refs?: string[];
  freeBody?: string;
  sections?: Record<string, string>;
  prediction?: BinaryPrediction;
}

export function buildCreateRecordCommand(doc: ParsedDocument, input: CreateRecordInput, now: Date = new Date()): CommandResult {
  if (doc.kind !== "journal") {
    return { ok: false, error: "目前文件尚未建立日誌標頭或版本不支援" };
  }
  const title = input.title.trim();
  if (!title) return { ok: false, error: "標題不得為空" };

  const id = input.id?.trim() || `${input.type[0]}-${generateUuid()}`;
  if (!VALID_ID_PATTERN.test(id)) {
    return { ok: false, error: `ID「${id}」包含無效字元` };
  }
  if (doc.recordsById.has(id)) {
    return { ok: false, error: `ID「${id}」已存在` };
  }

  if (input.interval && !parseInterval(input.interval)) {
    return { ok: false, error: "週期請填正整數與 d、w、m 或 y" };
  }
  if (input.reviewDate && !isValidLocalDate(input.reviewDate)) {
    return { ok: false, error: `回顧日格式無效：${input.reviewDate}` };
  }
  if (input.startDate && !isValidLocalDate(input.startDate)) {
    return { ok: false, error: `開始日格式無效：${input.startDate}` };
  }

  const le = doc.lineEnding;
  const defaultStatus = input.type === "decision"
    ? "draft"
    : input.type === "experiment"
      ? "planned"
      : "active";

  const today = getLocalToday(now);
  const metaParts = [`@type(${input.type})`, `@id(${id})`, `@status(${defaultStatus})`, `@created(${today})`, `@updated(${today})`];
  if (input.startDate) metaParts.push(`@start(${input.startDate})`);
  if (input.reviewDate) metaParts.push(`@review(${input.reviewDate})`);
  if (input.interval) metaParts.push(`@interval(${input.interval})`);
  for (const tag of input.tags ?? []) {
    const cleaned = tag.trim();
    if (cleaned) metaParts.push(`@tag(${cleaned})`);
  }
  for (const ref of input.refs ?? []) {
    const cleaned = ref.trim();
    if (cleaned) metaParts.push(`@ref(${cleaned})`);
  }

  const parts: string[] = [`## ${title}`, "", metaParts.join(" ")];
  if (input.freeBody?.trim()) {
    parts.push("", input.freeBody.trim());
  }
  if (input.sections) {
    for (const [k, v] of Object.entries(input.sections)) {
      if (v.trim()) {
        parts.push("", `### ${k}`, v.trim());
      }
    }
  }
  if (input.type === "decision" && input.prediction) {
    parts.push("", "### 二元預測", formatBinaryPredictionBody(input.prediction, le));
  }

  const evId = makeEventId();
  parts.push(
    "",
    "### 回顧歷史",
    formatEventBlock(today, evId, "create", `建立${input.type}「${title}」`, [], le, nowIso(now)),
  );

  return appendRecordAtEof(doc, parts.join(le), `建立 ${title}`, id);
}

export interface UpdateRecordPatch {
  title?: string;
  tags?: string[];
  refs?: string[];
  reviewDate?: string;
  startDate?: string;
  endDate?: string;
  interval?: string;
  freeBody?: string;
  sections?: Record<string, string>;
  prediction?: BinaryPrediction | null;
}

export function buildUpdateRecordCommand(doc: ParsedDocument, recordId: string, patch: UpdateRecordPatch): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  const le = doc.lineEnding;

  if (patch.interval && !parseInterval(patch.interval)) {
    return { ok: false, error: "週期請填正整數與 d、w、m 或 y" };
  }
  if (patch.reviewDate !== undefined && patch.reviewDate !== "" && !isValidLocalDate(patch.reviewDate)) {
    return { ok: false, error: `回顧日格式無效：${patch.reviewDate}` };
  }
  if (patch.startDate !== undefined && patch.startDate !== "" && !isValidLocalDate(patch.startDate)) {
    return { ok: false, error: `開始日格式無效：${patch.startDate}` };
  }
  if (patch.endDate !== undefined && patch.endDate !== "" && !isValidLocalDate(patch.endDate)) {
    return { ok: false, error: `結束日格式無效：${patch.endDate}` };
  }
  const effectiveStart = patch.startDate !== undefined ? patch.startDate : record.startDate;
  const effectiveEnd = patch.endDate !== undefined ? patch.endDate : record.endDate;
  if (effectiveStart && effectiveEnd && compareDates(effectiveEnd, effectiveStart) < 0) {
    return { ok: false, error: `結束日 (${effectiveEnd}) 不得早於開始日 (${effectiveStart})` };
  }

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    title: patch.title,
    tags: patch.tags,
    refs: patch.refs,
    set: {
      ...(patch.reviewDate !== undefined ? { review: patch.reviewDate || undefined } : {}),
      ...(patch.startDate !== undefined ? { start: patch.startDate || undefined } : {}),
      ...(patch.endDate !== undefined ? { end: patch.endDate || undefined } : {}),
      ...(patch.interval !== undefined ? { interval: patch.interval || undefined } : {}),
    },
  });

  if (patch.freeBody !== undefined) {
    updated = updateFreeBody(updated, patch.freeBody, le);
  }
  if (patch.sections) {
    for (const [name, body] of Object.entries(patch.sections)) {
      const desired = body.trim();
      // Unchanged sections stay byte-identical instead of being reformatted.
      if ((record.sections.get(name)?.body ?? "") === desired) continue;
      if (desired !== "" || record.sections.has(name)) {
        updated = upsertH3Section(updated, name, desired, le);
      }
    }
  }
  if (patch.prediction !== undefined) {
    if (patch.prediction === null) {
      if (record.sections.has("二元預測")) {
        updated = upsertH3Section(updated, "二元預測", "", le);
      }
    } else {
      const parsed = record.prediction;
      const unchanged = Boolean(
        parsed &&
          parsed.confidence === patch.prediction.confidence &&
          parsed.deadline === patch.prediction.deadline &&
          parsed.proposition === patch.prediction.proposition &&
          parsed.criteria === patch.prediction.criteria,
      );
      if (!unchanged) {
        const existingBody = record.sections.get("二元預測")?.body ?? "";
        const nextBody = patchBinaryPredictionBody(existingBody, patch.prediction, parsed);
        if (nextBody !== existingBody) updated = upsertH3Section(updated, "二元預測", nextBody, le);
      }
    }
  }

  if (updated === record.rawText) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: updated, description: "無變更", recordId } };
  }
  return replaceRecordSlice(record, updated, `更新紀錄「${record.title}」`);
}

// ---------- Decision state machine ----------

export function buildSubmitDecisionCommand(
  doc: ParsedDocument,
  recordId: string,
  options: { now?: Date; eventId?: string } = {},
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "decision") return { ok: false, error: "此操作僅適用於決策紀錄" };
  if (hasEventId(record, options.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: options.eventId } };
  }
  if (record.status !== "draft") {
    return { ok: false, error: `非法狀態轉移：${record.status} → pending（僅 draft 可提交）` };
  }

  const choice = record.sections.get("選擇")?.body.trim() ?? "";
  const rationale = record.sections.get("理由")?.body.trim() ?? "";
  const expected = record.sections.get("預期結果")?.body.trim() ?? "";
  if (!record.title.trim()) return { ok: false, error: "提交決策需要標題" };
  if (!choice) return { ok: false, error: "提交決策需要填寫「選擇」" };
  if (!rationale) return { ok: false, error: "提交決策需要填寫「理由」" };
  if (!expected) return { ok: false, error: "提交決策需要填寫「預期結果」" };
  if (!record.reviewDate) return { ok: false, error: "提交決策需要指定回顧日 (@review)" };

  const details = [
    `choice: ${choice}`,
    `rationale: ${rationale}`,
    `expected: ${expected}`,
    `reviewDate: ${record.reviewDate}`,
  ];

  const pred = record.prediction;
  if (pred) {
    if (!pred.proposition.trim() || !pred.criteria.trim() || !pred.deadline || pred.confidence === undefined) {
      return { ok: false, error: "二元預測必須同時填寫命題、判定標準、截止日及 0–100 整數成立機率" };
    }
    details.push(
      `confidence: ${pred.confidence}`,
      `deadline: ${pred.deadline}`,
      `proposition: ${pred.proposition}`,
      `criteria: ${pred.criteria}`,
    );
  }

  const now = options.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(options.eventId);
  const le = doc.lineEnding;
  let updated = updateMetadataInRecordBlock(record.rawText, le, { set: { status: "pending" } });
  const summary = pred
    ? `初次提交，成立機率 ${pred.confidence}%`
    : "初次提交決策";
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "submit", summary, details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `提交決策「${record.title}」`, evId, today);
}

export function buildCompleteDecisionReviewCommand(
  doc: ParsedDocument,
  recordId: string,
  input: {
    actualResult: string;
    outcome: DecisionOutcome;
    predictionResult?: PredictionResult;
    evidence?: string;
    lessons?: string;
    nextStep?: string;
    now?: Date;
    eventId?: string;
  },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "decision") return { ok: false, error: "此操作僅適用於決策紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "pending") {
    return { ok: false, error: `非法狀態轉移：${record.status} → reviewed（僅 pending 可完成回顧）` };
  }
  if (!input.actualResult.trim()) return { ok: false, error: "完成回顧必須填寫「實際結果」" };
  if (!VALID_OUTCOMES.has(input.outcome)) return { ok: false, error: `無效的決策結果：${input.outcome}` };
  if (input.predictionResult !== undefined && !VALID_PREDICTION_RESULTS.has(input.predictionResult)) {
    return { ok: false, error: `無效的預測結果：${input.predictionResult}` };
  }

  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: {
      status: "reviewed",
      outcome: input.outcome,
      predictionResult: input.predictionResult ?? record.predictionResult,
      snooze: undefined,
    },
  });
  updated = upsertH3Section(updated, "實際結果", input.actualResult.trim(), le);
  if (input.evidence !== undefined) updated = upsertH3Section(updated, "證據", input.evidence.trim(), le);
  if (input.lessons !== undefined) updated = upsertH3Section(updated, "教訓", input.lessons.trim(), le);
  if (input.nextStep !== undefined) updated = upsertH3Section(updated, "下一步", input.nextStep.trim(), le);

  const details = [
    `originalReview: ${record.reviewDate ?? "(無)"}`,
    `outcome: ${input.outcome}`,
    ...(input.predictionResult ? [`predictionResult: ${input.predictionResult}`] : []),
    `actualResult: ${input.actualResult.trim()}`,
  ];
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "review", `完成回顧（結果：${input.outcome}）`, details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `完成決策回顧「${record.title}」`, evId, today);
}

export function buildReopenDecisionCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { newReviewDate: string; reason: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "decision") return { ok: false, error: "此操作僅適用於決策紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "reviewed") {
    return { ok: false, error: `非法狀態轉移：${record.status} → pending（僅 reviewed 可重開）` };
  }
  if (!isValidLocalDate(input.newReviewDate)) {
    return { ok: false, error: `無效的新回顧日：${input.newReviewDate}` };
  }
  if (!input.reason.trim()) {
    return { ok: false, error: "重開決策必須填寫原因" };
  }

  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  // Preserve previous outcome/predictionResult in history; keep original prediction section untouched.
  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: {
      status: "pending",
      review: input.newReviewDate,
      snooze: undefined,
    },
  });
  const details = [
    `previousOutcome: ${record.outcome ?? "(無)"}`,
    `previousPredictionResult: ${record.predictionResult ?? "(無)"}`,
    `previousReview: ${record.reviewDate ?? "(無)"}`,
    `nextReview: ${input.newReviewDate}`,
    `reason: ${input.reason.trim()}`,
  ];
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "reopen", `重開決策，下次檢視 ${input.newReviewDate}`, details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `重開決策「${record.title}」`, evId, today);
}

export function buildCancelDecisionCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { reason?: string; now?: Date; eventId?: string } = {},
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "decision") return { ok: false, error: "此操作僅適用於決策紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "draft" && record.status !== "pending") {
    return { ok: false, error: `非法狀態轉移：${record.status} → cancelled` };
  }
  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, { set: { status: "cancelled", snooze: undefined } });
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "cancel", "取消決策", input.reason?.trim() ? [`reason: ${input.reason.trim()}`] : [], le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `取消決策「${record.title}」`, evId, today);
}

// ---------- Experiment state machine ----------

export function buildStartExperimentCommand(
  doc: ParsedDocument,
  recordId: string,
  options: { now?: Date; eventId?: string } = {},
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "experiment") return { ok: false, error: "此操作僅適用於實驗紀錄" };
  if (hasEventId(record, options.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: options.eventId } };
  }
  if (record.status !== "planned") {
    return { ok: false, error: `非法狀態轉移：${record.status} → running（僅 planned 可開始）` };
  }

  const hypothesis = record.sections.get("假設")?.body.trim() ?? "";
  const successCriteria = record.sections.get("成功條件")?.body.trim() ?? "";
  if (!hypothesis) return { ok: false, error: "開始實驗需要填寫「假設」" };
  if (!successCriteria) return { ok: false, error: "開始實驗需要填寫「成功條件」" };
  if (!record.startDate) return { ok: false, error: "開始實驗需要指定開始日 (@start)" };
  if (!record.reviewDate) return { ok: false, error: "開始實驗需要指定回顧日 (@review)" };

  const now = options.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(options.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, { set: { status: "running" } });
  const details = [
    `hypothesis: ${hypothesis}`,
    `successCriteria: ${successCriteria}`,
    `startDate: ${record.startDate}`,
    `reviewDate: ${record.reviewDate}`,
  ];
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "start", "開始實驗並凍結原始設計", details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `開始實驗「${record.title}」`, evId, today);
}

export function buildPauseExperimentCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { reason?: string; now?: Date; eventId?: string } = {},
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "experiment") return { ok: false, error: "此操作僅適用於實驗紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "running") {
    return { ok: false, error: `非法狀態轉移：${record.status} → paused` };
  }

  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, { set: { status: "paused" } });
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "pause", "暫停實驗", input.reason?.trim() ? [`reason: ${input.reason.trim()}`] : [], le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `暫停實驗「${record.title}」`, evId, today);
}

export function buildResumeExperimentCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { nextReviewDate?: string; reason?: string; now?: Date; eventId?: string } = {},
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "experiment") return { ok: false, error: "此操作僅適用於實驗紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "paused") {
    return { ok: false, error: `非法狀態轉移：${record.status} → running（僅 paused 可恢復）` };
  }
  if (input.nextReviewDate && !isValidLocalDate(input.nextReviewDate)) {
    return { ok: false, error: `無效的回顧日：${input.nextReviewDate}` };
  }

  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: {
      status: "running",
      ...(input.nextReviewDate ? { review: input.nextReviewDate, snooze: undefined } : {}),
    },
  });
  const details: string[] = [];
  if (input.reason?.trim()) details.push(`reason: ${input.reason.trim()}`);
  if (input.nextReviewDate) details.push(`nextReview: ${input.nextReviewDate}`);
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "resume", "恢復實驗", details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `恢復實驗「${record.title}」`, evId, today);
}

export function buildExperimentStageReviewCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { progressNote: string; nextReviewDate: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "experiment") return { ok: false, error: "此操作僅適用於實驗紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "running" && record.status !== "paused") {
    return { ok: false, error: `狀態 ${record.status} 無法進行階段回顧` };
  }
  if (!input.progressNote.trim()) return { ok: false, error: "階段回顧請填寫進度說明" };
  if (!isValidLocalDate(input.nextReviewDate)) return { ok: false, error: `無效的下次檢視日：${input.nextReviewDate}` };

  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(optionsDateOrUndefined(input.eventId));
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: { review: input.nextReviewDate, snooze: undefined },
  });
  const details = [
    `originalReview: ${record.reviewDate ?? "(無)"}`,
    `nextReview: ${input.nextReviewDate}`,
    `progress: ${input.progressNote.trim()}`,
  ];
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "stage-review", `階段回顧，下次 ${input.nextReviewDate}`, details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `階段回顧「${record.title}」`, evId, today);
}

function optionsDateOrUndefined(s?: string): string | undefined {
  return s && s.trim() ? s.trim() : undefined;
}

export function buildAddObservationCommand(
  doc: ParsedDocument,
  recordId: string,
  input: {
    observedAt: string;
    group?: string;
    metric?: string;
    value?: number;
    unit?: string;
    note: string;
    obsId?: string;
    now?: Date;
  },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "experiment") return { ok: false, error: "觀察僅適用於實驗紀錄" };
  if (!isValidLocalDate(input.observedAt)) return { ok: false, error: `觀察日期無效：${input.observedAt}` };

  const obsId = input.obsId?.trim() || `o-${generateUuid()}`;
  if (!VALID_ID_PATTERN.test(obsId)) return { ok: false, error: `觀察 ID 格式無效：${obsId}` };
  if (doc.records.some((r) => r.observations.some((o) => o.id === obsId))) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複觀察已略過", recordId } };
  }

  let unitToWrite = input.unit?.trim() || undefined;
  if (input.value !== undefined) {
    if (!Number.isFinite(input.value)) return { ok: false, error: "觀察數值必須為有限數" };
    if (!input.metric?.trim()) return { ok: false, error: "填寫數值時必須指定指標代碼 (@metric)" };
    const metricName = input.metric.trim();
    const def = record.metricDefs.get(metricName);
    const existingUnit = def?.unit ?? record.observations.find((o) => o.metric === metricName && o.unit)?.unit;
    if (existingUnit && unitToWrite && unitToWrite !== existingUnit) {
      return { ok: false, error: `指標 ${metricName} 單位不一致：預期 ${existingUnit}，實際 ${unitToWrite}` };
    }
    if (!unitToWrite && existingUnit) {
      unitToWrite = existingUnit;
    }
  }

  const tokens = [`- ${input.observedAt}`, `@obs(${obsId})`];
  if (input.group?.trim()) tokens.push(`@group(${input.group.trim()})`);
  if (input.metric?.trim()) tokens.push(`@metric(${input.metric.trim()})`);
  if (input.value !== undefined) tokens.push(`@value(${input.value})`);
  if (unitToWrite) tokens.push(`@unit(${unitToWrite})`);
  if (input.note.trim()) tokens.push(input.note.trim());

  const le = doc.lineEnding;
  const updated = appendLineToH3List(record.rawText, "觀察", tokens.join(" "), le);
  return replaceRecordSlice(record, updated, `新增觀察至「${record.title}」`, undefined, getLocalToday(input.now));
}

export function buildCorrectObservationCommand(
  doc: ParsedDocument,
  recordId: string,
  input: {
    obsId: string;
    newValue?: number;
    newUnit?: string;
    newNote?: string;
    reason: string;
    now?: Date;
    eventId?: string;
  },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "experiment") return { ok: false, error: "此操作僅適用於實驗紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複更正已略過", recordId, eventId: input.eventId } };
  }
  const obs = record.observations.find((o) => o.id === input.obsId);
  if (!obs) return { ok: false, error: `找不到觀察 ID「${input.obsId}」` };
  if (!input.reason.trim()) return { ok: false, error: "更正觀察必須填寫理由" };

  if (input.newValue !== undefined) {
    if (!Number.isFinite(input.newValue)) return { ok: false, error: "觀察數值必須為有限數" };
    if (obs.metric) {
      const def = record.metricDefs.get(obs.metric);
      const expectedUnit = def?.unit ?? obs.unit;
      if (expectedUnit && input.newUnit && input.newUnit !== expectedUnit) {
        return { ok: false, error: `指標 ${obs.metric} 單位不一致：預期 ${expectedUnit}，實際 ${input.newUnit}` };
      }
    }
  }

  const parts = [`- ${obs.observedAt}`, `@obs(${obs.id})`];
  if (obs.group) parts.push(`@group(${obs.group})`);
  if (obs.metric) parts.push(`@metric(${obs.metric})`);
  const val = input.newValue !== undefined ? input.newValue : obs.value;
  if (val !== undefined) parts.push(`@value(${val})`);
  const unit = input.newUnit ?? obs.unit;
  if (unit) parts.push(`@unit(${unit})`);
  const note = input.newNote !== undefined ? input.newNote.trim() : obs.note;
  if (note) parts.push(note);
  const replacementLine = parts.join(" ");

  const le = doc.lineEnding;
  let updated = record.rawText.replace(obs.rawLine, replacementLine);
  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(input.eventId);
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(
      today,
      evId,
      "correct-obs",
      `更正觀察 ${obs.id}`,
      [
        `obsId: ${obs.id}`,
        `oldValue: ${obs.value ?? "(無)"}`,
        `newValue: ${val ?? "(無)"}`,
        `reason: ${input.reason.trim()}`,
      ],
      le,
      nowIso(now),
    ),
    le,
  );
  return replaceRecordSlice(record, updated, `更正觀察 ${obs.id}`, evId, today);
}

export function buildCompleteExperimentCommand(
  doc: ParsedDocument,
  recordId: string,
  input: {
    endDate: string;
    conclusion: ExperimentConclusion;
    conclusionText: string;
    nextStep?: string;
    now?: Date;
    eventId?: string;
  },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "experiment") return { ok: false, error: "此操作僅適用於實驗紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "running") {
    return { ok: false, error: `非法狀態轉移：${record.status} → completed（僅 running 可結案）` };
  }
  if (!isValidLocalDate(input.endDate)) return { ok: false, error: `結束日無效：${input.endDate}` };
  if (record.startDate && compareDates(input.endDate, record.startDate) < 0) {
    return { ok: false, error: `結束日 (${input.endDate}) 不得早於開始日 (${record.startDate})` };
  }
  if (!VALID_CONCLUSIONS.has(input.conclusion)) return { ok: false, error: `無效的結論：${input.conclusion}` };
  if (!input.conclusionText.trim()) return { ok: false, error: "結案必須填寫結論說明" };

  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: {
      status: "completed",
      end: input.endDate,
      conclusion: input.conclusion,
      snooze: undefined,
    },
  });
  updated = upsertH3Section(updated, "結論", input.conclusionText.trim(), le);
  if (input.nextStep !== undefined) updated = upsertH3Section(updated, "下一步", input.nextStep.trim(), le);
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(
      today,
      evId,
      "complete",
      `實驗結案（${input.conclusion}）`,
      [
        `endDate: ${input.endDate}`,
        `conclusion: ${input.conclusion}`,
        `summary: ${input.conclusionText.trim()}`,
      ],
      le,
      nowIso(now),
    ),
    le,
  );
  return replaceRecordSlice(record, updated, `結案實驗「${record.title}」`, evId, today);
}

export function buildAbandonExperimentCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { reason: string; endDate?: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "experiment") return { ok: false, error: "此操作僅適用於實驗紀錄" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status === "completed" || record.status === "abandoned") {
    return { ok: false, error: `非法狀態轉移：${record.status} → abandoned` };
  }
  if (!input.reason.trim()) return { ok: false, error: "中止實驗必須填寫理由" };
  const endDate = input.endDate || getLocalToday(input.now ?? new Date());
  if (!isValidLocalDate(endDate)) return { ok: false, error: `結束日無效：${endDate}` };
  if (record.startDate && compareDates(endDate, record.startDate) < 0) {
    return { ok: false, error: `結束日 (${endDate}) 不得早於開始日 (${record.startDate})` };
  }

  const now = input.now ?? new Date();
  const today = getLocalToday(now);
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: { status: "abandoned", end: endDate, snooze: undefined },
  });
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(today, evId, "abandon", "中止實驗", [`reason: ${input.reason.trim()}`, `endDate: ${endDate}`], le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `中止實驗「${record.title}」`, evId, today);
}

// ---------- Review Queue & general review commands ----------

export function buildSnoozeCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { daysOrDate: number | string; reason?: string; today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (!record.reviewDate) return { ok: false, error: "此紀錄尚未設定回顧日 (@review)" };

  const currentEffective = record.snoozeDate && compareDates(record.snoozeDate, record.reviewDate) > 0
    ? record.snoozeDate
    : record.reviewDate;
  const computed = computeSnoozeDate(record.reviewDate, currentEffective, input.today, input.daysOrDate);
  if (!computed.ok) return computed;

  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, { set: { snooze: computed.date } });
  const details = [
    `originalReview: ${record.reviewDate}`,
    `snoozeUntil: ${computed.date}`,
    ...(input.reason?.trim() ? [`reason: ${input.reason.trim()}`] : []),
  ];
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(input.today, evId, "snooze", `延後至 ${computed.date}`, details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `延後「${record.title}」至 ${computed.date}`, evId, input.today);
}

export function buildRescheduleCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { newReviewDate: string; reason?: string; today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (!isValidLocalDate(input.newReviewDate)) return { ok: false, error: `無效的改期日期：${input.newReviewDate}` };

  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: {
      review: input.newReviewDate,
      snooze: undefined,
      // Rescheduling resets the recurring anchor to the new date.
      ...(record.interval ? { anchor: input.newReviewDate } : {}),
    },
  });
  const details = [
    `originalReview: ${record.reviewDate ?? "(無)"}`,
    `nextReview: ${input.newReviewDate}`,
    ...(input.reason?.trim() ? [`reason: ${input.reason.trim()}`] : []),
  ];
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(input.today, evId, "reschedule", `改期至 ${input.newReviewDate}`, details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `改期「${record.title}」至 ${input.newReviewDate}`, evId, input.today);
}

export function buildCompleteReviewCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { note?: string; today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "review") return { ok: false, error: "此操作僅適用於一般回顧項目" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "active") {
    return { ok: false, error: `非法狀態轉移：${record.status}（僅 active 可完成）` };
  }

  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  if (record.interval && record.reviewDate) {
    const next = computeNextRecurringDate(record.reviewDate, record.interval, input.today, record.anchorDate);
    if (!next.ok) return next;
    let updated = updateMetadataInRecordBlock(record.rawText, le, {
      set: {
        review: next.result.nextDate,
        snooze: undefined,
        anchor: next.result.anchorDate,
      },
    });
    const details = [
      `originalReview: ${record.reviewDate}`,
      `nextReview: ${next.result.nextDate}`,
      `skippedPeriods: ${next.result.skippedPeriods}`,
      ...(input.note?.trim() ? [`note: ${input.note.trim()}`] : []),
    ];
    updated = appendLineToH3List(
      updated,
      "回顧歷史",
      formatEventBlock(input.today, evId, "complete", `完成循環回顧，下次 ${next.result.nextDate}`, details, le, nowIso(now)),
      le,
    );
    return replaceRecordSlice(record, updated, `完成循環回顧「${record.title}」`, evId, input.today);
  }

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: { status: "completed", snooze: undefined },
  });
  const details = [
    `originalReview: ${record.reviewDate ?? "(無)"}`,
    ...(input.note?.trim() ? [`note: ${input.note.trim()}`] : []),
  ];
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(input.today, evId, "complete", "完成單次回顧", details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `完成回顧「${record.title}」`, evId, input.today);
}

export function buildSkipReviewCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { reason?: string; today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "review") return { ok: false, error: "僅定期一般回顧支援跳過" };
  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  if (record.status !== "active") return { ok: false, error: `狀態 ${record.status} 無法跳過` };
  if (!record.interval) return { ok: false, error: "單次回顧項目不可跳過" };
  if (!record.reviewDate) return { ok: false, error: "此項目尚未設定回顧日 (@review)" };

  const next = computeNextRecurringDate(record.reviewDate, record.interval, input.today, record.anchorDate);
  if (!next.ok) return next;

  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;

  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: {
      review: next.result.nextDate,
      snooze: undefined,
      anchor: next.result.anchorDate,
    },
  });
  const details = [
    `originalReview: ${record.reviewDate}`,
    `nextReview: ${next.result.nextDate}`,
    `skippedPeriods: ${next.result.skippedPeriods + 1}`,
    ...(input.reason?.trim() ? [`reason: ${input.reason.trim()}`] : []),
  ];
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(input.today, evId, "skip", `跳過本期，下次 ${next.result.nextDate}`, details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `跳過回顧「${record.title}」`, evId, input.today);
}

/**
 * Appends an `@action(extract)` event to an existing record's 回顧歷史 without touching
 * predictions, outcomes, status or dates. The same source record + knowledge code is
 * recorded at most once; repeats return a no-op result.
 */
export function buildExtractKnowledgeCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { knowledgeCode: string; extractionTitle?: string; today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  const code = input.knowledgeCode.trim();
  if (!code) return { ok: false, error: "提煉紀錄需要知識代碼" };
  if (/[\r\n]/.test(code)) return { ok: false, error: "知識代碼不可包含換行" };
  if (!isValidLocalDate(input.today)) return { ok: false, error: `無效的提煉日期：${input.today}` };

  if (hasEventId(record, input.eventId)) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: "重複操作已略過", recordId, eventId: input.eventId } };
  }
  const existing = record.events.find(
    (ev) => ev.action === "extract" && (ev.fields.knowledge ?? "").trim() === code,
  );
  if (existing) {
    return { ok: true, noop: true, edit: { startOffset: record.range.startOffset, endOffset: record.range.endOffset, expectedSlice: record.rawText, replacement: record.rawText, description: `知識代碼「${code}」已於此來源記錄，未重複寫入`, recordId } };
  }

  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;
  const title = input.extractionTitle?.trim();
  const details = [`knowledge: ${code}`, ...(title ? [`title: ${title}`] : [])];
  const updated = appendLineToH3List(
    record.rawText,
    "回顧歷史",
    formatEventBlock(input.today, evId, "extract", `提煉知識「${title || code}」`, details, le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `記錄提煉「${title || code}」（${code}）`, evId, input.today);
}

export function buildCancelReviewCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { reason?: string; today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "review") return { ok: false, error: "此操作僅適用於一般回顧項目" };
  if (record.status !== "active") return { ok: false, error: `非法狀態轉移：${record.status} → cancelled` };
  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;
  let updated = updateMetadataInRecordBlock(record.rawText, le, { set: { status: "cancelled", snooze: undefined } });
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(input.today, evId, "cancel", "取消回顧", input.reason?.trim() ? [`reason: ${input.reason.trim()}`] : [], le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `取消回顧「${record.title}」`, evId, input.today);
}

export function buildReopenReviewCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { newReviewDate?: string; reason?: string; today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.type !== "review") return { ok: false, error: "此操作僅適用於一般回顧項目" };
  if (record.status === "active") return { ok: false, error: "此回顧已是 active 狀態" };
  if (input.newReviewDate && !isValidLocalDate(input.newReviewDate)) {
    return { ok: false, error: `無效的回顧日：${input.newReviewDate}` };
  }
  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;
  let updated = updateMetadataInRecordBlock(record.rawText, le, {
    set: {
      status: "active",
      ...(input.newReviewDate ? { review: input.newReviewDate, snooze: undefined } : {}),
    },
  });
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(input.today, evId, "reopen", "重開回顧", input.reason?.trim() ? [`reason: ${input.reason.trim()}`] : [], le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `重開回顧「${record.title}」`, evId, input.today);
}

// ---------- Archive / Restore (P1 & general) ----------

export function buildArchiveRecordCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (record.archivedDate) return { ok: false, error: "紀錄已封存" };
  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;
  let updated = updateMetadataInRecordBlock(record.rawText, le, { set: { archived: input.today, snooze: undefined } });
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(input.today, evId, "archive", "封存紀錄", [], le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `封存紀錄「${record.title}」`, evId, input.today);
}

export function buildRestoreRecordCommand(
  doc: ParsedDocument,
  recordId: string,
  input: { today: string; now?: Date; eventId?: string },
): CommandResult {
  const found = getRecordOrFail(doc, recordId);
  if (!found.ok) return found;
  const record = found.record;
  if (!record.archivedDate) return { ok: false, error: "紀錄尚未封存" };
  const now = input.now ?? new Date();
  const evId = makeEventId(input.eventId);
  const le = doc.lineEnding;
  let updated = updateMetadataInRecordBlock(record.rawText, le, { set: { archived: undefined } });
  updated = appendLineToH3List(
    updated,
    "回顧歷史",
    formatEventBlock(input.today, evId, "restore", "還原封存紀錄", [], le, nowIso(now)),
    le,
  );
  return replaceRecordSlice(record, updated, `還原紀錄「${record.title}」`, evId, input.today);
}

// ---------- Fill missing IDs & Carry-over paste ----------

export function buildFillMissingIdCommand(doc: ParsedDocument, parseKey: string): CommandResult {
  const record = doc.records.find((r) => r.parseKey === parseKey);
  if (!record) return { ok: false, error: "找不到目標紀錄" };
  if (record.hasExplicitId) return { ok: false, error: "此紀錄已具有 ID" };
  const newId = `${record.type[0]}-${generateUuid()}`;
  const updated = updateMetadataInRecordBlock(record.rawText, doc.lineEnding, { set: { id: newId } });
  return {
    ok: true,
    edit: {
      startOffset: record.range.startOffset,
      endOffset: record.range.endOffset,
      expectedSlice: record.rawText,
      replacement: updated,
      description: `補齊紀錄「${record.title}」的 ID (${newId})`,
      recordId: newId,
    },
  };
}

export function buildApplyCarryOverCommand(doc: ParsedDocument, pastedText: string): CommandResult {
  if (doc.kind !== "journal") return { ok: false, error: "請先建立本年度日誌標頭" };
  const preview = previewCarryOverPaste(doc, pastedText);
  if (preview.conflictCount > 0) {
    return { ok: false, error: `偵測到 ${preview.conflictCount} 筆 ID 衝突，請先解決衝突或取消匯入` };
  }
  const toAdd = preview.items.filter((i) => i.action === "add");
  if (toAdd.length === 0) {
    return {
      ok: true,
      noop: true,
      edit: {
        startOffset: doc.rawText.length,
        endOffset: doc.rawText.length,
        expectedSlice: "",
        replacement: "",
        description: "所有貼上項目均已存在且內容一致，已略過",
      },
    };
  }
  const le = doc.lineEnding;
  const combined = toAdd.map((i) => i.rawBlock.replace(/\r?\n/g, le)).join(le + le);
  return appendRecordAtEof(doc, combined, `匯入 ${toAdd.length} 筆跨年延續紀錄`);
}
