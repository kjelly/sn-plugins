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
  await expect(
    frame.getByLabel("Markdown 原文", { exact: true }),
  ).toHaveValue("B note");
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
  const dialog = frame.getByRole("dialog", { name: "任務設定" });
  await frame.getByLabel("年度", { exact: true }).fill("2030");
  await button("預覽建立").click();
  await button("確認套用").click();
  await button("＋ 新增任務").click();
  await title.fill("未存草稿");
  await page.locator("#btn-lock").click();
  await expect(dialog).toBeVisible();
  await expect(title).toHaveValue("未存草稿");
  await expect(button("儲存")).toBeDisabled();
  await page.locator("#btn-lock").click();
  await expect(button("儲存")).toBeEnabled();
  await expect(title).toHaveValue("未存草稿");
  await host.fill((await host.inputValue()) + "\n");
  await page.locator("#btn-push").click();
  await expect(title).toHaveValue("未存草稿");
  await button("儲存").click();
  await expect(host).toHaveValue(/未存草稿/);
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
