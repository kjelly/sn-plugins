import { expect, test, type FrameLocator, type Page } from "@playwright/test";

interface MockHost {
  setNote(text: string, uuid?: string, locked?: boolean): void;
  updateCurrentNote(text: string): void;
  startEditor(): void;
  waitForHandshake(): Promise<void>;
  getNoteText(): string;
  getSaveCount(): number;
  getLastSavedText(): string;
}

declare global {
  interface Window {
    __SN_MOCK_HOST__: MockHost;
  }
}

const PENDING_BANNER = "主表單尚有未儲存的變更";
const CONFLICT_BANNER = "此紀錄已在其他位置更新";

async function boot(page: Page): Promise<FrameLocator> {
  await page.goto("/test-host.html?deferEditorStart=1");
  await page.evaluate(() => window.__SN_MOCK_HOST__.startEditor());
  await page.evaluate(() => window.__SN_MOCK_HOST__.waitForHandshake());
  const editor = page.frameLocator("#editor");
  await expect(editor.locator(".je-nav")).toBeVisible();
  return editor;
}

async function openTab(editor: FrameLocator, name: string): Promise<void> {
  await editor.getByRole("button", { name, exact: true }).click();
}

async function selectRecord(editor: FrameLocator, title: string): Promise<void> {
  await editor.locator(".je-list-select", { hasText: title }).first().click();
}

async function expectSaved(page: Page, needle: string): Promise<void> {
  await expect
    .poll(async () => (await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).includes(needle), {
      timeout: 20_000,
    })
    .toBe(true);
}

async function saveCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__SN_MOCK_HOST__.getSaveCount());
}

test.describe("record drafts across save and state actions", () => {
  test("decision review keeps typed evidence across the main save and applies it on completion", async ({ page }) => {
    const editor = await boot(page);
    await openTab(editor, "決策");
    await selectRecord(editor, "要不要採用批次處理？");

    const completeButton = editor.getByRole("button", { name: "完成回顧", exact: true });
    await editor.getByLabel("實際結果（必填）").fill("每週 8 次");
    await editor.getByLabel("證據", { exact: true }).fill("工作紀錄 12 筆");
    await editor.getByLabel("理由（提交必填）").fill("修正後的理由：批次處理更省時。");

    // The review action rewrites the saved block, so it must wait for the
    // unsaved rationale instead of freezing the old one.
    await expect(completeButton).toBeDisabled();
    await expect(editor.getByText(PENDING_BANNER)).toBeVisible();

    await editor.getByRole("button", { name: "儲存欄位變更", exact: true }).click();
    await expectSaved(page, "修正後的理由：批次處理更省時。");
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).toContain(
      "@confidence(70) @deadline(2030-04-10) @source(survey)",
    );

    await expect(editor.getByLabel("證據")).toHaveValue("工作紀錄 12 筆");
    await expect(completeButton).toBeEnabled();
    await expect(editor.getByText(PENDING_BANNER)).toHaveCount(0);

    await completeButton.click();
    await expectSaved(page, "工作紀錄 12 筆");
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).toContain("@status(reviewed)");
    await expect(completeButton).toHaveCount(0);
  });

  test("saving main fields leaves a prediction without @confidence byte-identical", async ({ page }) => {
    const editor = await boot(page);
    await openTab(editor, "決策");
    await selectRecord(editor, "是否改用共筆範本？");

    await editor.getByLabel("理由（提交必填）").fill("更新後的理由：仍用既有範本。");
    await editor.getByRole("button", { name: "儲存欄位變更", exact: true }).click();
    await expectSaved(page, "更新後的理由：仍用既有範本。");

    const saved = await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText());
    expect(saved).toContain("@deadline(2030-04-15) @source(訪談)");
    expect(saved).not.toContain("@source(訪談) @confidence");
  });

  test("draft decision submit requires saved main edits and keeps an unsaved cancel reason", async ({ page }) => {
    const editor = await boot(page);
    await openTab(editor, "決策");

    await editor.getByRole("button", { name: "+ 新增決策", exact: true }).click();
    const createPanel = editor.locator(".je-panel.je-form");
    await createPanel.getByLabel("標題", { exact: true }).fill("提交測試決策");
    await createPanel.getByLabel("回顧日", { exact: true }).fill("2030-05-01");
    await createPanel.getByRole("button", { name: "建立草稿", exact: true }).click();

    await editor.getByLabel("選擇（提交必填）").fill("先做方案 B。");
    await editor.getByLabel("理由（提交必填）").fill("初始理由。");
    await editor.getByLabel("預期結果（提交必填）").fill("兩週內完成。");
    await editor.getByRole("button", { name: "儲存欄位變更", exact: true }).click();
    await expectSaved(page, "初始理由。");

    const submitButton = editor.getByRole("button", { name: "提交決策（凍結快照）", exact: true });
    await expect(submitButton).toBeEnabled();
    await editor.getByLabel("理由（提交必填）").fill("最終理由：方案 B 風險較低。");
    await expect(submitButton).toBeDisabled();
    await expect(editor.getByText(PENDING_BANNER)).toBeVisible();

    const cancelReason = editor.getByPlaceholder("取消理由（選填）");
    await cancelReason.fill("保留中的取消理由");
    await editor.getByRole("button", { name: "儲存欄位變更", exact: true }).click();
    await expectSaved(page, "最終理由：方案 B 風險較低。");
    await expect(submitButton).toBeEnabled();
    await expect(editor.getByText(PENDING_BANNER)).toHaveCount(0);
    // A partial save consumes the main form only.
    await expect(cancelReason).toHaveValue("保留中的取消理由");

    await submitButton.click();
    await expectSaved(page, "rationale: 最終理由：方案 B 風險較低。");
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).toContain("@status(pending)");
    await expect(editor.getByText(CONFLICT_BANNER)).toHaveCount(0);
    await expect(editor.getByRole("button", { name: "完成回顧", exact: true })).toBeVisible();
  });

  test("experiment saves and observation consume only their own fields", async ({ page }) => {
    const editor = await boot(page);
    await openTab(editor, "實驗");
    await selectRecord(editor, "比較兩種整理流程");

    const pauseButton = editor.getByRole("button", { name: "暫停實驗", exact: true });
    const addObservation = editor.getByRole("button", { name: "+ 新增觀察", exact: true });
    const pauseReason = editor.getByPlaceholder("暫停理由（選填）");

    await editor.getByLabel("下一步", { exact: true }).fill("下週再評估。");
    await pauseReason.fill("先觀察一週");
    await editor.getByPlaceholder("duration").fill("duration");
    await editor.getByPlaceholder("純文字說明").fill("第一批數據");
    await editor.getByPlaceholder("17").fill("16");

    await expect(pauseButton).toBeDisabled();
    await expect(addObservation).toBeDisabled();
    await expect(editor.getByText(PENDING_BANNER)).toBeVisible();

    await editor.getByRole("button", { name: "儲存設計欄位", exact: true }).click();
    await expectSaved(page, "下週再評估。");
    await expect(pauseReason).toHaveValue("先觀察一週");
    await expect(editor.getByPlaceholder("純文字說明")).toHaveValue("第一批數據");
    await expect(pauseButton).toBeEnabled();
    await expect(addObservation).toBeEnabled();
    await expect(editor.getByText(PENDING_BANNER)).toHaveCount(0);

    await addObservation.click();
    await expectSaved(page, "第一批數據");
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).toContain("@value(16)");
    await expect(pauseReason).toHaveValue("先觀察一週");
    await expect(editor.getByText(CONFLICT_BANNER)).toHaveCount(0);

    await pauseButton.click();
    await expectSaved(page, "reason: 先觀察一週");
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).toContain("@status(paused)");
    await expect(editor.getByRole("button", { name: "恢復實驗", exact: true })).toBeVisible();
  });

  test("recurring review completes with the saved body and keeps its note", async ({ page }) => {
    const editor = await boot(page);
    await openTab(editor, "回顧");
    await selectRecord(editor, "每月檢查流程");

    const completeButton = editor.getByRole("button", { name: "完成本期並推進", exact: true });
    const actionNote = editor.getByPlaceholder("備註或跳過理由（選填）");

    await editor.getByPlaceholder("備註或跳過理由（選填）").fill("本期備註：略過第三步。");
    // The label wraps a textarea whose initial value becomes part of its
    // accessible name, so match the label prefix rather than the exact name.
    await editor.getByLabel("內容").fill("更新後的流程說明。");

    await expect(completeButton).toBeDisabled();
    await expect(editor.getByText(PENDING_BANNER)).toBeVisible();

    await editor.getByRole("button", { name: "儲存變更", exact: true }).click();
    await expectSaved(page, "更新後的流程說明。");
    await expect(actionNote).toHaveValue("本期備註：略過第三步。");
    await expect(completeButton).toBeEnabled();
    await expect(editor.getByText(PENDING_BANNER)).toHaveCount(0);

    await completeButton.click();
    await expectSaved(page, "note: 本期備註：略過第三步。");
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).toContain("更新後的流程說明。");
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).toContain("nextReview:");
    await expect(actionNote).toHaveValue("");
    await expect(editor.getByLabel("回顧日", { exact: true })).not.toHaveValue("2030-04-30");
    await expect(editor.getByText(CONFLICT_BANNER)).toHaveCount(0);
  });

  test("a remote update to a record with unsaved form fields blocks actions until the draft is discarded", async ({ page }) => {
    const editor = await boot(page);
    await openTab(editor, "決策");
    await selectRecord(editor, "要不要採用批次處理？");

    await editor.getByLabel("證據", { exact: true }).fill("本機尚未儲存的證據");
    await editor.getByLabel("理由（提交必填）").fill("本機尚未儲存的理由");

    const savesBeforeRemote = await saveCount(page);
    await page.evaluate(() => {
      const host = window.__SN_MOCK_HOST__;
      host.updateCurrentNote(host.getNoteText().replace("減少重複操作。", "遠端更新後的理由。"));
    });

    await expect(editor.getByText(CONFLICT_BANNER)).toBeVisible();
    await expect(editor.getByRole("button", { name: "完成回顧", exact: true })).toBeDisabled();
    await expect(editor.getByRole("button", { name: "儲存欄位變更", exact: true })).toBeDisabled();

    await editor.getByRole("button", { name: "捨棄草稿並載入最新版本", exact: true }).click();
    await expect(editor.getByText(CONFLICT_BANNER)).toHaveCount(0);
    await expect(editor.getByLabel("理由（提交必填）")).toHaveValue("遠端更新後的理由。");
    await expect(editor.getByLabel("證據", { exact: true })).toHaveValue("");
    expect(await saveCount(page)).toBe(savesBeforeRemote);
  });

  test("carry-over preview is invalidated when the host switches notes", async ({ page }) => {
    const editor = await boot(page);
    await editor.getByRole("button", { name: "跨年移轉", exact: true }).click();
    const modal = editor.getByRole("dialog", { name: "跨年移轉" });
    const paste = [
      "## 移轉後的新決策",
      "",
      "@type(decision) @id(d-carry) @status(pending) @review(2031-01-10)",
      "",
      "### 選擇",
      "新年度再評估。",
      "",
      "### 理由",
      "跨年移轉測試。",
    ].join("\n");
    await modal.getByPlaceholder("在此貼上 H2 紀錄區塊...").fill(paste);
    await expect(modal.getByRole("button", { name: /確認匯入 1 筆新增項目/ })).toBeEnabled();

    const savesBeforeSwitch = await saveCount(page);
    await page.evaluate(() =>
      window.__SN_MOCK_HOST__.setNote(
        "# 2031 年度日誌\n\n@journal(1) @year(2031)\n\n## B 的決策\n\n@type(decision) @id(b-01) @status(pending) @review(2031-06-01)\n\n### 選擇\nB 選擇。\n\n### 理由\nB 理由。\n",
        "note-b",
      ),
    );

    // The preview belongs to note A; switching must discard it instead of
    // applying A's paste to note B.
    await expect(modal).toHaveCount(0);
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getNoteText())).not.toContain("移轉後的新決策");
    expect(await saveCount(page)).toBe(savesBeforeSwitch);

    await editor.getByRole("button", { name: "跨年移轉", exact: true }).click();
    await expect(modal.getByPlaceholder("在此貼上 H2 紀錄區塊...")).toHaveValue("");
  });

  test("extraction close and cancel guard unsaved claim and evidence", async ({ page }) => {
    const editor = await boot(page);
    await openTab(editor, "決策");
    await selectRecord(editor, "要不要採用批次處理？");
    await editor.getByRole("button", { name: "提煉知識", exact: true }).click();
    const modal = editor.getByRole("dialog", { name: "提煉知識" });
    await modal.getByLabel("核心主張*").fill("跨年後應先試行批次處理。");
    await modal.getByLabel("證據摘要").fill("工作紀錄 12 筆。");

    let closePrompt = "";
    page.once("dialog", async (dialog) => {
      closePrompt = dialog.message();
      await dialog.dismiss();
    });
    await modal.getByRole("button", { name: "關閉", exact: true }).click();
    await expect(modal).toBeVisible();
    expect(closePrompt).toContain("提煉");
    await expect(modal.getByLabel("核心主張*")).toHaveValue("跨年後應先試行批次處理。");
    await expect(modal.getByLabel("證據摘要")).toHaveValue("工作紀錄 12 筆。");

    page.once("dialog", (dialog) => dialog.accept());
    await modal.getByRole("button", { name: "取消", exact: true }).click();
    await expect(modal).toHaveCount(0);
  });
});

for (const [tab, action] of [
  ["決策", "+ 新增決策"],
  ["實驗", "+ 新增實驗"],
  ["回顧", "+ 新增回顧"],
  ["錯誤與原則", "+ 錯誤與教訓"],
  ["錯誤與原則", "+ 可重用原則"],
]) {
  test(`${action} protects creation drafts on navigation and note changes`, async ({ page }) => {
    const editor = await boot(page);
    await openTab(editor, tab);
    await openTab(editor, action);
    const form = editor.locator(".je-panel.je-form");
    const title = form.getByLabel("標題", { exact: true });
    if (tab === "回顧") await form.getByLabel("說明").fill("private body");
    else await form.getByLabel("標籤").fill("private");
    page.once("dialog", dialog => dialog.dismiss());
    await openTab(editor, "總覽");
    await expect(form).toBeVisible({ timeout: 2000 });
    await title.fill("private title");
    page.once("dialog", dialog => dialog.dismiss());
    await form.getByText("取消", { exact: true }).click();
    await expect(title).toHaveValue("private title");
    const before = await saveCount(page);
    await page.evaluate(() => window.__SN_MOCK_HOST__.setNote("# B\n\n@journal(1) @year(2031)\n", "note-b"));
    await expect(form).toHaveCount(0);
    await openTab(editor, action);
    await expect(title).toHaveValue("");
    if (tab === "回顧") await expect(form.getByLabel("說明")).toHaveValue("");
    expect(await saveCount(page)).toBe(before);
    await title.fill("public title");
    await form.getByRole("button", { name: /^建立/ }).click();
    await expectSaved(page, "public title");
    expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).not.toContain("private");
  });
}

test("recording extraction requires confirmation of this exact output and a current source", async ({ page }) => {
  const editor = await boot(page);
  await openTab(editor, "決策");
  await selectRecord(editor, "要不要採用批次處理？");
  await openTab(editor, "提煉知識");
  const modal = editor.getByRole("dialog", { name: "提煉知識" });
  await modal.getByLabel("核心主張*").fill("先驗證");
  await modal.getByLabel("知識代碼*").fill("k-01");
  const record = modal.getByRole("button", { name: "記錄提煉" });
  await expect(record).toBeDisabled();
  const confirmed = modal.getByRole("checkbox");
  await confirmed.check();
  await expect(record).toBeEnabled();
  await modal.getByLabel("核心主張*").fill("另一個主張");
  await expect(record).toBeDisabled();
  await confirmed.check();
  const saves = await saveCount(page);
  await page.evaluate(() => {
    const host = window.__SN_MOCK_HOST__;
    host.updateCurrentNote(host.getNoteText().replace("@id(d-01)", "@id(d-renamed)"));
  });
  await expect(record).toBeDisabled();
  await expect(modal.getByLabel("提煉筆記預覽")).toHaveValue(/另一個主張/);
  await expect(modal.getByLabel("提煉筆記預覽")).toHaveValue(/ID d-01/);
  expect(await saveCount(page)).toBe(saves);
});

test("a rejected create retains the draft until the user explicitly discards it", async ({ page }) => {
  const editor = await boot(page);
  await openTab(editor, "回顧");
  await openTab(editor, "+ 新增回顧");
  const form = editor.locator(".je-panel.je-form");
  await form.getByLabel("標題").fill("unsaved review");
  await form.getByLabel("週期").fill("0d");
  await form.getByLabel("說明").fill("preserve this body");
  await openTab(editor, "建立回顧");
  await expect(form.getByLabel("說明")).toHaveValue("preserve this body");
  page.once("dialog", dialog => dialog.accept());
  await openTab(editor, "總覽");
  await openTab(editor, "回顧");
  await openTab(editor, "+ 新增回顧");
  await expect(form.getByLabel("說明")).toHaveValue("");
  expect(await saveCount(page)).toBe(0);
});

test("completing an experiment keeps its conclusion through a later design save", async ({ page }) => {
  const editor = await boot(page);
  await openTab(editor, "實驗");
  await selectRecord(editor, "比較兩種整理流程");
  await editor.getByPlaceholder("暫停理由（選填）").fill("unused");
  await editor.getByPlaceholder("純文字說明").fill("keep unsaved observation");
  await editor.locator('[name="completeEndDate"]').fill("2030-04-25");
  await editor.getByLabel("結論說明").fill("evidence retained");
  await openTab(editor, "結案實驗");
  await expectSaved(page, "@end(2030-04-25)");
  await expect(editor.getByPlaceholder("純文字說明")).toHaveValue("keep unsaved observation");
  await editor.getByLabel("下一步", { exact: true }).fill("after completion");
  await openTab(editor, "儲存設計欄位");
  await expectSaved(page, "after completion");
  const saved = await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText());
  expect(saved).toContain("@end(2030-04-25)");
  expect(saved).toMatch(/### 結論\s+evidence retained/);
});

test("extraction event records the confirmed preview date", async ({ page }) => {
  const editor = await boot(page);
  await openTab(editor, "決策");
  await selectRecord(editor, "要不要採用批次處理？");
  await openTab(editor, "提煉知識");
  const modal = editor.getByRole("dialog", { name: "提煉知識" });
  await modal.getByLabel("核心主張*").fill("verify");
  await modal.getByLabel("知識代碼*").fill("k-02");
  await modal.getByLabel("提煉日期").fill("2030-05-02");
  await modal.getByRole("checkbox").check();
  await modal.getByRole("button", { name: "記錄提煉" }).click();
  await expectSaved(page, "@action(extract)");
  expect(await page.evaluate(() => window.__SN_MOCK_HOST__.getLastSavedText())).toMatch(/- 2030-05-02 .*@action\(extract\)/);
});

test("cancelled corrections release the draft guard and another experiment starts clean", async ({ page }) => {
  const editor = await boot(page);
  await page.evaluate(() => {
    const host = window.__SN_MOCK_HOST__;
    host.updateCurrentNote(host.getNoteText() + "\n## Second experiment\n\n@type(experiment) @id(e-02) @status(running)\n");
  });
  await openTab(editor, "實驗");
  await selectRecord(editor, "比較兩種整理流程");
  await editor.getByRole("button", { name: "更正", exact: true }).first().click();
  const reason = editor.getByPlaceholder("更正理由（必填）");
  await reason.fill("first correction");
  await openTab(editor, "取消");
  await selectRecord(editor, "Second experiment");
  await expect(editor.getByLabel("標題", { exact: true })).toHaveValue("Second experiment");
  await selectRecord(editor, "比較兩種整理流程");
  await editor.getByRole("button", { name: "更正", exact: true }).first().click();
  await reason.fill("second correction");
  await editor.getByPlaceholder("暫停理由（選填）").fill("only for first experiment");
  await editor.getByPlaceholder("純文字說明").fill("only for first observation");
  page.once("dialog", dialog => dialog.accept());
  await selectRecord(editor, "Second experiment");
  await expect(reason).toHaveCount(0);
  await expect(editor.getByPlaceholder("暫停理由（選填）")).toHaveValue("");
  await expect(editor.getByPlaceholder("純文字說明")).toHaveValue("");
  expect(await saveCount(page)).toBe(0);
});

test("switching ordinary Markdown notes resets the source draft without a save", async ({ page }) => {
  const editor = await boot(page);
  const source = editor.getByLabel("Markdown 原文", { exact: true });
  await page.evaluate(() => window.__SN_MOCK_HOST__.setNote("first", "ordinary-a"));
  await expect(source).toHaveValue("first");
  await source.fill("private draft");
  await page.evaluate(() => window.__SN_MOCK_HOST__.setNote("second", "ordinary-b"));
  await expect(source).toHaveValue("second");
  expect(await saveCount(page)).toBe(0);
});
