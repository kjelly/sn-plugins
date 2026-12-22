import { parse } from "../../src/document";
import { expect, test, type Page } from "@playwright/test";

declare global {
  interface Window {
    __SN_MOCK_HOST__: { setNote(text: string, uuid?: string): void };
  }
}

async function switchNote(page: Page, uuid: string, text: string) {
  await page.evaluate(
    ({ uuid, text }) => {
      window.__SN_MOCK_HOST__.setNote(text, uuid);
    },
    { uuid, text },
  );
}

test("create, schedule, undo and round trip plain text", async ({ page }) => {
  await page.goto("/test-host.html?text=");
  const frame = page.frameLocator("#editor");
  const button = (name: string) =>
    frame.getByRole("button", { name, exact: true });
  const host = page.locator("#note-text");
  await frame.getByLabel("年度", { exact: true }).fill("2030");
  await button("預覽建立").click();
  await expect(host).toHaveValue("");
  await button("確認套用").click();
  await expect(frame.locator(".cell")).toHaveCount(21);
  await button("2030-01-01 AM 新增").click();
  await frame.getByLabel("名稱").fill("校對草稿");
  await button("儲存").click();
  await button("完成").click();
  await expect(host).toHaveValue(/\[x\].*completed=/);
  await button("復原").click();
  await expect(host).toHaveValue(/\[ \]/);
  await button("重做").click();
  await expect(host).toHaveValue(/\[x\]/);
  const manual =
    (await host.inputValue()).replace(/;completed=[\d-]+/, "") +
    "\n- [ ] 未排程";
  await host.fill(manual);
  await page.locator("#btn-push").click();
  await expect(frame.getByText("完成日 未知")).toBeVisible();
  await button("下一週").click();
  await button("上一週").click();
  await button("Source").click();
  const source = frame.getByLabel("Markdown 原文", { exact: true });
  await expect(source).toHaveValue(manual);
  await source.fill("local");
  await button("預覽變更").click();
  await button("取消預覽").click();
  await expect(host).toHaveValue(manual);
  await host.fill("remote");
  await page.locator("#btn-push").click();
  await expect(frame.getByLabel("本地版本")).toHaveValue("local");
  await expect(frame.getByLabel("外部版本")).toHaveValue("remote");
  const merged = frame.getByLabel("人工合併");
  await merged.fill("local + remote");
  await host.fill("remote two");
  await page.locator("#btn-push").click();
  await expect(frame.getByLabel("外部版本")).toHaveValue("remote two");
  await expect(merged).toHaveValue("local + remote");
  await page.locator("#btn-lock").click();
  await expect(button("套用合併")).toBeDisabled();
  await page.locator("#btn-lock").click();
  await expect(merged).toHaveValue("local + remote");
  await switchNote(page, "note-b", "B note");
  await expect(frame.getByLabel("Markdown 原文", { exact: true })).toHaveValue(
    "B note",
  );
  await switchNote(page, "note-1", "remote two");
  await expect(merged).toHaveValue("local + remote");
  await expect(frame.getByLabel("本地版本")).toHaveValue("local");
  await expect(frame.getByLabel("外部版本")).toHaveValue("remote two");
  page.once("dialog", (dialog) => dialog.accept());
  await button("套用合併").click();
  await expect(host).toHaveValue("local + remote");
});

test("keeps an unsaved task draft through lock and remote updates", async ({
  page,
}) => {
  await page.goto("/test-host.html?text=");
  const frame = page.frameLocator("#editor");
  const button = (name: string) =>
    frame.getByRole("button", { name, exact: true });
  const host = page.locator("#note-text");
  const title = frame.getByLabel("名稱");
  const date = frame.getByLabel("日期", { exact: true });
  const slot = frame.getByLabel("時段");
  const dialog = frame.getByRole("dialog", { name: "任務設定" });
  await frame.getByLabel("年度", { exact: true }).fill("2030");
  await button("預覽建立").click();
  await button("確認套用").click();
  await button("＋ 新增任務").click();
  await title.fill("未存草稿");
  await date.fill("2030-01-07");
  await slot.selectOption("PM");
  await page.locator("#btn-lock").click();
  await expect(dialog).toBeVisible();
  await expect(title).toHaveValue("未存草稿");
  await expect(date).toHaveValue("2030-01-07");
  await expect(slot).toHaveValue("PM");
  for (const control of await dialog.locator("input, select").all())
    await expect(control).toBeDisabled();
  await expect(button("儲存")).toBeDisabled();
  await page.locator("#btn-lock").click();
  await expect(button("儲存")).toBeEnabled();
  for (const control of await dialog.locator("input, select").all())
    await expect(control).toBeEnabled();
  await expect(title).toHaveValue("未存草稿");
  await expect(date).toHaveValue("2030-01-07");
  await expect(slot).toHaveValue("PM");
  await host.fill((await host.inputValue()) + "\n");
  await page.locator("#btn-push").click();
  await expect(title).toHaveValue("未存草稿");
  // Dismissing the stale-add prompt must leave both versions untouched.
  await button("儲存").click();
  await expect(title).toHaveValue("未存草稿");
  await expect(host).not.toHaveValue(/未存草稿/);
  page.once("dialog", (dialog) => dialog.accept());
  await button("儲存").click();
  await expect(host).toHaveValue(/未存草稿/);
  await expect(host).toHaveValue(/slot=PM;date=2030-01-07/);
  await frame.getByLabel("指定日期").fill("2030-01-07");
  await frame.getByText("未存草稿", { exact: true }).click();
  await title.fill("改名草稿");
  await host.fill((await host.inputValue()) + "\n");
  await page.locator("#btn-push").click();
  await expect(title).toHaveValue("改名草稿");
  await button("儲存").click();
  await expect(frame.getByRole("alert")).toContainText("任務已變更");
  await expect(title).toHaveValue("改名草稿");
});

test("narrow layout and recurring exception", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto("/test-host.html");
  const frame = page.frameLocator("#editor");
  await expect(frame.locator(".cell")).toHaveCount(3);
  await frame.getByLabel("指定日期").fill("2030-01-09");
  await frame.getByText("＋ 新增任務").click();
  await frame.getByLabel("名稱").fill("複習");
  await frame.getByLabel("重複").selectOption("WEEKLY");
  await frame.getByText("儲存", { exact: true }).click();
  await frame.getByText("複習", { exact: true }).click();
  await frame.locator("dialog input[type=date]").fill("2030-01-15");
  await frame.getByText("儲存", { exact: true }).click();
  await frame.getByLabel("指定日期").fill("2030-01-15");
  await frame.getByRole("button", { name: "完成", exact: true }).click();
  await expect
    .poll(async () => {
      const plan = parse(await page.locator("#note-text").inputValue());
      return [...plan.exceptions.values()].map((entry) => entry.f);
    })
    .toEqual([
      expect.objectContaining({
        on: "2030-01-09",
        moveTo: "2030-01-15",
        state: "done",
        completed: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      }),
    ]);
});

test("recurring exception saves when the note ends without a final newline", async ({
  page,
}) => {
  const text = [
    "> sn-yearly-planner:v1 year=2030 timezone=Etc/UTC week-start=MO",
    "",
    "## 固定任務規則",
    "",
    "- 每日複習 `@yp-rule(id=r_11111111-1111-4111-8111-111111111111;freq=DAILY;interval=1;slot=AM;anchor=2030-01-01;from=2030-01-01)`",
    "",
    "## 單次任務",
    "",
    "## 實例狀態與例外",
  ].join("\n");
  await page.goto("/test-host.html?text=" + encodeURIComponent(text));
  const frame = page.frameLocator("#editor");
  const host = page.locator("#note-text");
  await frame.getByLabel("指定日期").fill("2030-01-01");
  const cell = frame.getByLabel("2030-01-01 AM 新增").locator("..");
  await cell.getByRole("button", { name: "完成", exact: true }).click();
  await expect(host).toHaveValue(/on=2030-01-01;.*state=done/);
  await expect(host).not.toHaveValue(/\n$/);
});

test("plain text and previews stay inert, discard without a save", async ({
  page,
}) => {
  const raw =
    "# 普通筆記\n<img src='https://example.invalid/test' onerror='alert(1)'>\n- [ ] 非排程";
  await page.goto("/test-host.html?text=" + encodeURIComponent(raw));
  const frame = page.frameLocator("#editor");
  await expect(frame.getByLabel("Markdown 原文", { exact: true })).toHaveValue(
    raw,
  );
  await frame.getByText("預覽建立", { exact: true }).click();
  await expect(frame.locator("img")).toHaveCount(0);
  await frame.getByText("取消預覽", { exact: true }).click();
  await expect(page.locator("#note-text")).toHaveValue(raw);
  await expect(page.locator("#log")).not.toContainText("saved");
});

for (const transition of ["another note", "forced Source"]) {
  test(`restores a new task after ${transition}`, async ({ page }) => {
    await page.goto("/test-host.html");
    const frame = page.frameLocator("#editor");
    const title = frame.getByLabel("名稱");
    const plan = await page.locator("#note-text").inputValue();
    await frame.getByText("＋ 新增任務").click();
    await title.fill("A 草稿");
    await frame.getByLabel("日期", { exact: true }).fill("2030-01-07");
    await frame.getByLabel("時段").selectOption("PM");
    await frame.getByLabel("預估分鐘").fill("42");
    await frame.getByLabel("重複").selectOption("WEEKLY");
    await frame.getByLabel("間隔").fill("3");
    await frame.getByLabel("截止日（含）").fill("2030-11-30");
    await frame.locator('input[value="FR"]').check();
    await switchNote(
      page,
      transition === "another note" ? "note-b" : "note-1",
      "plain",
    );
    await expect(
      frame.getByLabel("Markdown 原文", { exact: true }),
    ).toHaveValue("plain");
    await switchNote(page, "note-1", plan);
    await expect(frame.locator(".cell").first()).toBeVisible();
    await expect(title).toHaveValue("A 草稿");
    await expect(frame.getByLabel("生效日")).toHaveValue("2030-01-07");
    await expect(frame.getByLabel("時段")).toHaveValue("PM");
    await expect(frame.getByLabel("預估分鐘")).toHaveValue("42");
    await expect(frame.getByLabel("重複")).toHaveValue("WEEKLY");
    await expect(frame.getByLabel("間隔")).toHaveValue("3");
    await expect(frame.getByLabel("截止日（含）")).toHaveValue("2030-11-30");
    await expect(frame.locator('input[name="day"]:checked')).toHaveCount(2);
    await expect(frame.locator('input[value="MO"]')).toBeChecked();
    await expect(frame.locator('input[value="FR"]')).toBeChecked();
    await expect(page.locator("#log")).not.toContainText("saved");
  });
}

async function openEdit(page: Page) {
  await page.goto("/test-host.html");
  const frame = page.frameLocator("#editor");
  const host = page.locator("#note-text");
  const text = (await host.inputValue()).replace(
    "## 單次任務",
    "## 單次任務\n- [ ] 原任務 `@yp-once(id=o_a;date=2030-01-01;slot=AM;est=10)`",
  );
  await switchNote(page, "note-1", text);
  await frame.getByLabel("指定日期").fill("2030-01-01");
  await frame.getByText("原任務", { exact: true }).click();
  const title = frame.getByLabel("名稱");
  await title.fill("修改中");
  const button = (name: string) =>
    frame.getByRole("button", { name, exact: true });
  return { frame, host, text, title, button };
}

test("isolates add and edit drafts and clears them on cancel and save", async ({
  page,
}) => {
  const { frame, host, text, title, button } = await openEdit(page);
  await frame.getByLabel("日期", { exact: true }).fill("2030-01-02");
  await frame.getByLabel("時段").selectOption("EVENING");
  await frame.getByLabel("預估分鐘").fill("0");
  await frame.getByLabel("實耗分鐘").fill("24");
  await switchNote(page, "note-b", text);
  await button("＋ 新增任務").click();
  await expect(title).toHaveValue("");
  await title.fill("筆記 B");
  await frame.getByLabel("重複").selectOption("MONTHLY");
  await frame.getByRole("combobox", { name: "每月" }).selectOption("-1");
  await switchNote(page, "note-1", text);
  await expect(title).toHaveValue("修改中");
  await expect(frame.getByLabel("實耗分鐘")).toHaveValue("24");
  await button("定位原文").click();
  await button("返回排程").click();
  await expect(title).toHaveValue("修改中");
  await button("儲存").click();
  await expect(host).toHaveValue(
    text
      .replace("原任務", "修改中")
      .replace("01-01;slot=AM;est=10", "01-02;slot=EVENING;est=0;actual=24"),
  );
  const saved = await host.inputValue();
  await switchNote(page, "note-b", text);
  await expect(title).toHaveValue("筆記 B");
  await expect(frame.getByRole("combobox", { name: "每月" })).toHaveValue("-1");
  await button("取消").click();
  await switchNote(page, "note-1", saved);
  await expect(frame.getByText("修改中", { exact: true })).toBeVisible();
  await expect(title).toHaveCount(0);
  await switchNote(page, "note-b", text);
  await expect(frame.getByText("原任務", { exact: true })).toBeVisible();
  await button("＋ 新增任務").click();
  await expect(title).toHaveValue("");
  await expect(frame.getByLabel("重複")).toHaveValue("");
});

for (const resolution of ["套用合併", "採用外部版本"]) {
  test(`keeps stale edits for review after ${resolution}`, async ({ page }) => {
    const { frame, host, text, title, button } = await openEdit(page);
    await button("定位原文").click();
    const source = frame.getByLabel("Markdown 原文", { exact: true });
    await source.fill(text + "local");
    const remote = text.replace("原任務", "遠端任務");
    await switchNote(page, "note-1", remote);
    const merged = remote + "merged";
    await frame.getByLabel("人工合併").fill(merged);
    page.once("dialog", (dialog) => dialog.accept());
    await button(resolution).click();
    await button("返回排程").click();
    await expect(title).toHaveValue("修改中");
    await button("儲存").click();
    await expect(frame.getByRole("alert")).toContainText("任務已變更");
    await expect(title).toHaveValue("修改中");
    await expect(host).toHaveValue(resolution === "套用合併" ? merged : remote);
    await page.keyboard.press("Escape");
    await frame.getByText("遠端任務", { exact: true }).click();
    await expect(title).toHaveValue("遠端任務");
  });
}

test("copy cannot silently discard edits", async ({ page }) => {
  const { title, button, host, text } = await openEdit(page);
  await button("複製").click();
  await expect(title).toHaveValue("修改中");
  await expect(host).toHaveValue(text);
});

test("restores plan setup fields without reviving a stale preview", async ({
  page,
}) => {
  await page.goto("/test-host.html?text=");
  const frame = page.frameLocator("#editor");
  const year = frame.getByLabel("年度", { exact: true });
  const zone = frame.getByLabel("IANA 時區");
  await year.fill("2042");
  await zone.fill("Asia/Taipei");
  await frame.getByText("預覽建立", { exact: true }).click();
  await expect(frame.getByText("確認套用")).toBeVisible();
  await switchNote(page, "note-b", "B");
  await expect(frame.getByLabel("Markdown 原文", { exact: true })).toHaveValue(
    "B",
  );
  await switchNote(page, "note-1", "updated");
  await expect(frame.getByLabel("Markdown 原文", { exact: true })).toHaveValue(
    "updated",
  );
  await expect(year).toHaveValue("2042");
  await expect(zone).toHaveValue("Asia/Taipei");
  await expect(frame.getByText("確認套用")).toHaveCount(0);
  await expect(page.locator("#log")).not.toContainText("saved");
});
