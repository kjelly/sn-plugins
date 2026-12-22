import { test, expect, type Page } from "@playwright/test";
import { sample } from "../sample";

async function open(page: Page) {
  await page.goto("/test-host.html?text=" + encodeURIComponent(sample));
  const frame = page.frameLocator("#editor");
  const button = (name: string) =>
    frame.getByRole("button", { name, exact: true });
  await frame.getByLabel("指定日期").fill("2030-01-07");
  await expect(frame.locator(".summary")).toContainText("可再排 15 分");
  return {
    frame,
    button,
    host: page.locator("#note-text"),
    dialog: frame.getByRole("dialog"),
  };
}
test("goals, review, atomic transfer, Undo, Redo and read-only annual draft", async ({
  page,
}) => {
  const { frame, button, host, dialog } = await open(page);
  await button("目標管理").click();
  await dialog.getByLabel("選擇目標").selectOption("g1");
  await dialog.getByLabel("目前值").fill("3");
  await button("儲存目標").click();
  await button("年度概覽").click();
  await expect(dialog).toContainText("25%");
  await button("關閉").click();
  await button("週回顧").click();
  await dialog.getByLabel("容量（分鐘）").fill("90");
  await expect(dialog).toContainText("超出 15 分");
  await dialog.getByLabel("另存本週統計快照").check();
  await button("儲存週回顧").click();
  await expect(host).toHaveValue(/已存摘要：預估 105 分/);
  const before = await host.inputValue();
  await button("待移轉").click();
  await dialog.getByLabel(/01-09 AM/).check();
  await dialog.getByLabel("目標日期").fill("2030-01-15");
  await dialog.getByLabel("目標時段").selectOption("PM");
  await button("預覽移轉").click();
  await expect(dialog).toContainText("105 → 75");
  await expect(host).toHaveValue(before);
  await button("確認套用").click();
  await expect(frame.locator(".summary")).toContainText("預估 75 分");
  const after = await host.inputValue();
  expect(after).toContain("移轉明細");
  await button("復原").click();
  await expect(host).toHaveValue(before);
  await button("重做").click();
  await expect(host).toHaveValue(after);
  await button("下一週").click();
  await expect(frame.locator("article")).toHaveCount(3);
  await button("跨年草稿").click();
  await dialog.getByLabel(/規則 · 校對/).check();
  await button("產生跨年草稿").click();
  await expect(dialog.getByLabel("下一年度 Markdown")).toHaveValue(/year=2031/);
  await button("關閉").click();
  await expect(host).toHaveValue(after);
});
test("future changes preview and preserved history", async ({ page }) => {
  const { button, dialog, host, frame } = await open(page);
  await button("規則管理").click();
  await dialog.getByLabel("從原定日開始").selectOption("2030-01-09");
  await dialog.getByLabel("規則名稱").fill("新校對");
  await button("預覽本次及未來").click();
  await button("返回修改").click();
  await expect(host).toHaveValue(sample);
  await button("預覽本次及未來").click();
  await button("確認套用").click();
  await expect(host).toHaveValue(/parent=r_/);
  await expect(frame.getByText("新校對", { exact: true })).toBeVisible();
  await expect(frame.locator(".summary")).toContainText("完成 1 / 3");
});
test("drag, filters and narrow-screen dependency controls", async ({
  page,
}) => {
  const { button, host, frame, dialog } = await open(page);
  await button("建立大綱").dragTo(button("2030-01-10 EVENING 新增"));
  await expect(host).toHaveValue(/date=2030-01-10;slot=EVENING/);
  await frame.getByLabel("篩選時段").selectOption("EVENING");
  await expect(frame.locator("article")).toHaveCount(1);
  await button("清除篩選").click();
  await page.setViewportSize({ width: 390, height: 830 });
  await button("單日檢視").click();
  await button("＋ 新增任務").click();
  await dialog.getByLabel("名稱").fill("交稿");
  await dialog.locator("summary").click();
  await dialog.getByLabel(/建立大綱/).check();
  await button("儲存").click();
  await frame.getByLabel("篩選狀態").selectOption("blocked");
  await expect(frame.locator("article")).toContainText("受阻");
  await button("完成").click();
  await expect(frame.getByRole("alert")).toContainText("前置任務");
  await expect(host).toHaveValue(/depends=o_/);
});

test("restores task links after switching notes", async ({ page }) => {
  const { button, dialog } = await open(page);
  await button("＋ 新增任務").click();
  await dialog.getByLabel("關聯目標").selectOption("g1");
  await dialog.getByLabel("優先順序").selectOption("2");
  await dialog.locator("summary").click();
  await dialog.locator('input[name="depends"]').check();
  await page.evaluate(() => window.__SN_MOCK_HOST__.setNote("plain", "other"));
  await expect(dialog).toHaveCount(0);
  await page.evaluate((text) => window.__SN_MOCK_HOST__.setNote(text), sample);
  await expect(dialog.getByLabel("關聯目標")).toHaveValue("g1");
  await expect(dialog.getByLabel("優先順序")).toHaveValue("2");
  await expect(dialog.locator('input[name="depends"]')).toBeChecked();
});

test("keeps an unsaved weekly review draft across remote edits, locks and note switches", async ({
  page,
}) => {
  const { button, dialog, host } = await open(page);
  await button("週回顧").click();
  await dialog.getByLabel("實際成果").fill("完成兩章");
  const remote = sample.replace("回顧：待填寫", "回顧：待補");
  expect(remote).not.toBe(sample);
  await page.evaluate(
    (text) => window.__SN_MOCK_HOST__.updateCurrentNote(text),
    remote,
  );
  await expect(host).toHaveValue(remote);
  await expect(dialog.getByLabel("實際成果")).toHaveValue("完成兩章");
  await page.evaluate(() => window.__SN_MOCK_HOST__.setLocked(true));
  await expect(dialog.getByLabel("實際成果")).toHaveValue("完成兩章");
  await page.evaluate(() => window.__SN_MOCK_HOST__.setLocked(false));
  await page.evaluate(() => window.__SN_MOCK_HOST__.setNote("plain", "other"));
  await expect(dialog).toHaveCount(0);
  await page.evaluate((text) => window.__SN_MOCK_HOST__.setNote(text), remote);
  await expect(dialog.getByLabel("實際成果")).toHaveValue("完成兩章");
  await expect(host).toHaveValue(remote);
  expect(
    await page.evaluate(() => window.__SN_MOCK_HOST__.getSaveCount()),
  ).toBe(0);
});

test("merges goal and review drafts with remote edits instead of restoring them", async ({
  page,
}) => {
  const { button, dialog, host } = await open(page);
  const saves = () =>
    page.evaluate(() => window.__SN_MOCK_HOST__.getSaveCount());
  const blocked = dialog
    .getByRole("alert")
    .filter({ hasText: "外部變更尚未確認" });

  await button("目標管理").click();
  await dialog.getByLabel("選擇目標").selectOption("g1");
  await dialog.getByLabel("目前值").fill("3");
  const remote = sample
    .replace("target=12", "target=24")
    .replace("方法：每月完成一章", "方法：每月完成兩章");
  await page.evaluate(
    (text) => window.__SN_MOCK_HOST__.updateCurrentNote(text),
    remote,
  );
  await expect(host).toHaveValue(remote);
  await expect(dialog.getByLabel("目前值")).toHaveValue("3");
  await expect(dialog.getByLabel("目標值")).toHaveValue("24");
  await expect(dialog.getByLabel("方法", { exact: true })).toHaveValue(
    "每月完成兩章",
  );
  await expect(dialog.getByText("以下欄位已在外部變更")).toHaveCount(0);
  await button("儲存目標").click();
  await expect(dialog).toHaveCount(0);
  await expect(host).toHaveValue(/target=24/);
  await expect(host).toHaveValue(/current=3/);
  await expect(host).toHaveValue(/方法[:：]每月完成兩章/);

  await button("目標管理").click();
  await dialog.getByLabel("選擇目標").selectOption("g1");
  await dialog.getByLabel("目標值").fill("20");
  const later = (await host.inputValue()).replace("target=24", "target=36");
  await page.evaluate(
    (text) => window.__SN_MOCK_HOST__.updateCurrentNote(text),
    later,
  );
  await expect(host).toHaveValue(later);
  await expect(dialog.getByLabel("目標值")).toHaveValue("20");
  await expect(dialog.getByText("以下欄位已在外部變更")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /採用外部目標值「36」/ }),
  ).toBeVisible();
  const unsaved = await saves();
  await button("儲存目標").click();
  await expect(blocked).toBeVisible();
  expect(await saves()).toBe(unsaved);
  await expect(host).toHaveValue(later);
  await dialog.getByRole("button", { name: /採用外部目標值/ }).click();
  await expect(dialog.getByLabel("目標值")).toHaveValue("36");
  await button("儲存目標").click();
  await expect(dialog).toHaveCount(0);
  await expect(host).toHaveValue(/target=36/);
  await expect(host).toHaveValue(/current=3/);

  const saved = await host.inputValue();
  await button("週回顧").click();
  await dialog.getByLabel("實際成果").fill("完成兩章");
  const overlap = saved.replace(
    "- 回顧：待填寫",
    "- 實際成果：遠端完成三章\n- 回顧：待填寫",
  );
  expect(overlap).not.toBe(saved);
  await page.evaluate(
    (text) => window.__SN_MOCK_HOST__.updateCurrentNote(text),
    overlap,
  );
  await expect(host).toHaveValue(overlap);
  await expect(dialog.getByLabel("實際成果")).toHaveValue("完成兩章");
  await expect(
    dialog.getByRole("button", { name: /採用外部實際成果「遠端完成三章」/ }),
  ).toBeVisible();
  const retried = await saves();
  await button("儲存週回顧").click();
  await expect(blocked).toBeVisible();
  expect(await saves()).toBe(retried);
  await expect(host).toHaveValue(overlap);
  await dialog.getByRole("button", { name: /採用外部實際成果/ }).click();
  await expect(dialog.getByLabel("實際成果")).toHaveValue("遠端完成三章");
  await button("儲存週回顧").click();
  await expect(dialog).toHaveCount(0);
  await expect(host).toHaveValue(/實際成果[:：]遠端完成三章/);
});

test("merges untouched rule fields with remote edits and blocks conflicting rule changes", async ({
  page,
}) => {
  const { button, dialog, host } = await open(page);
  const saves = () =>
    page.evaluate(() => window.__SN_MOCK_HOST__.getSaveCount());
  const blocked = dialog
    .getByRole("alert")
    .filter({ hasText: "外部變更尚未確認" });

  await button("規則管理").click();
  await expect(dialog.getByLabel("預估分鐘")).toHaveValue("30");
  await dialog.getByLabel("預估分鐘").fill("45");
  const remote = sample.replace(";slot=AM;", ";slot=PM;");
  await page.evaluate(
    (text) => window.__SN_MOCK_HOST__.updateCurrentNote(text),
    remote,
  );
  await expect(host).toHaveValue(remote);
  await expect(dialog.getByLabel("預估分鐘")).toHaveValue("45");
  await expect(dialog.getByLabel("時段")).toHaveValue("PM");
  await expect(dialog.getByText("以下欄位已在外部變更")).toHaveCount(0);
  await button("預覽本次及未來").click();
  await expect(host).toHaveValue(remote);
  await button("確認套用").click();
  await expect(dialog).toHaveCount(0);
  await expect(host).toHaveValue(/slot=PM/);
  await expect(host).toHaveValue(/est=45/);

  await button("規則管理").click();
  await dialog.getByLabel("預估分鐘").fill("50");
  const later = (await host.inputValue()).replace("est=45", "est=60");
  await page.evaluate(
    (text) => window.__SN_MOCK_HOST__.updateCurrentNote(text),
    later,
  );
  await expect(host).toHaveValue(later);
  await expect(dialog.getByLabel("預估分鐘")).toHaveValue("50");
  await expect(dialog.getByText("以下欄位已在外部變更")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /採用外部預估分鐘「60」/ }),
  ).toBeVisible();
  const unsaved = await saves();
  await button("預覽本次及未來").click();
  await expect(blocked).toBeVisible();
  expect(await saves()).toBe(unsaved);
  await expect(host).toHaveValue(later);
  await dialog.getByRole("button", { name: /採用外部預估分鐘/ }).click();
  await expect(dialog.getByLabel("預估分鐘")).toHaveValue("60");
  await button("預覽本次及未來").click();
  await expect(host).toHaveValue(later);
  await button("確認套用").click();
  await expect(dialog).toHaveCount(0);
  await expect(host).toHaveValue(/est=60/);
  await expect(host).toHaveValue(/slot=PM/);
});

test("keeps drafts for every goal and week while switching between them", async ({
  page,
}) => {
  const { frame, button, dialog } = await open(page);
  const saves = () =>
    page.evaluate(() => window.__SN_MOCK_HOST__.getSaveCount());

  await button("目標管理").click();
  await dialog.getByLabel("選擇目標").selectOption("g1");
  await dialog.getByLabel("方法", { exact: true }).fill("自訂方法");
  await dialog.getByLabel("選擇目標").selectOption("");
  await dialog.getByLabel("目標名稱").fill("新目標");
  await dialog.getByLabel("選擇目標").selectOption("g1");
  await expect(dialog.getByLabel("方法", { exact: true })).toHaveValue(
    "自訂方法",
  );
  await dialog.getByLabel("選擇目標").selectOption("");
  await expect(dialog.getByLabel("目標名稱")).toHaveValue("新目標");
  await button("關閉").click();

  await button("週回顧").click();
  await dialog.getByLabel("實際成果").fill("第一週");
  await button("關閉").click();
  await frame.getByLabel("指定日期").fill("2030-01-14");
  await button("週回顧").click();
  await dialog.getByLabel("實際成果").fill("第二週");
  await button("關閉").click();
  await frame.getByLabel("指定日期").fill("2030-01-07");
  await button("週回顧").click();
  await expect(dialog.getByLabel("實際成果")).toHaveValue("第一週");
  await button("關閉").click();
  await frame.getByLabel("指定日期").fill("2030-01-14");
  await button("週回顧").click();
  await expect(dialog.getByLabel("實際成果")).toHaveValue("第二週");
  expect(await saves()).toBe(0);
});

test("first detail on a padded goal survives reopening and carry", async ({
  page,
}) => {
  const { button, host, dialog } = await open(page);
  const raw = sample
    .replace("- 發布操作手冊", "-   發布操作手冊")
    .replace("  - 方法：每月完成一章\n  - 資源：每週可用兩小時\n", "");
  await page.evaluate(
    (text) => window.__SN_MOCK_HOST__.updateCurrentNote(text),
    raw,
  );
  await button("目標管理").click();
  const select = dialog.getByLabel("選擇目標");
  const method = dialog.getByLabel("方法", { exact: true });
  await select.selectOption("g1");
  await expect(method).toHaveValue("");
  await method.fill("先畫草圖");
  await button("儲存目標").click();
  const expected = raw.replace(
    "\n\n## 週計畫",
    "\n    - 方法：先畫草圖\n\n## 週計畫",
  );
  await expect(host).toHaveValue(expected);
  await button("目標管理").click();
  await select.selectOption("g1");
  await expect(method).toHaveValue("先畫草圖");
  await button("儲存目標").click();
  await button("跨年草稿").click();
  await dialog.getByLabel(/規則 · 校對/).check();
  await button("產生跨年草稿").click();
  await expect(dialog.getByLabel("下一年度 Markdown")).toHaveValue(
    /\n {4}- 方法：先畫草圖/,
  );
  await expect(host).toHaveValue(expected);
});

test("locking an open panel freezes inputs but keeps drafts and close available", async ({
  page,
}) => {
  const { button, dialog, host } = await open(page);
  for (const [panel, label, value] of [
    ["週回顧", "實際成果", "第一章"],
    ["目標管理", "方法", "草稿"],
    ["規則管理", "預估分鐘", "45"],
  ]) {
    await button(panel).click();
    const input = dialog.getByLabel(label, { exact: true });
    await input.fill(value);
    await page.evaluate(() => window.__SN_MOCK_HOST__.setLocked(true));
    await expect(input).toBeDisabled();
    await expect(
      dialog.locator("input:enabled, select:enabled, textarea:enabled"),
    ).toHaveCount(0);
    await expect(button("關閉")).toBeEnabled();
    await page.evaluate(() => window.__SN_MOCK_HOST__.setLocked(false));
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue(value);
    await button("關閉").click();
  }
  await expect(host).toHaveValue(sample);
  expect(
    await page.evaluate(() => window.__SN_MOCK_HOST__.getSaveCount()),
  ).toBe(0);
});

test("rule cut follows its draft across notes and requires reselection if removed", async ({
  page,
}) => {
  const { button, dialog, host } = await open(page);
  await button("規則管理").click();
  const cut = dialog.getByLabel("從原定日開始");
  await cut.selectOption("2030-01-09");
  await dialog.getByLabel("預估分鐘").fill("45");
  await page.evaluate(() => window.__SN_MOCK_HOST__.setNote("plain", "other"));
  await expect(dialog).toHaveCount(0);
  await page.evaluate((text) => window.__SN_MOCK_HOST__.setNote(text), sample);
  await expect(dialog.getByLabel("預估分鐘")).toHaveValue("45");
  await expect(cut).toHaveValue("2030-01-09");
  await button("預覽本次及未來").click();
  await expect(dialog.getByRole("heading", { level: 3 })).toContainText(
    "自 2030-01-09 起變更",
  );
  const remote = sample.replace("byday=MO,WE", "byday=MO");
  await page.evaluate(
    (text) => window.__SN_MOCK_HOST__.updateCurrentNote(text),
    remote,
  );
  await expect(button("確認套用")).toHaveCount(0);
  await expect(cut).toHaveValue("");
  await expect(button("預覽本次及未來")).toBeDisabled();
  await expect(button("預覽停止規則")).toBeDisabled();
  await cut.selectOption("2030-01-14");
  await button("預覽本次及未來").click();
  await button("確認套用").click();
  await expect(host).toHaveValue(/from=2030-01-14;goal=g1;est=45/);
});
