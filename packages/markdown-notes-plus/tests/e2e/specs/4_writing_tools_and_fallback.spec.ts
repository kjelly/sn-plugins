import { test, expect } from "@playwright/test";
import { MockHost } from "../pages/MockHost.ts";
import { EditorPage } from "../pages/EditorPage.ts";

test.describe("Writing Tools & Lossless Guard", () => {
  test("Writing toolbar actions insert formatted content", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Starting Heading\n\nInitial paragraph.\n", "note-writing-tools", false);

    // Wait for Writing editor to initialize
    await expect(editor.status).toHaveText("Ready");
    await expect(editor.writingEditor.locator("h1")).toHaveText("Starting Heading");

    // Click into paragraph
    await editor.writingEditor.locator("p").click();

    // Verify toolbar buttons are enabled
    await expect(editor.writingH1Button).toBeEnabled();
    await expect(editor.writingTableButton).toBeEnabled();
    await expect(editor.writingDividerButton).toBeEnabled();

    // Click Table button to insert a table
    await editor.writingTableButton.click();

    // Wait for Table to be rendered in Writing editor DOM
    await expect(editor.writingEditor.locator("table")).toBeVisible();

    // Explicitly switch to Source mode to inspect the generated Markdown table.
    // Writing mutations never change modes without a user decision.
    await editor.switchMode("Source");
    await expect(editor.sourceEditor).toContainText("|");
  });

  test("Writing stays editable across consecutive canonical commits and saves both edits", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Consecutive Writing edits\n\nInitial paragraph.\n", "note-writing-consecutive-edits", false);
    await expect(editor.status).toHaveText("Ready");
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");

    const firstSave = host.waitForNextSave();
    await editor.writingEditor.locator("p").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" first");
    await expect(editor.writingEditor.locator("p")).toContainText("Initial paragraph. first");
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await firstSave;
    expect(await host.getLatestSavedText()).toContain("Initial paragraph. first");

    const secondSave = host.waitForNextSave();
    await editor.writingEditor.locator("p").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" second");
    await expect(editor.writingEditor.locator("p")).toContainText("Initial paragraph. first second");
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await secondSave;
    expect(await host.getLatestSavedText()).toContain("Initial paragraph. first second");

    const savedTexts = (await host.getSaves()).map((save) => save.items[0]?.content?.text);
    expect(savedTexts.some((text) => text?.includes("Initial paragraph. first"))).toBe(true);
    expect(savedTexts.some((text) => text?.includes("Initial paragraph. first second"))).toBe(true);
  });

  test("Enter keeps an editable note in Writing mode", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("Paragraph with terminal newline.\n", "note-writing-enter", false);
    await expect(editor.status).toHaveText("Ready");
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");

    await editor.placeWritingCaretAt(editor.writingEditor.locator("p"), "end");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(350);

    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();
    await expect(editor.writingEditor.locator("p")).toHaveCount(2);
    await page.keyboard.type("Second paragraph");
    await expect(editor.writingEditor.locator("p").last()).toHaveText("Second paragraph");
    await expect.poll(() => host.getLatestSavedText()).toContain("Second paragraph");
  });

  test("Enter in the middle of any paragraph keeps Writing mode", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto(
      "# Multi-paragraph note\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n",
      "note-writing-enter-middle",
      false,
    );
    await expect(editor.status).toHaveText("Ready");
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");

    const paragraphs = editor.writingEditor.locator("p");
    await paragraphs.nth(1).evaluate((paragraph) => {
      paragraph.closest<HTMLElement>('[contenteditable="true"]')?.focus();
      const text = paragraph.firstChild;
      if (!text) throw new Error("Expected paragraph text");
      const selection = globalThis.getSelection();
      const range = document.createRange();
      range.setStart(text, 3);
      range.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(350);

    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingEditor.locator("p")).toHaveCount(4);
    await page.keyboard.type("continued ");
    await expect.poll(() => host.getLatestSavedText()).toContain("continued ond paragraph.");
  });

  test("Writing mode keeps raw HTML Source-only and preserves the source", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    // Raw HTML block is not lexically safe for Milkdown lossless round-trip
    const rawHtmlMarkdown = "# Note with Raw HTML\n\n<div class=\"custom-tag\">Custom HTML Content</div>\n";
    await host.goto(rawHtmlMarkdown, "note-unsafe-html", false);

    // Unsupported syntax is admitted directly to Source mode, not a readonly
    // Writing projection.
    await expect(editor.sourcePane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();
    await expect(editor.sourceEditor).toContainText("<div class=\"custom-tag\">Custom HTML Content</div>");

    // Can edit in Source mode
    await editor.typeInSource("\n\nAppended source line.");
    const updatedSource = await editor.getSourceText();
    expect(updatedSource).toContain("Custom HTML Content");
    expect(updatedSource).toContain("Appended source line.");

    await editor.switchMode("Writing");
    await expect(editor.sourcePane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();
  });

  test("Slash commands: typing /task and pressing Enter converts block to task item", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Slash Test\n\nExisting paragraph\n", "note-slash-command", false);

    // Wait for Writing editor to initialize
    await expect(editor.status).toHaveText("Ready");

    // A click can leave the caret in the heading during initial layout.
    // Move to the document end and verify the selection before splitting.
    const paragraphs = editor.writingEditor.locator(":scope > p");
    const last = paragraphs.filter({ hasText: /^Existing paragraph$/ });
    await last.click();
    await page.keyboard.press("ControlOrMeta+End");
    await expect.poll(() => last.evaluate(paragraph => {
      const selection = paragraph.ownerDocument.getSelection();
      if (!selection?.isCollapsed || !selection.focusNode || !paragraph.contains(selection.focusNode)) return false;
      const prefix = paragraph.ownerDocument.createRange();
      prefix.selectNodeContents(paragraph);
      prefix.setEnd(selection.focusNode, selection.focusOffset);
      return prefix.toString() === paragraph.textContent;
    })).toBe(true);
    await page.keyboard.press("Enter");
    await expect(paragraphs).toHaveText(["Existing paragraph", ""]);

    // Type /task to trigger the slash menu
    await page.keyboard.type("/task");

    const slashMenu = editor.frame.locator(".slash-menu");
    await expect(slashMenu).toBeVisible();
    await expect(slashMenu.locator(".slash-command.selected")).toContainText("/task");

    // Press Enter to apply the slash command
    await page.keyboard.press("Enter");

    // Task item is created with checkbox
    const taskItem = editor.writingEditor.locator('li[data-item-type="task"]');
    await expect(taskItem).toBeVisible();
    const checkbox = taskItem.locator('input[type="checkbox"]');
    await expect(checkbox).toBeVisible();
    await expect(checkbox).not.toBeChecked();

    // The listener's debounce is longer than a single command dispatch. The
    // empty task must remain lossless after that pause instead of falling back
    // to Source before the user can type its description.
    await page.waitForTimeout(350);
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();

    // Type task description
    await taskItem.locator(".task-content").click();
    await page.keyboard.press("End");
    await page.keyboard.type("Buy groceries");

    // Switch to Source mode to verify generated markdown
    await editor.switchMode("Source");
    await expect(editor.sourceEditor).toContainText("- [ ] Buy groceries");
  });

  test("Toolbar task creation stays in Writing while an empty task settles", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("Initial paragraph.\n", "note-toolbar-task", false);
    await expect(editor.status).toHaveText("Ready");

    await editor.writingEditor.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await editor.writingTaskButton.click();

    const taskItem = editor.writingEditor.locator('li[data-item-type="task"]');
    await expect(taskItem).toBeVisible();
    await page.waitForTimeout(350);
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();

    await taskItem.locator(".task-content").click();
    await page.keyboard.press("End");
    await page.keyboard.type("Follow up");
    await expect(taskItem).toContainText("Follow up");
    await editor.switchMode("Source");
    await expect(editor.sourceEditor).toContainText("- [ ] Follow up");
  });

  test("Toolbar creates consecutive tasks with stable dash markers", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("First task\n\nSecond task\n", "note-toolbar-consecutive-tasks", false);
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");

    await editor.writingEditor.getByText("First task", { exact: true }).click();
    await editor.writingTaskButton.click();
    await expect(editor.writingEditor.locator('li[data-item-type="task"]')).toHaveCount(1);

    await editor.writingEditor.getByText("Second task", { exact: true }).click();
    await editor.writingTaskButton.click();
    await page.waitForTimeout(350);

    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();
    await expect(editor.writingEditor.locator('li[data-item-type="task"]')).toHaveCount(2);
    await editor.writingEditor.getByText("Second task", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" updated");
    await page.waitForTimeout(350);
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();

    await editor.switchMode("Source");
    const source = await editor.getSourceText();
    expect(source).toContain("- [ ] First task");
    expect(source).toContain("- [ ] Second task updated");
    expect(source).not.toContain("* [ ]");
  });

  test("Other whitespace normalization preserves blank paragraphs in Writing", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    // The missing heading separator needs review; the trailing paragraphs
    // already have Writing's exact spelling and must survive that review.
    const docWithTrailingBlankLines = "# Notes with Blank Lines\nContent paragraph.\n\n\n\n\n\n";
    await host.goto(docWithTrailingBlankLines, "note-trailing-blank-lines", false);

    const dialog = editor.frame.getByRole("dialog", { name: "Writing normalization required" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("blank-line");
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "false");

    await dialog.getByRole("button", { name: "套用並進入 Writing" }).click();
    await expect(dialog).toBeHidden();
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingEditor.locator("p")).toHaveCount(4);
    await expect.poll(() => host.getLatestSavedText()).toBe("# Notes with Blank Lines\n\nContent paragraph.\n\n\n\n\n\n");
  });

  test("Writing mode admits a codec-proven Markdown hard break", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);
    const markdown = "# Hard break\n\nFirst line  \nSecond line\n";

    await host.goto(markdown, "note-hard-break", false);
    const dialog = editor.frame.getByRole("dialog", { name: "Writing normalization required" });
    const needsNormalization = await dialog.isVisible();
    if (needsNormalization) {
      await dialog.getByRole("button", { name: "套用並進入 Writing" }).click();
      await expect(dialog).toBeHidden();
      // Applying the codec's canonical hard-break spelling is itself a save.
      // Wait for it so the assertion below observes the user's edit instead.
      await expect.poll(async () => (await host.getSaves()).length).toBeGreaterThan(0);
      await host.clearSaves();
    }

    await expect(editor.writingPane).toBeVisible();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingEditor).toContainText("First line");
    await expect(editor.writingEditor).toContainText("Second line");

    const savePromise = host.waitForNextSave();
    await editor.writingEditor.locator("p").last().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" updated");
    await expect(editor.writingEditor.locator("p").last()).toContainText("updated");
    await savePromise;
    expect(await host.getLatestSavedText()).toContain("updated");
  });
});
