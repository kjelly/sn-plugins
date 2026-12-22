import ComponentRelay from "@standardnotes/component-relay";
import type { EditorKitDelegate } from "./AndroidCompatibleEditorKit.ts";
import { AndroidCompatibleEditorKit } from "./AndroidCompatibleEditorKit.ts";
import type { EditorKitFactory, HostNote } from "./JournalHostBridge.ts";

type RelayNote = Parameters<ComponentRelay["getItemAppDataValue"]>[0];
type RelaySaveNote = Parameters<ComponentRelay["saveItemWithPresave"]>[0];

class StandardNotesEditorKit {
  private readonly relay: ComponentRelay;
  private note?: HostNote;

  constructor(private readonly delegate: EditorKitDelegate, options: Parameters<EditorKitFactory>[1]) {
    this.relay = new ComponentRelay({
      targetWindow: globalThis.window,
      options: {
        coallesedSaving: options.coallesedSaving,
        coallesedSavingDelay: options.coallesedSavingDelay,
      },
      onThemesChange: delegate.onThemesChange,
      handleRequestForContentHeight: () => delegate.handleRequestForContentHeight(),
    });

    this.relay.streamContextItem(async (note) => {
      const previous = this.note;
      this.note = note as HostNote;
      const isNewNote = previous === undefined || previous.uuid !== note.uuid;

      const previousLocked = this.relay.getItemAppDataValue(previous as RelayNote, "locked") === true;
      const nextLocked = this.relay.getItemAppDataValue(this.note as RelayNote, "locked") === true;

      if (note.isMetadataUpdate) {
        if (previousLocked !== nextLocked) delegate.onNoteLockToggle?.(nextLocked);
        return;
      }

      const text = typeof note.content?.text === "string" ? note.content.text : "";
      await delegate.onNoteValueChange?.(note);
      delegate.setEditorRawText(text);

      if (previousLocked !== nextLocked) delegate.onNoteLockToggle?.(nextLocked);
      if (isNewNote) delegate.clearUndoHistory?.();
    });
  }

  get supportsDownloads(): boolean {
    return this.relay.environment === "web" && /Chrome\//.test(navigator.userAgent);
  }

  saveItemWithPresave(note: HostNote, presave?: () => void): void {
    this.relay.saveItemWithPresave(note as unknown as RelaySaveNote, presave);
  }

  dispose(): void {
    this.relay.deinit();
  }
}

export const createEditorKit: EditorKitFactory = (delegate, options) => {
  const query = typeof globalThis.window === "undefined" ? undefined : new URLSearchParams(globalThis.window.location.search);
  const forceOfficialTransport = query?.get("sn-legacy-mobile-transport") === "1";
  const useAndroidCompatibility = !forceOfficialTransport && (query?.get("sn-android-compat") === "1"
    || (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent)));

  if (useAndroidCompatibility) {
    const kit = new AndroidCompatibleEditorKit(delegate, options);
    return {
      saveItemWithPresave(note, presave) {
        kit.saveItemWithPresave(note, presave);
      },
      dispose() {
        kit.deinit();
      },
    };
  }

  const kit = new StandardNotesEditorKit(delegate, options);
  return {
    get supportsDownloads() { return kit.supportsDownloads; },
    saveItemWithPresave(note, presave) {
      kit.saveItemWithPresave(note, presave);
    },
    dispose() {
      kit.dispose();
    },
  };
};
