import { applyMinimalEdit, type TextEdit } from "../commands/documentCommands.ts";
import type { ParsedDocument } from "../model/types.ts";
import { parseJournalDocument } from "../parser/markdownParser.ts";

export interface DocumentGuard {
  noteUuid?: string;
  revision: number;
  recordId?: string;
}

export interface StoreSnapshot {
  initialized: boolean;
  noteUuid?: string;
  text: string;
  baseText: string;
  revision: number;
  dirty: boolean;
  locked: boolean;
  pendingRemote?: string;
  canUndo: boolean;
  canRedo: boolean;
  parsed: ParsedDocument;
}

type StoreListener = (snapshot: StoreSnapshot) => void;

const MAX_UNDO = 100;

export class JournalDocumentStore {
  private initialized = false;
  private noteUuid?: string;
  private text = "";
  private baseText = "";
  private revision = 0;
  private dirty = false;
  private locked = false;
  private pendingRemote?: string;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private parsedCache?: ParsedDocument;
  private listeners = new Set<StoreListener>();

  getParsed(): ParsedDocument {
    if (!this.parsedCache || this.parsedCache.rawText !== this.text) {
      this.parsedCache = parseJournalDocument(this.text);
    }
    return this.parsedCache;
  }

  getSnapshot(): StoreSnapshot {
    return {
      initialized: this.initialized,
      noteUuid: this.noteUuid,
      text: this.text,
      baseText: this.baseText,
      revision: this.revision,
      dirty: this.dirty,
      locked: this.locked,
      pendingRemote: this.pendingRemote,
      canUndo: this.undoStack.length > 0 && !this.locked && this.pendingRemote === undefined,
      canRedo: this.redoStack.length > 0 && !this.locked && this.pendingRemote === undefined,
      parsed: this.getParsed(),
    };
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  /** Replaces active document state when the host delivers initial or switched note context. */
  initialize(noteUuid: string | undefined, text: string, locked = false): void {
    this.initialized = true;
    this.noteUuid = noteUuid;
    this.text = text;
    this.baseText = text;
    this.revision += 1;
    this.dirty = false;
    this.locked = locked;
    this.pendingRemote = undefined;
    this.undoStack = [];
    this.redoStack = [];
    this.parsedCache = undefined;
    this.emit();
  }

  setLocked(locked: boolean): void {
    if (this.locked === locked) return;
    this.locked = locked;
    this.emit();
  }

  applyCommand(guard: DocumentGuard, edit: TextEdit): { ok: true; text: string } | { ok: false; error: string } {
    if (!this.initialized) return { ok: false, error: "尚未收到宿主筆記內容" };
    if (this.locked) return { ok: false, error: "筆記已鎖定，目前為唯讀狀態" };
    if (this.pendingRemote !== undefined) {
      return { ok: false, error: "收到遠端不同版本，請先解決衝突再修改" };
    }
    if (guard.noteUuid !== this.noteUuid) {
      return { ok: false, error: "目標筆記已切換，已取消寫入以避免錯筆" };
    }
    if (guard.revision !== this.revision) {
      return { ok: false, error: "文件版本已更新，請重新操作" };
    }
    if (edit.startOffset === edit.endOffset && edit.replacement === "") {
      return { ok: true, text: this.text };
    }

    let nextText: string;
    try {
      nextText = applyMinimalEdit(this.text, edit);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    if (nextText === this.text) {
      return { ok: true, text: this.text };
    }

    this.pushUndo(this.text);
    this.text = nextText;
    this.revision += 1;
    this.dirty = true;
    this.parsedCache = undefined;
    this.emit();
    return { ok: true, text: this.text };
  }

  applyFullText(guard: DocumentGuard, nextText: string): { ok: true; text: string } | { ok: false; error: string } {
    if (!this.initialized) return { ok: false, error: "尚未收到宿主筆記內容" };
    if (this.pendingRemote !== undefined) return { ok: false, error: "請先處理遠端衝突" };
    if (this.locked) return { ok: false, error: "筆記已鎖定，目前為唯讀狀態" };
    if (guard.noteUuid !== this.noteUuid) {
      return { ok: false, error: "目標筆記已切換，已取消寫入以避免錯筆" };
    }
    if (guard.revision !== this.revision) {
      return { ok: false, error: "文件版本已更新，請重新操作" };
    }
    if (nextText === this.text) return { ok: true, text: this.text };

    this.pushUndo(this.text);
    this.text = nextText;
    this.revision += 1;
    this.dirty = true;
    this.parsedCache = undefined;
    this.emit();
    return { ok: true, text: this.text };
  }

  undo(): boolean {
    if (this.locked || this.pendingRemote !== undefined || this.undoStack.length === 0) return false;
    const prev = this.undoStack.pop()!;
    this.redoStack.push(this.text);
    this.text = prev;
    this.revision += 1;
    this.dirty = true;
    this.parsedCache = undefined;
    this.emit();
    return true;
  }

  redo(): boolean {
    if (this.locked || this.pendingRemote !== undefined || this.redoStack.length === 0) return false;
    const next = this.redoStack.pop()!;
    this.undoStack.push(this.text);
    this.text = next;
    this.revision += 1;
    this.dirty = true;
    this.parsedCache = undefined;
    this.emit();
    return true;
  }

  receiveRemote(remoteText: string): "accepted" | "unchanged" | "conflict" {
    if (!this.dirty) {
      if (remoteText === this.text) return "unchanged";
      this.text = remoteText;
      this.baseText = remoteText;
      this.revision += 1;
      this.pendingRemote = undefined;
      this.undoStack = [];
      this.redoStack = [];
      this.parsedCache = undefined;
      this.emit();
      return "accepted";
    }
    if (remoteText === this.text) {
      this.baseText = remoteText;
      this.dirty = false;
      if (this.pendingRemote !== undefined) {
        this.pendingRemote = undefined;
        this.revision += 1;
      }
      this.emit();
      return "unchanged";
    }
    // Never silently overwrite local unsaved edits.
    this.pendingRemote = remoteText;
    this.revision += 1;
    this.emit();
    return "conflict";
  }

  resolveConflict(
    choice: "accept-remote" | "keep-local" | "apply-merged",
    mergedText?: string,
    guardRevision?: number,
  ): boolean {
    if (this.locked || this.pendingRemote === undefined) return false;
    if (guardRevision !== undefined && guardRevision !== this.revision) return false;
    const remote = this.pendingRemote;
    if (choice === "accept-remote") {
      this.text = remote;
      this.baseText = remote;
      this.pendingRemote = undefined;
      this.dirty = false;
      this.undoStack = [];
      this.redoStack = [];
      this.revision += 1;
      this.parsedCache = undefined;
      this.emit();
      return true;
    }
    if (choice === "keep-local") {
      this.baseText = remote;
      this.pendingRemote = undefined;
      this.dirty = true;
      this.revision += 1;
      this.emit();
      return true;
    }
    if (choice === "apply-merged" && mergedText !== undefined) {
      this.pushUndo(this.text);
      this.text = mergedText;
      this.baseText = remote;
      this.pendingRemote = undefined;
      this.dirty = true;
      this.revision += 1;
      this.parsedCache = undefined;
      this.emit();
      return true;
    }
    return false;
  }

  markSavedSent(text: string): void {
    if (text === this.text) {
      this.baseText = text;
    }
  }

  private pushUndo(prev: string): void {
    this.undoStack.push(prev);
    if (this.undoStack.length > MAX_UNDO) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }
}
