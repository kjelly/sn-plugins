import { parse } from "../src/document";
import { week, change } from "../src/tasks";
import { addDays } from "../src/calendar";

function measure(text: string) {
  const start = performance.now();
  const p = parse(text);
  const parseMs = performance.now() - start;
  if (p.errors.length) throw Error(p.errors[0].message);
  const projection = Array.from({ length: 52 }, (_, i) => {
    const now = performance.now();
    week(p, addDays("2030-01-01", 7 * i));
    return performance.now() - now;
  });
  const t = week(p, "2030-06-03")[0].tasks.find((t) => t.base.kind === "rule")!;
  const now = performance.now();
  const next = parse(
    change(p, t, {
      type: "edit",
      title: t.title,
      date: "2030-06-04",
      slot: "PM",
      est: "",
      actual: "",
    }),
  );
  if (next.errors.length || !next.moved.has("2030-06-04"))
    throw Error("move failed");
  return { parseMs, projection, moveMs: performance.now() - now };
}
declare global {
  interface Window {
    measure: typeof measure;
    __SN_MOCK_HOST__: {
      setNote: (text: string, uuid?: string, locked?: boolean) => void;
      updateCurrentNote: (text: string) => void;
      setLocked: (locked: boolean) => void;
      waitForHandshake: () => Promise<void>;
      getSaveCount: () => number;
    };
  }
}
window.measure = measure;
