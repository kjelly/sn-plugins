import { test, expect } from "@playwright/test";
import { addDays } from "../../src/calendar";
import { template } from "../../src/document";

function fixture(rules: number, exceptions: number, singles: number) {
  let seed = 37;
  const random = (n: number) =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  const rows = (n: number, format: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => format(i)).join("\n");
  return template("2030", "Etc/UTC")
    .replace(
      "## 固定任務規則",
      "## 固定任務規則\n" +
        rows(
          rules,
          (i) =>
            "- 任務" +
            " " +
            i +
            " `@yp-rule(id=r_" +
            i +
            ";freq=WEEKLY;interval=1;byday=MO;anchor=2029-12-31;from=2030-01-01;slot=AM;est=" +
            random(90) +
            ")`",
        ),
    )
    .replace(
      "## 單次任務",
      "## 單次任務\n" +
        rows(
          singles,
          (i) =>
            "- [ ] 工作 " +
            i +
            " `@yp-once(id=o_" +
            i +
            ";date=" +
            addDays("2030-01-01", random(365)) +
            ";slot=PM)`",
        ),
    )
    .replace(
      "## 實例狀態與例外",
      "## 實例狀態與例外\n" +
        rows(exceptions, (i) => {
          const on = addDays("2030-01-07", 7 * Math.floor(i / rules));
          return (
            "- `@yp-occ(rule=r_" +
            (i % rules) +
            ";on=" +
            on +
            ";state=done;completed=" +
            on +
            ")`"
          );
        }),
    );
}
const p95 = (a: number[]) =>
  a.sort((a, b) => a - b)[Math.ceil(0.95 * a.length) - 1];
for (const [rules, exceptions, singles] of [
  [100, 1000, 200],
  [300, 5000, 1000],
]) {
  test("benchmark " + rules, async ({ page, browser }) => {
    test.skip(!process.env.PLANNER_PERF);
    test.setTimeout(120000);
    await page.goto("/test-host.html");
    const raw = fixture(rules, exceptions, singles);
    const stats = await page.evaluate(async (text) => {
      const host = window.__SN_MOCK_HOST__;
      await host.waitForHandshake();
      host.setNote(text);
      return window.measure(text);
    }, raw);
    const frame = page.frameLocator("#editor");
    await frame.getByLabel("指定日期").fill("2030-06-03");
    await expect(frame.locator("article").first()).toBeVisible();
    const saves = () =>
      page.evaluate(() => window.__SN_MOCK_HOST__.getSaveCount());
    const before = await saves();
    const times = (toggle: boolean) =>
      frame.locator("#root").evaluate(async (root, toggle) => {
        const result: number[] = [];
        for (let i = 0; i < 20; i++) {
          const button = toggle
            ? root.querySelector<HTMLButtonElement>(
                "article button:not(.title)",
              )!
            : [...root.querySelectorAll("button")].find(
                (b) => b.textContent?.trim() === (i % 2 ? "上一週" : "下一週"),
              )!;
          const start = performance.now();
          button.click();
          await new Promise(requestAnimationFrame);
          root.getBoundingClientRect();
          result.push(performance.now() - start);
        }
        return result;
      }, toggle);
    const navigate = p95(await times(false));
    expect(await saves()).toBe(before);
    const toggle = p95(await times(true));
    await expect.poll(saves).toBe(before + 20);
    const heap = await page.evaluate(
      () =>
        (performance as Performance & { memory: { usedJSHeapSize: number } })
          .memory.usedJSHeapSize,
    );
    const projection = p95(stats.projection);
    console.log(
      "Planner benchmark",
      JSON.stringify({
        browser: browser.version(),
        rules,
        parse: stats.parseMs,
        projection,
        navigate,
        toggle,
        move: stats.moveMs,
        heap,
      }),
    );
    if (rules === 100) {
      expect(projection).toBeLessThanOrEqual(100);
      expect(toggle).toBeLessThanOrEqual(150);
    }
  });
}
