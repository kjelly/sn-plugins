import assert from "node:assert/strict";
import { Ctx, Container, Clock, type MilkdownPlugin } from "@milkdown/ctx";
import { editorViewCtx, marksCtx, nodesCtx, parserCtx, remarkStringifyOptionsCtx } from "@milkdown/core";
import { Editor } from "@milkdown/core";
import { remarkPreserveEmptyLinePlugin, schema as commonmarkSchema } from "@milkdown/preset-commonmark";
import { schema as gfmSchema } from "@milkdown/preset-gfm";
import { splitBlock } from "@milkdown/prose/commands";
import { DOMSerializer, Schema, type Node as ProseNode } from "@milkdown/prose/model";
import { history, undo, undoDepth } from "@milkdown/prose/history";
import { EditorState, TextSelection } from "@milkdown/prose/state";
import { ParserState, SerializerState } from "@milkdown/transformer";
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import { CanonicalDocument } from "../src/document/CanonicalDocument";
import { applyWritingCommand, insertWritingMarkdown, writingLinkHref } from "../src/editor/WritingCommands";
import { applyWritingOriginTransaction, assessWritingMutation, assessWritingRoundTrip, isWritingLexicallySafe, WRITING_STRUCTURAL_CONTEXT_META, WRITING_TRANSACTION_ORIGIN_META, WritingEditorChangeGate, type WritingMutationOrigin, type WritingOriginState } from "../src/editor/WritingEditorLifecycle";
import { writingCommandPlan, type WritingCommandName } from "../src/editor/WritingCommandPlan";
import { taskOrdinalAtDocumentPosition, WritingControlRegistry } from "../src/editor/WritingTaskControls";
import { EditorKitBridge, type EditorKitDelegate } from "../src/standardnotes/EditorKitBridge";
import { configureWritingEditor, replaceAllWithOrigin, synchronizeWritingEditorValue, writingCommonmark, writingDocSchema, writingLinkSchema } from "../src/editor/WritingEditor";
import { scanWritingNormalization, WRITING_CODEC_OPTIONS } from "../src/markdown/writingNormalization.ts";
import { remarkWritingEmptyTaskListItem } from "../src/markdown/writingTaskCodec.ts";
import { remarkWritingBlankLines } from "../src/markdown/writingBlankLines.ts";
import { analyzeMarkdown, deleteTask } from "../src/markdown/analysis.ts";
import { normalizeBareUrls } from "../src/document/normalizeBareUrls.ts";

function createWritingEnvironment(plugins: MilkdownPlugin[] = writingCommonmark, resourceLink = false): { context: Ctx; schema: Schema; parse: (source: string) => ReturnType<NonNullable<typeof ParserState.create>> extends (source: string) => infer Document ? Document : never; serialize: (document: ProseNode) => string } {
  const context = new Ctx(new Container(), new Clock());
  context.inject(nodesCtx, []).inject(marksCtx, []).inject(remarkStringifyOptionsCtx, { ...WRITING_CODEC_OPTIONS });
  // Mirror the production Writing preset's schema boundary. This helper does
  // not run Milkdown's browser lifecycle; it only makes parser/serializer
  // assertions against the same filtered preset that WritingEditor installs.
  const writingCommonmarkSchema = plugins.filter(
    (plugin) =>
      commonmarkSchema.includes(plugin) ||
      plugin === writingDocSchema ||
      plugin === writingLinkSchema[0] ||
      plugin === writingLinkSchema[1],
  );
  for (const plugin of [...writingCommonmarkSchema, ...gfmSchema]) {
    const handler = plugin(context);
    if (handler) void handler();
  }
  const schema = new Schema({ nodes: Object.fromEntries(context.get(nodesCtx)), marks: Object.fromEntries(context.get(marksCtx)) });
  const processor = remark()
    .use(remarkGfm)
    .use(remarkWritingEmptyTaskListItem)
    .use(remarkWritingBlankLines)
    .data("settings", { ...WRITING_CODEC_OPTIONS, resourceLink });
  const parse = ParserState.create!(schema, processor);
  const serialize = SerializerState.create!(schema, processor);
  context.inject(editorViewCtx, {} as never);
  return { context, schema, parse, serialize };
}

type RecordedNode = RecordedElement | RecordedFragment | RecordedText;

class RecordedElement {
  readonly nodeType = 1;
  readonly childNodes: RecordedNode[] = [];
  readonly attributes = new Map<string, string>();

  constructor(readonly tagName: string) {}

  appendChild(child: RecordedNode): RecordedNode {
    this.childNodes.push(child);
    return child;
  }

  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value));
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
}

class RecordedFragment {
  readonly nodeType = 11;
  readonly childNodes: RecordedNode[] = [];

  appendChild(child: RecordedNode): RecordedNode {
    this.childNodes.push(child);
    return child;
  }
}

class RecordedText {
  readonly nodeType = 3;

  constructor(readonly textContent: string) {}
}

function recordedDocument(): Document {
  return {
    createDocumentFragment: () => new RecordedFragment(),
    createElement: (tagName: string) => new RecordedElement(tagName),
    createElementNS: (_namespace: string, tagName: string) => new RecordedElement(tagName),
    createTextNode: (text: string) => new RecordedText(text),
  } as unknown as Document;
}

function findRecordedElement(node: RecordedNode, tagName: string): RecordedElement | undefined {
  if (node instanceof RecordedElement && node.tagName === tagName) return node;
  if (!(node instanceof RecordedElement) && !(node instanceof RecordedFragment)) return undefined;
  for (const child of node.childNodes) {
    const match = findRecordedElement(child, tagName);
    if (match) return match;
  }
  return undefined;
}

function serializeWritingLinkDom(source: string): { anchor: RecordedElement; markdown: string; rawHref: unknown } {
  const { schema, parse, serialize } = createWritingEnvironment();
  const parsed = parse(source);
  const document = recordedDocument();
  const fragment = DOMSerializer.fromSchema(schema).serializeFragment(parsed.content, { document });
  const anchor = findRecordedElement(fragment as unknown as RecordedFragment, "a");
  assert(anchor, "Writing DOM serialization must produce an anchor");
  return { anchor, markdown: serialize(parsed), rawHref: parsed.firstChild?.firstChild?.marks[0]?.attrs.href };
}

function testWritingEditorPresetLifecycle(): void {
  const editor = Editor.make();
  const installed: unknown[] = [];
  const use = editor.use.bind(editor);
  (editor as unknown as { use: (plugins: MilkdownPlugin | MilkdownPlugin[]) => Editor }).use = (plugins) => {
    installed.push(plugins);
    return use(plugins);
  };
  const readOnlyRef = { current: false };
  const registeredEditor = configureWritingEditor(editor, {
    host: {} as HTMLDivElement,
    value: "",
    readOnlyRef,
    controls: new WritingControlRegistry(),
    editability: { readOnlyRef, capabilityRef: { current: false } },
    onMarkdownUpdated: () => undefined,
  });
  assert.equal(registeredEditor, editor, "WritingEditor configuration must preserve the Editor instance");
  const registeredPreset = installed.find((plugins): plugins is MilkdownPlugin[] => plugins === writingCommonmark);
  assert(registeredPreset, "WritingEditor must register its filtered CommonMark preset");
  assert(Array.isArray(registeredPreset), "WritingEditor must register the preset plugin array");

  const { schema, parse, serialize } = createWritingEnvironment(registeredPreset);
  const canonical = new CanonicalDocument("");
  let state = EditorState.create({ schema, doc: parse("") });
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin("");
  let previous = serialize(state.doc);
  gate.finish(generation, previous);
  const fallback: string[] = [];
  let writingEditable = false;
  const view = {
    get state() { return state; },
    editable: true,
    focus() {},
    dispatch(transaction: typeof state.tr) {
      state = state.apply(transaction);
      const markdown = serialize(state.doc);
      if (!gate.markdownUpdated(generation, markdown, "user")) return;
      const proof = assessWritingMutation(previous, markdown);
      writingEditable = proof.editable;
      if (!proof.editable) fallback.push(markdown);
      else {
        assert.equal(canonical.applyLocal(markdown), true, "editable Writing output must reach canonical Markdown");
        previous = markdown;
      }
    },
  };

  view.dispatch(state.tr.insertText("# aa"));
  assert.equal(splitBlock(state, (transaction) => view.dispatch(transaction)), true, "first Enter must split the Writing block");
  assert.equal(splitBlock(state, (transaction) => view.dispatch(transaction)), true, "second Enter must create the empty Writing paragraph");

  const serialized = serialize(state.doc);
  assert.equal(fallback.length, 0, "the Writing lifecycle must not request Source fallback");
  assert.equal(writingEditable, true, "Writing must remain editable after # aa + Enter + Enter");
  assert(!serialized.includes("<br />"), "Writing serialization must not contain synthetic <br />");
  assert(!canonical.text.includes("<br />"), "canonical Markdown must not contain synthetic <br />");
  assert.equal(canonical.text, serialized, "canonical Markdown must match the final Writing serialization");
}

{
  const { parse, serialize } = createWritingEnvironment(writingCommonmark, true);
  for (const bare of ["https://bare.example/path", "http://example.test/path?q=one&n=2", "https://x.test/a]b", "https://x.test/a(b)"]) {
    const bareSerialized = serialize(parse(bare));
    const codec = { parse, serialize };
    const proposal = assessWritingRoundTrip(bare, bareSerialized, codec);
    assert.equal(proposal.kind, "normalizable", JSON.stringify({ bare, bareSerialized, proposal }));
    assert.equal(proposal.proofSource, bare);
    assert.equal(proposal.normalizedMarkdown, bareSerialized);
    assert.equal(proposal.editable, false);
    assert(proposal.changes.some(({ category }) => category === "bare-url"));

    const normalized = normalizeBareUrls(bare).markdown;
    const parsed = parse(normalized);
    const normalizedLink = parsed.firstChild?.firstChild;
    const linkMark = normalizedLink?.marks.find((mark) => mark.type.name === "link");
    assert(linkMark, "normalized URL must parse as a resource link mark");
    assert.equal(linkMark.attrs.href, bare, "normalized link href must preserve URL semantics");
    const normalizedCanonical = normalized.endsWith("\n") ? normalized : `${normalized}\n`;
    const normalizedSerialized = serialize(parse(normalizedCanonical));
    assert.equal(normalizedSerialized, normalizedCanonical, "resourceLink serializer must preserve an explicit Markdown link");
    assert.equal(assessWritingRoundTrip(normalizedCanonical, normalizedSerialized, codec).kind, "lossless", "normalized URL must pass the exact proof");
    assert.equal(assessWritingMutation(normalizedCanonical, normalizedCanonical, "user").editable, true, "normalized URL must not immediately fall back after canonical handoff");
  }

  const mixed = "See https://one.test and http://two.test. `https://code.test` [label](https://three.test)\n";
  const proposal = assessWritingRoundTrip(mixed, serialize(parse(mixed)), { parse, serialize });
  assert.equal(proposal.kind, "normalizable");
  assert.deepEqual(proposal.changes, [{ category: "bare-url", count: 2 }]);
  assert.equal(proposal.normalizedMarkdown, normalizeBareUrls(mixed).markdown);
  assert.equal(assessWritingRoundTrip(mixed, proposal.normalizedMarkdown.replace("one.test", "other.test"), { parse, serialize }).kind, "unsupported");
}

testWritingEditorPresetLifecycle();

{
  const nestedLists = "- Process\n  - Focus\n    - Rehearse\n      - Pressure\n        - Execute\n";
  assert.equal(isWritingLexicallySafe(nestedLists), true, "valid deeply nested lists must remain editable in Writing mode");
  assert.equal(isWritingLexicallySafe("    - code-like content\n"), false, "a root-level four-space list marker remains protected as indented code");
}

{
  const codec = createWritingEnvironment(writingCommonmark, true);
  for (const source of [
    "+ item\n",
    "> * quoted\n",
    "> + [ ] task\n",
    "+ [ ] 待辦\n+ [x] 完成\n",
    "+ parent\n  + child\n    + grandchild\n",
    "* parent\n  * child\n    * grandchild\n",
  ]) {
    const serialized = codec.serialize(codec.parse(source));
    const result = assessWritingRoundTrip(source, serialized, codec);
    assert.equal(result.kind, "normalizable", JSON.stringify({ source, serialized, result }));
    assert.equal(result.editable, false);
    assert.equal(result.proofSource, source);
    assert.equal(result.normalizedMarkdown, source.replace(/^([ >]*)[+*] /gm, "$1- "));
    assert.equal(assessWritingRoundTrip(serialized, serialized, codec).kind, "lossless");
  }

  const mixed = "* first\n+ second\n- third\n\n```\n* literal\n+ literal\n```\n";
  assert.equal(codec.serialize(codec.parse(mixed)), "- first\n\n- second\n\n- third\n\n```\n* literal\n+ literal\n```\n");

  const separateLists = "+ first\n- second\n";
  const merged = "- first\n- second\n";
  assert.equal(assessWritingRoundTrip(separateLists, merged, codec).kind, "unsupported", "must not merge distinct lists");
  assert.equal(scanWritingNormalization("    + literal\n").markdown, "    + literal\n");
}

{
  const fencedLiteral = [
    "```text",
    "+ 每次至少 1 次 Thread",
    "* literal marker",
    "<div>literal HTML</div>",
    "[reference]: https://example.test",
    "",
    "",
    "# literal heading",
    "literal word",
    "```",
    "",
  ].join("\n");
  const { parse, serialize } = createWritingEnvironment();
  const serialized = serialize(parse(fencedLiteral));
  assert.deepEqual(scanWritingNormalization(fencedLiteral), { markdown: fencedLiteral, changes: [] }, "fenced literals must not be normalized as Markdown syntax");
  assert.equal(isWritingLexicallySafe(fencedLiteral), true, "fenced plus text must be lexically safe");
  assert.equal(assessWritingRoundTrip(fencedLiteral, serialized, { parse, serialize }).kind, "lossless", "complete fenced plus text must be admitted to Writing");

  const mermaidFence = "```mermaid\nflowchart LR\n  Source --> Writing\n```\n";
  const mermaidSerialized = serialize(parse(mermaidFence));
  assert.equal(mermaidSerialized, mermaidFence, "Mermaid fence language and source must survive the Writing codec exactly");
  assert.equal(assessWritingRoundTrip(mermaidFence, mermaidSerialized, { parse, serialize }).kind, "lossless", "Mermaid fences must use the existing lossless Writing boundary");

  const fencedThenList = `${fencedLiteral}+ outside\n`;
  assert.equal(isWritingLexicallySafe(fencedThenList), false, "a plus list after the closing fence must remain protected");
  const result = assessWritingRoundTrip(fencedThenList, serialize(parse(fencedThenList)), { parse, serialize });
  assert.equal(result.kind, "normalizable");
  assert.equal(result.normalizedMarkdown, `${fencedLiteral}\n- outside\n`);

  const unclosedFence = "```text\n+ literal\n";
  assert.equal(assessWritingRoundTrip(unclosedFence, serialize(parse(unclosedFence)), { parse, serialize }).kind, "unsupported", "an unclosed fence must remain Source-only");

  const crlfFenced = ["😀 prefix", "```text", "+ literal", "```", ""].join("\r\n");
  const crlfInsideScan = scanWritingNormalization(crlfFenced);
  assert.equal(crlfInsideScan.unsupportedReason, undefined, "CRLF fenced plus text must not be mistaken for a plus list after an astral prefix");
  const crlfOutside = `${crlfFenced}+ outside\r\n`;
  assert.equal(scanWritingNormalization(crlfOutside).markdown, crlfFenced.replaceAll("\r\n", "\n") + "- outside\n");
}

{
  const { parse, serialize } = createWritingEnvironment();
  for (const [source, rawSerialized, normalizedMarkdown] of [
    ["- task", "- task\n", "- task\n"],
    ["* task", "- task\n", "- task\n"],
    ["# heading\nitem", "# heading\n\nitem\n", "# heading\n\nitem\n"],
    ["a\n\n\nb", "a\n\nb\n", "a\n\nb\n"],
    ["a \nb", "a\nb\n", "a\nb\n"],
    ["a\r\nb\r\n", "a\nb\n", "a\nb\n"],
    ["* task\n\n\n\nAfter\n", "- task\n\n\n\nAfter\n", "- task\n\n\n\nAfter\n"],
    ["# heading\nitem\n\n\n\nAfter\n", "# heading\n\nitem\n\n\n\nAfter\n", "# heading\n\nitem\n\n\n\nAfter\n"],
  ] as const) {
    const result = assessWritingRoundTrip(source, rawSerialized, { parse, serialize });
    assert.equal(result.kind, "normalizable", `format-only difference should be normalizable: ${JSON.stringify(source)} ${JSON.stringify(result)}`);
    assert.equal(result.normalizedMarkdown, normalizedMarkdown);
  }

  for (const [source, expected] of [
    ["```md\nraw\n```\n", "lossless"],
    ["```md\nraw\n", "unsupported"],
  ] as const) {
    const result = assessWritingRoundTrip(source, serialize(parse(source)), { parse, serialize });
    assert.equal(result.kind, expected, "only complete fenced code can be proven safe for Writing");
  }

  const hardBreakSource = "First line  \nSecond line\n";
  const hardBreakSerialized = serialize(parse(hardBreakSource));
  const hardBreakResult = assessWritingRoundTrip(hardBreakSource, hardBreakSerialized, { parse, serialize });
  assert.notEqual(hardBreakResult.kind, "unsupported", "a codec-proven Markdown hard break must be admitted to Writing");
  assert.equal(assessWritingMutation(hardBreakSerialized, hardBreakSerialized, "user").editable, true, "the serialized hard-break spelling must stay editable after the Writing handoff");
}

{
  const unsafe = serializeWritingLinkDom("[Malicious](javascript:alert(1))\n");
  assert.equal(unsafe.anchor.hasAttribute("href"), false, "unsafe Writing links must omit the href attribute");
  assert.equal(unsafe.rawHref, "javascript:alert(1)", "unsafe link mark value must remain lossless");
  assert.match(unsafe.markdown, /javascript:alert/, "unsafe link Markdown must retain its destination");

  const safe = serializeWritingLinkDom("[Safe](https://example.test/path)\n");
  assert.equal(safe.anchor.getAttribute("href"), "https://example.test/path", "safe Writing links must retain their href");
}

{
  assert.equal(writingCommonmark.includes(remarkPreserveEmptyLinePlugin.options), false, "Writing preset must exclude the synthetic empty-line options context");
  assert.equal(writingCommonmark.includes(remarkPreserveEmptyLinePlugin.plugin), false, "Writing preset must exclude the synthetic empty-line plugin by identity");
  const { context, schema, parse, serialize } = createWritingEnvironment();
  assert.throws(() => context.get(remarkPreserveEmptyLinePlugin.id), "Writing preset must not register the synthetic empty-line context");
  const heading = schema.nodes.heading.create({ level: 1 }, schema.text("aa"));
  const emptyParagraph = schema.nodes.paragraph.create();
  const doc = schema.nodes.doc.create(null, [heading, emptyParagraph, schema.nodes.paragraph.create()]);
  const state = EditorState.create({ schema, doc });
  context.set(editorViewCtx, { get state() { return state; } } as never);

  const serialized = serialize(state.doc);
  assert.equal(serialized, "# aa\n\n\n\n", "Writing empty paragraphs must serialize as ordinary LF blank lines");
  assert(!serialized.includes("<br />") && !serialized.includes("<html>"), "Writing must not synthesize raw HTML for empty paragraphs");
  assert.equal(assessWritingMutation("# aa\n", serialized).editable, true, "empty paragraph serialization must remain editable");
  const reloaded = serialize(parse(serialized));
  assert.equal(reloaded, serialized, "Writing's empty paragraphs must survive reloading as ordinary LF blank lines");
  assert(parse(serialized).eq(doc), "reopening must recover the empty paragraphs, not only their Markdown spelling");
  assert.equal(assessWritingRoundTrip(serialized, reloaded, { parse, serialize }).kind, "lossless", "preserved blank paragraphs must not request normalization");
  assert(!reloaded.includes("<br />") && !reloaded.includes("<html>"), "reloaded Writing Markdown must remain free of synthetic HTML");

  const sourceLiteral = "# aa\n\n<br />\n";
  assert.equal(assessWritingMutation("# aa\n\n", sourceLiteral).editable, false, "literal Source HTML must remain protected by the Writing gate");
}

{
  const { schema, parse, serialize } = createWritingEnvironment(writingCommonmark, true);
  const codec = { parse, serialize };
  const empty = () => schema.nodes.paragraph.create();
  for (const blockSource of [
    "Paragraph\n",
    "# Heading\n",
    "- Item\n",
    "- [ ] Task\n",
    "> Quote\n",
    "```text\nfirst\n\n\nlast\n```\n",
    "| A | B |\n| - | - |\n| C | D |\n",
  ]) {
    const block = parse(blockSource).firstChild!;
    for (const leading of [0, 1, 2]) {
      for (const trailing of [0, 1, 2]) {
        const document = schema.nodes.doc.create(null, [
          ...Array.from({ length: leading }, empty),
          block,
          empty(),
          empty(),
          schema.nodes.paragraph.create(null, schema.text("After")),
          ...Array.from({ length: trailing }, empty),
        ]);
        const markdown = serialize(document);
        const reloaded = parse(markdown);
        assert(reloaded.eq(document), `blank paragraphs must survive around ${blockSource.trim()}: ${leading}/${trailing}`);
        assert.equal(serialize(reloaded), markdown, "blank spacing must not grow or collapse on reload");
        assert.equal(assessWritingRoundTrip(markdown, serialize(reloaded), codec).kind, "lossless", "Writing-generated spacing must be admitted without a prompt");
      }
    }
  }
  for (const count of [1, 2, 3, 4]) {
    const document = schema.nodes.doc.create(null, Array.from({ length: count }, empty));
    const markdown = serialize(document);
    assert(parse(markdown).eq(document), "all-blank notes must preserve their editable paragraphs");
    assert.equal(assessWritingRoundTrip(markdown, serialize(parse(markdown)), codec).kind, "lossless");
  }
  const protectedSource = "Alpha\n\n\n\n<div>HTML</div>\n";
  assert.equal(assessWritingRoundTrip(protectedSource, protectedSource, codec).kind, "unsupported", "preserved blanks must not bypass unsupported syntax protection");
  assert.equal(
    assessWritingRoundTrip("```text\nfirst\n\nlast\n```", "```text\nfirst\nlast\n```\n", codec).kind,
    "unsupported",
    "blank-line comparison must still reject lost whitespace inside code",
  );
}

function testWritingInitializationReplacementHandoff(): void {
  const unsafe = "## aaa\nasdfsaf";
  const safe = "## aaa\n\nasdfsaf\n";
  const { context, schema, parse, serialize } = createWritingEnvironment();
  let state = EditorState.create({ schema, doc: parse(unsafe) });
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin(unsafe);
  const changes: string[] = [];
  const capabilities: boolean[] = [];
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      state = state.apply(transaction);
      const markdown = serialize(state.doc);
      const origin = (transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META) ?? "user") as WritingMutationOrigin;
      if (gate.markdownUpdated(generation, markdown, origin) && origin === "user") changes.push(markdown);
    },
    focus() {},
    editable: false,
  };
  context.inject(parserCtx, parse).inject(editorViewCtx, view as never);

  const unsafeSerialized = serialize(state.doc);
  assert.equal(unsafeSerialized, safe, "the reproducing source must materialize with the separating blank line");
  assert.equal(assessWritingRoundTrip(unsafe, unsafeSerialized, { parse, serialize }).kind, "normalizable", "the original source must require an explicit normalization handoff");
  gate.finish(generation, unsafe);

  const proof = synchronizeWritingEditorValue({
    gate,
    generation,
    value: safe,
    replace: (value, origin) => replaceAllWithOrigin(context, value, origin),
    serialize: () => serialize(state.doc),
    codec: { parse, serialize },
    report: (result) => capabilities.push(result.editable),
  });

  assert.equal(proof.editable, true, "the late canonical replacement must restore Writing capability");
  assert.deepEqual(capabilities, [true], "the replacement handoff must report the refreshed capability");
  assert.equal(serialize(state.doc), safe, "the Milkdown document must contain the current canonical value");

  view.dispatch(state.tr.insertText("!"));
  assert.equal(changes.length, 1, "one user input after the handoff must reach onChange once");
}

testWritingInitializationReplacementHandoff();

function serializeCommandThroughCanonical(source: string, command: WritingCommandName): string {
  const { context, schema, parse, serialize } = createWritingEnvironment();
  let state = EditorState.create({ schema, doc: parse(source) });
  let commandOrigin: unknown;
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      commandOrigin = transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META);
      state = state.apply(transaction);
    },
    focus() {},
    editable: true,
  };
  assert.equal(applyWritingCommand(view as never, command), true, `${command} must dispatch`);
  assert.deepEqual(commandOrigin, { kind: "command", command }, `${command} must carry command origin`);
  context.set(editorViewCtx, view as never);
  const serialized = serialize(state.doc);
  assert.equal(assessWritingMutation(source, serialized, { kind: "command", command }).editable, true, `${command} must pass command gate`);
  const canonical = new CanonicalDocument(source);
  assert.equal(canonical.applyLocal(serialized), true, `${command} must reach canonical`);
  return canonical.text;
}

{
  const { schema, parse, serialize } = createWritingEnvironment();
  let state = EditorState.create({ schema, doc: parse("") });
  let origin: unknown;
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      origin = transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META);
      state = state.apply(transaction);
    },
    focus() {},
    editable: true,
  };

  assert.equal(applyWritingCommand(view as never, "task"), true, "task toolbar command must create an empty task");
  assert.deepEqual(origin, { kind: "command", command: "task" });
  const emptyTask = serialize(state.doc);
  assert.equal(emptyTask, "- [ ]\n", "an empty task must retain its checkbox spelling");
  assert.equal(assessWritingMutation("", emptyTask, { kind: "command", command: "task" }).editable, true, "an empty task must remain inside Writing");

  const reloaded = parse(emptyTask);
  let taskItem: ProseNode | undefined;
  reloaded.descendants((node) => {
    if (node.type.name === "list_item") taskItem = node;
    return true;
  });
  assert.equal(taskItem?.attrs.checked, false, "an empty task must reload as an unchecked task node");
  assert.equal(serialize(reloaded), emptyTask, "empty task parse/serialize must be idempotent");

  state = state.apply(state.tr.insertText("Buy groceries", state.selection.from));
  assert.equal(serialize(state.doc), "- [ ] Buy groceries\n", "typing after task creation must keep the task marker");
}

{
  const { schema, parse, serialize } = createWritingEnvironment(writingCommonmark, true);
  const source = "- [ ] Selected label\n";
  let state = EditorState.create({ schema, doc: parse(source) });
  let paragraphPosition: number | undefined;
  state.doc.descendants((node, position) => {
    if (paragraphPosition === undefined && node.type.name === "paragraph") paragraphPosition = position + 1;
    return paragraphPosition === undefined;
  });
  assert.notEqual(paragraphPosition, undefined, "task paragraph must exist");
  const from = paragraphPosition!;
  const to = from + "Selected label".length;
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) { state = state.apply(transaction); },
    focus() {},
    editable: true,
  };

  assert.equal(
    insertWritingMarkdown(view as never, parse, "[Selected label](https://example.test/selected)"),
    true,
    "selected task text should accept an inline Markdown link",
  );
  const serialized = serialize(state.doc);
  assert.equal(serialized, "- [ ] [Selected label](https://example.test/selected)\n", "link paste must stay inside the task paragraph");
  assert.equal(
    assessWritingMutation(source, serialized, "user", undefined, { codec: { parse, serialize }, document: state.doc }).editable,
    true,
    "task link paste must remain editable in Writing",
  );
}

{
  const { schema, parse, serialize } = createWritingEnvironment(writingCommonmark, true);
  const source = "- [ ] Task target\n";
  let state = EditorState.create({ schema, doc: parse(source) });
  let paragraphPosition: number | undefined;
  state.doc.descendants((node, position) => {
    if (paragraphPosition === undefined && node.type.name === "paragraph") paragraphPosition = position + 1;
    return paragraphPosition === undefined;
  });
  assert.notEqual(paragraphPosition, undefined, "task paragraph must exist");
  const cursor = paragraphPosition! + "Task target".length;
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, cursor)));
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) { state = state.apply(transaction); },
    focus() {},
    editable: true,
  };

  assert.equal(
    insertWritingMarkdown(view as never, parse, "[https://example.test/direct](https://example.test/direct)"),
    true,
    "a URL pasted at a task cursor should insert an inline Markdown link",
  );
  assert.equal(serialize(state.doc), "- [ ] Task target[https://example.test/direct](https://example.test/direct)\n", "cursor link paste must stay inside the task paragraph");
}

{
  const { schema, parse, serialize } = createWritingEnvironment();
  let state = EditorState.create({ schema, doc: parse("First task\n\nSecond task\n") });
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) { state = state.apply(transaction); },
    focus() {},
    editable: true,
  };

  const selectParagraph = (text: string) => {
    let position: number | undefined;
    state.doc.descendants((node, pos) => {
      if (position === undefined && node.type.name === "paragraph" && node.textContent === text) position = pos + 1;
      return position === undefined;
    });
    assert.notEqual(position, undefined, `${text} paragraph must exist`);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, position!)));
  };

  const initial = state;
  selectParagraph("First task");
  assert.equal(applyWritingCommand(view as never, "bullet"), true);
  selectParagraph("Second task");
  assert.equal(applyWritingCommand(view as never, "bullet"), true);
  assert.equal(serialize(state.doc), "- First task\n- Second task\n");
  assert.equal(state.doc.childCount, 1);
  state = initial;

  selectParagraph("First task");
  assert.equal(applyWritingCommand(view as never, "task"), true, "first task command must dispatch");
  selectParagraph("Second task");
  assert.equal(applyWritingCommand(view as never, "task"), true, "second task command must dispatch");

  const consecutiveTasks = serialize(state.doc);
  assert.equal(consecutiveTasks, "- [ ] First task\n- [ ] Second task\n", "adjacent toolbar tasks must share one dash-marked list");
  assert.equal(assessWritingMutation("- [ ] First task\n", consecutiveTasks, { kind: "command", command: "task" }).editable, true, "the second task must stay inside Writing");
}

{
  const { schema, parse, serialize } = createWritingEnvironment();
  const legacyMarkdown = "- [ ] First task\n\n* [ ] Second task\n\nParagraph text\n";
  let state = EditorState.create({ schema, doc: parse(legacyMarkdown) });
  const previous = serialize(state.doc);
  let paragraphPosition: number | undefined;
  state.doc.descendants((node, position) => {
    if (paragraphPosition === undefined && node.type.name === "paragraph" && node.textContent === "Paragraph text") {
      paragraphPosition = position + 4;
    }
    return paragraphPosition === undefined;
  });
  assert.notEqual(paragraphPosition, undefined, "legacy task note paragraph must exist");
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, paragraphPosition!)));
  assert.equal(splitBlock(state, (transaction) => { state = state.apply(transaction); }), true, "Enter must split the paragraph");

  const markdownAfterEnter = serialize(state.doc);
  assert.equal(previous, "- [ ] First task\n\n- [ ] Second task\n\nParagraph text\n");
  assert.equal(assessWritingMutation(previous, markdownAfterEnter).editable, true);
  assert.equal(assessWritingMutation(previous, markdownAfterEnter, "user", undefined, {
    codec: { parse, serialize },
    document: state.doc,
  }).editable, true, "an AST-equivalent serializer result must keep Enter inside Writing");
}

{
  const { schema, parse, serialize } = createWritingEnvironment();
  const source = "/task";
  let state = EditorState.create({ schema, doc: parse(source) });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      state = state.apply(transaction);
    },
    focus() {},
    editable: true,
  };

  assert.equal(applyWritingCommand(view as never, "task", { from: 1, to: 6, query: "task" }), true, "slash task command must create an empty task");
  assert.equal(serialize(state.doc), "- [ ]\n", "slash task must use the same reversible empty-task spelling");
}

function serializeCommandThenImmediateUserEdit(source: string, command: "code" | "table" | "divider"): string {
  const { context, schema, parse, serialize } = createWritingEnvironment();
  let state = EditorState.create({ schema, doc: parse(source) });
  let originState: WritingOriginState = { origin: "user" };
  let commandStructural: unknown;
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      if (transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META)?.kind === "command") commandStructural = transaction.getMeta(WRITING_STRUCTURAL_CONTEXT_META);
      originState = applyWritingOriginTransaction(transaction, originState);
      state = state.apply(transaction);
    },
    focus() {},
    editable: true,
  };

  assert.equal(applyWritingCommand(view as never, command), true, `${command} must dispatch`);
  const commandMarkdown = serialize(state.doc);
  const commandVersion = originState.structural?.version;
  assert.deepEqual(commandStructural, { context: command, version: commandVersion }, `${command} must publish structural provenance before dispatch`);
  const userTransaction = state.tr.insertText(" edit", state.selection.from);
  originState = applyWritingOriginTransaction(userTransaction, originState);
  state = state.apply(userTransaction);
  const serialized = serialize(state.doc);
  assert.equal(originState.origin, "user", `${command} follow-up must be a user transaction`);
  assert.deepEqual(originState.structural, { context: command, version: commandVersion }, `${command} context must cross debounce`);
  assert.equal(assessWritingMutation(commandMarkdown, serialized, "user", originState.structural?.context).editable, true, `${command} follow-up must pass the carried structural gate`);
  context.set(editorViewCtx, view as never);
  return serialized;
}

const cases: Array<[WritingCommandName, string, string]> = [
  ["heading", "title", "# title\n"],
  ["task", "task", "- [ ] task\n"],
  ["code", "snippet", "```\nsnippet\n```\n"],
  ["table", "table", "|    |    |    |\n| :- | :- | :- |\n|    |    |    |\n|    |    |    |\n"],
  ["divider", "divider", "***\n"],
];

for (const [command, source, expected] of cases) {
  assert.deepEqual(writingCommandPlan(command).kind.length > 0, true);
  assert.equal(serializeCommandThroughCanonical(source, command), expected, `${command} canonical output`);
}

for (const [command, source] of [["code", "snippet"], ["table", "table"], ["divider", "divider"]] as const) {
  const result = serializeCommandThenImmediateUserEdit(source, command);
  assert.match(result, /edit/, `${command} immediate user edit must reach canonical serialization`);
  const canonical = new CanonicalDocument(source);
  assert.equal(canonical.applyLocal(result), true, `${command} coalesced result must reach canonical`);
  assert.match(canonical.text, /edit/, `${command} canonical output must retain the user edit`);
}

for (const [command, output] of [["task", "- [ ] task\r\n"], ["table", "| a | b |\r\n| --- | --- |\r\n| c | d |\r\n"], ["link", "[label](target)\r\n"], ["divider", "---\r\n"]] as const) {
  assert.equal(assessWritingMutation("plain", output, { kind: "command", command }).editable, false, `${command} CRLF output must be rejected`);
}

assert.equal(assessWritingMutation("plain", "-\n", { kind: "command", command: "task" }).editable, false, "a plain empty bullet must remain unsafe task output");

function makeLinkView(source: string, selectionFrom: number, selectionTo = selectionFrom) {
  const { schema, parse, serialize } = createWritingEnvironment();
  const doc = parse(source);
  let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, selectionFrom, selectionTo) });
  let dispatches = 0;
  let origin: unknown;
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      dispatches += 1;
      origin = transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META);
      state = state.apply(transaction);
    },
    focus() {},
    editable: true,
  };
  return { view, get state() { return state; }, serialize, get dispatches() { return dispatches; }, get origin() { return origin; } };
}

{
  const { schema, parse, serialize } = createWritingEnvironment();
  const source = "label";
  let state = EditorState.create({ schema, doc: parse(source) });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 6)));
  let origin: unknown;
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      origin = transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META);
      state = state.apply(transaction);
    },
    focus() {},
    editable: true,
  };
  assert.equal(applyWritingCommand(view as never, "link", undefined, " https://example.test "), true, "selected text must create a link");
  assert.deepEqual(origin, { kind: "command", command: "link" });
  const serialized = serialize(state.doc);
  assert.equal(serialized, "[label](< https://example.test >)\n", "link URL must reach the serializer without command-side trimming");
  assert.equal(assessWritingMutation(source, serialized, { kind: "command", command: "link" }).editable, true, "link creation must pass the normal command admission boundary");
  assert.equal(serialize(parse(serialized)), serialized, "link serialization must be idempotent");
  const canonical = new CanonicalDocument(source);
  assert.equal(canonical.applyLocal(serialized), true, "serialized link must reach canonical Markdown");
}

{
  const view = makeLinkView("[label](old \"title\")", 3);
  assert.equal(applyWritingCommand(view.view as never, "link", undefined, "new"), true, "caret in a link must update its URL");
  assert.equal(view.serialize(view.state.doc), "[label](new \"title\")\n", "caret edit must preserve the existing title over the equal-mark range");
}

{
  const source = "[label](old)";
  const view = makeLinkView(source, 1, 6);
  assert.equal(applyWritingCommand(view.view as never, "link", undefined, ""), true, "empty URL must unlink selected text");
  assert.equal(view.serialize(view.state.doc), "label\n");
}

{
  const source = "[label](old \"title\")";
  const view = makeLinkView(source, 1, 6);
  assert.equal(applyWritingCommand(view.view as never, "link", undefined, "new"), true, "selected link text must update its mark");
  assert.equal(view.serialize(view.state.doc), "[label](new \"title\")\n", "selected link update must preserve its title");
}

{
  const source = "plain";
  const view = makeLinkView(source, 3);
  assert.equal(applyWritingCommand(view.view as never, "link", undefined, "next"), true, "caret outside a link must set a stored mark");
  const storedLink = view.state.storedMarks?.find((mark) => mark.type.name === "link");
  assert.equal(storedLink?.attrs.href, "next");
  assert.equal(storedLink?.attrs.title, null);
  const noOp = makeLinkView(source, 3);
  assert.equal(applyWritingCommand(noOp.view as never, "link", undefined, ""), false, "empty URL outside a link must be a no-op");
  assert.equal(noOp.dispatches, 0, "empty URL no-op must not dispatch");
}

{
  const source = "plain";
  const view = makeLinkView(source, 1, 6);
  (view.view as { editable: boolean }).editable = false;
  assert.equal(applyWritingCommand(view.view as never, "link", undefined, "blocked"), false, "read-only Writing must reject link commands");
  assert.equal(view.dispatches, 0, "read-only link command must not dispatch");
}

{
  const source = "/link";
  const cancelled = makeLinkView(source, 6);
  assert.equal(applyWritingCommand(cancelled.view as never, "link"), false, "cancelled link prompt must not apply a command");
  assert.equal(cancelled.state.doc.textContent, source, "cancel must leave the slash command text intact");

  const confirmed = makeLinkView(source, 6);
  assert.equal(applyWritingCommand(confirmed.view as never, "link", { from: 1, to: 6, query: "link" }, "target"), true, "confirmed slash link must apply");
  assert.equal(confirmed.dispatches, 1, "confirmed slash link must dispatch one atomic transaction");
  assert.equal(confirmed.state.doc.textContent, "", "confirming /link must remove the slash command text");
  const storedLink = confirmed.state.storedMarks?.find((mark) => mark.type.name === "link");
  assert.equal(storedLink?.attrs.href, "target", "confirmed slash link must retain the link stored mark");
  assert.equal(writingLinkHref(confirmed.view as never), "target", "link prompt must read the stored link URL");
  const typedState = confirmed.state.apply(confirmed.state.tr.insertText("text", confirmed.state.selection.from));
  assert.equal(confirmed.serialize(typedState.doc), "[text](target)\n", "text typed after /link must use the confirmed link");
  assert.equal(applyWritingCommand(confirmed.view as never, "link", undefined, "updated"), true, "stored link URL must be updateable at the caret");
  assert.equal(confirmed.state.storedMarks?.find((mark) => mark.type.name === "link")?.attrs.href, "updated", "stored link update must replace its URL");
  assert.equal(applyWritingCommand(confirmed.view as never, "link", undefined, ""), true, "empty URL at a stored link caret must unlink future text");
  assert.equal(confirmed.state.storedMarks?.some((mark) => mark.type.name === "link"), false, "empty URL must remove the stored link");
  const unlinkedTypedState = confirmed.state.apply(confirmed.state.tr.insertText("text", confirmed.state.selection.from));
  assert.equal(confirmed.serialize(unlinkedTypedState.doc), "text\n", "text typed after unlinking a stored link must serialize unlinked");
}

{
  const source = "[/link](old \"title\")";
  const confirmed = makeLinkView(source, 6);
  assert.equal(applyWritingCommand(confirmed.view as never, "link", { from: 1, to: 6, query: "link" }, "target"), true, "slash link over titled link text must apply");
  assert.equal(confirmed.dispatches, 1, "titled slash link must dispatch one atomic transaction");
  const storedLink = confirmed.state.storedMarks?.find((mark) => mark.type.name === "link");
  assert.equal(storedLink?.attrs.href, "target", "titled slash link must retain the requested URL");
  assert.equal(storedLink?.attrs.title, "title", "titled slash link must retain the existing title");
  const typedState = confirmed.state.apply(confirmed.state.tr.insertText("text", confirmed.state.selection.from));
  assert.equal(confirmed.serialize(typedState.doc), "[text](target \"title\")\n", "text typed after titled /link must retain the title");
}

{
  const source = "[prefix /link](old \"title\")";
  const confirmed = makeLinkView(source, 13);
  assert.equal(applyWritingCommand(confirmed.view as never, "link", { from: 8, to: 13, query: "link" }, "target"), true, "partial titled slash link must apply");
  assert.equal(confirmed.dispatches, 1, "partial titled slash link must dispatch one atomic transaction");
  const typedState = confirmed.state.apply(confirmed.state.tr.insertText("next", confirmed.state.selection.from));
  assert.equal(confirmed.serialize(typedState.doc), "[prefix](old \"title\") [next](target \"title\")\n", "partial slash link must preserve the prefix link and use the target only for later input");
}

{
  const source = "prefix /link";
  const confirmed = makeLinkView(source, 12);
  assert.equal(applyWritingCommand(confirmed.view as never, "link", { from: 8, to: 13, query: "link" }, "target"), true, "partial unlinked slash link must apply");
  const typedState = confirmed.state.apply(confirmed.state.tr.insertText("next", confirmed.state.selection.from));
  assert.equal(confirmed.serialize(typedState.doc), "prefix [next](target)\n", "partial unlinked slash link must preserve text outside the consumed range");
}

{
  const source = "/link\n";
  const canonical = new CanonicalDocument();
  let delegate: EditorKitDelegate | undefined;
  const saves: string[] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const bridge = new EditorKitBridge(canonical, () => undefined, (nextDelegate) => {
    delegate = nextDelegate;
    return {
      saveItemWithPresave(note, presave) {
        presave?.();
        saves.push(note.content?.text as string);
      },
    };
  }, {
    setTimeout(handler) { const id = nextTimer++; timers.set(id, handler); return id; },
    clearTimeout(id) { timers.delete(id as number); },
  });
  bridge.start();
  void delegate!.onNoteValueChange?.({ uuid: "link-no-op", content: { text: source } });
  delegate!.setEditorRawText(source);

  const { schema, parse, serialize } = createWritingEnvironment();
  const doc = parse(source);
  let state = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, 6),
    plugins: [history()],
  });
  const beforeDoc = state.doc;
  const beforeUndoDepth = undoDepth(state);
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin(source);
  gate.finish(generation, source);
  let dispatches = 0;
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      dispatches += 1;
      state = state.apply(transaction);
      const markdown = serialize(state.doc);
      const origin = (transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META) ?? "user") as WritingMutationOrigin;
      if (!transaction.docChanged || !gate.markdownUpdated(generation, markdown, origin)) return;
      const proof = assessWritingMutation(source, markdown, origin);
      if (!proof.editable || !canonical.applyLocal(markdown)) return;
      bridge.notifyLocalChange(canonical.text);
    },
    focus() {},
    editable: true,
  };

  assert.equal(applyWritingCommand(view as never, "link", { from: 1, to: 6, query: "link" }, ""), false, "empty slash link outside a link must be a no-op");
  assert.equal(dispatches, 0, "empty slash link must not dispatch a deletion transaction");
  assert(beforeDoc.eq(state.doc), "empty slash link must leave the editor document unchanged");
  assert.equal(serialize(state.doc), source, "empty slash link must leave serialized Markdown unchanged");
  assert.equal(canonical.text, source, "empty slash link must leave canonical Markdown unchanged");
  assert.equal(undoDepth(state), beforeUndoDepth, "empty slash link must not add undo history");
  while (timers.size > 0) {
    const timer = timers.entries().next().value as [number, () => void];
    timers.delete(timer[0]);
    timer[1]();
  }
  assert.deepEqual(saves, [], "empty slash link must not request a bridge save");
  assert.equal(canonical.dirty, false, "empty slash link must not dirty the canonical document");
}

{
  const source = "A\n";
  const canonical = new CanonicalDocument();
  const { schema, parse, serialize } = createWritingEnvironment();
  let state = EditorState.create({ schema, doc: parse(source), plugins: [history()] });
  let latestTransaction: typeof state.tr | undefined;
  const writingReset = () => {
    state = EditorState.create({ schema, doc: parse("B\n"), plugins: [history()] });
  };
  const view = {
    get state() { return state; },
    dispatch(transaction: typeof state.tr) {
      latestTransaction = transaction;
      state = state.apply(transaction);
    },
    focus() {},
    editable: true,
  };
  const context = new Ctx(new Container(), new Clock());
  context.inject(parserCtx, parse).inject(editorViewCtx, view as never);

  // This is the actual ProseMirror history boundary used by Milkdown.
  state = state.apply(state.tr.insertText(" user", 1));
  assert.equal(undoDepth(state), 1, "A user edit must be undoable before the note switch");

  let delegate: EditorKitDelegate | undefined;
  const bridge = new EditorKitBridge(canonical, () => undefined, (nextDelegate) => {
    delegate = nextDelegate;
    return { saveItemWithPresave() {} };
  }, undefined, writingReset);
  bridge.start();
  await delegate!.onNoteValueChange?.({ uuid: "note-a", content: { text: source } });
  delegate!.setEditorRawText(source);
  await delegate!.onNoteValueChange?.({ uuid: "note-b", content: { text: "B\n" } });
  delegate!.setEditorRawText("B\n");
  delegate!.clearUndoHistory?.();

  assert.equal(canonical.text, "B\n");
  assert.equal(canonical.dirty, false);
  assert.equal(undoDepth(state), 0, "the host clear callback must establish an empty Writing history epoch");
  assert.equal(undo(state), false, "a switched note must not undo A's user edit");
  assert.equal(serialize(state.doc), "B\n");

  state = state.apply(state.tr.insertText(" user", 1));
  latestTransaction = undefined;
  assert.equal(undoDepth(state), 1, "B user edits must remain undoable");

  const external = { kind: "external-replace" as const, generation: 1, version: 1 };
  replaceAllWithOrigin(context, "B replacement\n", external);
  assert.equal(latestTransaction?.getMeta("addToHistory"), false, "external replacement must not enter history");
  assert.deepEqual(latestTransaction?.getMeta(WRITING_TRANSACTION_ORIGIN_META), external);
  assert.equal(undoDepth(state), 1, "external replacement must not mask the existing B user history");
  assert.equal(undo(state), true, "B user edit must still be undoable after external replacement");
  assert.equal(serialize(state.doc), "B replacement\n");
}

{
  const source = "- [ ] duplicate\n  - [ ] nested\n- [ ] duplicate\n- [ ] tail\n";
  const { parse } = createWritingEnvironment();
  const doc = parse(source);
  const positions: number[] = [];
  doc.descendants((node, position) => {
    if (node.type.name === "list_item" && node.attrs.checked != null) positions.push(position);
    return true;
  });
  assert.deepEqual(positions.map((position) => taskOrdinalAtDocumentPosition(doc, position)), [0, 1, 2, 3]);
  const ordinal = taskOrdinalAtDocumentPosition(doc, positions[2]);
  assert.equal(ordinal, 2, "Milkdown task node must resolve by document-order ordinal");
  const currentTask = analyzeMarkdown(source).tasks[ordinal!];
  assert(currentTask, "ordinal must resolve in fresh Markdown analysis");
  const result = deleteTask(source, currentTask, ordinal);
  assert.deepEqual(result.changeSet?.changes, [{ from: currentTask.itemStart, to: currentTask.itemEnd, insertedLength: 0 }]);
}

console.log(`Milkdown component boundary: ${cases.length} commands passed`);
