import type { TaskDraft } from "../tasks";
import type { RuleDrafts, Tool } from "../Tools";
import type { GoalDrafts, WeekDrafts } from "../Review";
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
// Form input survives plan replacement but is never part of a host save,
// undo snapshot, or Source conflict. Panel drafts stay with the note while
// remote edits, lock changes and note switches replace the session; one entry
// per goal, week and rule keeps every edited record's input.
type FormDrafts = {
  task?: TaskDraft;
  setup?: { year: string; zone: string };
  panel?: { tool: Tool; date: string };
  goals?: GoalDrafts;
  weeks?: WeekDrafts;
  rules?: RuleDrafts;
};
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
  forms: FormDrafts;
};
function hasLocalText(s: Session) {
  return (
    s.source !== undefined || s.status === "error" || s.remote !== undefined
  );
}
function session(
  id: string,
  text: string,
  locked: boolean,
  forms: FormDrafts = {},
): Session {
  return {
    id,
    forms,
    plan: parse(text),
    locked,
    status: "idle",
    undo: [],
    redo: [],
  };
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
    if (this.current) this.current.forms = {};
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
        (s.forms.task ||
          s.forms.setup ||
          s.forms.panel ||
          s.forms.goals ||
          s.forms.weeks ||
          s.forms.rules ||
          hasLocalText(s))
      )
        this.drafts.set(s.id, s);
      s = this.drafts.get(id);
      this.drafts.delete(id);
    }
    if (!s) s = session(id, text, locked);
    else if (text !== s.plan.text || s.remote !== undefined) {
      if (hasLocalText(s)) s.remote = text;
      else s = session(id, text, locked, s.forms);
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
  // Local form state can be reviewed or cancelled while locked. Only
  // commit() can write to the note, with the full revision and lock guard.
  editForms(rev: number, patch: FormDrafts) {
    if (this.disposed || !this.current || rev !== this.revision) return;
    this.current.forms = { ...this.current.forms, ...patch };
    this.notify();
  }
  commitTask(rev: number, text: string) {
    const s = this.guard(rev);
    this.commit(rev, text);
    // A failed transport still owns the complete local plan for retry.
    s.forms.task = undefined;
    this.notify();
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
      const issue = next.errors[0];
      throw Error(
        issue
          ? "第 " + issue.line + " 行 " + issue.message
          : "無法安全套用變更",
      );
    }
    s.undo.push(s.plan.text);
    if (s.undo.length > 50) s.undo.shift();
    s.redo = [];
    s.source = undefined;
    if (source && next.year && !next.errors.length) s.forms.setup = undefined;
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
    this.current = session(s.id, external, false, s.forms);
    if (merged !== undefined && merged !== external)
      this.commit(rev, merged, true);
    else this.refresh();
  }
}
