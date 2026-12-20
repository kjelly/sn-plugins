export type DocumentState = {
  text: string;
  dirty: boolean;
  locked: boolean;
  pendingRemote?: string;
  resetGeneration: number;
};

import { createTextChangeSet, invertTextChangeSet, type TextChangeSet } from "./PositionMap.ts";
import { threeWayMerge } from "./ThreeWayMerge.ts";

export type DocumentTransition = { kind: "initialize" | "apply" | "undo" | "redo"; changeSet?: TextChangeSet; resetGeneration?: number };
export type DocumentListener = (state: DocumentState, transition?: DocumentTransition) => void;
export type ReceiveRemoteResult = "initialized" | "merged" | "conflicted";
export type DocumentToken = { readonly instanceId: string; readonly revision: number };

export const MAX_HISTORY_ENTRIES = 200;
export const MAX_HISTORY_CHARS = 2 * 1024 * 1024;

type HistoryEntry = {
  start: number;
  removed: string;
  inserted: string;
  retainedChars: number;
  changeSet?: TextChangeSet;
  inverseChangeSet?: TextChangeSet;
};

const DETACH_CHUNK_SIZE = 4096;

function detachSlice(source: string, start: number, end: number): string {
  if (end <= start) return "";
  if (start === 0 && end === source.length) return source;
  const slice = source.slice(start, end);
  if (slice.length <= 12) return slice;
  // Copy UTF-16 code units so JS engines cannot pin the full parent string via a sliced string.
  let detached = "";
  for (let offset = 0; offset < slice.length; offset += DETACH_CHUNK_SIZE) {
    const chunkLength = Math.min(DETACH_CHUNK_SIZE, slice.length - offset);
    const codes = new Array<number>(chunkLength);
    for (let index = 0; index < chunkLength; index += 1) {
      codes[index] = slice.charCodeAt(offset + index);
    }
    detached += String.fromCharCode(...codes);
  }
  return detached;
}

function createHistoryEntry(from: string, to: string, changeSet?: TextChangeSet): HistoryEntry {
  const minLength = Math.min(from.length, to.length);
  let start = 0;
  while (start < minLength && from.charCodeAt(start) === to.charCodeAt(start)) {
    start += 1;
  }
  let fromEnd = from.length;
  let toEnd = to.length;
  while (fromEnd > start && toEnd > start && from.charCodeAt(fromEnd - 1) === to.charCodeAt(toEnd - 1)) {
    fromEnd -= 1;
    toEnd -= 1;
  }
  const removed = detachSlice(from, start, fromEnd);
  const inserted = detachSlice(to, start, toEnd);
  return {
    start,
    removed,
    inserted,
    retainedChars: removed.length + inserted.length,
    ...(changeSet ? { changeSet, inverseChangeSet: invertTextChangeSet(changeSet) } : {}),
  };
}

let nextDocumentInstanceId = 1;

/** The only durable document state. All other editor data is derived or local. */
export class CanonicalDocument {
  private state: DocumentState;
  private baseText: string;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private undoChars = 0;
  private listeners = new Set<DocumentListener>();
  private readonly instanceId = `canonical-${nextDocumentInstanceId++}`;
  private revision = 0;

  constructor(text = "") {
    this.state = { text, dirty: false, locked: false, resetGeneration: 0 };
    this.baseText = text;
  }

  get text(): string { return this.state.text; }
  get dirty(): boolean { return this.state.dirty; }
  get locked(): boolean { return this.state.locked; }
  get pendingRemote(): string | undefined { return this.state.pendingRemote; }
  getBaseText(): string { return this.baseText; }
  get token(): DocumentToken { return { instanceId: this.instanceId, revision: this.revision }; }
  getDocumentToken(): DocumentToken { return this.token; }
  snapshot(): DocumentState { return { ...this.state }; }

  subscribe(listener: DocumentListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  initialize(text: string): void {
    this.revision += 1;
    const resetGeneration = this.state.resetGeneration + 1;
    this.baseText = text;
    this.state = { ...this.state, text, dirty: false, pendingRemote: undefined, resetGeneration };
    this.undoStack = [];
    this.redoStack = [];
    this.undoChars = 0;
    this.emit({ kind: "initialize", resetGeneration });
  }

  setLocked(locked: boolean): void {
    if (this.state.locked === locked) return;
    this.state = { ...this.state, locked };
    if (!locked && this.state.pendingRemote !== undefined) {
      this.receiveRemote(this.state.pendingRemote);
      return;
    }
    this.emit();
  }

  applyLocal(text: string, changeSet?: TextChangeSet): boolean {
    if (this.locked || text === this.text) return false;
    const exact = changeSet && changeSet.oldLength === this.text.length && changeSet.newLength === text.length
      ? createTextChangeSet(changeSet.oldLength, changeSet.newLength, changeSet.changes)
      : undefined;
    const entry = createHistoryEntry(this.text, text, exact);
    this.undoStack.push(entry);
    this.undoChars += entry.retainedChars;
    this.redoStack = [];
    this.evictOldestUndoEntries();
    this.revision += 1;
    this.state = { ...this.state, text, dirty: true };
    this.emit({ kind: "apply", ...(exact ? { changeSet: exact } : {}) });
    return true;
  }

  applyLocalIfCurrent(token: DocumentToken, text: string, changeSet?: TextChangeSet): boolean {
    if (token.instanceId !== this.instanceId || token.revision !== this.revision || this.state.pendingRemote !== undefined) return false;
    return this.applyLocal(text, changeSet);
  }

  receiveRemote(text: string): ReceiveRemoteResult {
    if (!this.dirty) {
      this.initialize(text);
      return "initialized";
    }
    if (text === this.text) {
      this.baseText = text;
      if (this.state.pendingRemote !== undefined) {
        this.revision += 1;
        this.state = { ...this.state, pendingRemote: undefined };
        this.emit();
      }
      return "initialized";
    }
    const merge = threeWayMerge(this.baseText, this.text, text);
    // A locked document rejects a changed merge. Keep the latest remote pending
    // instead of advancing the base and letting a later save discard it.
    if (merge.success && merge.text !== undefined && (!this.locked || merge.text === this.text)) {
      const hadPendingRemote = this.state.pendingRemote !== undefined;
      this.baseText = text;
      if (hadPendingRemote) {
        this.state = { ...this.state, pendingRemote: undefined };
      }
      const applied = this.applyLocal(merge.text);
      if (!applied && hadPendingRemote) {
        this.revision += 1;
        this.emit();
      }
      return "merged";
    }
    this.revision += 1;
    this.state = { ...this.state, pendingRemote: text };
    this.emit();
    return "conflicted";
  }

  markSaved(text: string): boolean {
    if (text !== this.text) return false;
    this.baseText = text;
    this.state = { ...this.state, dirty: false };
    this.emit({ kind: "initialize" });
    return true;
  }

  resolveRemote(choice: "keep-local" | "accept-remote"): boolean {
    if (this.locked) return false;
    const remote = this.pendingRemote;
    if (remote === undefined) return false;
    if (choice === "accept-remote") {
      this.initialize(remote);
      return true;
    }
    this.baseText = remote;
    this.state = { ...this.state, pendingRemote: undefined, dirty: true };
    this.emit();
    return true;
  }

  undo(): boolean {
    if (this.locked || this.undoStack.length === 0) return false;
    const entry = this.undoStack.pop()!;
    this.undoChars -= entry.retainedChars;
    this.redoStack.push(entry);
    const nextText = this.text.slice(0, entry.start) + entry.removed + this.text.slice(entry.start + entry.inserted.length);
    this.revision += 1;
    this.state = { ...this.state, text: nextText, dirty: true };
    this.emit({ kind: "undo", ...(entry.inverseChangeSet ? { changeSet: entry.inverseChangeSet } : {}) });
    return true;
  }

  redo(): boolean {
    if (this.locked || this.redoStack.length === 0) return false;
    const entry = this.redoStack.pop()!;
    this.undoStack.push(entry);
    this.undoChars += entry.retainedChars;
    const nextText = this.text.slice(0, entry.start) + entry.inserted + this.text.slice(entry.start + entry.removed.length);
    this.revision += 1;
    this.state = { ...this.state, text: nextText, dirty: true };
    this.emit({ kind: "redo", ...(entry.changeSet ? { changeSet: entry.changeSet } : {}) });
    return true;
  }

  private evictOldestUndoEntries(): void {
    let dropCount = 0;
    while (
      this.undoStack.length - dropCount > MAX_HISTORY_ENTRIES ||
      (this.undoStack.length - dropCount > 1 && this.undoChars > MAX_HISTORY_CHARS)
    ) {
      this.undoChars -= this.undoStack[dropCount].retainedChars;
      dropCount += 1;
    }
    if (dropCount > 0) {
      this.undoStack.splice(0, dropCount);
    }
  }

  private emit(transition?: DocumentTransition): void { for (const listener of this.listeners) listener(this.snapshot(), transition); }
}
