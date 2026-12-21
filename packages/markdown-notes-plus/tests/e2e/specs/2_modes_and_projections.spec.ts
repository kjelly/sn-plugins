import { test, expect } from "@playwright/test";
import { MockHost } from "../pages/MockHost.ts";
import { EditorPage } from "../pages/EditorPage.ts";

test.describe("Modes and Projections", () => {
  test("Mode navigation correctly switches active panes", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    const content = "# Main Heading\n\nSome text content.\n\n## Sub Heading\n\n- [ ] Task item\n";
    await host.goto(content, "note-modes-1", false);

    // Default mode is Writing
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toHaveCount(0);
    await expect(editor.mindmapPane).toHaveCount(0);
    await expect(editor.flashcardModeButton).toHaveCount(0);

    // Switch to Split mode (Writing + Mindmap)
    await editor.switchMode("Split");
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.mindmapPane).toBeVisible();
    await expect(editor.sourcePane).toHaveCount(0);

    // Switch to Source mode
    await editor.switchMode("Source");
    await expect(editor.sourcePane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();
    await expect(editor.mindmapPane).toHaveCount(0);

    // Switch to Mindmap mode
    await editor.switchMode("Mindmap");
    await expect(editor.mindmapPane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();
    await expect(editor.sourcePane).toHaveCount(0);
  });

  test("Source can preview and accept a pasted HTTP link when switching to Writing", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);
    const url = "https://example.test/path?q=one&n=2";
    await host.goto("Original\n", "note-pasted-url", false);
    await editor.switchMode("Source");
    await editor.sourceEditor.click();
    await page.keyboard.press("ControlOrMeta+a");
    await editor.sourceEditor.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      // Firefox clears DataTransfer when constructing a synthetic paste event.
      const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: clipboardData });
      element.dispatchEvent(paste);
    }, url);
    await expect.poll(() => editor.getSourceText()).toBe(url);

    const dialog = editor.frame.getByRole("dialog", { name: "Writing normalization required" });
    await editor.switchMode("Writing");
    await expect(dialog).toContainText("將 1 個純網址轉成 Markdown 連結");
    await dialog.getByRole("button", { name: "留在 Source" }).click();
    expect(await editor.getSourceText()).toBe(url);

    await editor.switchMode("Writing");
    await dialog.getByRole("button", { name: "套用並進入 Writing" }).click();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingEditor.locator("a")).toHaveText(url);
    await expect(editor.writingEditor.locator("a")).toHaveAttribute("href", url);
    await editor.switchMode("Source");
    expect(await editor.getSourceText()).toBe(`[${url.replace("&", "\\&")}](${url.replace("&", "\\&")})\n`);
  });

  test("Source pastes a URL literally over an in-paragraph selection", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);
    const url = "https://example.test/in-paragraph";
    await host.goto("Original\n", "note-pasted-url-selection", false);
    await editor.switchMode("Source");
    await editor.sourceEditor.click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.press("Shift+ArrowRight");
    await editor.sourceEditor.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: clipboardData });
      element.dispatchEvent(paste);
    }, url);
    // The selected "O" is replaced by the URL, not wrapped as [O](url).
    await expect.poll(() => editor.getSourceText()).toBe(`${url}riginal\n`);
  });

  test("Source identifies manual fixes and refreshes the location after an edit", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);
    const content = ["😀", "", "```md", "<div>literal</div>", "```", "", "<b>example</b>", "", ":::note", ""].join("\n");
    await host.goto(content, "note-manual-fixes", false);
    const help = editor.frame.getByRole("complementary", { name: "Writing 切換說明" });
    await expect(help).toContainText("原始 HTML");
    await editor.switchMode("Writing");
    await help.getByRole("button", { name: "前往第 7 行" }).click();
    await expect(editor.sourceEditor).toBeFocused();
    expect(await editor.getSourceText()).toBe(content);
    expect(await host.getLatestSavedText()).toBeUndefined();
    await page.keyboard.insertText("**example**");
    await expect(help).toContainText("一般段落");
    await help.getByRole("button", { name: "前往第 9 行" }).click();
    await page.keyboard.insertText("note");
    await expect(help).toBeHidden();
    expect(await editor.getSourceText()).toBe(content.replace("<b>example</b>", "**example**").replace(":::note", "note"));
  });

  test("Source mode opens Search / Replace panel", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Document with searchable words\n", "note-search-1", false);
    await editor.switchMode("Source");

    await expect(editor.sourceSearchPanel).toHaveCount(0);
    await editor.sourceSearchButton.click();
    await expect(editor.sourceSearchPanel).toBeVisible();
  });

  test("Source replaces matches and preserves multiline edits through undo and redo", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);
    await host.goto("one cat\n\ntwo cat\n", "source-history", false);
    await editor.switchMode("Source");
    await editor.sourceSearchButton.click();
    await editor.sourceSearchPanel.locator('input[name="search"]').fill("cat");
    await editor.sourceSearchPanel.locator('input[name="replace"]').fill("dog");
    await editor.sourceSearchPanel.locator('button[name="replaceAll"]').click();
    const replaced = "one dog\n\ntwo dog\n";
    await expect.poll(() => editor.getSourceText()).toBe(replaced);
    await editor.sourceSearchPanel.locator('button[name="close"]').click();

    await editor.sourceEditor.focus();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.type("new ");
    const edited = "new two dog\n";
    await expect.poll(() => editor.getSourceText()).toBe(edited);
    await page.keyboard.press("Control+z");
    await expect.poll(() => editor.getSourceText()).toBe(replaced);
    await page.keyboard.press("Control+y");
    await expect.poll(() => editor.getSourceText()).toBe(edited);
    await editor.switchMode("Writing");
    await expect(editor.writingEditor).toHaveText(edited.trim());
    await editor.switchMode("Source");
    await expect.poll(() => editor.getSourceText()).toBe(edited);
  });

  test("Source commits Chinese composition once", async ({ page, context, browserName }) => {
    test.skip(browserName !== "chromium", "CDP IME input requires Chromium.");
    const host = new MockHost(page);
    const editor = new EditorPage(page);
    await host.goto("輸入：\n", "source-ime", false);
    await editor.switchMode("Source");
    await editor.sourceEditor.focus();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("End");
    const cdp = await context.newCDPSession(page);
    for (const text of ["zhong", "中文"]) {
      await cdp.send("Input.imeSetComposition", {
        text, selectionStart: text.length, selectionEnd: text.length,
      });
    }
    await cdp.send("Input.insertText", { text: "中文" });
    await expect.poll(() => editor.getSourceText()).toBe("輸入：中文\n");
    await expect.poll(() => host.getLatestSavedText()).toBe("輸入：中文\n");
  });

  for (const initiallyLocked of [true, false]) {
    test(`Locked Source keeps Select All inside the note (${initiallyLocked ? "initial lock" : "live lock"})`, async ({ page }) => {
      const host = new MockHost(page);
      const editor = new EditorPage(page);
      const content = "# Locked selection\n\nOnly the note should be selected.\n";
      await host.goto(content, "note-source-selection", initiallyLocked);
      await editor.switchMode("Source");
      if (!initiallyLocked) await host.setLocked(true);
      await expect(editor.sourceEditor).toHaveAttribute("contenteditable", "false");

      await editor.sourceEditor.click();
      await page.keyboard.press("ControlOrMeta+a");
      await expect.poll(() => editor.sourceEditor.evaluate((element) => {
        const selection = window.getSelection();
        return {
          insideSource: !!selection && element.contains(selection.anchorNode) && element.contains(selection.focusNode),
          text: selection?.toString().trimEnd(),
        };
      })).toEqual({ insideSource: true, text: content.trimEnd() });
      await expect(editor.sourceEditor).toBeFocused();

      // Destructive shortcuts must leave both the source and host untouched.
      await page.keyboard.press("Backspace");
      await page.keyboard.type("Blocked edit");
      await page.keyboard.press("Tab");
      await expect.poll(() => editor.getSourceText()).toBe(content);
      expect(await host.getSaves()).toHaveLength(0);

      // The search field must keep its own native Select All behavior.
      await editor.sourceSearchButton.click();
      await expect(editor.sourceSearchPanel.locator('button[name="replaceAll"]')).toHaveCount(0);
      const search = editor.sourceSearchPanel.locator('input[name="search"]');
      await search.fill("Only the note");
      await search.press("ControlOrMeta+a");
      expect(await search.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd]))
        .toEqual([0, "Only the note".length]);
      await search.press("Escape");

      await host.setLocked(false);
      await expect(editor.sourceEditor).toHaveAttribute("contenteditable", "true");
      await editor.selectAllAndTypeInSource("# Unlocked\n");
      await expect.poll(() => host.getLatestSavedText()).toBe("# Unlocked\n");
    });
  }

  test("Outline heading click preserves Writing mode and highlights section", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    const doc = "# First Section\n\nContent 1\n\n## Second Section\n\nContent 2\n";
    await host.goto(doc, "note-outline-jump", false);

    // In Writing mode, ensure sidebar and Outline tab are visible
    if (!(await editor.sidebarPane.isVisible())) {
      await editor.sidebarToggleBtn.click();
    }
    if (await editor.outlineTabBtn.isVisible()) {
      await editor.outlineTabBtn.click();
    }

    await expect(editor.outlineHeadings).toHaveCount(2);
    await expect(editor.outlineHeadings.nth(0)).toHaveText("First Section");
    await expect(editor.outlineHeadings.nth(1)).toHaveText("Second Section");

    // Click Second Section
    await editor.outlineHeadings.nth(1).click();

    // Outline navigation must not force the editor into Source mode.
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toHaveCount(0);
    await expect(editor.currentSection).toContainText("Second Section");
  });

  test("Clicking anywhere in editing area focuses the editor", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Focus Test\n\nSome text.\n", "note-focus", false);

    // In Writing mode, click writing editor
    await editor.writingEditor.click();
    await expect(editor.writingEditor).toBeFocused();

    // Switch to Source mode, click source editor
    await editor.switchMode("Source");
    await editor.sourceEditor.click();
    await expect(editor.sourceEditor).toBeFocused();
  });

  test("Formatting-only Source edits stay in Source until Writing normalization is confirmed", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Dynamic Note\n\nInitial paragraph.\n", "note-mode-toggle", false);

    // Initial state: Writing mode is active and editable
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");

    // Switch to Source mode
    await editor.switchMode("Source");
    await expect(editor.sourcePane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();

    // Edit only Markdown formatting (remove the blank line and final newline).
    await editor.selectAllAndTypeInSource("# Dynamic Note\nInitial paragraph.");

    // Whitespace-only normalization is reviewed in place without bouncing
    // the user back out of Writing.
    await editor.switchMode("Writing");
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toBeHidden();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "false");
    const dialog = editor.frame.getByRole("dialog", { name: "Writing normalization required" });
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", { name: "套用並進入 Writing" }).click();
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toHaveCount(0);

    // Verify Writing mode is immediately fully editable
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingH1Button).toBeEnabled();
    await expect(editor.writingTaskButton).toBeEnabled();
    await expect(editor.status).toHaveText("Edited · save requested; host confirmation unavailable");

    // Type in Writing mode and verify toolbar action works
    await editor.writingEditor.locator("p").first().click();
    await editor.writingTaskButton.click();
    await expect(editor.writingEditor.locator('li[data-item-type="task"]')).toBeVisible();
  });

  test("Writing mode asks for confirmation when Source edit only changes formatting", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Dynamic Note\n\nInitial paragraph.\n", "note-mode-toggle-lossy", false);

    await editor.switchMode("Source");
    await editor.sourceEditor.click();
    await page.keyboard.type("\n\nExtra source text");

    await editor.switchMode("Writing");
    const dialog = editor.frame.getByRole("dialog", { name: "Writing normalization required" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "套用並進入 Writing" }).click();
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.status).toHaveText("Edited · save requested; host confirmation unavailable");
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
  });

  test("Safe Writing to Source edit keeps protected content Source-only", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Protected transition\n\nSafe paragraph.\n", "note-mode-protected-transition", false);
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");

    await editor.switchMode("Source");
    const protectedMarkdown = "# Protected transition\n\n<div>Protected HTML</div>\n";
    await editor.selectAllAndTypeInSource(protectedMarkdown);

    await editor.switchMode("Writing");
    await expect(editor.sourcePane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();
    await expect(editor.sourceEditor).toContainText("<div>Protected HTML</div>");
    expect(await editor.getSourceText()).toContain("<div>Protected HTML</div>");
  });

  test("existing GFM tables, code blocks, and dividers can be normalized into Writing", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);
    const markdown = `# 沙茶牛肋條｜電子壓力鍋筆記

## 總調味比例

| 材料 | 總量 |
|---|---:|
| 沙茶醬 | **70 g** |
| 醬油 | **45 ml** |

---

# 最佳流程摘要

\`\`\`text
今晚
↓
明早
\`\`\`

## 核心原則

可以在 Writing mode 繼續編輯。
`;

    await host.goto(markdown, "note-existing-gfm-writing", false);

    await expect(editor.sourcePane).toBeVisible();
    const dialog = editor.frame.getByRole("dialog", { name: "Writing normalization required" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("gfm-structure: 1");
    await dialog.getByRole("button", { name: "套用並進入 Writing" }).click();

    await expect(editor.writingPane).toBeVisible();
    await expect(editor.sourcePane).toHaveCount(0);
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingEditor.locator("table")).toBeVisible();
    await expect(editor.writingEditor.locator("pre")).toContainText("今晚");

    // Applying the Writing normalization saves the canonicalized document.
    // Wait for that save before observing the subsequent user edit.
    await expect.poll(async () => (await host.getSaves()).length).toBeGreaterThan(0);
    const paragraph = editor.writingEditor.locator("p").last();
    await paragraph.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" 已驗證");

    await expect.poll(async () => await host.getLatestSavedText()).toContain("可以在 Writing mode 繼續編輯。 已驗證");
    const saved = await host.getLatestSavedText();
    expect(saved).toContain("沙茶醬");
    expect(saved).toContain("```text");
    expect(saved).toContain("可以在 Writing mode 繼續編輯。 已驗證");
  });

  test("Unsupported initial note can re-admit Writing after a same-note safe remote replacement", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("<div>Protected HTML</div>\n", "note-remote-safe-replacement", false);
    await expect(editor.sourcePane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();

    await host.updateCurrentNote("# Safe replacement\n\nRemote paragraph.\n");
    await editor.switchMode("Writing");
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingEditor.locator("h1")).toHaveText("Safe replacement");
  });

  test("System-forced Source automatically re-admits Writing after a safe same-note revision", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("<div>Protected HTML</div>\n", "note-remote-safe-auto-replacement", false);
    await expect(editor.sourcePane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();

    await host.updateCurrentNote("# Safe revision B\n\nRemote paragraph.\n");
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.writingPane).not.toHaveAttribute("hidden", "true");
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingEditor.locator("h1")).toHaveText("Safe revision B");
    await expect(editor.writingEditor.locator("p")).toContainText("Remote paragraph.");
  });

  test("Dirty same-note remote merge re-proves Writing eligibility", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("<div>protected</div>\nkeep\n", "note-dirty-remote-merge-writing", false);
    await expect(editor.sourcePane).toBeVisible();
    await expect(editor.writingPane).toBeHidden();

    await editor.sourceEditor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("local\n");
    await expect(editor.sourceEditor).toContainText("local");

    await host.updateCurrentNote("keep\n");
    await expect(editor.sourceEditor).toContainText("keep");
    await expect(editor.sourceEditor).not.toContainText("protected");
    await expect(editor.sourceEditor).toContainText("local");

    await editor.switchMode("Writing");
    await expect(editor.writingPane).toBeVisible();
    await expect(editor.writingEditor).toHaveAttribute("contenteditable", "true");
    await expect(editor.writingEditor.locator("p")).toContainText("keep");
    await expect(editor.writingEditor.locator("p")).toContainText("local");
  });

  test("Host theme changes and system dark mode adapt editor colors seamlessly", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Theme Test\n\nContent for theme verification.\n", "note-theme-1", false);
    await expect(editor.status).toHaveText("Ready");

    // Emulate media feature dark mode
    await page.emulateMedia({ colorScheme: "dark" });
    const bgDark = await editor.writingPane.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bgDark).not.toBe("rgb(255, 255, 255)");

    // Switch to light mode
    await page.emulateMedia({ colorScheme: "light" });
    const bgLight = await editor.writingPane.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bgLight).toBeDefined();
  });

  test("Toolbar layout places Sidebar on the left and Task next to Redo", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Header\n\nContent paragraph.\n", "note-toolbar-layout", false);
    await expect(editor.status).toHaveText("Ready");

    // In writing pane toolbar: first button is Sidebar toggle
    const firstButton = editor.writingPane.locator(".pane-toolbar > button").first();
    await expect(firstButton).toHaveText("Sidebar");

    // Redo is followed by Task button
    const redoButton = editor.redoButton;
    const nextSibling = redoButton.locator("xpath=following-sibling::button[1]");
    await expect(nextSibling).toHaveText("Task");
  });

  test("Mouse wheel scrolls an overflowing toolbar horizontally", async ({ page }) => {
    await page.setViewportSize({ width: 500, height: 800 });
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    await host.goto("# Header\n\nContent paragraph.\n", "note-toolbar-wheel", false);
    const toolbar = editor.writingPane.locator(".pane-toolbar");
    await expect(toolbar).toBeVisible();

    const initial = await toolbar.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollLeft: element.scrollLeft,
      scrollWidth: element.scrollWidth,
    }));
    expect(initial.scrollWidth).toBeGreaterThan(initial.clientWidth);

    await toolbar.hover();
    await page.mouse.wheel(0, 120);

    await expect.poll(() => toolbar.evaluate((element) => element.scrollLeft)).toBeGreaterThan(initial.scrollLeft);
  });

  test("Auto-detection hides Split and Mindmap when content is unstructured, shows them when structured", async ({ page }) => {
    const host = new MockHost(page);
    const editor = new EditorPage(page);

    // 1. Unstructured text note: only plain prose with standard trailing newline
    await host.goto("Just plain text with no headings and no lists.\n", "note-plain-text", false);
    await expect(editor.status).toHaveText("Ready");

    // Split and Mindmap buttons should NOT exist
    await expect(editor.splitModeButton).toHaveCount(0);
    await expect(editor.mindmapModeButton).toHaveCount(0);
    await expect(editor.writingModeButton).toBeVisible();
    await expect(editor.sourceModeButton).toBeVisible();

    // 2. Structured note with headings: update note text and Split and Mindmap appear
    await host.updateCurrentNote("# Structured Heading\n\nSome body text\n");
    await expect(editor.writingModeButton).toBeVisible();
    await expect(editor.splitModeButton).toBeVisible();
    await expect(editor.sourceModeButton).toBeVisible();
    await expect(editor.mindmapModeButton).toBeVisible();
  });
});
