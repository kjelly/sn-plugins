import { CanonicalDocument } from "../src/document/CanonicalDocument.ts";

const BASE_DOCUMENT = "# Section\n" + "Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n".repeat(2000);
const CONTINUOUS_EDIT_COUNT = 500;
const LARGE_PASTE_CHUNK = "Pasted paragraph line with markdown content.\n".repeat(500);
const LARGE_PASTE_COUNT = 200;

function materializeFlatString(value) {
  return Buffer.from(value).toString();
}

function measureScenario(name, setup) {
  Bun.gc(true);
  const before = process.memoryUsage().heapUsed;
  const { document, expectedUndoneText } = setup();
  Bun.gc(true);
  const after = process.memoryUsage().heapUsed;
  const retainedBytes = Math.max(0, after - before);
  const finalTextLength = document.text.length;

  let undoableSteps = 0;
  while (document.undo()) {
    undoableSteps += 1;
  }
  const undoneTextMatches = expectedUndoneText === undefined ? true : document.text === expectedUndoneText;
  if (!undoneTextMatches) {
    throw new Error(`${name}: expected undone text length ${expectedUndoneText.length}, got ${document.text.length}`);
  }

  return {
    name,
    retainedBytes,
    retainedKB: Math.round(retainedBytes / 1024),
    finalTextLength,
    undoableSteps,
    undoneTextMatches,
  };
}

const continuousEdits = measureScenario("continuous-edits", () => {
  const document = new CanonicalDocument(materializeFlatString(BASE_DOCUMENT));
  let text = BASE_DOCUMENT;
  for (let index = 0; index < CONTINUOUS_EDIT_COUNT; index += 1) {
    const position = 10 + (index % 100);
    text = materializeFlatString(
      text.slice(0, position) + String.fromCharCode(97 + (index % 26)) + text.slice(position),
    );
    document.applyLocal(text);
  }
  return { document, expectedUndoneText: undefined };
});

const largePastes = measureScenario("large-pastes", () => {
  const document = new CanonicalDocument(materializeFlatString(BASE_DOCUMENT));
  let text = BASE_DOCUMENT;
  for (let index = 0; index < LARGE_PASTE_COUNT; index += 1) {
    text = materializeFlatString(text + LARGE_PASTE_CHUNK);
    document.applyLocal(text);
  }
  return { document, expectedUndoneText: undefined };
});

const report = {
  runtime: {
    bun: Bun.version,
    javascriptCore: process.versions.webkit ?? "unknown",
  },
  scenarios: [continuousEdits, largePastes],
};

console.log(JSON.stringify(report, null, 2));
