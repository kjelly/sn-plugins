import { JournalDocumentStore } from "../document/JournalDocumentStore.ts";
import type { EditorKitDelegate } from "./AndroidCompatibleEditorKit.ts";
import { EditorKitLifecycle, type IncomingTextKind } from "./EditorKitLifecycle.ts";

export type HostNote = {
  uuid?: string;
  isMetadataUpdate?: boolean;
  content?: { text?: unknown; appData?: Record<string, unknown>; [key: string]: unknown };
  [key: string]: unknown;
};

export type BridgeKit = {
  readonly supportsDownloads?: boolean;
  saveItemWithPresave: (note: HostNote, presave?: () => void) => void;
  dispose?: () => void;
};

export type EditorKitFactory = (delegate: EditorKitDelegate, options: {
  mode: "markdown";
  coallesedSaving: boolean;
  coallesedSavingDelay: number;
}) => BridgeKit;

export type BridgeTimer = ReturnType<typeof globalThis.setTimeout>;
export type BridgeScheduler = {
  setTimeout: (handler: () => void, delay: number) => BridgeTimer;
  clearTimeout: (timer: BridgeTimer) => void;
};

const browserScheduler: BridgeScheduler = {
  setTimeout: (handler, delay) => globalThis.setTimeout(handler, delay),
  clearTimeout: (timer) => globalThis.clearTimeout(timer),
};

export type SaveStatus = "idle" | "pending" | "sent" | "error";

export interface HostBridgeState {
  supportsDownloads: boolean;
  saveStatus: SaveStatus;
  lastError?: string;
  saveCount: number;
  /** Standard Notes component-relay provides no host-confirmed save ACK. */
  hostConfirmed: false;
}

function isLockedNote(note: HostNote | undefined): boolean {
  const appData = note?.content?.appData;
  if (!appData || typeof appData !== "object") return false;
  const snData = appData["org.standardnotes.sn"];
  return typeof snData === "object" && snData !== null && (snData as Record<string, unknown>).locked === true;
}

export class JournalHostBridge {
  private kit?: BridgeKit;
  private latestNote?: HostNote;
  private incomingNote?: HostNote;
  private incomingKind?: IncomingTextKind;
  private started = false;
  private disposed = false;
  private pendingSaveTimer?: BridgeTimer;
  private pendingSaveText?: string;
  private pendingSaveNote?: HostNote;
  private pendingSaveNoteUuid?: string;
  private saveGeneration = 0;
  private saveStatus: SaveStatus = "idle";
  private lastError?: string;
  private saveCount = 0;
  private readonly lifecycle = new EditorKitLifecycle();

  constructor(
    private readonly store: JournalDocumentStore,
    private readonly createKit: EditorKitFactory,
    private readonly onStatusChange: () => void = () => undefined,
    private readonly scheduler: BridgeScheduler = browserScheduler,
  ) {}

  getState(): HostBridgeState {
    return {
      saveStatus: this.saveStatus,
      lastError: this.lastError,
      saveCount: this.saveCount,
      hostConfirmed: false,
      supportsDownloads: this.kit?.supportsDownloads === true,
    };
  }

  private cancelPendingSave(): void {
    if (this.pendingSaveTimer !== undefined) {
      this.scheduler.clearTimeout(this.pendingSaveTimer);
      this.pendingSaveTimer = undefined;
    }
    this.pendingSaveText = undefined;
    this.pendingSaveNote = undefined;
    this.pendingSaveNoteUuid = undefined;
    this.saveGeneration += 1;
  }

  private sendSave(note: HostNote, text: string): boolean {
    if (!this.kit) return false;
    try {
      this.kit.saveItemWithPresave(note, () => {
        if (!note.content) note.content = {};
        note.content.text = text;
      });
      this.store.markSavedSent(text);
      this.saveStatus = "sent";
      this.lastError = undefined;
      this.saveCount += 1;
      this.onStatusChange();
      return true;
    } catch (err) {
      this.saveStatus = "error";
      this.lastError = err instanceof Error ? err.message : String(err);
      this.onStatusChange();
      return false;
    }
  }

  /** Called ONLY after explicit user mutations. Never called on open/filter/theme/midnight/tab switch. */
  scheduleSave(text: string): void {
    if (this.disposed || !this.kit || !this.latestNote) return;
    const snap = this.store.getSnapshot();
    if (snap.locked || snap.pendingRemote !== undefined || !snap.dirty) return;

    this.cancelPendingSave();
    const generation = this.saveGeneration;
    const targetUuid = snap.noteUuid;
    this.pendingSaveText = text;
    this.pendingSaveNote = this.latestNote;
    this.pendingSaveNoteUuid = targetUuid;
    this.saveStatus = "pending";
    this.lastError = undefined;
    this.onStatusChange();

    this.pendingSaveTimer = this.scheduler.setTimeout(() => {
      if (this.disposed || generation !== this.saveGeneration) return;
      this.pendingSaveTimer = undefined;
      const targetNote = this.pendingSaveNote;
      const latestSnap = this.store.getSnapshot();
      if (
        latestSnap.locked
        || latestSnap.pendingRemote !== undefined
        || !latestSnap.dirty
        || latestSnap.noteUuid !== targetUuid
        || latestSnap.text !== text
        || !targetNote
      ) {
        return;
      }
      this.pendingSaveText = undefined;
      this.pendingSaveNote = undefined;
      this.pendingSaveNoteUuid = undefined;
      this.sendSave(targetNote, text);
    }, 300);
  }

  retrySave(): boolean {
    if (this.disposed || !this.kit || !this.latestNote) return false;
    const snap = this.store.getSnapshot();
    if (snap.locked || snap.pendingRemote !== undefined || !snap.dirty) return false;
    this.cancelPendingSave();
    return this.sendSave(this.latestNote, snap.text);
  }

  flush(): boolean {
    const text = this.pendingSaveText;
    const targetNote = this.pendingSaveNote;
    const targetUuid = this.pendingSaveNoteUuid;
    if (text === undefined) return false;
    this.cancelPendingSave();
    const snap = this.store.getSnapshot();
    if (
      snap.locked
      || snap.pendingRemote !== undefined
      || !snap.dirty
      || snap.noteUuid !== targetUuid
      || snap.text !== text
      || !targetNote
    ) {
      return false;
    }
    return this.sendSave(targetNote, text);
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;

    const delegate: EditorKitDelegate = {
      setEditorRawText: (text) => {
        if (this.disposed) return;
        const kind = this.incomingKind ?? "remote-update";
        const incomingNote = this.incomingNote;
        this.incomingKind = undefined;
        this.incomingNote = undefined;

        if (kind === "initial-context") {
          // Send the previous note's queued edit to the note it was made on,
          // then replace the host note. Never retarget a save to the new note.
          this.flush();
          this.cancelPendingSave();
        }

        if (incomingNote !== undefined) {
          this.latestNote = incomingNote;
        }

        if (kind === "initial-context") {
          this.saveStatus = "idle";
          this.lastError = undefined;
          this.store.initialize(incomingNote?.uuid, text, isLockedNote(incomingNote));
          this.onStatusChange();
        } else if (kind === "remote-update") {
          const result = this.store.receiveRemote(text);
          if (result === "conflict") {
            this.cancelPendingSave();
          } else if (result === "accepted") {
            this.cancelPendingSave();
            this.saveStatus = "idle";
            this.lastError = undefined;
            this.onStatusChange();
          }
        }
      },
      handleRequestForContentHeight: () =>
        typeof document === "undefined" ? 0 : document.documentElement.scrollHeight,
      onNoteLockToggle: (locked) => {
        if (this.disposed) return;
        if (locked) {
          this.cancelPendingSave();
        }
        this.store.setLocked(locked);
        this.onStatusChange();
      },
      onNoteValueChange: (note) => {
        if (this.disposed) return Promise.resolve();
        const incomingNote = note as HostNote;
        const metadataOnly = incomingNote.isMetadataUpdate === true;
        this.incomingKind = this.lifecycle.classifyContext(incomingNote.uuid, metadataOnly);
        if (metadataOnly) {
          this.incomingNote = undefined;
          return Promise.resolve();
        }
        this.incomingNote = incomingNote;
        return Promise.resolve();
      },
      onThemesChange: () => {
        if (this.disposed) return;
        if (typeof globalThis !== "undefined") {
          globalThis.dispatchEvent(new Event("sn-theme-change"));
        }
      },
    };

    this.kit = this.createKit(delegate, {
      mode: "markdown",
      coallesedSaving: false,
      coallesedSavingDelay: 300,
    });
  }

  dispose(): void {
    this.flush();
    this.cancelPendingSave();
    this.kit?.dispose?.();
    this.disposed = true;
  }
}
