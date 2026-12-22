import { streamContextUpdates } from "../../../scripts/android-relay-contract.ts";
import { AndroidCompatibleComponentRelay } from "../src/standardnotes/AndroidCompatibleEditorKit.ts";
import { expect, test } from "bun:test";
import { JournalDocumentStore } from "../src/document/JournalDocumentStore.ts";
import { JournalHostBridge, type EditorKitFactory, type HostNote } from "../src/standardnotes/JournalHostBridge.ts";
import type { EditorKitDelegate } from "../src/standardnotes/AndroidCompatibleEditorKit.ts";
import { ISSUE_36_SAMPLE } from "./parser.test.ts";

function createFakeHost(options: { failSave?: boolean } = {}) {
  let delegate!: EditorKitDelegate;
  const saved: Array<{ uuid?: string; text: string }> = [];
  const timers: Array<{ id: number; fn: () => void; cleared: boolean }> = [];
  let nextTimerId = 1;
  let shouldFail = Boolean(options.failSave);

  const factory: EditorKitFactory = (d) => {
    delegate = d;
    return {
      saveItemWithPresave(note: HostNote, presave?: () => void) {
        if (shouldFail) throw new Error("host save failed");
        presave?.();
        saved.push({ uuid: note.uuid, text: String(note.content?.text ?? "") });
      },
      dispose() {
        // noop
      },
    };
  };

  const scheduler = {
    setTimeout(fn: () => void) {
      const entry = { id: nextTimerId++, fn, cleared: false };
      timers.push(entry);
      return entry.id as unknown as ReturnType<typeof globalThis.setTimeout>;
    },
    clearTimeout(id: ReturnType<typeof globalThis.setTimeout>) {
      const t = timers.find((x) => x.id === (id as unknown as number));
      if (t) t.cleared = true;
    },
  };

  const flushTimers = () => {
    for (const t of timers.slice()) {
      if (!t.cleared) {
        t.cleared = true;
        t.fn();
      }
    }
  };

  const deliver = async (note: HostNote) => {
    await delegate.onNoteValueChange?.(note);
    if (!note.isMetadataUpdate) {
      delegate.setEditorRawText(typeof note.content?.text === "string" ? note.content.text : "");
    }
  };

  const toggleLock = (locked: boolean) => {
    delegate.onNoteLockToggle?.(locked);
  };

  const setFail = (v: boolean) => {
    shouldFail = v;
  };

  return { factory, scheduler, saved, flushTimers, deliver, toggleLock, setFail };
}

test("host bridge: opening blank/plain/unknown notes and locking/theme never trigger writes", async () => {
  const store = new JournalDocumentStore();
  const host = createFakeHost();
  const bridge = new JournalHostBridge(store, host.factory, () => undefined, host.scheduler);
  bridge.start();

  await host.deliver({ uuid: "empty-1", content: { text: "" } });
  expect(store.getParsed().kind).toBe("empty");
  host.flushTimers();
  expect(host.saved.length).toBe(0);

  await host.deliver({ uuid: "plain-1", content: { text: "# Plain\n\nDo not touch." } });
  expect(store.getParsed().kind).toBe("plain-markdown");
  host.toggleLock(true);
  host.toggleLock(false);
  host.flushTimers();
  expect(host.saved.length).toBe(0);

  await host.deliver({ uuid: "unk-1", content: { text: "# Future\n\n@journal(99) @year(2099)\n" } });
  expect(store.getParsed().kind).toBe("unknown-version");
  host.flushTimers();
  expect(host.saved.length).toBe(0);

  bridge.dispose();
});

test("host bridge: remote update while dirty triggers conflict and stops auto-overwrite", async () => {
  const store = new JournalDocumentStore();
  const host = createFakeHost();
  const bridge = new JournalHostBridge(store, host.factory, () => undefined, host.scheduler);
  bridge.start();

  await host.deliver({ uuid: "j-1", content: { text: ISSUE_36_SAMPLE } });
  const localText = ISSUE_36_SAMPLE + "\n## 本地新增\n\nlocal.\n";
  const applied = store.applyFullText({ noteUuid: "j-1", revision: store.getSnapshot().revision }, localText);
  expect(applied.ok).toBe(true);
  bridge.scheduleSave(localText);

  const remoteText = ISSUE_36_SAMPLE + "\n## 遠端更新\n\nremote.\n";
  await host.deliver({ uuid: "j-1", content: { text: remoteText } });
  expect(store.getSnapshot().pendingRemote).toBe(remoteText);
  expect(bridge.getState().saveStatus).toBe("idle");
  expect(store.getSnapshot().canUndo).toBe(false);
  expect(store.undo()).toBe(false);
  expect(store.applyFullText(store.getSnapshot(), "override").ok).toBe(false);
  host.flushTimers();
  expect(host.saved.length).toBe(0);

  // Resolve by keeping remote.
  expect(store.resolveConflict("accept-remote")).toBe(true);
  expect(store.getSnapshot().text).toBe(remoteText);
  bridge.dispose();
});

test("store: a merge started against an older remote revision is rejected", () => {
  const store = new JournalDocumentStore();
  store.initialize("j-merge", ISSUE_36_SAMPLE);
  store.applyFullText(
    { noteUuid: "j-merge", revision: store.getSnapshot().revision },
    ISSUE_36_SAMPLE + "\nlocal\n",
  );
  const firstRemote = ISSUE_36_SAMPLE + "\nremote one\n";
  expect(store.receiveRemote(firstRemote)).toBe("conflict");
  const mergeStartedAt = store.getSnapshot().revision;

  const secondRemote = ISSUE_36_SAMPLE + "\nremote two\n";
  expect(store.receiveRemote(secondRemote)).toBe("conflict");
  expect(store.resolveConflict("apply-merged", "merged", mergeStartedAt)).toBe(false);
  expect(store.getSnapshot().pendingRemote).toBe(secondRemote);
  expect(store.getSnapshot().text).toContain("local");

  expect(store.resolveConflict("apply-merged", "merged", store.getSnapshot().revision)).toBe(true);
  expect(store.getSnapshot().text).toBe("merged");
  expect(store.getSnapshot().baseText).toBe(secondRemote);
});

test("host bridge: note switch flushes the old note's pending save and never leaks into the new note", async () => {
  const store = new JournalDocumentStore();
  const host = createFakeHost({ failSave: true });
  const bridge = new JournalHostBridge(store, host.factory, () => undefined, host.scheduler);
  bridge.start();

  await host.deliver({ uuid: "j-a", content: { text: ISSUE_36_SAMPLE } });
  const editA = ISSUE_36_SAMPLE + "\nedit A\n";
  store.applyFullText({ noteUuid: "j-a", revision: store.getSnapshot().revision }, editA);
  bridge.scheduleSave(editA);

  // Fail save -> error status, draft retained.
  host.flushTimers();
  expect(bridge.getState().saveStatus).toBe("error");
  expect(store.getSnapshot().text).toBe(editA);

  // Retry succeeds.
  host.setFail(false);
  expect(bridge.retrySave()).toBe(true);
  expect(bridge.getState().saveStatus).toBe("sent");
  expect(bridge.getState().hostConfirmed).toBe(false);
  expect(host.saved.length).toBe(1);
  expect(host.saved[0].uuid).toBe("j-a");
  expect(host.saved[0].text).toBe(editA);

  // The queued edit belongs to j-a. A note switch must save it there,
  // not retarget it to j-b or discard it with the old note.
  const editA2 = editA + "more\n";
  store.applyFullText({ noteUuid: "j-a", revision: store.getSnapshot().revision }, editA2);
  bridge.scheduleSave(editA2);
  await host.deliver({ uuid: "j-b", content: { text: "# B\n\n@journal(1) @year(2030)\n" } });
  host.flushTimers();
  expect(host.saved.length).toBe(2);
  expect(host.saved[1]).toEqual({ uuid: "j-a", text: editA2 });
  expect(store.getSnapshot().noteUuid).toBe("j-b");
  expect(store.getSnapshot().dirty).toBe(false);

  bridge.dispose();
});

test("echo clears dirty, conflicts freeze redo and locking cancels the pending status", async () => {
  const store = new JournalDocumentStore();
  const host = createFakeHost();
  const bridge = new JournalHostBridge(store, host.factory, () => undefined, host.scheduler);
  bridge.start();
  await host.deliver({ uuid: "a", content: { text: "one" } });
  store.applyFullText(store.getSnapshot(), "two");
  bridge.scheduleSave("two");
  host.toggleLock(true);
  expect(bridge.getState().saveStatus).toBe("idle");
  host.toggleLock(false);
  await host.deliver({ uuid: "a", content: { text: "two" } });
  expect(store.getSnapshot().dirty).toBe(false);
  expect(store.receiveRemote("three")).toBe("accepted");
  store.applyFullText(store.getSnapshot(), "four");
  expect(store.undo()).toBe(true);
  expect(store.getSnapshot().canRedo).toBe(true);
  expect(store.receiveRemote("five")).toBe("conflict");
  expect(store.redo()).toBe(false);
  expect(store.getSnapshot().canRedo).toBe(false);
  host.flushTimers();
  expect(host.saved).toHaveLength(0);
  bridge.dispose();
});

test("Android context subscription survives the first reply until deinit", () => {
  const updates = streamContextUpdates(targetWindow => new AndroidCompatibleComponentRelay({ targetWindow }));
  if (updates.join(",") !== "a,b") throw Error("Unexpected Android context updates: " + updates.join(","));
});
