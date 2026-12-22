import { parse, type Plan } from "../document";
import type { EditorKitDelegate } from "./AndroidCompatibleEditorKit";

export type HostNote = {
  uuid?: string;
  isMetadataUpdate?: boolean;
  content?: {
    text?: unknown;
    appData?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};
type Kit = {
  saveItemWithPresave(note: HostNote, presave?: () => void): void;
  dispose?(): void;
};
export type EditorKitFactory = (
  delegate: EditorKitDelegate,
  options: {
    mode: "markdown";
    coallesedSaving: boolean;
    coallesedSavingDelay: number;
  },
) => Kit;
type Session = {
  id: string;
  plan: Plan;
  source?: string;
  remote?: string;
  locked: boolean;
  status: "idle" | "sent" | "error";
  undo: string[];
  redo: string[];
  merged?: string;
};
function session(id: string, text: string, locked: boolean): Session {
  return { id, plan: parse(text), locked, status: "idle", undo: [], redo: [] };
}
export class PlannerHostBridge {
  private kit?: Kit;
  private note?: HostNote;
  private drafts = new Map<string, Session>();
  private disposed = false;
  current?: Session;
  revision = 0;
  constructor(private notify: () => void) {}
  start(factory: EditorKitFactory) {
    this.kit = factory(
      {
        receive: (note) => this.receive(note),
        handleRequestForContentHeight: () =>
          document.documentElement.scrollHeight,
      },
      { mode: "markdown", coallesedSaving: false, coallesedSavingDelay: 0 },
    );
  }
  dispose() {
    this.disposed = true;
    this.kit?.dispose?.();
    this.drafts.clear();
  }
  private refresh() {
    this.revision++;
    this.notify();
  }
  receive(note: HostNote) {
    if (this.disposed || !note.uuid) return;
    const id = note.uuid;
    const data = note.content?.appData?.["org.standardnotes.sn"];
    const locked =
      !!data &&
      typeof data === "object" &&
      "locked" in data &&
      data.locked === true;
    let s = this.current;
    if (note.isMetadataUpdate) {
      if (s?.id === id && locked !== s.locked) {
        s.locked = locked;
        if (this.note?.content)
          this.note.content.appData = note.content?.appData;
        this.refresh();
      }
      return;
    }
    if (typeof note.content?.text !== "string") return;
    const text = note.content.text;
    this.note = note;
    if (
      s?.id === id &&
      text === (s.remote ?? s.plan.text) &&
      locked === s.locked
    )
      return;
    if (s?.id !== id) {
      if (
        s &&
        (s.source !== undefined ||
          s.status === "error" ||
          s.remote !== undefined)
      )
        this.drafts.set(s.id, s);
      s = this.drafts.get(id);
      this.drafts.delete(id);
    }
    if (!s) s = session(id, text, locked);
    else if (text !== s.plan.text || s.remote !== undefined) {
      if (
        s.source !== undefined ||
        s.status === "error" ||
        s.remote !== undefined
      )
        s.remote = text;
      else s = session(id, text, locked);
    }
    s.locked = locked;
    this.current = s;
    this.refresh();
  }
  private guard(rev: number, conflict = false) {
    const s = this.current;
    if (
      this.disposed ||
      !s ||
      s.locked ||
      rev !== this.revision ||
      s.id !== this.note?.uuid ||
      (s.remote !== undefined) !== conflict
    )
      throw Error("筆記已變更或鎖定，請重新確認");
    return s;
  }
  draft(rev: number, text?: string) {
    const s = this.guard(rev);
    s.source = text === s.plan.text ? undefined : text;
    this.notify();
  }
  editMerge(rev: number, text: string) {
    const s = this.guard(rev, true);
    s.merged = text;
    this.notify();
  }
  private send(s: Session) {
    if (!this.kit || !this.note) throw Error("尚未連線");
    const note = {
      ...this.note,
      content: { ...this.note.content, text: s.plan.text },
    };
    try {
      this.kit.saveItemWithPresave(note, () => {
        note.content.text = s.plan.text;
      });
      s.status = "sent";
    } catch {
      s.status = "error";
    }
    this.refresh();
  }
  retry(rev: number) {
    const s = this.guard(rev);
    if (s.status === "error" && s.source === undefined) this.send(s);
  }
  commit(rev: number, text: string, source = false) {
    const s = this.guard(rev);
    if (!source && (s.source !== undefined || s.plan.errors.length))
      throw Error("請先處理原文");
    if (text === s.plan.text) return;
    const next = parse(text);
    if (!source && (!next.year || next.errors.length)) {
      throw Error(next.errors[0]?.message ?? "無法安全套用變更");
    }
    s.undo.push(s.plan.text);
    if (s.undo.length > 50) s.undo.shift();
    s.redo = [];
    s.source = undefined;
    s.plan = next;
    this.send(s);
  }
  history(rev: number, direction: "undo" | "redo") {
    const s = this.guard(rev);
    if (s.source !== undefined) return;
    const text = s[direction].pop();
    if (text === undefined) return;
    s[direction === "undo" ? "redo" : "undo"].push(s.plan.text);
    s.plan = parse(text);
    this.send(s);
  }
  resolve(rev: number, merged?: string) {
    const s = this.guard(rev, true);
    const external = s.remote!;
    this.current = session(s.id, external, false);
    if (merged !== undefined && merged !== external)
      this.commit(rev, merged, true);
    else this.refresh();
  }
}
