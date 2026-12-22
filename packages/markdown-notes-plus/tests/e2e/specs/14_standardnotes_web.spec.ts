import { readFile } from "node:fs/promises";
import { hostEditor } from "../../../../../scripts/host-editor.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";

const target = hostEditor();
const standardNotesUrl = process.env.E2E_STANDARDNOTES_WEB_URL;
const editorPort = Number(process.env.E2E_PORT ?? 5173);
const editorOrigin = process.env.E2E_EDITOR_ORIGIN ?? `http://127.0.0.1:${editorPort}`;
const editorUrl = new URL("/index.html", editorOrigin).toString();
const defaultManifestUrl = new URL("/e2e/standardnotes-web.ext.json", editorOrigin).toString();
const manifestUrl = process.env.E2E_STANDARDNOTES_MANIFEST_URL ?? defaultManifestUrl;

const reportedMarkdown = `# Inside Out：六大實證心智訓練

## 1. Process｜設定可控制目標
- 不盯結果
- 改盯可執行行為
- 範例
  - ❌ 30 分鐘內一定修好事故
  - ✅ 確認影響範圍
  - ✅ 提出假設
  - ✅ 一次只驗證一個變因

## 2. Focus｜鎖定任務焦點
- 高壓時只留 1～2 個 cue
- 範例
  - 重訓
    - 把地板往下推
  - 故障排查
    - Evidence
    - Hypothesis
    - Test

## 3. Rehearse｜心理預演
- 正常流程
- 失敗後恢復
- 範例：Demo
  - 正常流程跑一次
  - 網路斷線
    - 切備案
  - 服務 timeout
    - 跳過／降級
  - 被問到不知道
    - 明確承認
    - 說明後續查核方式

## 4. Pressure｜漸進壓力訓練
- 安全環境
- 逐步增加壓力
- 不要一開始最大壓力
- 範例
  - staging 排障
    - 限時 30 分鐘
      - 限時 15 分鐘
        - 有人旁觀

## 5. Execute｜固定執行程序
- 不臨場發明策略
- 固定流程
  - 呼吸
  - 看目標
  - Cue
  - 執行
- 範例：重大指令
  - 確認 host
  - 確認 environment
  - 確認 command
  - 執行

## 6. Review｜回饋與修正
- 不只評價好／差
- 找下一個可修改行為
- After-action Review
  - 原本預期
  - 實際發生
  - 下次只改一件事

## 循環
- Process
  - Focus
    - Rehearse
      - Pressure
        - Execute
          - Review
            - 重複

## 輔助工具
- 呼吸
- Self-talk
- Mindfulness
- Threat → Challenge
- 原則
  - 輔助工具不是核心流程

## 核心原則
- 能力與自信來自
  - 執行
  - 回饋
  - 修正`;

async function firstVisible(page: Page, selectors: string[]): Promise<Locator | undefined> {
  for (const selector of selectors) {
    const candidate = page.locator(selector).first();
    if (await candidate.isVisible().catch(() => false)) return candidate;
  }
  return undefined;
}

async function prepareOfflineWorkspace(page: Page): Promise<void> {
  const offlineButton = await firstVisible(page, [
    'button:has-text("Use Offline")',
    'button:has-text("Use offline")',
  ]);
  if (offlineButton) await offlineButton.click();

  await expect
    .poll(async () => Boolean(await firstVisible(page, [
      '[aria-label^="Create a new note"]',
      'button[title="Create new note"]',
    ])), { timeout: 60_000 })
    .toBe(true);
}

async function installEditor(page: Page): Promise<void> {
  const preferences = await firstVisible(page, [
    '[aria-label^="Open preferences"]',
    'button[title="Open preferences"]',
    'button:has-text("Preferences")',
    // Desktop's PreferencesButton is intentionally icon-only; the footer
    // order is Account, Preferences, Quick Settings, Vault.
    '#footer-bar .left > div:nth-child(2) button',
  ]);
  if (!preferences) throw new Error("Standard Notes Preferences entry was not found");
  await preferences.click();

  const plugins = await firstVisible(page, [
    '[role="button"]:has-text("Plugins")',
    'button:has-text("Plugins")',
    '[role="tab"]:has-text("Plugins")',
    '.preferences-menu-item:has-text("Plugins")',
  ]);
  if (!plugins) throw new Error("Standard Notes Plugins preference pane was not found");
  await plugins.click();

  const pluginUrl = page.getByPlaceholder("Enter Plugin URL");
  await expect(pluginUrl).toBeVisible();
  await pluginUrl.fill(manifestUrl);
  const enabledInstall = page.locator('button:not([disabled])').filter({ hasText: "Install" });
  await expect(enabledInstall).toHaveCount(1);
  await enabledInstall.click();

  await expect(page.getByText("Confirm Extension", { exact: true })).toBeVisible();
  await expect(enabledInstall).toHaveCount(1);
  await enabledInstall.click();
  await expect(pluginUrl).toBeVisible();
  await expect(pluginUrl).toHaveValue("");
  await page.getByRole("button", { name: "Close preferences" }).click();
}

async function createNoteAndSelectEditor(page: Page, title?: string): Promise<void> {
  const createNote = await firstVisible(page, [
    '[aria-label^="Create a new note"]',
    'button[title="Create new note"]',
  ]);
  if (!createNote) throw new Error("Standard Notes create-note action was not found");
  await createNote.click();

  // Some hosts omit body previews for external components. A test title
  // locates the note without depending on an editor-specific preview.
  if (title) await page.locator("#note-title-editor").fill(title);
  const changeEditor = await firstVisible(page, [
    '[aria-label^="Change note type"]',
    'button[title="Change note type"]',
  ]);
  if (!changeEditor) throw new Error("Standard Notes change-note-type action was not found");
  await changeEditor.click();
  await page.getByText(target.name, { exact: true }).last().click();
}

async function createAnotherNoteAndReopenByMarker(page: Page, marker: string): Promise<void> {
  // Locate the original note using its title or host preview. The caller
  // verifies the editor content independently after reopening.
  const savedNoteEntry = page.getByText(marker, { exact: false }).first();
  await expect(savedNoteEntry).toBeVisible({ timeout: 20_000 });

  const createNote = await firstVisible(page, [
    '[aria-label^="Create a new note"]',
    'button[title="Create new note"]',
  ]);
  if (!createNote) throw new Error("Standard Notes create-note action was not found while reopening a saved note");
  await createNote.click();
  await expect(page.locator(`iframe[src^="${editorUrl}"]`)).toHaveCount(0);
  await expect(savedNoteEntry).toBeVisible({ timeout: 20_000 });
  await savedNoteEntry.click();
}

async function preventEditingInHost(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Note options menu", exact: true }).click();
  const preventEditing = page.getByRole("menuitemcheckbox", { name: "Prevent editing", exact: true });
  await expect(preventEditing).toHaveAttribute("aria-checked", "false");
  await preventEditing.click();
  await expect(preventEditing).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Note editing disabled.", { exact: true })).toBeVisible();
}

async function approveEditorActivationIfNeeded(page: Page): Promise<void> {
  // Standard Notes 3.202.x asks for this separately when an iframe editor is
  // first activated. Newer hosts grant the same permission during install.
  const continueButton = page.getByRole("button", { name: "Continue", exact: true });
  if (await continueButton.waitFor({ state: "visible", timeout: 5_000 }).then(() => true).catch(() => false)) {
    await continueButton.click();
  }
}

test.describe("Standard Notes Web host integration", () => {
  // The first webpack-dev-server load of a freshly built Standard Notes
  // checkout can take longer than Playwright's default 30s while it compiles
  // the host's ~40 MB bundle. Subsequent runs are much faster.
  test.setTimeout(120_000);
  test.skip(!standardNotesUrl, "Set E2E_STANDARDNOTES_WEB_URL to a running Standard Notes Web fork.");

  if (target.key === "planner-editor") {
    test("installs Planner, reopens Markdown and honors host locking", async ({ page }) => {
      page.setDefaultTimeout(20_000);
      const marker = `Planner Web ${Date.now()}`;
      await page.goto(standardNotesUrl!);
      await prepareOfflineWorkspace(page);
      await installEditor(page);
      await createNoteAndSelectEditor(page, marker);
      await approveEditorActivationIfNeeded(page);
      const frame = page.frameLocator(`iframe[src^="${editorUrl}"]`);
      const button = (name: string) => frame.getByRole("button", { name, exact: true });
      await button("預覽建立").click();
      await button("確認套用").click();
      await button("＋ 新增任務").click();
      await frame.getByLabel("名稱").fill(marker);
      await button("儲存").click();
      await button("週回顧").click();
      await frame.getByLabel("容量（分鐘）").fill("120");
      await frame.getByLabel("另存本週統計快照").check();
      await button("儲存週回顧").click();
      await button("Source").click();
      const source = frame.getByLabel("Markdown 原文", { exact: true });
      const text = await source.inputValue();
      expect(text).toContain("@yp-once(");
      expect(text).toContain("capacity=120");
      expect(text).toContain("已存摘要");
      expect(text).toContain(marker);
      await createAnotherNoteAndReopenByMarker(page, marker);
      await button("Source").click();
      await expect(source).toHaveValue(text);

      const changeType = page.locator('[aria-label^="Change note type"],button[title="Change note type"]').first();
      await changeType.click();
      await page.getByText("Plain Text", { exact: true }).last().click();
      const plain = page.locator("#note-text-editor");
      await expect(plain).toHaveValue(text);
      const edited = text.replace("[ ]", "[x]") + "\n- [ ] unscheduled";
      await plain.fill(edited);
      await changeType.click();
      await page.getByText(target.name, { exact: true }).last().click();
      await expect(frame.getByText("完成日 未知")).toBeVisible();
      await button("Source").click();
      await expect(source).toHaveValue(edited);
      await preventEditingInHost(page);
      await expect(source).toHaveJSProperty("readOnly", true);
    });
    return;
  }

  if (target.key === "journal-editor") {
    test("installs Journal Editor, persists a journal and honors host locking", async ({ page }) => {
      const marker = `Journal Web ${Date.now()}`;
      await page.goto(standardNotesUrl!);
      await prepareOfflineWorkspace(page);
      await installEditor(page);
      await createNoteAndSelectEditor(page, marker);
      await approveEditorActivationIfNeeded(page);
      const frame = page.frameLocator(`iframe[src^="${editorUrl}"]`);
      await frame.getByRole("button", { name: "建立日誌", exact: true }).click({ timeout: 20000 });
      const sourceTab = frame.getByRole("button", { name: "原文", exact: true });
      await sourceTab.click();
      const source = frame.getByLabel("Markdown 原文", { exact: true });
      const text = (await source.inputValue()).replace(/^# .*/m, "# " + marker);
      expect(text).toContain("@journal(1)");
      await source.fill(text);
      await frame.getByRole("button", { name: "套用原文變更" }).click();
      await expect(frame.locator(".je-save-sent")).toBeVisible();
      await createAnotherNoteAndReopenByMarker(page, marker);
      await sourceTab.click({ timeout: 15000 });
      await expect(source).toHaveValue(text);
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 10000 }),
        frame.getByRole("button", { name: "下載明文 .md" }).click({ timeout: 5000 }),
      ]);
      expect(await readFile(await download.path(), "utf8")).toBe(text);
      await preventEditingInHost(page);
      await expect(source).toHaveJSProperty("readOnly", true);
    });
    return;
  }

  test("installs Markdown Notes+ and honors the real host's read-only lock", async ({ page }) => {
    await page.goto(standardNotesUrl!);
    await prepareOfflineWorkspace(page);
    await installEditor(page);
    await createNoteAndSelectEditor(page);
    await approveEditorActivationIfNeeded(page);

    const editorFrame = page.frameLocator(`iframe[src^="${editorUrl}"]`);
    await expect(editorFrame.locator("#app")).toBeVisible({ timeout: 20_000 });
    await expect(editorFrame.locator(".status")).toHaveText("Ready");

    await editorFrame.getByRole("button", { name: "Source", exact: true }).click();
    const source = editorFrame.locator(".source-pane .cm-content");
    await expect(source).toHaveAttribute("contenteditable", "true");

    // This is a real host-side mutation, not a message injected by the test.
    // Standard Notes updates the note's `locked` appData and streams it to the
    // already-running editor iframe.
    await preventEditingInHost(page);
    await expect(editorFrame.locator(".status")).toHaveText("Locked · read-only");

    const lockedSource = source;
    await expect(lockedSource).toHaveAttribute("contenteditable", "false");
    const textBeforeAttempt = await lockedSource.textContent();
    await page.keyboard.press("Escape");
    await lockedSource.click();
    await page.keyboard.type(" This must not be saved.");
    await expect(lockedSource).toHaveText(textBeforeAttempt ?? "");
  });

  test("requires Writing normalization for the reported Chinese Markdown", async ({ page }) => {
    test.setTimeout(20_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (error) => pageErrors.push(error));

    await page.goto(standardNotesUrl!);
    await prepareOfflineWorkspace(page);
    await installEditor(page);
    await createNoteAndSelectEditor(page);
    await approveEditorActivationIfNeeded(page);

    const editorFrame = page.frameLocator(`iframe[src^="${editorUrl}"]`);
    await expect(editorFrame.locator("#app")).toBeVisible({ timeout: 20_000 });
    await editorFrame.getByRole("button", { name: "Source", exact: true }).click();

    const source = editorFrame.locator(".source-pane .cm-content");
    await source.click();
    // Give CodeMirror the same one-transaction payload it receives for a
    // paste. The host iframe blocks the Clipboard API by permissions policy,
    // so Playwright cannot populate the system clipboard from this frame.
    await source.evaluate((element, markdown) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", markdown);
      element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    }, reportedMarkdown);
    // CodeMirror renders logical newlines as separate `.cm-line` elements,
    // so a parent `textContent` intentionally has no newline characters.
    await expect(source.locator(".cm-line")).toHaveText(reportedMarkdown.split("\n"));
    await expect(editorFrame.locator(".status")).not.toContainText("fallback");

    await editorFrame.getByRole("button", { name: "Writing", exact: true }).click();
    const normalization = editorFrame.getByRole("dialog", { name: "Writing normalization required" });
    await expect(normalization).toBeVisible();
    await expect(normalization).toContainText("blank-line: 9, final-newline: 1");
    const leaveInSource = normalization.getByRole("button", { name: "留在 Source", exact: true });
    await expect(leaveInSource).toBeInViewport();
    await leaveInSource.click();
    await expect(normalization).toBeHidden();
    await expect(editorFrame.locator(".source-pane")).toBeVisible();

    await editorFrame.getByRole("button", { name: "Writing", exact: true }).click();
    await expect(normalization).toBeVisible();
    await normalization.getByRole("button", { name: "套用並進入 Writing", exact: true }).click();
    await expect(normalization).toBeHidden();
    const writingPane = editorFrame.locator(".writing-pane");
    const writingSurface = writingPane.locator(".milkdown-writing");
    await expect(writingPane).toBeVisible();
    await expect(writingPane.getByRole("button", { name: "Source", exact: true })).toBeInViewport();
    await expect(writingSurface).toContainText("六大實證心智訓練");
    await expect.poll(() => writingSurface.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(pageErrors).toEqual([]);
  });

  test("keeps Writing active after Enter and persists the edit after reopening the real host note", async ({ page }) => {
    const marker = "Writing host persistence marker";
    const continuation = "Enter continuation persisted";

    await page.goto(standardNotesUrl!);
    await prepareOfflineWorkspace(page);
    await installEditor(page);
    await createNoteAndSelectEditor(page, marker);
    await approveEditorActivationIfNeeded(page);

    const editorFrame = page.frameLocator(`iframe[src^="${editorUrl}"]`);
    const writingPane = editorFrame.locator(".writing-pane");
    const sourcePane = editorFrame.locator(".source-pane");
    const writingSurface = writingPane.locator('.ProseMirror.editor[contenteditable="true"]');
    await expect(writingSurface).toBeVisible({ timeout: 20_000 });

    await writingSurface.click();
    await writingSurface.pressSequentially(marker);
    await writingSurface.press("Enter");
    await writingSurface.pressSequentially(continuation);
    // Wait beyond the Milkdown listener and host-save debounce windows before
    // checking that neither layer changed the active mode.
    await page.waitForTimeout(750);
    await expect(writingPane).toBeVisible();
    await expect(sourcePane).toBeHidden();
    await expect(writingSurface).toHaveAttribute("contenteditable", "true");
    await expect(editorFrame.locator(".status")).not.toContainText("Source fallback");

    await createAnotherNoteAndReopenByMarker(page, marker);
    await expect(writingSurface).toBeVisible({ timeout: 20_000 });
    await expect(writingSurface).toContainText(marker);
    await expect(writingSurface).toContainText(continuation);
    await expect(sourcePane).toBeHidden();
  });
});
