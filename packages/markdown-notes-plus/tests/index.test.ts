import { test } from "bun:test";

function assert(condition: unknown, message = "assertion failed"): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T, message = "values are not equal"): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  }
}

import {
  analyzeMarkdown,
  checkAllInSection,
  deleteCompleted,
  deleteCompletedInSection,
  deleteCompletedInHeadingPath,
  deleteTask,
  isMindmapSuitable,
  mindmapText,
  remapSourceOffset,
  scanMarkdownStructure,
  sectionAnchorAt,
  sectionAt,
  sectionByAnchor,
  splitMarkdownLines,
  toggleTask,
  uncheckAll,
  uncheckAllInSection,
  uncheckAllInHeadingPath,
} from "../src/markdown/analysis.ts";
import { groupTasksByHeading } from "../src/tasks/TaskIndex.ts";
import { createTextChangeSet, mapTextPosition } from "../src/document/PositionMap.ts";
import {
  CanonicalDocument,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_ENTRIES,
  type DocumentState,
} from "../src/document/CanonicalDocument.ts";
import { reconcileSectionAnchor } from "../src/document/SectionAnchor.ts";
import { DocumentAnalysisCache } from "../src/document/DocumentAnalysisCache.ts";
import { reconcileOutlineAnchors } from "../src/outline/OutlineProjection.ts";
import { assessWritingMutation, assessWritingRoundTrip, WritingEditorChangeGate } from "../src/editor/WritingEditorLifecycle.ts";
import { EditorKitLifecycle } from "../src/standardnotes/EditorKitLifecycle.ts";
import { projectMindmapMarkdown } from "../src/markdown/analysis.ts";
import { WritingControlRegistry, writingControlIsDisabled, writingTaskIsHidden } from "../src/editor/WritingTaskControls.ts";
import { isWritingLinkShortcut } from "../src/editor/WritingShortcuts.ts";
import { writingEnterBoundaryWhitespace } from "../src/editor/WritingSmartKeys.ts";
import { createWritingFoldingPlugin, writingFoldingPluginKey } from "../src/editor/WritingFolding.ts";
import { Schema } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import { DecorationSet } from "@milkdown/prose/view";
import { WRITING_COMMANDS, writingCommandPlan } from "../src/editor/WritingCommandPlan.ts";
import { normalizeBareUrls } from "../src/document/normalizeBareUrls.ts";
import { scanWritingNormalization } from "../src/markdown/writingNormalization.ts";

test("Writing folding reuses decorations until the document or fold state changes", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { content: "text*", group: "block" },
      heading: { content: "text*", group: "block", attrs: { level: { default: 1 } } },
      text: { group: "inline" },
    },
  });
  const plugin = createWritingFoldingPlugin();
  const decorations = plugin.props.decorations;
  assert(typeof decorations === "function");
  const readDecorations = (state: EditorState) => decorations.call(plugin, state);
  const doc = schema.node("doc", null, [
    schema.node("heading", { level: 1 }, schema.text("Title")),
    schema.node("paragraph", null, schema.text("Body")),
  ]);
  let state = EditorState.create({ schema, doc, plugins: [plugin] });
  const initial = readDecorations(state);
  assert(initial === DecorationSet.empty, "an expanded document needs no fold decorations");
  assert(initial === readDecorations(state), "unchanged view updates should keep the same decorations");
  state = state.apply(state.tr.setMeta("unrelated", true));
  assert(initial === readDecorations(state), "metadata-only transactions should reuse decorations");
  state = state.apply(state.tr.setMeta(writingFoldingPluginKey, { togglePos: 0 }));
  const folded = readDecorations(state);
  assert(folded !== initial, "folding must rebuild the decorations");
  state = state.apply(state.tr.insertText("!", 2));
  assert(readDecorations(state) !== folded, "document edits must rebuild the decorations");
});
import {
  armWritingEnableAttempt,
  createWritingEnableAttemptState,
  observeWritingCanonical,
  observeWritingCapability,
} from "../src/app/AppModeTransition.ts";

test("preserves empty, trailing-newline, blank-line, and CRLF source exactly", () => {
  assertEquals(splitMarkdownLines(""), []);
  assertEquals(analyzeMarkdown("").tasks, []);

  const sources = [
    "- [ ] item",
    "- [ ] item\n",
    "- [ ] item\n\n",
    "- [ ] item\r\n\r\n",
  ];
  for (const source of sources) {
    const task = analyzeMarkdown(source).tasks[0];
    assert(task);
    const result = toggleTask(source, task);
    assertEquals(result.markdown, source.replace("[ ]", "[x]"));
    assertEquals(result.markdown.length, source.length);
  }

  assertEquals(uncheckAll(""), { markdown: "", changed: false });
  assertEquals(deleteCompleted(""), { markdown: "", changed: false });
});

test("recognizes normal, lowercase-X, and uppercase-X tasks", () => {
  const source = "- [ ] normal\n- [x] lowercase\n- [X] uppercase";
  const tasks = analyzeMarkdown(source).tasks;

  assertEquals(tasks.length, 3);
  assertEquals(tasks.map((task) => task.checked), [false, true, true]);
  assertEquals(tasks.map((task) => task.text), ["normal", "lowercase", "uppercase"]);
});

test("toggles only the checkbox character", () => {
  for (const source of ["- [ ] open", "- [x] checked", "- [X] checked"]) {
    const task = analyzeMarkdown(source).tasks[0];
    assert(task);
    const result = toggleTask(source, task);
    assertEquals(result.markdown.length, source.length);
    assertEquals(result.markdown.slice(0, task.checkboxOffset), source.slice(0, task.checkboxOffset));
    assertEquals(result.markdown.slice(task.checkboxOffset + 1), source.slice(task.checkboxOffset + 1));
  }
});

test("recognizes nested tasks and deletes a task subtree", () => {
  const source = "# Plan\n- [ ] parent\n  - [ ] child\n- [ ] sibling\n";
  const analysis = analyzeMarkdown(source);

  assertEquals(analysis.tasks.map((task) => task.depth), [0, 2, 0]);
  assertEquals(analysis.tasks[0].headingPath, ["Plan"]);

  const result = deleteTask(source, analysis.tasks[0]);
  assertEquals(result.markdown, "# Plan\n- [ ] sibling\n");
});

test("Writing hides completed tasks as a local projection without changing canonical projections", () => {
  const source = "# Work\n- [x] done\n- [ ] next\n";
  const before = analyzeMarkdown(source);
  assert(writingTaskIsHidden(before.tasks[0].checked), "completed task must be hidden in Writing projection");
  assert(!writingTaskIsHidden(before.tasks[1].checked), "open task must remain visible in Writing projection");
  assertEquals(source, "# Work\n- [x] done\n- [ ] next\n");
  assertEquals(analyzeMarkdown(source).tasks.map((task) => ({ text: task.text, checked: task.checked })), [
    { text: "done", checked: true },
    { text: "next", checked: false },
  ]);
  assertEquals(analyzeMarkdown(source).tasks.filter((task) => task.checked).map((task) => task.text), ["done"]);
  assert(writingControlIsDisabled(true, true), "read-only controls must be disabled");
  assert(writingControlIsDisabled(false, false), "non-editable controls must be disabled");
  assert(!writingControlIsDisabled(false, true), "editable controls must remain enabled");
});

test("Writing hides only a completed parent task row and keeps an open child actionable", () => {
  const tasks = analyzeMarkdown("- [x] parent\n  - [ ] child\n").tasks;
  assertEquals(tasks.map((task) => task.checked), [true, false]);
  assert(writingTaskIsHidden(tasks[0].checked), "completed parent row must be hidden");
  assert(!writingTaskIsHidden(tasks[1].checked), "open nested child row must remain visible");
});

test("Writing control registry refreshes transitions and safely unregisters node views", () => {
  const registry = new WritingControlRegistry();
  let readOnly = false;
  const editable = true;
  let checkboxDisabled = true;
  let deleteDisabled = true;
  const unregister = registry.add({
    get readOnly() { return writingControlIsDisabled(readOnly, editable); },
    refresh() {
      checkboxDisabled = writingControlIsDisabled(readOnly, editable);
      deleteDisabled = checkboxDisabled;
    },
  });

  assertEquals(registry.size, 1);
  registry.refresh();
  assertEquals([checkboxDisabled, deleteDisabled], [false, false]);
  readOnly = true;
  registry.refresh();
  assertEquals([checkboxDisabled, deleteDisabled], [true, true]);
  unregister();
  unregister();
  assertEquals(registry.size, 0);
  registry.refresh();
  assertEquals([checkboxDisabled, deleteDisabled], [true, true]);
});

test("deleteTask validates a fresh exact task reference and preserves CRLF subtree ranges", () => {
  const source = "- [ ] duplicate\r\n  - [ ] nested\r\n- [ ] duplicate\r\n- [ ] tail\r\n";
  const initial = analyzeMarkdown(source);
  const selected = initial.tasks[1];
  assert(selected);
  const result = deleteTask(source, selected);
  assertEquals(result.markdown, "- [ ] duplicate\r\n- [ ] duplicate\r\n- [ ] tail\r\n");
  assertEquals(result.changeSet?.changes, [{ from: selected.itemStart, to: selected.itemEnd, insertedLength: 0 }]);

  const duplicate = initial.tasks[2];
  assert(duplicate);
  assertEquals(deleteTask(source, selected, 2), { markdown: source, changed: false });
  const duplicateResult = deleteTask(source, duplicate, 2);
  assertEquals(duplicateResult.markdown, "- [ ] duplicate\r\n  - [ ] nested\r\n- [ ] tail\r\n");

  const stale = { ...selected, text: "stale" };
  assertEquals(deleteTask(source, stale), { markdown: source, changed: false });
  const shifted = `prefix\r\n${source}`;
  assertEquals(deleteTask(shifted, selected), { markdown: shifted, changed: false });
});

test("Writing task deletion is one canonical mutation with one undo and redo", () => {
  const source = "# Work\n- [ ] parent\n  - [ ] child\n- [ ] sibling\n";
  const document = new CanonicalDocument(source);
  let applyTransitions = 0;
  document.subscribe((_state, transition) => { if (transition?.kind === "apply") applyTransitions += 1; });
  const task = analyzeMarkdown(document.text).tasks[0];
  assert(task);
  const result = deleteTask(document.text, task, 0);
  assert(result.changeSet);
  assert(document.applyLocal(result.markdown, result.changeSet));
  assertEquals(applyTransitions, 1);
  assertEquals(document.text, "# Work\n- [ ] sibling\n");
  assert(document.undo(), "delete must occupy one undo step");
  assertEquals(document.text, source);
  assert(document.redo(), "delete must occupy one redo step");
  assertEquals(document.text, "# Work\n- [ ] sibling\n");
});

test("recognizes quoted and tab-indented GFM tasks", () => {
  const source = [
    "> - [ ] quoted parent",
    ">   - [x] quoted child",
    "- [ ] normal parent",
    "\t- [ ] tab-indented child",
  ].join("\n");
  const tasks = analyzeMarkdown(source).tasks;

  assertEquals(tasks.map((task) => task.text), ["quoted parent", "quoted child", "normal parent", "tab-indented child"]);
  assertEquals(tasks.map((task) => task.checked), [false, true, false, false]);
  assertEquals(tasks.map((task) => task.depth), [0, 2, 0, 4]);
});

test("does not carry a list task container across a blockquote boundary", () => {
  for (const newline of ["\n", "\r\n"]) {
    const source = [`> - parent`, `      - [x] top-level tab-indented code`, `- [x] real`].join(newline);
    const tasks = analyzeMarkdown(source).tasks;
    assertEquals(tasks.map((task) => task.text), ["real"]);
    assertEquals(uncheckAll(source).markdown, source.replace("- [x] real", "- [ ] real"));
  }
});

test("CanonicalDocument keeps exact source and makes remote conflicts explicit", () => {
  const source = "  note\r\n\r\n";
  const document = new CanonicalDocument(source);
  assertEquals(document.text, source);
  assert(document.applyLocal("  local note\r\n\r\n- [ ] local"));
  assertEquals(document.receiveRemote("  remote note\r\n\r\n"), "conflicted");
  assertEquals(document.text, "  local note\r\n\r\n- [ ] local");
  assertEquals(document.pendingRemote, "  remote note\r\n\r\n");
  assert(document.resolveRemote("accept-remote"));
  assertEquals(document.text, "  remote note\r\n\r\n");
  assertEquals(document.dirty, false);
});

test("recognizes Setext headings without changing task projections", () => {
  const source = ["Title", "=====", "Subtitle", "-----", "- [ ] task"].join("\n");
  const analysis = analyzeMarkdown(source);

  assertEquals(analysis.headings.map((heading) => ({ level: heading.level, text: heading.text, path: heading.path })), [
    { level: 1, text: "Title", path: ["Title"] },
    { level: 2, text: "Subtitle", path: ["Title", "Subtitle"] },
  ]);
  assertEquals(analysis.tasks.map((task) => task.text), ["task"]);
});

test("excludes fenced code, inline code, tables, and HTML blocks", () => {
  const source = [
    "```markdown",
    "- [ ] fenced",
    "```",
    "`- [ ] inline`",
    "| - [ ] table |",
    "<!--",
    "- [ ] comment",
    "-->",
    "<div>",
    "- [ ] html",
    "</div>",
    "- [ ] real",
  ].join("\n");

  const tasks = analyzeMarkdown(source).tasks;
  assertEquals(tasks.length, 1);
  assertEquals(tasks[0].text, "real");
});

test("keeps nested-list fenced code opaque for LF and CRLF", () => {
  for (const newline of ["\n", "\r\n"]) {
    const source = [
      "- parent",
      "    ```markdown",
      "    - [x] must stay code",
      "    ```",
    ].join(newline);
    const analysis = analyzeMarkdown(source);
    assertEquals(analysis.tasks, []);
    assertEquals(mindmapText(source, "all"), "");
    assertEquals(uncheckAll(source), { markdown: source, changed: false });
    assertEquals(deleteCompleted(source), { markdown: source, changed: false });
  }
});

test("recognizes and operates on tasks after a nested-list fence closes", () => {
  const source = [
    "- parent",
    "    ```markdown",
    "    - [x] must stay code",
    "    ```",
    "- [x] real completed task",
  ].join("\n");
  const analysis = analyzeMarkdown(source);
  assertEquals(analysis.tasks.map((task) => task.text), ["real completed task"]);
  assertEquals(uncheckAll(source).markdown, source.replace("[x] real", "[ ] real"));
  assertEquals(deleteCompleted(source).markdown, ["- parent", "    ```markdown", "    - [x] must stay code", "    ```", ""].join("\n"));
});

test("keeps list-relative indented code opaque across line endings and containers", () => {
  for (const newline of ["\n", "\r\n"]) {
    const fixtures = [
      { parent: "- parent", codeIndent: "      ", real: "- [x] real" },
      { parent: "1. parent", codeIndent: "       ", real: "1. [x] real" },
      { parent: "> - parent", codeIndent: ">       ", real: "> - [x] real" },
      { parent: "- \tparent", codeIndent: "        ", real: "- [x] real" },
    ];
    for (const fixture of fixtures) {
      const lines = [
        fixture.parent,
        `${fixture.codeIndent}\`\`\`markdown`,
        `${fixture.codeIndent}- [x] must-stay-code`,
        `${fixture.codeIndent}\`\`\``,
        fixture.real,
      ];
      const source = lines.join(newline);
      const codeStart = source.indexOf(lines[1]);
      const realStart = source.indexOf(fixture.real);
      const analysis = analyzeMarkdown(source);

      assertEquals(analysis.opaqueFencedRanges, [{ from: codeStart, to: realStart }]);
      assertEquals(analysis.tasks.map((task) => ({ text: task.text, from: task.from, checked: task.checked })), [{ text: "real", from: realStart, checked: true }]);
      assertEquals(uncheckAll(source).markdown, source.slice(0, realStart) + source.slice(realStart).replace("[x]", "[ ]"));
      const deleted = deleteCompleted(source);
      assertEquals({ markdown: deleted.markdown, changed: deleted.changed }, { markdown: source.slice(0, realStart), changed: true });
      assertEquals(deleted.changeSet?.changes, [{ from: realStart, to: source.length, insertedLength: 0 }]);
      assertEquals(mindmapText(source, "all"), "  • ☑ real");
    }
  }
});

test("does not reject a nested list task before the indented-code threshold", () => {
  const source = "- parent\n    - [ ] nested task";
  const analysis = analyzeMarkdown(source);
  assertEquals(analysis.opaqueFencedRanges, []);
  assertEquals(analysis.tasks.map((task) => task.text), ["nested task"]);
});

test("keeps tab-indented list fences opaque for LF and CRLF", () => {
  for (const newline of ["\n", "\r\n"]) {
    const fixtures = [
      [
        "- unordered parent",
        "\t```markdown",
        "\t- [x] must stay code",
        "\t```",
        "- [x] real",
      ],
      [
        "1. ordered parent",
        "\t ~~~markdown",
        "\t - [x] must stay code",
        "\t ~~~\t",
        "1. [x] real",
      ],
    ];
    for (const lines of fixtures) {
      const codeOnly = lines.slice(0, 4).join(newline);
      assertEquals(analyzeMarkdown(codeOnly).tasks, []);
      assertEquals(uncheckAll(codeOnly), { markdown: codeOnly, changed: false });
      assertEquals(deleteCompleted(codeOnly), { markdown: codeOnly, changed: false });

      const source = lines.join(newline);
      const analysis = analyzeMarkdown(source);
      assertEquals(analysis.opaqueFencedRanges.length, 1);
      assertEquals(analysis.tasks.map((task) => task.text), ["real"]);
      assertEquals(uncheckAll(source).markdown, source.replace("[x] real", "[ ] real"));
      const deleted = deleteCompleted(source);
      assertEquals({ markdown: deleted.markdown, changed: deleted.changed }, {
        markdown: source.slice(0, source.lastIndexOf(newline) + newline.length),
        changed: true,
      });
      assertEquals(deleted.changeSet?.changes, [{ from: source.lastIndexOf(newline) + newline.length, to: source.length, insertedLength: 0 }]);
    }
  }
});

test("keeps marker-padding-tab list fences opaque for LF and CRLF", () => {
  for (const newline of ["\n", "\r\n"]) {
    const fixtures = [
      [
        "- \tparent",
        "    ```markdown",
        "    - [x] must stay code",
        "    ```",
        "- [x] real",
      ],
      [
        "1.\tparent",
        "    ```markdown",
        "    - [x] must stay code",
        "    ```",
        "1. [x] real",
      ],
      [
        "> - \tparent",
        ">     ```markdown",
        ">     - [x] must stay code",
        ">     ```",
        "> - [x] real",
      ],
    ];
    for (const lines of fixtures) {
      const source = lines.join(newline);
      const fenceStart = source.indexOf(lines[1]);
      const realStart = source.indexOf(lines[4]);
      const analysis = analyzeMarkdown(source);
      assertEquals(analysis.opaqueFencedRanges, [{ from: fenceStart, to: realStart }]);
      assertEquals(analysis.tasks.map((task) => task.text), ["real"]);
      assertEquals(uncheckAll(source).markdown, source.replace("[x] real", "[ ] real"));
      assertEquals(deleteCompleted(source).markdown, source.slice(0, realStart));
      assertEquals(mindmapText(source, "all"), "  • ☑ real");
    }
  }
});

test("tracks nested, ordered, blockquote-list, and tilde fence containers", () => {
  const source = [
    "- parent",
    "  - child",
    "      ~~~markdown",
    "      - [x] nested code",
    "      ~~~",
    "1. ordered parent",
    "      ~~~",
    "      - [x] ordered code",
    "      ~~~",
    "> - quoted parent",
    ">     ~~~markdown",
    ">     - [x] quoted code",
    ">     ~~~",
  ].join("\n");
  const analysis = analyzeMarkdown(source);
  assertEquals(analysis.tasks, []);
  assert(analysis.opaqueFencedRanges.length === 3);
});

test("ends a quoted fence at the quote-container boundary", () => {
  const source = [
    "> - parent",
    ">     ```markdown",
    ">     - [x] must stay code",
    "- [ ] real",
  ].join("\n");
  const fenceStart = source.indexOf(">     ```markdown");
  const realStart = source.indexOf("- [ ] real");
  const analysis = analyzeMarkdown(source);

  assertEquals(analysis.opaqueFencedRanges, [{ from: fenceStart, to: realStart }]);
  assertEquals(analysis.tasks.map((task) => task.text), ["real"]);
  assertEquals(uncheckAll(source).markdown, source);
});

test("accepts a dedented closing fence inside a quoted list container", () => {
  const source = [
    "> - parent",
    ">     ```markdown",
    ">     - [x] must stay code",
    ">   ```",
    "> - [ ] real",
  ].join("\n");
  const analysis = analyzeMarkdown(source);

  assertEquals(analysis.tasks.map((task) => task.text), ["real"]);
  assertEquals(uncheckAll(source).markdown, source);
});

test("requires matching fence character, length, and closing tail", () => {
  const source = [
    "- parent",
    "    ```javascript",
    "    - [x] code",
    "    ``",
    "    ~~~",
    "    - [x] still code",
    "    ``` trailing text",
    "    - [x] still code",
    "    ```",
    "- [ ] real",
  ].join("\n");
  const analysis = analyzeMarkdown(source);
  assertEquals(analysis.tasks.map((task) => task.text), ["real"]);
  assertEquals(analysis.opaqueFencedRanges.length, 1);
  assertEquals(uncheckAll(source), { markdown: source, changed: false });
});

test("does not turn top-level indented code into a list-contained fence", () => {
  const source = [
    "    ```markdown",
    "    - [x] indented code",
    "    ```",
    "- [x] real",
  ].join("\n");
  const analysis = analyzeMarkdown(source);
  assertEquals(analysis.opaqueFencedRanges, []);
  assertEquals(analysis.tasks.map((task) => task.text), ["real"]);
});

test("analysis exposes the same scanner result consumed by projections", () => {
  const source = "- parent\n    ```\n    - [x] opaque\n    ```\n- [ ] visible";
  const structure = scanMarkdownStructure(source);
  const analysis = analyzeMarkdown(source);
  assertEquals(analysis.opaqueFencedRanges, structure.opaqueFencedRanges);
  assertEquals(analysis.tasks.map((task) => task.text), ["visible"]);
});

test("does not reject a task whose text contains a pipe", () => {
  assertEquals(analyzeMarkdown("- [ ] keep | this text").tasks.length, 1);
});

test("does not parse tasks inside multiline HTML or a table body", () => {
  const source = [
    "<div>",
    "<p>text</p>",
    "- [x] html fake",
    "</div>",
    "| name | value |",
    "| --- | --- |",
    "- [x] table fake | value",
    "| end | row |",
    "- [x] real",
  ].join("\n");
  assertEquals(analyzeMarkdown(source).tasks.map((task) => task.text), ["real"]);
});

test("handles nested four-space tasks and resumes after HTML block forms", () => {
  const source = [
    "# Code",
    "    - [ ] indented code fake",
    "- [ ] parent",
    "    - [ ] nested",
    "    indented code - [ ] fake",
    "<br>",
    "<?xml",
    "- [ ] processing fake",
    "?>",
    "<![CDATA[",
    "- [ ] cdata fake",
    "]]>",
    "- [ ] real",
  ].join("\n");
  assertEquals(analyzeMarkdown(source).tasks.map((task) => task.text), ["parent", "nested", "real"]);
});

test("accepts four-space tasks only below a list parent", () => {
  const source = ["    - [ ] code", "- [ ] parent", "    - [ ] child", "    - [ ] sibling"].join("\n");
  assertEquals(analyzeMarkdown(source).tasks.map((task) => task.text), ["parent", "child", "sibling"]);
});

test("uncheckAll changes checked tasks and preserves source line endings", () => {
  const source = "- [X] first\r\n\r\n- [x] second\r\n- [ ] open\r\n";
  const result = uncheckAll(source);

  assertEquals(result.changed, true);
  assertEquals(result.markdown, "- [ ] first\r\n\r\n- [ ] second\r\n- [ ] open\r\n");
});

test("deleteCompleted removes checked task subtrees", () => {
  const source = "- [x] completed\n  - [x] child\n- [ ] open\n- [X] also completed\n";
  const result = deleteCompleted(source);

  assertEquals(result.changed, true);
  assertEquals(result.markdown, "- [ ] open\n");
});

test("Writing editor gate ignores initialization but emits the first real edit", () => {
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin("initial");
  assertEquals(gate.markdownUpdated(generation, "initial"), false);
  gate.finish(generation, "initial");
  assertEquals(gate.markdownUpdated(generation, "initial edit"), true);
  assertEquals(gate.renderedMarkdown, "initial edit");

  const external = gate.suppressExternalUpdate(generation, "from source");
  assert(external);
  assertEquals(gate.markdownUpdated(generation, "from source", external), false);
  assertEquals(gate.markdownUpdated(generation, "from source + edit"), true);
});

test("Writing gate never swallows a user transaction ordered after a source update", () => {
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin("initial");
  gate.finish(generation, "initial");
  const external = gate.suppressExternalUpdate(generation, "from source");
  assert(external);
  assertEquals(gate.markdownUpdated(generation, "from source + user edit"), true);
  assertEquals(gate.hasPendingExternalUpdate, false);
});

test("EditorKit lifecycle treats same-text context as remote because hosts do not echo saves", () => {
  const lifecycle = new EditorKitLifecycle();
  const document = new CanonicalDocument();
  let classifiedKind: string | undefined;
  const hostSetEditorRawText = (text: string) => {
    const kind = lifecycle.classifyContext("note-same-text");
    classifiedKind = kind;
    if (kind === "initial-context") document.initialize(text);
    else if (kind === "remote-update") document.receiveRemote(text);
  };

  hostSetEditorRawText("initial");
  assertEquals(classifiedKind, "initial-context");
  document.applyLocal("local");
  hostSetEditorRawText("local");
  assertEquals(classifiedKind, "remote-update");
  assertEquals(document.dirty, true);
  assertEquals(document.pendingRemote, undefined);
});

test("EditorKit fake host does not echo the requested save", () => {
  const document = new CanonicalDocument();
  const lifecycle = new EditorKitLifecycle();
  const requested: string[] = [];
  const fakeHost = {
    onEditorValueChanged(text: string): void { requested.push(text); },
    setEditorRawText(text: string): void {
      const kind = lifecycle.classifyContext("note-no-echo");
      if (kind === "initial-context") document.initialize(text);
      else if (kind === "remote-update") document.receiveRemote(text);
    },
  };
  fakeHost.setEditorRawText("initial");
  assertEquals(document.text, "initial");

  assert(document.applyLocal("local"));
  fakeHost.onEditorValueChanged("local");
  assertEquals(requested, ["local"]);
  // The fake host intentionally sends no same-sourceKey context callback.
  assertEquals(document.dirty, true);
  assertEquals(document.pendingRemote, undefined);
});

test("EditorKit lifecycle initializes a different note and preserves unknown-uuid semantics", () => {
  const lifecycle = new EditorKitLifecycle();
  assertEquals(lifecycle.classifyContext(undefined), "initial-context");
  assertEquals(lifecycle.classifyContext(undefined), "remote-update");
  assertEquals(lifecycle.classifyContext("note-a"), "remote-update");
  assertEquals(lifecycle.classifyContext("note-a"), "remote-update");
  assertEquals(lifecycle.classifyContext("note-b"), "initial-context");
  assertEquals(lifecycle.classifyContext("note-b", true), "metadata");
});

test("Writing round-trip gate rejects lexical forms Milkdown cannot prove lossless", () => {
  assertEquals(assessWritingRoundTrip("- task", "- task").editable, false);
  assertEquals(assessWritingRoundTrip("# Title\n\nParagraph\n\n\n\n\n\n", "# Title\n\nParagraph\n").editable, false);
  for (const source of [
    "+ task",
    "- task\r\n",
    "text  \nnext",
    "| a | b |\n| --- | --- |",
    "<div>raw</div>",
    "```md\nraw\n```",
  ]) {
    assertEquals(assessWritingRoundTrip(source, source).kind, "unsupported");
  }
  assertEquals(assessWritingRoundTrip("plain\r\n", "plain\r\n").editable, false);
  assertEquals(assessWritingMutation("plain\r\n", "plain\r\n").editable, false);
  assertEquals(assessWritingMutation("plain", "plain\r\nedit").editable, false);
});

test("Writing lifecycle distinguishes initial and mutation losslessness reasons", () => {
  assertEquals(assessWritingRoundTrip("+ unsafe bullet", "+ unsafe bullet"), {
    kind: "unsupported",
    editable: false,
    reason: "Writing codec proof is unavailable; use Source mode.",
  });
  assertEquals(assessWritingMutation("plain", "plain\n+ unsafe bullet"), {
    kind: "unsupported",
    editable: false,
    reason: "This edit cannot be preserved exactly in Writing; use Source mode.",
  });
});

test("Writing normalization rejects unsupported extensions outside fenced code", () => {
  for (const [source, reason] of [
    [":::note\ncontent\n:::\n", "unsupported Markdown extension are not supported in Writing mode; use Source mode."],
    ["::::custom\ncontent\n::::\n", "unsupported Markdown extension are not supported in Writing mode; use Source mode."],
    ["[^note]: footnote text\n", "reference links are not supported in Writing mode; use Source mode."],
    ["text ??highlight??\n", "unsupported Markdown extension are not supported in Writing mode; use Source mode."],
  ]) {
    assertEquals(scanWritingNormalization(source).unsupportedReason, reason);
  }
  assertEquals(scanWritingNormalization("```text\n:::literal\n```\n").unsupportedReason, undefined);
});

test("Writing points to manual fixes in Source coordinates and skips literal syntax", () => {
  const prefix = ["😀", "`<div>code</div>`", "", "```md", "+ [ ] literal", "<a>code</a>", "```", "Use `<div>`", ""].join("\r\n");
  for (const [line, expected] of [
    ["<div>content</div>", "HTML"],
    ["[link][ref]", "行內連結"],
    ["[^note]: text", "註腳"],
    [":::note", "一般段落"],
    ["~~~~ts", "~~~~"],
  ]) {
    const scan = scanWritingNormalization(prefix + line + "\r\n");
    assert(scan.unsupportedReason);
    assertEquals(scan.issue?.line, 9);
    assert(scan.issue?.suggestion.includes(expected));
    assertEquals(scan.issue?.from, prefix.replaceAll("\r\n", "\n").length);
    assertEquals(scan.issue?.to, prefix.replaceAll("\r\n", "\n").length + line.length);
  }
});

test("Writing normalization leaves inline code and escaped syntax literal", () => {
  for (const source of [
    "Use `<div>` in code.\n",
    "Use ``code with ` and <div>`` here.\n",
    "Use `[label][reference]` and `??highlight??` as examples.\n",
    "Show \\<div> literally.\n",
  ]) {
    assertEquals(scanWritingNormalization(source).unsupportedReason, undefined, source);
  }
  assertEquals(scanWritingNormalization("Use `<div>` then <span>raw</span>.\n").unsupportedReason,
    "Raw HTML are not supported in Writing mode; use Source mode.");
  assertEquals(scanWritingNormalization("Use `example` then [label][reference].\n").unsupportedReason,
    "reference links are not supported in Writing mode; use Source mode.");
});

test("normalizes only GFM-confirmed bare HTTP(S) URLs with exact UTF-16 changes", () => {
  const source = "😀 https://one.test/a, [two](https://two.test) <https://three.test> https://四.test/路.";
  const result = normalizeBareUrls(source);
  const first = source.indexOf("https://one.test/a");
  const second = source.indexOf("https://四.test/路");
  assertEquals(result.markdown, "😀 [https://one.test/a](https://one.test/a), [two](https://two.test) <https://three.test> [https://四.test/路](https://四.test/路).");
  assertEquals(result.changeSet?.changes, [
    { from: first, to: first + "https://one.test/a".length, insertedLength: "[https://one.test/a](https://one.test/a)".length },
    { from: second, to: second + "https://四.test/路".length, insertedLength: "[https://四.test/路](https://四.test/路)".length },
  ]);
  assertEquals(result.changeSet?.oldLength, source.length);
  assertEquals(result.changeSet?.newLength, result.markdown.length);
});

test("normalizer leaves code, HTML, existing links, and autolinks untouched", () => {
  const source = [
    "`https://inline.test`",
    "    https://indented.test",
    "```md",
    "https://fenced.test",
    "```",
    "<!-- https://comment.test -->",
    "<div>https://html.test</div>",
    "",
    "outside https://visible.test!",
  ].join("\n");
  const result = normalizeBareUrls(source);
  assertEquals(result.markdown, source.replace("https://visible.test", "[https://visible.test](https://visible.test)"));
  assertEquals(result.changeSet?.changes.length, 1);
});

test("normalizer escapes URL Markdown punctuation without changing the source URL", () => {
  const source = "https://x.test/a]b https://x.test/a(b)";
  const result = normalizeBareUrls(source);
  assertEquals(result.markdown, "[https://x.test/a\\]b](https://x.test/a]b) [https://x.test/a(b)](https://x.test/a\\(b\\))");
  assertEquals(result.changeSet?.changes, [
    { from: 0, to: "https://x.test/a]b".length, insertedLength: "[https://x.test/a\\]b](https://x.test/a]b)".length },
    { from: "https://x.test/a]b ".length, to: source.length, insertedLength: "[https://x.test/a(b)](https://x.test/a\\(b\\))".length },
  ]);
});

test("normalizer preserves every terminal line-ending suffix", () => {
  for (const suffix of ["", "\n", "\n\n", "\r\n", "\r\n\r\n"]) {
    const source = `https://suffix.test${suffix}`;
    const result = normalizeBareUrls(source);
    assertEquals(result.markdown, `[https://suffix.test](https://suffix.test)${suffix}`);
    if (suffix) assertEquals(result.markdown.slice(-suffix.length), suffix);
  }
});

test("Writing enable attempts require the exact proof target and one document generation", () => {
  let state = createWritingEnableAttemptState();
  state = armWritingEnableAttempt(state, "target", 4, true);
  assertEquals(state.pending, { id: 1, expectedCanonicalText: "target", documentGeneration: 4 });

  state = observeWritingCanonical(state, {
    previousCanonicalText: "previous",
    currentCanonicalText: "target",
    documentGeneration: 5,
    initialized: false,
  });
  assertEquals(state.pending, {
    id: 1,
    expectedCanonicalText: "target",
    documentGeneration: 4,
    committedGeneration: 5,
  });

  let outcome = observeWritingCapability(state, {
    editable: true,
    proofSource: "target",
    currentCanonicalText: "target",
    documentGeneration: 5,
  });
  assertEquals(outcome.enableWriting, true);
  assertEquals(outcome.state.pending, undefined);
  outcome = observeWritingCapability(outcome.state, {
    editable: true,
    proofSource: "target",
    currentCanonicalText: "target",
    documentGeneration: 5,
  });
  assertEquals(outcome.enableWriting, false);

  state = armWritingEnableAttempt(outcome.state, "target", 5, true);
  outcome = observeWritingCapability(state, {
    editable: false,
    proofSource: "target",
    currentCanonicalText: "target",
    documentGeneration: 5,
  });
  assertEquals(outcome.enableWriting, false);
  outcome = observeWritingCapability(outcome.state, {
    editable: true,
    proofSource: "target",
    currentCanonicalText: "target",
    documentGeneration: 5,
  });
  assertEquals(outcome.enableWriting, false);

  state = armWritingEnableAttempt(outcome.state, "target", 5, true);
  state = observeWritingCanonical(state, {
    previousCanonicalText: "target",
    currentCanonicalText: "changed",
    documentGeneration: 5,
    initialized: false,
  });
  assertEquals(state.pending, undefined);

  state = armWritingEnableAttempt(state, "target", 5, true);
  state = observeWritingCanonical(state, {
    previousCanonicalText: "previous",
    currentCanonicalText: "target",
    documentGeneration: 6,
    initialized: true,
  });
  assertEquals(state.pending, undefined);

  state = armWritingEnableAttempt(state, "target", 5, false);
  assertEquals(state.pending, undefined);
});

test("empty Writing notes allow only LF-safe initial materialization", () => {
  assertEquals(assessWritingMutation("", "x\n", "user").editable, true);
  assertEquals(assessWritingMutation("", "a\nb\n", "user").editable, true);
  assertEquals(assessWritingMutation("", "+ item\n", "user").editable, false);
  assertEquals(assessWritingMutation("", "x\r\n", "user").editable, false);
  assertEquals(assessWritingMutation("x", "xy\n", "user").editable, false);
});

test("Writing exposes link command membership and local Mod-k recognition", () => {
  assert(WRITING_COMMANDS.includes("link"), "link must be available to Writing command consumers");
  assertEquals(writingCommandPlan("link"), { kind: "link", target: "selection-or-stored-mark" });
  assert(isWritingLinkShortcut({ key: "k", ctrlKey: true, metaKey: false }));
  assert(isWritingLinkShortcut({ key: "K", ctrlKey: false, metaKey: true }));
  assert(!isWritingLinkShortcut({ key: "k", ctrlKey: false, metaKey: false }));
});

test("Writing Enter removes only non-code boundary whitespace", () => {
  assertEquals(writingEnterBoundaryWhitespace("paragraph ", "paragraph"), " ");
  assertEquals(writingEnterBoundaryWhitespace("paragraph\t ", "paragraph"), "\t ");
  assertEquals(writingEnterBoundaryWhitespace("paragraph", "paragraph"), "");
  assertEquals(writingEnterBoundaryWhitespace("code  ", "code_block"), "");
  assertEquals(writingEnterBoundaryWhitespace("code\t", "fence"), "");
});

test("toolbar/history mutations use the same canonical save notification path", () => {
  const document = new CanonicalDocument("one");
  const saved: string[] = [];
  const apply = (mutation: () => boolean) => { if (mutation()) saved.push(document.text); };
  apply(() => document.applyLocal("two"));
  apply(() => document.undo());
  apply(() => document.redo());
  assertEquals(saved, ["two", "one", "two"]);
});

test("mindmap projection preserves ordinary Markdown and heading-local task placement", () => {
  const source = [
    "# First",
    "ordinary paragraph",
    "- [ ] first task",
    "## Second",
    "ordinary **Markdown**",
    "- [x] completed",
    "- [ ] second task",
  ].join("\n");
  assertEquals(projectMindmapMarkdown(source, "all"), source);
  assertEquals(projectMindmapMarkdown(source, "open"), source.replace("- [x] completed\n", ""));
  assertEquals(projectMindmapMarkdown(source, "hide"), source.replace("- [ ] first task\n", "").replace("- [x] completed\n", "").replace("- [ ] second task", ""));
});

test("open mindmap filtering retains an open child of a completed parent", () => {
  const source = "- [x] completed parent\n  - [ ] open child\n- [ ] sibling\n";
  assertEquals(projectMindmapMarkdown(source, "open"), "  - [ ] open child\n- [ ] sibling\n");
  assertEquals(projectMindmapMarkdown(source, "hide"), "");
});

test("analysis defines heading subtree boundaries and source-anchor lookup", () => {
  const source = [
    "# A",
    "intro",
    "## B",
    "- [ ] open in B",
    "### C",
    "- [x] completed in C",
    "## D",
    "- [ ] open in D",
  ].join("\n");
  const analysis = analyzeMarkdown(source);
  const b = analysis.sections.find((section) => section.text === "B");
  const d = analysis.sections.find((section) => section.text === "D");
  assert(b && d);
  assertEquals(source.slice(b.from, b.to), [
    "## B",
    "- [ ] open in B",
    "### C",
    "- [x] completed in C",
    "",
  ].join("\n"));
  assertEquals(b.to, d.from);
  assertEquals(sectionAt(analysis, source.indexOf("- [ ] open in B"))?.anchor, b.anchor);
  assertEquals(sectionAt(analysis, source.indexOf("### C"))?.text, "C");
  assertEquals(sectionByAnchor(analysis, b.anchor)?.text, "B");
});

test("mindmap scope slices before applying task filters and keeps canonical unchanged", () => {
  const source = [
    "## Duplicate",
    "- [x] first completed",
    "## Duplicate",
    "- [ ] second open",
  ].join("\n");
  const document = new CanonicalDocument(source);
  const sections = analyzeMarkdown(source).sections;
  const second = sections[1];
  assert(second);
  const projected = projectMindmapMarkdown(source, "open", second);
  assertEquals(projected, "## Duplicate\n- [ ] second open");
  assertEquals(projectMindmapMarkdown(source, "all", sections[0]), "## Duplicate\n- [x] first completed\n");
  assertEquals(document.text, source);
  assertEquals(sectionByAnchor(source, second.anchor)?.from, second.from);
});

test("source cursor selects the analysis subtree and its anchor remaps after edits above it", () => {
  const source = "# A\nintro\n## B\nbody\n";
  const anchor = sectionAnchorAt(source, source.indexOf("body"));
  assertEquals(anchor, source.indexOf("## B"));

  const edited = "new intro\n" + source;
  const remapped = remapSourceOffset(source, edited, anchor!);
  assertEquals(remapped, edited.indexOf("## B"));
  assertEquals(sectionAt(edited, remapped)?.text, "B");
  const atAnchor = "## " + source;
  const shiftedAnchor = remapSourceOffset(source, atAnchor, anchor!);
  assertEquals(shiftedAnchor, atAnchor.indexOf("## B"));
  const insertedAtAnchor = source.slice(0, anchor!) + "intro\n" + source.slice(anchor!);
  assertEquals(remapSourceOffset(source, insertedAtAnchor, anchor!), anchor! + "intro\n".length);
  assertEquals(sectionAnchorAt(edited, 0), undefined);
});

test("multi-range task edits preserve the selected B section and current-section projection", () => {
  const source = "# A\n- [x] A task\n## B\n- [ ] B task\n# C\n- [x] C task\n";
  const selected = analyzeMarkdown(source).sections.find((section) => section.text === "B");
  assert(selected);
  const result = uncheckAll(source);
  assert(result.changeSet && result.changeSet.changes.length === 2, "task batch must publish two exact ranges");
  const document = new CanonicalDocument(source);
  let transition: Parameters<NonNullable<Parameters<typeof document.subscribe>[0]>>[1];
  document.subscribe((_state, next) => { transition = next; });
  assert(document.applyLocal(result.markdown, result.changeSet));
  const anchor = reconcileSectionAnchor(document.text, transition?.changeSet, selected.anchor);
  assert(anchor !== undefined, "B anchor must remain mappable");
  const next = analyzeMarkdown(document.text).sectionByAnchor(anchor);
  assert(next);
  assertEquals(projectMindmapMarkdown(document.text, "all", next), document.text.slice(next.from, next.to));
  assertEquals(next.text, "B");
});

test("duplicate headings preserve the selected exact heading through multi-range edits", () => {
  const source = "# Root\n- [x] before\n## Dup\n- [ ] first\n## Dup\n- [ ] second\n# Tail\n- [x] after\n";
  const sections = analyzeMarkdown(source).sections.filter((section) => section.text === "Dup");
  assertEquals(sections.length, 2);
  const result = uncheckAll(source);
  const document = new CanonicalDocument(source);
  let transition: Parameters<NonNullable<Parameters<typeof document.subscribe>[0]>>[1];
  document.subscribe((_state, next) => { transition = next; });
  assert(document.applyLocal(result.markdown, result.changeSet));
  const anchor = reconcileSectionAnchor(document.text, transition?.changeSet, sections[1].anchor);
  assert(anchor !== undefined);
  assertEquals(analyzeMarkdown(document.text).sectionByAnchor(anchor)?.text, "Dup");
  assertEquals(analyzeMarkdown(document.text).sections.filter((section) => section.text === "Dup")[1].anchor, anchor);
});

test("Source Replace All exact multiple matches around B preserves its source anchor", () => {
  const source = "# A\nneedle\n## B\nneedle\n# C\nneedle\n";
  const matches: number[] = [];
  for (let from = source.indexOf("needle"); from >= 0; from = source.indexOf("needle", from + 1)) matches.push(from);
  const next = source.replaceAll("needle", "replaced");
  const changeSet = createTextChangeSet(source.length, next.length, matches.map((from) => ({ from, to: from + 6, insertedLength: 8 })));
  assert(changeSet);
  const selected = analyzeMarkdown(source).sections.find((section) => section.text === "B");
  assert(selected);
  const document = new CanonicalDocument(source);
  assert(document.applyLocal(next, changeSet));
  assertEquals(reconcileSectionAnchor(next, changeSet, selected.anchor), next.indexOf("## B"));
});

test("deleting the selected heading clears the section instead of selecting its successor", () => {
  const source = "# A\n## B\nB body\n## C\nC body\n";
  const selected = analyzeMarkdown(source).sections.find((section) => section.text === "B");
  assert(selected);
  const headingEnd = source.indexOf("\n", selected.from) + 1;
  const next = source.slice(0, selected.from) + source.slice(headingEnd);
  const changeSet = createTextChangeSet(source.length, next.length, [{ from: selected.from, to: headingEnd, insertedLength: 0 }]);
  assert(changeSet);
  const document = new CanonicalDocument(source);
  assert(document.applyLocal(next, changeSet));
  assertEquals(mapTextPosition(changeSet, selected.anchor), undefined);
  assertEquals(reconcileSectionAnchor(next, changeSet, selected.anchor), undefined);
  assert(analyzeMarkdown(next).sections.some((section) => section.text === "C"), "successor remains in the document");
});

test("insertion at a selected heading anchor follows the original heading", () => {
  const source = "# A\n## B\nB body\n";
  const selected = analyzeMarkdown(source).sections.find((section) => section.text === "B");
  assert(selected);
  const inserted = "intro\n";
  const next = source.slice(0, selected.anchor) + inserted + source.slice(selected.anchor);
  const changeSet = createTextChangeSet(source.length, next.length, [{ from: selected.anchor, to: selected.anchor, insertedLength: inserted.length }]);
  assert(changeSet);
  const mapped = reconcileSectionAnchor(next, changeSet, selected.anchor);
  assertEquals(mapped, selected.anchor + inserted.length);
  assertEquals(analyzeMarkdown(next).sectionByAnchor(mapped!)?.text, "B");
});

test("undo and redo of a multi-range mutation preserve B selection", () => {
  const source = "# A\n- [x] A task\n## B\nB body\n# C\n- [x] C task\n";
  const selected = analyzeMarkdown(source).sections.find((section) => section.text === "B");
  assert(selected);
  const result = uncheckAll(source);
  const document = new CanonicalDocument(source);
  const transitions: Array<{ text: string; changeSet?: typeof result.changeSet }> = [];
  document.subscribe((state, transition) => { if (transition?.kind !== undefined) transitions.push({ text: state.text, changeSet: transition.changeSet }); });
  assert(document.applyLocal(result.markdown, result.changeSet));
  const applied = transitions.at(-1)!;
  assertEquals(reconcileSectionAnchor(applied.text, applied.changeSet, selected.anchor), analyzeMarkdown(applied.text).sections.find((section) => section.text === "B")?.anchor);
  assert(document.undo());
  const undone = transitions.at(-1)!;
  assertEquals(reconcileSectionAnchor(undone.text, undone.changeSet, selected.anchor), selected.anchor);
  assert(document.redo());
  const redone = transitions.at(-1)!;
  assertEquals(reconcileSectionAnchor(redone.text, redone.changeSet, selected.anchor), analyzeMarkdown(redone.text).sections.find((section) => section.text === "B")?.anchor);
});

test("opaque canonical updates clear the selected section", () => {
  const source = "# A\n## B\nB body\n";
  const selected = analyzeMarkdown(source).sections.find((section) => section.text === "B");
  assert(selected);
  const document = new CanonicalDocument(source);
  assert(document.applyLocal("# A\n## B\nchanged\n"));
  assertEquals(reconcileSectionAnchor(document.text, undefined, selected.anchor), undefined);
});

test("isMindmapSuitable correctly detects structured vs unstructured markdown", () => {
  assert(!isMindmapSuitable(""));
  assert(!isMindmapSuitable("   \n\n  "));
  assert(!isMindmapSuitable("This is a simple paragraph with no headings or lists."));
  assert(!isMindmapSuitable("Line one of thought.\nLine two of thought without bullet points."));

  assert(isMindmapSuitable("# Title\nSome content"));
  assert(isMindmapSuitable("## Subheading\nParagraph"));
  assert(isMindmapSuitable("- [ ] Buy groceries"));
  assert(isMindmapSuitable("- [x] Done task"));
  assert(isMindmapSuitable("- Bullet item 1\n- Bullet item 2"));
  assert(isMindmapSuitable("* Star item"));
  assert(isMindmapSuitable("1. First numbered item\n2. Second numbered item"));
});

test("section and headingPath batch task operations correctly mutate target groups", () => {
  const source = `# Section 1
- [ ] Task 1.1
- [x] Task 1.2
- [ ] Task 1.3

# Section 2
- [ ] Task 2.1
- [x] Task 2.2
`;

  const analysis = analyzeMarkdown(source);
  const sec1 = analysis.sections[0];
  const sec2 = analysis.sections[1];
  assert(sec1 && sec2);

  // 1. checkAllInSection on Section 1
  const checkSec1 = checkAllInSection(source, sec1.anchor);
  assert(checkSec1.changed);
  assertEquals(checkSec1.markdown, `# Section 1
- [x] Task 1.1
- [x] Task 1.2
- [x] Task 1.3

# Section 2
- [ ] Task 2.1
- [x] Task 2.2
`);

  // 2. uncheckAllInSection on Section 1
  const uncheckSec1 = uncheckAllInSection(checkSec1.markdown, sec1.anchor);
  assert(uncheckSec1.changed);
  assertEquals(uncheckSec1.markdown, `# Section 1
- [ ] Task 1.1
- [ ] Task 1.2
- [ ] Task 1.3

# Section 2
- [ ] Task 2.1
- [x] Task 2.2
`);

  // 3. deleteCompletedInSection on Section 2
  const deleteSec2 = deleteCompletedInSection(source, sec2.anchor);
  assert(deleteSec2.changed);
  assertEquals(deleteSec2.markdown, `# Section 1
- [ ] Task 1.1
- [x] Task 1.2
- [ ] Task 1.3

# Section 2
- [ ] Task 2.1
`);

  // 4. uncheckAllInHeadingPath
  const uncheckPath = uncheckAllInHeadingPath(source, ["Section 2"]);
  assert(uncheckPath.changed);
  assertEquals(uncheckPath.markdown, `# Section 1
- [ ] Task 1.1
- [x] Task 1.2
- [ ] Task 1.3

# Section 2
- [ ] Task 2.1
- [ ] Task 2.2
`);

  // 5. deleteCompletedInHeadingPath
  const deletePath = deleteCompletedInHeadingPath(source, ["Section 1"]);
  assert(deletePath.changed);
  assertEquals(deletePath.markdown, `# Section 1
- [ ] Task 1.1
- [ ] Task 1.3

# Section 2
- [ ] Task 2.1
- [x] Task 2.2
`);

  // 6. groupTasksByHeading
  const groups = groupTasksByHeading(analysis.tasks.filter((t) => t.checked));
  assertEquals(groups.length, 2);
  assertEquals(groups[0].title, "Section 1");
  assertEquals(groups[0].tasks.length, 1);
  assertEquals(groups[1].title, "Section 2");
  assertEquals(groups[1].tasks.length, 1);
});

test("CanonicalDocument - auto-merges non-overlapping remote update when dirty", () => {
  const doc = new CanonicalDocument("# Header\n\nSection A\n\nSection B\n");
  doc.applyLocal("# Header\n\nSection A (local edit)\n\nSection B\n");
  assertEquals(doc.dirty, true);

  const status = doc.receiveRemote("# Header\n\nSection A\n\nSection B (remote edit)\n");
  assertEquals(status, "merged");
  assertEquals(doc.dirty, true);
  assertEquals(doc.pendingRemote, undefined);
  assertEquals(doc.text, "# Header\n\nSection A (local edit)\n\nSection B (remote edit)\n");
});

test("CanonicalDocument - flags conflict on overlapping remote update when dirty", () => {
  const doc = new CanonicalDocument("# Header\n\nSection A\n");
  doc.applyLocal("# Header\n\nSection A (local)\n");
  assertEquals(doc.dirty, true);

  const status = doc.receiveRemote("# Header\n\nSection A (remote)\n");
  assertEquals(status, "conflicted");
  assertEquals(doc.pendingRemote, "# Header\n\nSection A (remote)\n");
  assertEquals(doc.text, "# Header\n\nSection A (local)\n");
});

test("CanonicalDocument - clears stale pendingRemote when a newer remote merges cleanly (issue #2)", () => {
  const doc = new CanonicalDocument("a\nb");
  const snapshots: DocumentState[] = [];
  doc.subscribe((state) => snapshots.push(state));

  assertEquals(doc.applyLocal("L\nb"), true);
  assertEquals(doc.receiveRemote("R1\nb"), "conflicted");
  assertEquals(doc.pendingRemote, "R1\nb");
  assertEquals(doc.getBaseText(), "a\nb");

  assertEquals(doc.receiveRemote("a\nR2"), "merged");
  assertEquals(doc.text, "L\nR2");
  assertEquals(doc.pendingRemote, undefined);
  assertEquals(doc.getBaseText(), "a\nR2");
  assertEquals(doc.dirty, true);

  const latest = snapshots[snapshots.length - 1];
  assertEquals(latest.text, "L\nR2");
  assertEquals(latest.pendingRemote, undefined);

  assertEquals(doc.resolveRemote("accept-remote"), false);
  assertEquals(doc.text, "L\nR2");
});

test("CanonicalDocument - clears stale pendingRemote when latest remote matches local text (issue #2)", () => {
  const doc = new CanonicalDocument("a\nb");
  const snapshots: DocumentState[] = [];
  doc.subscribe((state) => snapshots.push(state));

  assertEquals(doc.applyLocal("L\nb"), true);
  assertEquals(doc.receiveRemote("R1\nb"), "conflicted");
  assertEquals(doc.pendingRemote, "R1\nb");

  assertEquals(doc.receiveRemote("L\nb"), "initialized");
  assertEquals(doc.text, "L\nb");
  assertEquals(doc.pendingRemote, undefined);
  assertEquals(doc.getBaseText(), "L\nb");

  const latest = snapshots[snapshots.length - 1];
  assertEquals(latest.pendingRemote, undefined);

  assertEquals(doc.resolveRemote("accept-remote"), false);
  assertEquals(doc.text, "L\nb");
});

test("CanonicalDocument - clears stale pendingRemote when merge yields unchanged local text (issue #2)", () => {
  const doc = new CanonicalDocument("a\nb");
  const snapshots: DocumentState[] = [];
  doc.subscribe((state) => snapshots.push(state));

  assertEquals(doc.applyLocal("L\nb"), true);
  assertEquals(doc.receiveRemote("R1\nb"), "conflicted");
  assertEquals(doc.pendingRemote, "R1\nb");

  assertEquals(doc.receiveRemote("a\nb"), "merged");
  assertEquals(doc.text, "L\nb");
  assertEquals(doc.pendingRemote, undefined);
  assertEquals(doc.getBaseText(), "a\nb");

  const latest = snapshots[snapshots.length - 1];
  assertEquals(latest.pendingRemote, undefined);
});

test("CanonicalDocument - keeps the latest remote pending while locked and reconciles clean re-merge on unlock (issue #2, #3)", () => {
  const doc = new CanonicalDocument("a\nb");
  assertEquals(doc.applyLocal("L\nb"), true);
  assertEquals(doc.receiveRemote("R1\nb"), "conflicted");

  doc.setLocked(true);
  assertEquals(doc.receiveRemote("a\nR2"), "conflicted");
  assertEquals(doc.pendingRemote, "a\nR2");
  assertEquals(doc.text, "L\nb");
  assertEquals(doc.getBaseText(), "a\nb");
  assertEquals(doc.resolveRemote("accept-remote"), false);
  assertEquals(doc.resolveRemote("keep-local"), false);
  assertEquals(doc.text, "L\nb");
  assertEquals(doc.pendingRemote, "a\nR2");

  doc.setLocked(false);
  assertEquals(doc.text, "L\nR2");
  assertEquals(doc.pendingRemote, undefined);
  assertEquals(doc.getBaseText(), "a\nR2");
  assertEquals(doc.dirty, true);
});

test("CanonicalDocument - keeps a clean remote merge pending while the document is locked", () => {
  const doc = new CanonicalDocument("a\nb");
  assertEquals(doc.applyLocal("L\nb"), true);

  doc.setLocked(true);
  assertEquals(doc.receiveRemote("a\nR2"), "conflicted");
  assertEquals(doc.pendingRemote, "a\nR2");
  assertEquals(doc.text, "L\nb");
  assertEquals(doc.getBaseText(), "a\nb");
  assertEquals(doc.dirty, true);
});

test("CanonicalDocument - lock, receive clean remote update, unlock, and edit again preserves both L and R2 (issue #3)", () => {
  const doc = new CanonicalDocument("a\nb");
  assertEquals(doc.applyLocal("L\nb"), true);
  doc.setLocked(true);

  assertEquals(doc.applyLocal("X\nb"), false);
  assertEquals(doc.undo(), false);
  assertEquals(doc.receiveRemote("a\nR2"), "conflicted");
  assertEquals(doc.getBaseText(), "a\nb");
  assertEquals(doc.text, "L\nb");
  assertEquals(doc.pendingRemote, "a\nR2");
  assertEquals(doc.resolveRemote("keep-local"), false);
  assertEquals(doc.resolveRemote("accept-remote"), false);

  doc.setLocked(false);
  assertEquals(doc.text, "L\nR2");
  assertEquals(doc.getBaseText(), "a\nR2");
  assertEquals(doc.pendingRemote, undefined);
  assertEquals(doc.dirty, true);

  assertEquals(doc.applyLocalIfCurrent(doc.token, "L\nR2\nL3"), true);
  assertEquals(doc.text, "L\nR2\nL3");
});

test("CanonicalDocument - genuine conflict received while locked stays conflicted on unlock until resolved (issue #3)", () => {
  const doc = new CanonicalDocument("a\nb");
  assertEquals(doc.applyLocal("L\nb"), true);
  doc.setLocked(true);

  assertEquals(doc.receiveRemote("R1\nb"), "conflicted");
  assertEquals(doc.pendingRemote, "R1\nb");
  assertEquals(doc.text, "L\nb");
  assertEquals(doc.getBaseText(), "a\nb");

  doc.setLocked(false);
  assertEquals(doc.pendingRemote, "R1\nb");
  assertEquals(doc.text, "L\nb");
  assertEquals(doc.getBaseText(), "a\nb");

  assertEquals(doc.resolveRemote("accept-remote"), true);
  assertEquals(doc.text, "R1\nb");
  assertEquals(doc.pendingRemote, undefined);
  assertEquals(doc.dirty, false);
});

test("CanonicalDocument - enforces MAX_HISTORY_ENTRIES by evicting oldest entries (issue #6)", () => {
  const initial = "# Title\n";
  const doc = new CanonicalDocument(initial);
  const snapshots: string[] = [initial];
  const totalEdits = MAX_HISTORY_ENTRIES + 25;
  for (let index = 0; index < totalEdits; index += 1) {
    const next = `${snapshots[snapshots.length - 1]}line-${index}\n`;
    assertEquals(doc.applyLocal(next), true);
    snapshots.push(next);
  }

  let undoCount = 0;
  while (doc.undo()) {
    undoCount += 1;
    assertEquals(doc.text, snapshots[totalEdits - undoCount]);
  }
  assertEquals(undoCount, MAX_HISTORY_ENTRIES);
  assertEquals(doc.text, snapshots[totalEdits - MAX_HISTORY_ENTRIES]);
  assertEquals(doc.undo(), false);

  for (let index = 0; index < MAX_HISTORY_ENTRIES; index += 1) {
    assertEquals(doc.redo(), true);
  }
  assertEquals(doc.redo(), false);
  assertEquals(doc.text, snapshots[totalEdits]);
});

test("CanonicalDocument - enforces MAX_HISTORY_CHARS across large pastes (issue #6)", () => {
  const doc = new CanonicalDocument("start\n");
  const chunk = "x".repeat(256 * 1024);
  const snapshots: string[] = ["start\n"];
  const totalPastes = 12; // 12 * 256 KiB = 3 MiB > MAX_HISTORY_CHARS (2 MiB)
  for (let index = 0; index < totalPastes; index += 1) {
    const next = `${snapshots[snapshots.length - 1]}${index}:${chunk}\n`;
    assertEquals(doc.applyLocal(next), true);
    snapshots.push(next);
  }

  let undoCount = 0;
  while (doc.undo()) {
    undoCount += 1;
    assertEquals(doc.text, snapshots[totalPastes - undoCount]);
  }
  assert(undoCount > 0 && undoCount < totalPastes, "character budget must evict oldest large pastes");
  assertEquals(doc.text, snapshots[totalPastes - undoCount]);

  let redoCount = 0;
  while (doc.redo()) {
    redoCount += 1;
  }
  assertEquals(redoCount, undoCount);
  assertEquals(doc.text, snapshots[totalPastes]);
});

test("CanonicalDocument - single oversized edit remains undoable until a newer edit pushes it out (issue #6)", () => {
  const doc = new CanonicalDocument("seed");
  assertEquals(doc.applyLocal("seed+small"), true);
  const huge = "H".repeat(MAX_HISTORY_CHARS + 1024);
  assertEquals(doc.applyLocal(huge), true);

  // The earlier small edit was evicted because the huge entry exceeds MAX_HISTORY_CHARS,
  // but the huge edit itself stays as the sole undoable entry.
  assertEquals(doc.undo(), true);
  assertEquals(doc.text, "seed+small");
  assertEquals(doc.undo(), false);
  assertEquals(doc.redo(), true);
  assertEquals(doc.text, huge);

  // Once a newer edit arrives, the huge entry is evicted when budget is exceeded.
  assertEquals(doc.applyLocal(`${huge}!`), true);
  assertEquals(doc.undo(), true);
  assertEquals(doc.text, huge);
  assertEquals(doc.undo(), false);
});

test("CanonicalDocument - delta history reconstructs edge cases accurately (issue #6)", () => {
  const cases: Array<[string, string]> = [
    ["", "hello"],
    ["hello", ""],
    ["abcdef", "abXYef"],
    ["aaaaaa", "aaa"],
    ["aaa", "aaaaaa"],
    ["line1\r\nline2\r\n", "line1\r\nupdated\r\nline2\r\n"],
    ["emoji 😀😄 end", "emoji 😀😁 end"],
  ];
  for (const [from, to] of cases) {
    const doc = new CanonicalDocument(from);
    assertEquals(doc.applyLocal(to), true);
    assertEquals(doc.text, to);
    assertEquals(doc.undo(), true);
    assertEquals(doc.text, from);
    assertEquals(doc.redo(), true);
    assertEquals(doc.text, to);
  }
});

test("CanonicalDocument - preserves changeSet and inverseChangeSet mapping across undo, redo, new edit, and eviction (issue #6)", () => {
  const base = "# A\n## B\nbody\n";
  const doc = new CanonicalDocument(base);
  const transitions: Array<{ kind: string; changeSet?: ReturnType<typeof createTextChangeSet> }> = [];
  doc.subscribe((_state, transition) => {
    if (transition) transitions.push({ kind: transition.kind, changeSet: transition.changeSet });
  });

  let bAnchor = analyzeMarkdown(doc.text).sections.find((s) => s.text === "B")!.anchor;
  for (let index = 0; index < MAX_HISTORY_ENTRIES + 10; index += 1) {
    const prefix = `p${index}\n`;
    const next = prefix + doc.text;
    const changeSet = createTextChangeSet(doc.text.length, next.length, [{ from: 0, to: 0, insertedLength: prefix.length }])!;
    assertEquals(doc.applyLocal(next, changeSet), true);
    bAnchor = reconcileSectionAnchor(doc.text, transitions.at(-1)?.changeSet, bAnchor)!;
    assertEquals(analyzeMarkdown(doc.text).sectionByAnchor(bAnchor)?.text, "B");
  }

  // Undo twice and verify inverseChangeSet keeps B anchor exact.
  for (let step = 0; step < 2; step += 1) {
    assertEquals(doc.undo(), true);
    bAnchor = reconcileSectionAnchor(doc.text, transitions.at(-1)?.changeSet, bAnchor)!;
    assertEquals(analyzeMarkdown(doc.text).sectionByAnchor(bAnchor)?.text, "B");
  }

  // Redo once and verify forward changeSet keeps B anchor exact.
  assertEquals(doc.redo(), true);
  bAnchor = reconcileSectionAnchor(doc.text, transitions.at(-1)?.changeSet, bAnchor)!;
  assertEquals(analyzeMarkdown(doc.text).sectionByAnchor(bAnchor)?.text, "B");

  // New edit after undo clears redoStack and preserves exact mapping.
  const tailInsert = "branch\n";
  const branched = tailInsert + doc.text;
  const branchChangeSet = createTextChangeSet(doc.text.length, branched.length, [{ from: 0, to: 0, insertedLength: tailInsert.length }])!;
  assertEquals(doc.applyLocal(branched, branchChangeSet), true);
  assertEquals(doc.redo(), false);
  bAnchor = reconcileSectionAnchor(doc.text, transitions.at(-1)?.changeSet, bAnchor)!;
  assertEquals(analyzeMarkdown(doc.text).sectionByAnchor(bAnchor)?.text, "B");
});

test("DocumentAnalysisCache - active, focused, collapsed outline, and render share one analysis per document version (issue #5)", () => {
  let analyzeCalls = 0;
  const cache = new DocumentAnalysisCache((markdown) => {
    analyzeCalls += 1;
    return analyzeMarkdown(markdown);
  });

  const initial = "# Active\n## Child\n- [ ] task 1\n# Focused\n## Collapsed Child\nbody\n";
  const doc = new CanonicalDocument(initial);
  const initialAnalysis = cache.getForDocument(doc, doc.snapshot());
  assertEquals(analyzeCalls, 1);

  let activeAnchor: number | undefined = initialAnalysis.sections.find((s) => s.text === "Active")!.anchor;
  let focusedAnchor: number | undefined = initialAnalysis.sections.find((s) => s.text === "Focused")!.anchor;
  let collapsedOutline = new Set<number>([
    initialAnalysis.sections.find((s) => s.text === "Child")!.anchor,
    initialAnalysis.sections.find((s) => s.text === "Collapsed Child")!.anchor,
  ]);

  let previousText = doc.text;
  let renderAnalysis = initialAnalysis;
  let lastReconcileAnalysis = initialAnalysis;

  const unsubscribe = doc.subscribe((next, transition) => {
    if (previousText !== next.text) {
      const changeSet = transition?.changeSet;
      const nextVersion = {
        instanceId: doc.token.instanceId,
        revision: doc.token.revision,
        resetGeneration: next.resetGeneration,
        text: next.text,
      };
      let nextAnalysis: ReturnType<typeof analyzeMarkdown> | undefined;
      const getNextAnalysis = () => {
        nextAnalysis ??= cache.get(nextVersion);
        return nextAnalysis;
      };
      activeAnchor = activeAnchor === undefined || changeSet === undefined
        ? undefined
        : reconcileSectionAnchor(next.text, changeSet, activeAnchor, getNextAnalysis());
      focusedAnchor = focusedAnchor === undefined || changeSet === undefined
        ? undefined
        : reconcileSectionAnchor(next.text, changeSet, focusedAnchor, getNextAnalysis());
      collapsedOutline = changeSet === undefined || collapsedOutline.size === 0
        ? (collapsedOutline.size === 0 ? collapsedOutline : new Set())
        : reconcileOutlineAnchors(collapsedOutline, changeSet, getNextAnalysis());
      if (nextAnalysis) lastReconcileAnalysis = nextAnalysis;
    }
    previousText = next.text;
    renderAnalysis = cache.getForDocument(doc, next);
  });

  // Initial subscribe callback runs on unchanged version -> 0 extra parses.
  assertEquals(analyzeCalls, 1);
  assert(renderAnalysis === initialAnalysis, "same version must reuse initial analysis reference");

  // Edit with TextChangeSet: active + focused + collapsed outline + render share 1 parse.
  const callsBeforeEdit = analyzeCalls;
  const prefix = "Intro\n";
  const edited = prefix + doc.text;
  const editChangeSet = createTextChangeSet(doc.text.length, edited.length, [
    { from: 0, to: 0, insertedLength: prefix.length },
  ])!;
  assertEquals(doc.applyLocal(edited, editChangeSet), true);
  assertEquals(analyzeCalls - callsBeforeEdit, 1);
  assert(renderAnalysis === lastReconcileAnalysis, "render and reconciliation must share the exact same MarkdownAnalysis instance");
  assertEquals(activeAnchor, edited.indexOf("# Active"));
  assertEquals(focusedAnchor, edited.indexOf("# Focused"));
  assertEquals([...collapsedOutline], [edited.indexOf("## Child"), edited.indexOf("## Collapsed Child")]);

  // Same-version metadata/state notifications (lock/unlock/markSaved) perform 0 additional parses.
  doc.setLocked(true);
  doc.setLocked(false);
  doc.markSaved(doc.text);
  assertEquals(analyzeCalls - callsBeforeEdit, 1);
  assert(cache.getForDocument(doc, doc.snapshot()) === renderAnalysis);

  unsubscribe();
});

test("DocumentAnalysisCache - note switch, remote reset, undo, redo, instance switch, and clear never reuse stale results (issue #5)", () => {
  let analyzeCalls = 0;
  const cache = new DocumentAnalysisCache((markdown) => {
    analyzeCalls += 1;
    return analyzeMarkdown(markdown);
  });

  const doc = new CanonicalDocument("# One\nbody\n");
  const a0 = cache.getForDocument(doc, doc.snapshot());
  assertEquals(analyzeCalls, 1);
  assertEquals(a0.headings.map((h) => h.text), ["One"]);

  // Edit, then undo and redo -> each transition invalidates cache via revision.
  const afterEdit = "# One\n## Two\nbody\n";
  const editChangeSet = createTextChangeSet(doc.text.length, afterEdit.length, [
    { from: "# One\n".length, to: "# One\n".length, insertedLength: "## Two\n".length },
  ])!;
  assertEquals(doc.applyLocal(afterEdit, editChangeSet), true);
  const a1 = cache.getForDocument(doc, doc.snapshot());
  assertEquals(analyzeCalls, 2);
  assertEquals(a1.headings.map((h) => h.text), ["One", "Two"]);

  assertEquals(doc.undo(), true);
  const aUndo = cache.getForDocument(doc, doc.snapshot());
  assertEquals(analyzeCalls, 3);
  assert(aUndo !== a1 && aUndo !== a0, "undo must produce fresh analysis for the new revision");
  assertEquals(aUndo.headings.map((h) => h.text), ["One"]);

  assertEquals(doc.redo(), true);
  const aRedo = cache.getForDocument(doc, doc.snapshot());
  assertEquals(analyzeCalls, 4);
  assert(aRedo !== aUndo && aRedo !== a1, "redo must produce fresh analysis for the new revision");
  assertEquals(aRedo.headings.map((h) => h.text), ["One", "Two"]);

  // Remote reset (clean note -> initialize).
  doc.markSaved(doc.text);
  assertEquals(doc.receiveRemote("# Remote\nitem\n"), "initialized");
  const aRemote = cache.getForDocument(doc, doc.snapshot());
  assertEquals(analyzeCalls, 5);
  assertEquals(aRemote.headings.map((h) => h.text), ["Remote"]);

  // Remote conflict accepted via resolveRemote("accept-remote").
  assertEquals(doc.applyLocal("# Remote\nlocal edit\n"), true);
  assertEquals(doc.receiveRemote("# Remote\nremote edit\n"), "conflicted");
  assertEquals(doc.resolveRemote("accept-remote"), true);
  const aResolved = cache.getForDocument(doc, doc.snapshot());
  assertEquals(analyzeCalls, 6);
  assertEquals(aResolved.headings.map((h) => h.text), ["Remote"]);

  // Note switch via initialize() with identical text still invalidates via revision & resetGeneration.
  const sameText = doc.text;
  doc.initialize(sameText);
  const aSameTextSwitch = cache.getForDocument(doc, doc.snapshot());
  assertEquals(analyzeCalls, 7);
  assert(aSameTextSwitch !== aResolved, "note switch with identical text must not reuse prior analysis");

  // Different CanonicalDocument instance with identical text/revision/resetGeneration invalidates via instanceId.
  const otherDoc = new CanonicalDocument(sameText);
  const aOtherInstance = cache.getForDocument(otherDoc, otherDoc.snapshot());
  assertEquals(analyzeCalls, 8);
  assert(aOtherInstance !== aSameTextSwitch, "different document instance must not reuse cached analysis");

  // Explicit clear() releases cached entry.
  cache.clear();
  const aAfterClear = cache.getForDocument(otherDoc, otherDoc.snapshot());
  assertEquals(analyzeCalls, 9);
  assert(aAfterClear !== aOtherInstance, "clear() must evict cached analysis");
});

test("DocumentAnalysisCache - regression for section shift, deletion, opaque edit, and outline collapse state (issue #5)", () => {
  let analyzeCalls = 0;
  const cache = new DocumentAnalysisCache((markdown) => {
    analyzeCalls += 1;
    return analyzeMarkdown(markdown);
  });

  const initial = "# First\n## First Child\nbody 1\n# Second\n## Second Child\nbody 2\n";
  const doc = new CanonicalDocument(initial);
  const initAnalysis = cache.getForDocument(doc, doc.snapshot());

  let activeAnchor: number | undefined = initAnalysis.sections.find((s) => s.text === "First")!.anchor;
  let focusedAnchor: number | undefined = initAnalysis.sections.find((s) => s.text === "Second")!.anchor;
  let collapsedOutline = new Set<number>([
    initAnalysis.sections.find((s) => s.text === "First Child")!.anchor,
    initAnalysis.sections.find((s) => s.text === "Second Child")!.anchor,
  ]);
  let previousText = doc.text;

  const unsubscribe = doc.subscribe((next, transition) => {
    if (previousText !== next.text) {
      const changeSet = transition?.changeSet;
      const nextVersion = {
        instanceId: doc.token.instanceId,
        revision: doc.token.revision,
        resetGeneration: next.resetGeneration,
        text: next.text,
      };
      let nextAnalysis: ReturnType<typeof analyzeMarkdown> | undefined;
      const getNextAnalysis = () => {
        nextAnalysis ??= cache.get(nextVersion);
        return nextAnalysis;
      };
      activeAnchor = activeAnchor === undefined || changeSet === undefined
        ? undefined
        : reconcileSectionAnchor(next.text, changeSet, activeAnchor, getNextAnalysis());
      focusedAnchor = focusedAnchor === undefined || changeSet === undefined
        ? undefined
        : reconcileSectionAnchor(next.text, changeSet, focusedAnchor, getNextAnalysis());
      collapsedOutline = changeSet === undefined || collapsedOutline.size === 0
        ? (collapsedOutline.size === 0 ? collapsedOutline : new Set())
        : reconcileOutlineAnchors(collapsedOutline, changeSet, getNextAnalysis());
    }
    previousText = next.text;
    cache.getForDocument(doc, next);
  });

  // 1. Shift sections forward via prefix insert -> all anchors shift, 1 parse.
  const calls0 = analyzeCalls;
  const prefix = "Preamble\n";
  const shifted = prefix + doc.text;
  const shiftChange = createTextChangeSet(doc.text.length, shifted.length, [
    { from: 0, to: 0, insertedLength: prefix.length },
  ])!;
  assertEquals(doc.applyLocal(shifted, shiftChange), true);
  assertEquals(analyzeCalls - calls0, 1);
  assertEquals(activeAnchor, shifted.indexOf("# First"));
  assertEquals(focusedAnchor, shifted.indexOf("# Second"));
  assertEquals([...collapsedOutline], [shifted.indexOf("## First Child"), shifted.indexOf("## Second Child")]);

  // 2. Delete active heading ("# First\n") and collapsed child ("## First Child\n") -> active clears, Second & Second Child stay shifted.
  const calls1 = analyzeCalls;
  const deleteStart = shifted.indexOf("# First\n");
  const deleteEnd = shifted.indexOf("body 1\n");
  const afterDelete = shifted.slice(0, deleteStart) + shifted.slice(deleteEnd);
  const deleteChange = createTextChangeSet(shifted.length, afterDelete.length, [
    { from: deleteStart, to: deleteEnd, insertedLength: 0 },
  ])!;
  assertEquals(doc.applyLocal(afterDelete, deleteChange), true);
  assertEquals(analyzeCalls - calls1, 1);
  assertEquals(activeAnchor, undefined);
  assertEquals(focusedAnchor, afterDelete.indexOf("# Second"));
  assertEquals([...collapsedOutline], [afterDelete.indexOf("## Second Child")]);

  // 3. Undo deletion restores active "# First" and collapsed "## First Child".
  const calls2 = analyzeCalls;
  assertEquals(doc.undo(), true);
  assertEquals(analyzeCalls - calls2, 1);
  // Active was cleared to undefined prior to undo, so it stays undefined; focused & Second Child shift back accurately.
  assertEquals(activeAnchor, undefined);
  assertEquals(focusedAnchor, shifted.indexOf("# Second"));
  assertEquals([...collapsedOutline], [shifted.indexOf("## Second Child")]);

  // 4. Opaque edit (no changeSet) clears focused and collapsed outline with only 1 render parse.
  const calls3 = analyzeCalls;
  assertEquals(doc.applyLocal(shifted.replace("body 2", "body 2 edited")), true);
  assertEquals(analyzeCalls - calls3, 1);
  assertEquals(focusedAnchor, undefined);
  assertEquals(collapsedOutline.size, 0);

  // 5. Note switch clears anchors and uses 1 fresh parse.
  activeAnchor = cache.getForDocument(doc, doc.snapshot()).sections[0].anchor;
  collapsedOutline = new Set([activeAnchor]);
  const calls4 = analyzeCalls;
  doc.initialize("# Switched Note\ncontent\n");
  assertEquals(analyzeCalls - calls4, 1);
  assertEquals(activeAnchor, undefined);
  assertEquals(collapsedOutline.size, 0);

  unsubscribe();
});
