import ComponentRelay from "@standardnotes/component-relay";
import type { EditorKitDelegate } from "./AndroidCompatibleEditorKit.ts";
import { AndroidCompatibleEditorKit } from "./AndroidCompatibleEditorKit.ts";
import type { EditorKitFactory, HostNote } from "./PlannerHostBridge.ts";

type RelaySaveNote = Parameters<ComponentRelay["saveItemWithPresave"]>[0];

class StandardNotesEditorKit {
  private readonly relay: ComponentRelay;

  constructor(
    private readonly delegate: EditorKitDelegate,
    options: Parameters<EditorKitFactory>[1],
  ) {
    this.relay = new ComponentRelay({
      targetWindow: globalThis.window,
      options: {
        coallesedSaving: options.coallesedSaving,
        coallesedSavingDelay: options.coallesedSavingDelay,
      },
      onThemesChange: delegate.onThemesChange,
      handleRequestForContentHeight: () =>
        delegate.handleRequestForContentHeight(),
    });

    this.relay.streamContextItem((note) => delegate.receive(note as HostNote));
  }

  get supportsDownloads(): boolean {
    return (
      this.relay.environment === "web" && /Chrome\//.test(navigator.userAgent)
    );
  }

  saveItemWithPresave(note: HostNote, presave?: () => void): void {
    this.relay.saveItemWithPresave(note as unknown as RelaySaveNote, presave);
  }

  dispose(): void {
    this.relay.deinit();
  }
}

export const createEditorKit: EditorKitFactory = (delegate, options) => {
  const query =
    typeof globalThis.window === "undefined"
      ? undefined
      : new URLSearchParams(globalThis.window.location.search);
  const forceOfficialTransport =
    query?.get("sn-legacy-mobile-transport") === "1";
  const useAndroidCompatibility =
    !forceOfficialTransport &&
    (query?.get("sn-android-compat") === "1" ||
      (typeof navigator !== "undefined" &&
        /Android/i.test(navigator.userAgent)));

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
    get supportsDownloads() {
      return kit.supportsDownloads;
    },
    saveItemWithPresave(note, presave) {
      kit.saveItemWithPresave(note, presave);
    },
    dispose() {
      kit.dispose();
    },
  };
};
