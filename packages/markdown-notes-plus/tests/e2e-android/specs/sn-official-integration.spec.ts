import { hostEditor } from "../../../../../scripts/host-editor.ts";
import { StandardNotesApp } from "../pages/StandardNotesApp.ts";
import { AndroidEditorPage } from "../pages/AndroidEditorPage.ts";
import { createPrerequisiteGate } from "../pages/android-harness.ts";

const SAVED_NOTE_MARKER = "Live Android E2E Test";
const SOFT_KEYBOARD_MARKER = "Soft keyboard continuation";

declare const describe: (name: string, fn: () => void) => void;
declare const it: (name: string, fn: () => Promise<void> | void) => void;
const target = hostEditor();
describe(`Official Standard Notes Android APK Integration: ${target.name}`, () => {
  const app = new StandardNotesApp();
  const editor = new AndroidEditorPage();
  const setupPrerequisite = createPrerequisiteGate("Standard Notes Android install and extension setup");

  it("completes setup, exercises the editor, and persists content after reopening", async () => {
    await app.dismissOnboarding();
    await app.openSettings();
    await app.installCustomPlugin("http://10.0.2.2:5173/e2e/android.ext.json", target.name);
    const marker = `Host note ${Date.now()}`;
    await app.createNewNote(marker);
    await app.selectEditor(target.name);
    if (target.key === "planner-editor") {
      const body = `Planner Android ${Date.now()}`;
      await editor.createPlanner(body);
      await app.returnToNotesList();
      await app.openExistingNote(marker);
      await editor.verifyPlanner(body);
      return;
    }
    if (target.key === "journal-editor") {
      const body = `Journal Android ${Date.now()}`;
      await editor.createJournal(body);
      await app.returnToNotesList();
      await app.openExistingNote(marker);
      await editor.verifyJournal(body);
      return;
    }
    await editor.waitForEditorReady();
    setupPrerequisite.markReady();

    setupPrerequisite.assertReady();

    await editor.typeContent("# Live Android E2E Test\n\n- [ ] Task 1 verified\n");
    await editor.waitForVisibleText(SAVED_NOTE_MARKER);
    await editor.pressSoftKeyboardEnterAndType(SOFT_KEYBOARD_MARKER);
    await editor.waitForVisibleText(SOFT_KEYBOARD_MARKER);
    await editor.switchMode("Source");
    await editor.switchMode("Writing");
    await editor.waitForVisibleText(SAVED_NOTE_MARKER);
    await editor.waitForVisibleText(SOFT_KEYBOARD_MARKER);

    setupPrerequisite.assertReady();
    await app.returnToNotesList();

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await app.openExistingNote(marker);
      const visibleEditorText = await editor.waitForVisibleText(SAVED_NOTE_MARKER);
      if (!visibleEditorText.includes(SAVED_NOTE_MARKER)) {
        throw new Error(
          `Reopened editor attempt ${attempt} did not contain saved marker: ${JSON.stringify(visibleEditorText)}`,
        );
      }
      if (!visibleEditorText.includes(SOFT_KEYBOARD_MARKER)) {
        throw new Error(
          `Reopened editor attempt ${attempt} did not contain soft-keyboard marker: ${JSON.stringify(visibleEditorText)}`,
        );
      }
      if (attempt < 5) await app.returnToNotesList();
    }
  });
});
