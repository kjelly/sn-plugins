import { fromMarkdown } from "mdast-util-from-markdown";
import type { List, ListItem } from "mdast";

// A year can have thousands of consecutive planner bullets. Keep the
// boundary items in CommonMark and blank only the plain interior, retaining
// every UTF-16 offset and line ending. Never infer list context from a regex.
export function scan(text: string) {
  const runs = new Map<number, number>();
  const masked = text.replace(
    /(?:^- (?:(?:\[[ xX]\] )?[\p{L}\p{N}][\p{L}\p{N} ]* )?`@yp-(?:occ|rule|once)\([^`\r\n]+\)`\r?\n){4,}/gmu,
    (rows: string, offset: number) => {
      const start = rows.indexOf("\n") + 1;
      const last = rows.lastIndexOf("\n", rows.length - 2) + 1;
      runs.set(offset, offset + last);
      return (
        rows.slice(0, start) +
        rows
          .slice(start, last)
          .replace(/[^\r\n]+/g, (line) => " ".repeat(line.length)) +
        rows.slice(last)
      );
    },
  );
  const blocks = fromMarkdown(masked).children;
  if (runs.size) {
    let verified = 0;
    for (const block of blocks) {
      if (block.type !== "list") continue;
      for (const [i, item] of block.children.entries()) {
        const last = runs.get(item.position!.start.offset!);
        if (
          last !== undefined &&
          block.children[i + 1]?.position?.start.offset === last
        )
          verified++;
      }
    }
    // Fences, HTML, quotes and other ambiguous contexts use full parsing.
    if (verified !== runs.size)
      return {
        blocks: fromMarkdown(text).children,
        runs: new Map<number, number>(),
      };
  }
  return { blocks, runs };
}
export function* items(text: string, list: List, runs: Map<number, number>) {
  for (const item of list.children) {
    const { start, end } = item.position!;
    yield { start, end, item: item as ListItem | undefined };
    const last = runs.get(start.offset!);
    if (last === undefined) continue;
    let line = start.line;
    for (let offset = text.indexOf("\n", start.offset) + 1; offset < last; ) {
      const next = text.indexOf("\n", offset);
      line++;
      yield {
        start: { line, offset },
        end: { line, offset: next - (text[next - 1] === "\r" ? 1 : 0) },
        item: undefined,
      };
      offset = next + 1;
    }
  }
}
