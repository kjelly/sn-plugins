import { useCallback, useEffect, useRef, useState } from "react";
import type { Ctx, MilkdownPlugin } from "@milkdown/ctx";
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, EditorStateReady, EditorViewReady, parserCtx, ParserReady, remarkStringifyOptionsCtx, rootCtx, serializerCtx, SerializerReady } from "@milkdown/core";
import { commonmark, docSchema, linkSchema, remarkMarker, remarkPreserveEmptyLinePlugin } from "@milkdown/preset-commonmark";
import { gfm } from "@milkdown/preset-gfm";
import { history } from "@milkdown/plugin-history";
import { listener, listenerCtx } from "@milkdown/plugin-listener";
import { $node, $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import type { EditorState } from "@milkdown/prose/state";
import { type Node as ProseNode } from "@milkdown/prose/model";
import type { EditorView as ProseEditorView } from "@milkdown/prose/view";
import { SlashProvider } from "@milkdown/plugin-slash";
import { toggleMark } from "@milkdown/prose/commands";
import { WritingControlRegistry, writingTaskIsHidden, type WritingControlState } from "./WritingTaskControls";
import { applyWritingOriginTransaction, assessWritingMutation, assessWritingRoundTrip, WRITING_TRANSACTION_ORIGIN_META, WritingEditorChangeGate, type WritingCapabilityProof, type WritingMutationOrigin, type WritingOriginState, type WritingRoundTripResult } from "./WritingEditorLifecycle";
import { scanWritingNormalization, WRITING_CODEC_OPTIONS, type WritingCodec } from "../markdown/writingNormalization.ts";
import { PERF_MARKS, PERF_MEASURES } from "../performance/PerfNames.ts";
import { isPerfTraceEnabled, markAndMeasurePerf, markPerf, measurePerf, recordPerfDuration } from "../performance/PerfTrace.ts";
import { writingEmptyTaskListItem } from "../markdown/writingTaskCodec.ts";
import { writingBlankLines } from "../markdown/writingBlankLines.ts";
import { applyWritingCommand, isWritingViewEditable, writingLinkHref, insertWritingMarkdown, WRITING_COMMANDS, COMMAND_ALIASES, type SlashMatch, type WritingCommandName } from "./WritingCommands";
import { isWritingBoldShortcut, isWritingInlineCodeShortcut, isWritingItalicShortcut, isWritingLinkShortcut, isWritingStrikeShortcut } from "./WritingShortcuts";
import { openExternalLink } from "../utils/linkOpener.ts";
import { REPEAT_TAG_REGEX, DONE_TAG_REGEX, deadlineStatus, formatIsoDate } from "../tasks/RecurringTasks.ts";
import { createWritingFoldingPlugin } from "./WritingFolding.ts";
import { createWritingShortcutsPlugin } from "./WritingShortcuts.ts";
import { createWritingSmartKeysPlugin } from "./WritingSmartKeys.ts";
import { processSmartPaste } from "../paste/SmartPaste.ts";
import {
  type InsertLibrary,
  type TemplateDefinition,
  type SnippetDefinition,
  resolveAllTemplates,
  resolveAllSnippets,
  expandTemplateVariables,
  extractNoteTitle,
} from "../templates/TemplateEngine.ts";
import { calloutBlockquoteView } from "./WritingCallouts.ts";
import { codeBlockEnhancedView } from "./WritingCodeBlock.ts";
import { LinkDialogModal } from "./LinkDialogModal.tsx";
import type { HeadingInfo } from "../markdown/analysis.ts";
import { buildWritingWindows, replaceWritingWindow, type WritingWindow } from "./WritingWindows.ts";
export type { WritingCommandName } from "./WritingCommands";

export type WritingCommand = { id: number; name: WritingCommandName };
export type InsertPayload = { id: number; markdown: string; cursorOffset?: number };
export type WritingHeadingNavigation = { id: number; index: number };

export type WritingEditorProps = {
  value: string;
  headings?: readonly HeadingInfo[];
  readOnly: boolean;
  writingProof: WritingCapabilityProof;
  onChange: (value: string, proof: WritingCapabilityProof, performanceSequence?: number) => boolean | void;
  command?: WritingCommand;
  insertPayload?: InsertPayload;
  headingNavigation?: WritingHeadingNavigation;
  library?: InsertLibrary;
  deadlineDay?: string;
  onCapabilityChange?: (result: WritingRoundTripResult, proofSource?: string, proof?: WritingCapabilityProof) => void;
  onLosslessFallback?: (value: string, result: WritingRoundTripResult, proof: WritingCapabilityProof) => void;
  onSelectWholeNote?: () => void;
  onSearchWholeNote?: () => void;
  onUndoWholeNote?: () => void;
  onRedoWholeNote?: () => void;
};

/** Writing owns empty-line preservation and canonical marker normalization. */
const excludedWritingCommonmark = new Set([
  ...remarkPreserveEmptyLinePlugin,
  ...remarkMarker,
]);
const filteredWritingCommonmark = commonmark.filter(
  (plugin) => !excludedWritingCommonmark.has(plugin),
);

/** Keep trailing empty paragraphs so Writing's blank-line codec stays lossless. */
export const writingDocSchema = $node("doc", () => ({
  content: "block+",
  parseMarkdown: {
    match: ({ type }) => type === "root",
    runner: (state, node, type) => {
      state.injectRoot(node, type);
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "doc",
    runner: (state, node) => {
      state.injectRoot("root", node.content);
    },
  },
}));

/** Prevent sanitized empty hrefs from remaining native navigation sinks. */
export const writingLinkSchema = linkSchema.extendSchema((previous) => (ctx) => {
  const schema = previous(ctx);
  const previousToDOM = schema.toDOM;
  if (!previousToDOM) return schema;
  return {
    ...schema,
    toDOM: (mark, inline) => {
      const rendered = previousToDOM(mark, inline);
      if (!Array.isArray(rendered)) return rendered;
      const attrs = rendered[1];
      if (!attrs || typeof attrs !== "object" || Array.isArray(attrs)) return rendered;
      return [rendered[0], { ...attrs, href: attrs.href || null }, ...rendered.slice(2)] as typeof rendered;
    },
  };
});

/** Writing's CommonMark preset, with the doc and link schemas owned by Writing. */
export const writingCommonmark: MilkdownPlugin[] = filteredWritingCommonmark.map((plugin) => {
  if (plugin === docSchema) return writingDocSchema;
  if (plugin === linkSchema[0]) return writingLinkSchema[0];
  if (plugin === linkSchema[1]) return writingLinkSchema[1];
  return plugin;
});

function setTaskListItemAttributes(dom: HTMLElement, node: ProseNode): void {
  dom.dataset.itemType = node.attrs.checked == null ? "list" : "task";
  if (node.attrs.label != null) dom.dataset.label = String(node.attrs.label);
  if (node.attrs.listType != null) dom.dataset.listType = String(node.attrs.listType);
  if (node.attrs.spread != null) dom.dataset.spread = String(node.attrs.spread);
  if (node.attrs.checked != null) {
    dom.dataset.checked = String(Boolean(node.attrs.checked));
    dom.dataset.writingHidden = String(writingTaskIsHidden(Boolean(node.attrs.checked)));
    const status = deadlineStatus(node.textContent);
    if (status) dom.dataset.deadlineStatus = status;
    else delete dom.dataset.deadlineStatus;
  } else {
    delete dom.dataset.checked;
    delete dom.dataset.writingHidden;
    delete dom.dataset.deadlineStatus;
  }
}

function taskListItemView(
  node: ProseNode,
  view: ProseEditorView,
  getPos: () => number | undefined,
  readOnlyRef: { current: boolean },
  controls: WritingControlRegistry,
) {
  const dom = document.createElement("li");
  setTaskListItemAttributes(dom, node);
  const isReadOnly = () => readOnlyRef.current;
  let input: HTMLInputElement | undefined;
  let deleteButton: HTMLButtonElement | undefined;
  let contentDOM: HTMLElement;

  const refresh = () => {
    const disabled = isReadOnly();
    if (input) {
      input.disabled = disabled;
      input.setAttribute("aria-label", input.checked ? "Mark task incomplete" : "Mark task complete");
    }
    if (deleteButton) deleteButton.disabled = disabled;
  };

  if (node.attrs.checked != null) {
    input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(node.attrs.checked);
    input.className = "task-checkbox";
    input.setAttribute("aria-label", input.checked ? "Mark task incomplete" : "Mark task complete");
    input.disabled = isReadOnly();
    input.addEventListener("click", (event) => {
      if (isReadOnly()) {
        event.preventDefault();
        return;
      }
      const position = getPos();
      if (position === undefined) return;
      const currentNode = view.state.doc.nodeAt(position);
      if (!currentNode || currentNode.type.name !== "list_item") return;
      const nextChecked = input ? input.checked : !currentNode.attrs.checked;
      const tr = view.state.tr.setNodeMarkup(position, undefined, { ...currentNode.attrs, checked: nextChecked });
      tr.setMeta(WRITING_TRANSACTION_ORIGIN_META, { kind: "command", command: "task" });

      // If task contains @repeat(...), update @done tag
      const textContent = currentNode.textContent;
      if (REPEAT_TAG_REGEX.test(textContent)) {
        const todayStr = formatIsoDate(new Date());
        if (nextChecked) {
          if (DONE_TAG_REGEX.test(textContent)) {
            currentNode.descendants((childNode, childOffset) => {
              if (childNode.isText && childNode.text && DONE_TAG_REGEX.test(childNode.text)) {
                const match = childNode.text.match(DONE_TAG_REGEX);
                if (match && match.index !== undefined) {
                  const start = position + 1 + childOffset + match.index;
                  const end = start + match[0].length;
                  tr.replaceWith(start, end, view.state.schema.text(`@done(${todayStr})`));
                }
                return false;
              }
              return true;
            });
          } else {
            const firstChild = currentNode.firstChild;
            if (firstChild) {
              const insertPos = position + 1 + firstChild.nodeSize - 1;
              tr.insert(insertPos, view.state.schema.text(` @done(${todayStr})`));
            }
          }
        } else {
          currentNode.descendants((childNode, childOffset) => {
            if (childNode.isText && childNode.text && DONE_TAG_REGEX.test(childNode.text)) {
              const fullMatch = childNode.text.match(/\s*@done\([^)]*\)/i);
              if (fullMatch && fullMatch.index !== undefined) {
                const start = position + 1 + childOffset + fullMatch.index;
                const end = start + fullMatch[0].length;
                tr.delete(start, end);
              }
              return false;
            }
            return true;
          });
        }
      }

      view.dispatch(tr);
    });
    dom.append(input);
    contentDOM = document.createElement("div");
    contentDOM.className = "task-content";
    contentDOM.dataset.taskContent = "true";
    dom.append(contentDOM);
    deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "task-delete";
    deleteButton.textContent = "×";
    deleteButton.setAttribute("aria-label", "Delete task");
    deleteButton.title = "Delete task";
    deleteButton.disabled = isReadOnly();
    deleteButton.addEventListener("mousedown", (event) => event.preventDefault());
    deleteButton.addEventListener("click", (event) => {
      event.preventDefault();
      if (isReadOnly()) return;
      const position = getPos();
      if (position === undefined) return;
      const currentNode = view.state.doc.nodeAt(position);
      if (!currentNode || currentNode.type.name !== "list_item") return;
      const tr = view.state.tr.delete(position, position + currentNode.nodeSize);
      tr.setMeta(WRITING_TRANSACTION_ORIGIN_META, { kind: "command", command: "task" });
      view.dispatch(tr);
    });
    dom.append(deleteButton);
  } else {
    contentDOM = dom;
  }

  const controlState: WritingControlState = { get readOnly() { return isReadOnly(); }, refresh };
  const unregister = controls.add(controlState);
  refresh();

  return {
    dom,
    contentDOM,
    update(next: ProseNode) {
      if (next.type !== node.type || (next.attrs.checked == null) !== (node.attrs.checked == null)) return false;
      setTaskListItemAttributes(dom, next);
      if (input) {
        input.checked = Boolean(next.attrs.checked);
        input.setAttribute("aria-label", input.checked ? "Mark task incomplete" : "Mark task complete");
      }
      refresh();
      return true;
    },
    stopEvent(event: Event) { return event.target === input || event.target === deleteButton; },
    destroy() { unregister(); },
  };
}

function slashMatch(view: ProseEditorView): SlashMatch | undefined {
  if (view.composing) return undefined;
  const { selection } = view.state;
  if (!selection.empty) return undefined;
  const beforeCursor = selection.$from.parent.textContent.slice(0, selection.$from.parentOffset);
  const match = beforeCursor.match(/(?:^|\s)\/([\w-]*)$/);
  if (!match) return undefined;
  const from = selection.$from.pos - match[0].length + (match[0][0] === " " ? 1 : 0);
  return { from, to: selection.from, query: match[1].toLowerCase() };
}

type WritingEditability = { readOnlyRef: { current: boolean }; capabilityRef: { current: boolean } };
type LinkRequest = (view: ProseEditorView, range?: SlashMatch) => void;
type WritingSelectionBookmark = ReturnType<EditorState["selection"]["getBookmark"]>;

function canApplyWritingLink(view: ProseEditorView, editability: WritingEditability): boolean {
  return !editability.readOnlyRef.current && editability.capabilityRef.current && isWritingViewEditable(view);
}

type SlashItem =
  | { kind: "command"; name: WritingCommandName; label: string; badge?: string }
  | { kind: "callout"; calloutType: "note" | "tip" | "important" | "warning" | "caution"; label: string; badge: string }
  | { kind: "template"; template: TemplateDefinition; label: string; badge: string }
  | { kind: "snippet"; snippet: SnippetDefinition; label: string; badge: string };

function slashMenuPlugin(
  editability: WritingEditability,
  onRequestLinkRef: { current?: LinkRequest },
  libraryRef?: { current?: InsertLibrary },
  serializerRef?: { current?: (doc: ProseNode) => string },
  parserRef?: { current?: (markdown: string) => ProseNode | undefined },
) {
  return $prose(() => {
    let selectedIndex = 0;
    let currentItems: SlashItem[] = [];
    let isMenuVisible = false;
    let currentView: ProseEditorView | undefined;
    let menuEl: HTMLDivElement | undefined;
    let slashProvider: SlashProvider | undefined;

    const executeItem = (item: SlashItem) => {
      if (!currentView) return;
      const range = slashMatch(currentView);
      if (menuEl) menuEl.hidden = true;
      isMenuVisible = false;
      slashProvider?.hide();

      if (item.kind === "command") {
        if (item.name === "link") {
          if (canApplyWritingLink(currentView, editability)) onRequestLinkRef.current?.(currentView, range);
        }
        else applyWritingCommand(currentView, item.name, range);
      } else if (item.kind === "callout") {
        if (parserRef?.current) {
          const calloutText = `> [!${item.calloutType.toUpperCase()}]\n> `;
          insertWritingMarkdown(currentView, parserRef.current, calloutText, range);
        }
      } else if (item.kind === "template") {
        const selText = currentView.state.doc.textBetween(currentView.state.selection.from, currentView.state.selection.to);
        const noteText = serializerRef?.current ? serializerRef.current(currentView.state.doc) : "";
        const noteTitle = extractNoteTitle(noteText);
        const expanded = expandTemplateVariables(item.template.content, {
          date: new Date(),
          noteTitle,
          selection: selText,
        });
        if (parserRef?.current) {
          insertWritingMarkdown(currentView, parserRef.current, expanded.text, range, expanded.cursorOffset);
        }
      } else if (item.kind === "snippet") {
        const selText = currentView.state.doc.textBetween(currentView.state.selection.from, currentView.state.selection.to);
        const noteText = serializerRef?.current ? serializerRef.current(currentView.state.doc) : "";
        const noteTitle = extractNoteTitle(noteText);
        const expanded = expandTemplateVariables(item.snippet.content, {
          date: new Date(),
          noteTitle,
          selection: selText,
        });
        if (parserRef?.current) {
          insertWritingMarkdown(currentView, parserRef.current, expanded.text, range, expanded.cursorOffset);
        }
      }
    };

    const updateSelectionUI = () => {
      if (!menuEl) return;
      const buttons = menuEl.querySelectorAll<HTMLButtonElement>(".slash-command");
      buttons.forEach((btn, idx) => {
        btn.classList.toggle("selected", idx === selectedIndex);
        if (idx === selectedIndex) {
          btn.scrollIntoView({ block: "nearest" });
        }
      });
    };

    return new Plugin({
      key: new PluginKey("markdown-notes-plus-slash-menu"),
      view: (initialView) => {
        const menu = document.createElement("div");
        menuEl = menu;
        menu.className = "slash-menu";
        menu.setAttribute("role", "menu");
        menu.hidden = true;
        const provider = new SlashProvider({
          content: menu,
          root: initialView.dom.parentElement ?? undefined,
          shouldShow: (view) => slashMatch(view) !== undefined,
        });
        slashProvider = provider;
        currentView = initialView;

        const refresh = (view: ProseEditorView, previous?: EditorState) => {
          currentView = view;
          const match = slashMatch(view);
          if (!match) {
            isMenuVisible = false;
            menu.hidden = true;
            provider.hide();
            return;
          }
          const q = match.query.toLowerCase().trim();

          const commandItems: SlashItem[] = WRITING_COMMANDS.filter((command) => {
            if (!q) return true;
            return command.includes(q) || COMMAND_ALIASES[command]?.some((alias) => alias.includes(q));
          }).map((command) => ({
            kind: "command" as const,
            name: command,
            label: `/${command}`,
          }));

          const calloutCandidates: Array<{ calloutType: "note" | "tip" | "important" | "warning" | "caution"; label: string }> = [
            { calloutType: "note", label: "/note" },
            { calloutType: "tip", label: "/tip" },
            { calloutType: "important", label: "/important" },
            { calloutType: "warning", label: "/warning" },
            { calloutType: "caution", label: "/caution" },
          ];
          const calloutItems: SlashItem[] = calloutCandidates.filter((c) => {
            if (!q) return true;
            return c.calloutType.includes(q) || c.label.includes(q) || "callout".includes(q);
          }).map((c) => ({
            kind: "callout" as const,
            calloutType: c.calloutType,
            label: c.label,
            badge: "Callout",
          }));

          const library = libraryRef?.current;
          const templates = library ? resolveAllTemplates(library) : [];
          const templateItems: SlashItem[] = templates.filter((t) => {
            if (!q) return true;
            return t.name.toLowerCase().includes(q) || (t.category && t.category.toLowerCase().includes(q)) || "template".includes(q);
          }).map((t) => ({
            kind: "template" as const,
            template: t,
            label: `/${t.name.toLowerCase().replace(/\s+/g, "-")}`,
            badge: "Template",
          }));

          const snippets = library ? resolveAllSnippets(library) : [];
          const snippetItems: SlashItem[] = snippets.filter((s) => {
            if (!q) return true;
            return s.trigger.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || "snippet".includes(q);
          }).map((s) => ({
            kind: "snippet" as const,
            snippet: s,
            label: `/${s.trigger}`,
            badge: "Snippet",
          }));

          currentItems = [...commandItems, ...calloutItems, ...snippetItems, ...templateItems];

          if (currentItems.length === 0) {
            isMenuVisible = false;
            menu.hidden = true;
            provider.hide();
            return;
          }
          if (selectedIndex >= currentItems.length) selectedIndex = 0;
          isMenuVisible = true;

          menu.replaceChildren(...currentItems.map((item, idx) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = `slash-command ${idx === selectedIndex ? "selected" : ""}`;
            button.setAttribute("role", "menuitem");

            const labelSpan = document.createElement("span");
            labelSpan.textContent = item.label;
            button.appendChild(labelSpan);

            if (item.badge) {
              const badgeSpan = document.createElement("span");
              badgeSpan.className = "slash-item-badge";
              badgeSpan.textContent = item.badge;
              button.appendChild(badgeSpan);
            }

            button.addEventListener("mousedown", (event) => event.preventDefault());
            button.addEventListener("click", () => {
              executeItem(item);
            });
            return button;
          }));
          menu.hidden = false;
          provider.update(view, previous);
        };

        initialView.dom.parentElement?.append(menu);
        refresh(initialView);
        return {
          update(view: ProseEditorView, previous: EditorState) { refresh(view, previous); },
          destroy() { provider.destroy(); menu.remove(); menuEl = undefined; slashProvider = undefined; },
        };
      },
      props: {
        handleKeyDown(_view, event) {
          if (!isMenuVisible || currentItems.length === 0) return false;

          if (event.key === "ArrowDown") {
            event.preventDefault();
            selectedIndex = (selectedIndex + 1) % currentItems.length;
            updateSelectionUI();
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            selectedIndex = (selectedIndex - 1 + currentItems.length) % currentItems.length;
            updateSelectionUI();
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            const item = currentItems[selectedIndex] ?? currentItems[0];
            if (item) {
              executeItem(item);
              return true;
            }
          }
          if (event.key === "Escape") {
            event.preventDefault();
            isMenuVisible = false;
            if (menuEl) menuEl.hidden = true;
            slashProvider?.hide();
            return true;
          }
          return false;
        },
      },
    });
  });
}

function writingKeyboardShortcutsPlugin(editability: WritingEditability, onRequestLinkRef: { current?: LinkRequest }) {
  return $prose(() => new Plugin({
    key: new PluginKey("markdown-notes-plus-writing-shortcuts"),
    props: {
      handleKeyDown(view, event) {
        if (view.composing || event.isComposing || !isWritingViewEditable(view) || editability.readOnlyRef.current) return false;
        if (isWritingLinkShortcut(event)) {
          if (!canApplyWritingLink(view, editability)) return false;
          event.preventDefault();
          onRequestLinkRef.current?.(view);
          return true;
        }
        if (isWritingBoldShortcut(event)) {
          const type = view.state.schema.marks.strong;
          if (type) {
            event.preventDefault();
            toggleMark(type)(view.state, view.dispatch);
            return true;
          }
        }
        if (isWritingItalicShortcut(event)) {
          const type = view.state.schema.marks.em;
          if (type) {
            event.preventDefault();
            toggleMark(type)(view.state, view.dispatch);
            return true;
          }
        }
        if (isWritingStrikeShortcut(event)) {
          const type = view.state.schema.marks.strike_through;
          if (type) {
            event.preventDefault();
            toggleMark(type)(view.state, view.dispatch);
            return true;
          }
        }
        if (isWritingInlineCodeShortcut(event)) {
          const type = view.state.schema.marks.inline_code;
          if (type) {
            event.preventDefault();
            toggleMark(type)(view.state, view.dispatch);
            return true;
          }
        }
        return false;
      },
    },
  }));
}

function writingLinkClickHandlerPlugin() {
  return $prose(() => new Plugin({
    key: new PluginKey("markdown-notes-plus-link-click"),
    props: {
      handleClick(_view, _pos, event) {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest("a");
        if (anchor) {
          event.preventDefault();
          event.stopPropagation();
          const href = anchor.getAttribute("href");
          if (href) {
            openExternalLink(href);
          }
          return true;
        }
        return false;
      },
    },
  }));
}

function writingPastePlugin(
  editability: WritingEditability,
  parserRef: { current?: (markdown: string) => ProseNode | undefined },
) {
  return $prose(() => new Plugin({
    key: new PluginKey("markdown-notes-plus-smart-paste"),
    props: {
      handlePaste(view, event) {
        if (editability.readOnlyRef.current || !editability.capabilityRef.current) return false;
        const clipboard = event.clipboardData;
        if (!clipboard) return false;

        const plainText = clipboard.getData("text/plain");
        const htmlText = clipboard.getData("text/html");
        const selectedText = view.state.selection.empty
          ? undefined
          : view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, "\n");
        const result = processSmartPaste({ text: plainText, html: htmlText }, selectedText);
        if (result.type === "text" || !parserRef.current) return false;

        event.preventDefault();
        return insertWritingMarkdown(view, parserRef.current, result.content);
      },
    },
  }));
}

const writingOriginPluginKey = new PluginKey<WritingOriginState>("markdown-notes-plus-writing-origin");
const writingOriginPlugin = new Plugin({
  key: writingOriginPluginKey,
  state: {
    init: () => ({ origin: "user" } satisfies WritingOriginState),
    apply: applyWritingOriginTransaction,
  },
});

function createWritingPerformancePlugin(onInputStart: () => void, onTransactionStart: () => void, onViewUpdate: () => void): Plugin {
  return new Plugin({
    key: new PluginKey("markdown-notes-plus-writing-performance"),
    props: {
      handleDOMEvents: {
        beforeinput: () => {
          onInputStart();
          return false;
        },
      },
    },
    filterTransaction(transaction) {
      if (!transaction.docChanged) return true;
      const origin = transaction.getMeta(WRITING_TRANSACTION_ORIGIN_META) as WritingMutationOrigin | undefined;
      if (origin === undefined || origin === "user" || origin.kind === "command") onTransactionStart();
      return true;
    },
    view: () => ({
      update(view, previousState) {
        if (view.state.doc.eq(previousState.doc)) return;
        const origin = writingOriginPluginKey.getState(view.state)?.origin;
        if (origin === "user" || origin?.kind === "command") onViewUpdate();
      },
    }),
  });
}

export function replaceAllWithOrigin(ctx: Ctx, markdown: string, origin: WritingMutationOrigin): void {
  const view = ctx.get(editorViewCtx);
  const doc = ctx.get(parserCtx)(markdown);
  if (!doc) return;
  view.dispatch(view.state.tr
    .replaceWith(0, view.state.doc.content.size, doc.content)
    .setMeta("addToHistory", false)
    .setMeta(WRITING_TRANSACTION_ORIGIN_META, origin));
}

type WritingEditorValueSync = {
  gate: WritingEditorChangeGate;
  generation: number;
  value: string;
  replace: (value: string, origin: WritingMutationOrigin) => void;
  serialize: () => string;
  codec?: WritingCodec;
  report: (result: WritingRoundTripResult) => void;
};

type WritingEditorConfiguration = {
  host: HTMLDivElement;
  value: string;
  readOnlyRef: { current: boolean };
  controls: WritingControlRegistry;
  serializerRef?: { current?: (doc: ProseNode) => string };
  parserRef?: { current?: (markdown: string) => ProseNode | undefined };
  libraryRef?: { current?: InsertLibrary };
  editability: WritingEditability;
  onRequestLinkRef: { current?: LinkRequest };
  onInputStart: () => void;
  onTransactionStart: () => void;
  onViewUpdate: () => void;
  onMarkdownUpdated: (ctx: Ctx, markdown: string) => void;
};

type PendingLinkDialog = {
  initialValue: string;
  bookmark: WritingSelectionBookmark;
  range?: SlashMatch;
  generation: number;
  sourceValue: string;
};

function sameWritingCapabilityProof(left: WritingCapabilityProof, right: WritingCapabilityProof): boolean {
  return left.documentInstanceId === right.documentInstanceId &&
    left.documentRevision === right.documentRevision &&
    left.documentGeneration === right.documentGeneration &&
    left.editorGeneration === right.editorGeneration;
}

/** Own the complete pre-create Writing editor composition. */
export function configureWritingEditor(editor: Editor, {
  host,
  value,
  readOnlyRef,
  controls,
  serializerRef,
  parserRef,
  libraryRef,
  editability,
  onRequestLinkRef,
  onInputStart,
  onTransactionStart,
  onViewUpdate,
  onMarkdownUpdated,
}: WritingEditorConfiguration): Editor {
  const profileNodeViews = isPerfTraceEnabled();
  let taskNodeViewDuration = 0;
  return editor
    .config((ctx) => {
      ctx.set(rootCtx, host);
      ctx.set(defaultValueCtx, value);
      ctx.update(remarkStringifyOptionsCtx, (options) => ({
        ...options,
        ...WRITING_CODEC_OPTIONS,
      }));
      ctx.update(editorViewOptionsCtx, (options) => ({
        ...options,
        editable: () => !readOnlyRef.current && editability.capabilityRef.current,
        nodeViews: {
          ...options.nodeViews,
          list_item: (node, view, getPos) => {
            const start = profileNodeViews ? performance.now() : 0;
            const nodeView = taskListItemView(node, view, getPos, readOnlyRef, controls);
            if (profileNodeViews) taskNodeViewDuration += performance.now() - start;
            return nodeView;
          },
          blockquote: (node, view, getPos) => calloutBlockquoteView(node, view, getPos),
          code_block: (node, view, getPos) => codeBlockEnhancedView(node, view, getPos),
          fence: (node, view, getPos) => codeBlockEnhancedView(node, view, getPos),
        },
      }));
    })
    .use(writingCommonmark)
    .use(gfm)
    .use(writingEmptyTaskListItem)
    .use(writingBlankLines)
    .use(history)
    .use(listener)
    .config((ctx) => {
      ctx.get(listenerCtx).markdownUpdated((listenerContext, markdown) => onMarkdownUpdated(listenerContext, markdown));
      if (parserRef) parserRef.current = (markdown: string) => ctx.get(parserCtx)(markdown);
    })
    .use((ctx) => async () => {
      await ctx.wait(SerializerReady);
      if (serializerRef) serializerRef.current = (doc: ProseNode) => ctx.get(serializerCtx)(doc);
      if (parserRef) parserRef.current = (markdown: string) => ctx.get(parserCtx)(markdown);
    })
    .use($prose(() => writingOriginPlugin))
    .use($prose(() => createWritingPerformancePlugin(onInputStart, onTransactionStart, onViewUpdate)))
    .use($prose(() => createWritingFoldingPlugin()))
    .use($prose(() => createWritingShortcutsPlugin()))
    .use($prose(() => createWritingSmartKeysPlugin()))
    .use(writingLinkClickHandlerPlugin())
    .use(writingPastePlugin(editability, parserRef ?? { current: undefined }))
    .use(slashMenuPlugin(editability, onRequestLinkRef, libraryRef, serializerRef, parserRef))
    .use(writingKeyboardShortcutsPlugin(editability, onRequestLinkRef))
    .use((ctx) => async () => {
      if (!isPerfTraceEnabled()) return;
      await ctx.wait(ParserReady);
      markAndMeasurePerf(PERF_MARKS.milkdownParserReady, PERF_MEASURES.milkdownSetup, PERF_MARKS.milkdownCreateStart, {}, true);
      await ctx.wait(EditorStateReady);
      markAndMeasurePerf(PERF_MARKS.milkdownStateReady, PERF_MEASURES.milkdownInitialState, PERF_MARKS.milkdownParserReady, {}, true);
      await ctx.wait(EditorViewReady);
      markAndMeasurePerf(PERF_MARKS.milkdownViewReady, PERF_MEASURES.milkdownInitialView, PERF_MARKS.milkdownStateReady, {}, true);
      recordPerfDuration(PERF_MEASURES.writingTaskNodeViews, taskNodeViewDuration, {}, true);
    });
}

/** Keep the Milkdown document and capability proof aligned with canonical text. */
export function synchronizeWritingEditorValue({ gate, generation, value, replace, serialize, codec, report }: WritingEditorValueSync): WritingRoundTripResult {
  const preflight = scanWritingNormalization(value);
  if (preflight.unsupportedReason) {
    const proof: WritingRoundTripResult = { kind: "unsupported", editable: false, reason: preflight.unsupportedReason };
    report(proof);
    return proof;
  }
  try {
    if (gate.renderedMarkdown !== value) {
      const origin = gate.suppressExternalUpdate(generation, value);
      if (origin) replace(value, origin);
    }
    const proof = assessWritingRoundTrip(value, serialize(), codec);
    report(proof);
    return proof;
  } catch {
    const proof: WritingRoundTripResult = { kind: "unsupported", editable: false, reason: "Writing could not parse this Markdown; use Source mode." };
    report(proof);
    return proof;
  }
}

/** Milkdown CommonMark + GFM writing mode. Source remains the canonical owner. */
export function WritingEditor({
  value,
  headings,
  readOnly,
  writingProof,
  onChange,
  command,
  insertPayload,
  headingNavigation,
  library,
  deadlineDay,
  onCapabilityChange,
  onLosslessFallback,
  onSelectWholeNote,
  onSearchWholeNote,
  onUndoWholeNote,
  onRedoWholeNote,
}: WritingEditorProps) {
  const windowPlanRef = useRef<{ source: string; windows: WritingWindow[] }>();
  const windowPlanInitialized = useRef(false);
  if (!windowPlanInitialized.current) {
    const windows = headings ? buildWritingWindows(value, headings) : undefined;
    if (windows) windowPlanRef.current = { source: value, windows };
    windowPlanInitialized.current = true;
  }
  const [activeWindowIndex, setActiveWindowIndex] = useState(0);
  const windowPlan = windowPlanRef.current;
  const activeWindow = windowPlan?.windows[activeWindowIndex];
  const editorValue = activeWindow ? value.slice(activeWindow.from, activeWindow.to) : value;
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor>();
  const gate = useRef(new WritingEditorChangeGate());
  const generationRef = useRef(0);
  const onChangeRef = useRef(onChange);
  const valueRef = useRef(editorValue);
  const fullValueRef = useRef(value);
  const fullProofCacheRef = useRef<{ source: string; result: WritingRoundTripResult }>();
  const headingsRef = useRef(headings);
  const headingNavigationRef = useRef(headingNavigation);
  const readOnlyRef = useRef(readOnly);
  const previousReadOnlyRef = useRef(readOnly);
  const controlsRef = useRef(new WritingControlRegistry());
  const serializerRef = useRef<(doc: ProseNode) => string>();
  const parserRef = useRef<(markdown: string) => ProseNode | undefined>();
  const libraryRef = useRef<InsertLibrary | undefined>(library);
  libraryRef.current = library;
  const commandRef = useRef(command);
  const insertPayloadRef = useRef(insertPayload);
  insertPayloadRef.current = insertPayload;
  const capabilityRef = useRef(false);
  const documentGenerationRef = useRef(0);
  const transactionSequenceRef = useRef(0);
  const pendingTransactionSequenceRef = useRef<number>();
  const onRequestLinkRef = useRef<LinkRequest>();
  const [linkDialog, setLinkDialog] = useState<PendingLinkDialog>();
  const appliedCommand = useRef<number>();
  const appliedInsert = useRef<number>();
  onChangeRef.current = onChange;
  valueRef.current = editorValue;
  fullValueRef.current = value;
  headingsRef.current = headings;
  headingNavigationRef.current = headingNavigation;
  readOnlyRef.current = readOnly;
  commandRef.current = command;
  const onCapabilityChangeRef = useRef(onCapabilityChange);
  onCapabilityChangeRef.current = onCapabilityChange;
  const onLosslessFallbackRef = useRef(onLosslessFallback);
  onLosslessFallbackRef.current = onLosslessFallback;
  const writingProofRef = useRef(writingProof);

  const markWritingInteractive = (view: ProseEditorView) => {
    if (!view.editable || readOnlyRef.current || !capabilityRef.current) return;
    markAndMeasurePerf(
      PERF_MARKS.writingInteractive,
      PERF_MEASURES.contextToWritingInteractive,
      PERF_MARKS.contextReceived,
      {},
      true,
    );
  };

  useEffect(() => {
    const today = deadlineDay ? new Date(`${deadlineDay}T00:00:00`) : new Date();
    host.current?.querySelectorAll<HTMLElement>('li[data-item-type="task"]').forEach((task) => {
      const status = deadlineStatus(task.textContent ?? "", today);
      if (status) task.dataset.deadlineStatus = status;
      else delete task.dataset.deadlineStatus;
    });
  }, [deadlineDay]);

  const cancelLinkDialog = useCallback(() => setLinkDialog(undefined), []);
  const requestLink = useCallback((view: ProseEditorView, range?: SlashMatch) => {
    if (!canApplyWritingLink(view, { readOnlyRef, capabilityRef })) return;
    if (range && (range.from < 0 || range.to < range.from || range.to > view.state.doc.content.size)) return;
    setLinkDialog({
      initialValue: writingLinkHref(view) ?? "",
      bookmark: view.state.selection.getBookmark(),
      range,
      generation: generationRef.current,
      sourceValue: valueRef.current,
    });
  }, []);
  onRequestLinkRef.current = requestLink;

  const reportCapability = (
    result: WritingRoundTripResult,
    _force = false,
    proofSource = valueRef.current,
    proof = writingProofRef.current,
  ) => {
    let documentResult = result;
    const documentSource = windowPlanRef.current ? fullValueRef.current : proofSource;
    // Both the rendered slice and the complete canonical note must be
    // lossless. A full-note proof cannot legitimize a lossy slice view.
    if (windowPlanRef.current && result.kind === "unsupported") {
      documentResult = { kind: "unsupported", editable: false, reason: "This section cannot be rendered losslessly; use Source mode." };
    } else if (windowPlanRef.current) {
      const cached = fullProofCacheRef.current;
      if (cached?.source === documentSource) documentResult = cached.result;
      else {
        const editor = editorRef.current;
        documentResult = editor?.action((ctx) => {
          const codec: WritingCodec = {
            parse: (source) => ctx.get(parserCtx)(source),
            serialize: (document) => ctx.get(serializerCtx)(document),
          };
          markPerf(PERF_MARKS.fullProofParseStart, {}, true);
          const document = codec.parse(documentSource);
          markAndMeasurePerf(PERF_MARKS.fullProofParseEnd, PERF_MEASURES.fullProofParse, PERF_MARKS.fullProofParseStart, {}, true);
          if (!document) return { kind: "unsupported", editable: false, reason: "Writing could not parse this note; use Source mode." };
          markPerf(PERF_MARKS.fullProofSerializeStart, {}, true);
          const serialized = codec.serialize(document);
          markAndMeasurePerf(PERF_MARKS.fullProofSerializeEnd, PERF_MEASURES.fullProofSerialize, PERF_MARKS.fullProofSerializeStart, {}, true);
          markPerf(PERF_MARKS.fullProofClassifyStart, {}, true);
          const result = assessWritingRoundTrip(documentSource, serialized, codec);
          markAndMeasurePerf(PERF_MARKS.fullProofClassifyEnd, PERF_MEASURES.fullProofClassify, PERF_MARKS.fullProofClassifyStart, {}, true);
          return result;
        }) ?? { kind: "unsupported", editable: false, reason: "Writing codec proof is unavailable; use Source mode." };
        fullProofCacheRef.current = { source: documentSource, result: documentResult };
      }
    }
    // A slice can propose formatting, but only the complete note can supply
    // the preview. Never enable a lossy slice with a lossless whole-note proof.
    if (windowPlanRef.current && !result.editable && documentResult.editable) {
      documentResult = { kind: "unsupported", editable: false, reason: "This section cannot be rendered losslessly; use Source mode." };
    }
    capabilityRef.current = documentResult.editable;
    onCapabilityChangeRef.current?.(documentResult, documentSource, proof);
  };

  const synchronizeEditorValue = (
    target: string,
    forceReport = false,
    proof = writingProofRef.current,
  ): WritingRoundTripResult | undefined => {
    const editor = editorRef.current;
    if (!editor) return undefined;
    if (gate.current.renderedMarkdown !== target) documentGenerationRef.current += 1;
    markPerf(PERF_MARKS.roundtripProofStart, {}, true);
    const result = synchronizeWritingEditorValue({
      gate: gate.current,
      generation: generationRef.current,
      value: target,
      replace: (next, origin) => editor.action((ctx) => replaceAllWithOrigin(ctx, next, origin)),
      serialize: () => editor.action((ctx) => ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc)),
      codec: {
        parse: (markdown) => editor.action((ctx) => ctx.get(parserCtx)(markdown)),
        serialize: (document) => editor.action((ctx) => ctx.get(serializerCtx)(document)),
      },
      report: (result) => {
        // The replacement and its serializer round-trip have completed in the
        // passive sync that called this function. Publish the matching proof
        // before notifying App; stale editor callbacks keep their old proof.
        if (result.kind !== "unsupported" && editorRef.current === editor) writingProofRef.current = proof;
        reportCapability(result, forceReport, target, proof);
      },
    });
    markAndMeasurePerf(
      PERF_MARKS.roundtripProofEnd,
      PERF_MEASURES.roundtripProof,
      PERF_MARKS.roundtripProofStart,
      {},
      true,
    );
    if (result.kind === "unsupported" && editorRef.current === editor) {
      // Do not leave a stale projection visible while App admits the document
      // to Source-only mode. This also handles a protected update that lands
      // before an async Milkdown create() promise has settled.
      editorRef.current = undefined;
      void editor.destroy();
    }
    if (result.kind !== "unsupported" && editorRef.current === editor) writingProofRef.current = proof;
    return result;
  };

  const applyPendingCommand = () => {
    const editor = editorRef.current;
    const pending = commandRef.current;
    if (!editor || !pending || appliedCommand.current === pending.id) return;
    appliedCommand.current = pending.id;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      if (pending.name === "link") onRequestLinkRef.current?.(view);
      else applyWritingCommand(view, pending.name);
    });
  };

  const applyPendingInsert = () => {
    const editor = editorRef.current;
    const pending = insertPayloadRef.current;
    if (!editor || !pending || appliedInsert.current === pending.id) return;
    appliedInsert.current = pending.id;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const parser = (md: string) => ctx.get(parserCtx)(md);
      insertWritingMarkdown(view, parser, pending.markdown, undefined, pending.cursorOffset);
    });
  };

  const applyHeadingNavigation = () => {
    const navigation = headingNavigationRef.current;
    if (!navigation) return;
    const plan = windowPlanRef.current;
    const allHeadings = headingsRef.current;
    let localIndex = navigation.index;
    if (plan && allHeadings) {
      const target = allHeadings[navigation.index];
      if (!target) return;
      const targetWindowIndex = plan.windows.findIndex((window) => target.from >= window.from && target.from < window.to);
      if (targetWindowIndex < 0) return;
      if (targetWindowIndex !== activeWindowIndex) {
        setActiveWindowIndex(targetWindowIndex);
        return;
      }
      localIndex = allHeadings.slice(0, navigation.index).filter((heading) => heading.from >= plan.windows[targetWindowIndex].from).length;
    }
    editorRef.current?.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const heading = view.dom.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")[localIndex];
      if (!heading) return;
      heading.scrollIntoView({ block: "center" });
      view.focus();
    });
  };

  useEffect(() => {
    if (!host.current) return undefined;
    const hostElement = host.current;
    let cancelled = false;
    capabilityRef.current = false;
    const generation = gate.current.begin(editorValue);
    generationRef.current = generation;
    markPerf(PERF_MARKS.writingPreflightStart, {}, true);
    // A window can be locally safe while a later section is Source-only.
    // Reject the complete note before paying for either Milkdown creation or
    // its whole-document codec proof; the scanner retains the exact source.
    const preflight = scanWritingNormalization(fullValueRef.current);
    const fragmentPreflight = windowPlanRef.current && !preflight.unsupportedReason
      ? scanWritingNormalization(editorValue)
      : preflight;
    markAndMeasurePerf(
      PERF_MARKS.writingPreflightEnd,
      PERF_MEASURES.writingPreflight,
      PERF_MARKS.writingPreflightStart,
      {},
      true,
    );
    const unsupportedReason = preflight.unsupportedReason ?? fragmentPreflight.unsupportedReason;
    if (unsupportedReason) {
      capabilityRef.current = false;
      onCapabilityChangeRef.current?.({ kind: "unsupported", editable: false, reason: unsupportedReason }, fullValueRef.current, writingProof);
      return () => {
        cancelled = true;
      };
    }
    const editor = configureWritingEditor(Editor.make(), {
      host: hostElement,
      value: editorValue,
      readOnlyRef,
      controls: controlsRef.current,
      serializerRef,
      parserRef,
      libraryRef,
      editability: { readOnlyRef, capabilityRef },
      onRequestLinkRef,
      onInputStart: () => {
        markPerf(PERF_MARKS.inputStart, { sequence: transactionSequenceRef.current + 1 });
      },
      onTransactionStart: () => {
        const sequence = transactionSequenceRef.current + 1;
        transactionSequenceRef.current = sequence;
        pendingTransactionSequenceRef.current = sequence;
        markPerf(PERF_MARKS.transactionStart, { sequence });
      },
      onViewUpdate: () => {
        const sequence = pendingTransactionSequenceRef.current;
        if (sequence === undefined) return;
        markAndMeasurePerf(
          PERF_MARKS.transactionToViewEnd,
          PERF_MEASURES.transactionToView,
          PERF_MARKS.transactionStart,
          { sequence },
        );
      },
      onMarkdownUpdated: (ctx, markdown) => {
        if (serializerRef) serializerRef.current = (doc: ProseNode) => ctx.get(serializerCtx)(doc);
        if (parserRef) parserRef.current = (docText: string) => ctx.get(parserCtx)(docText);
        const view = ctx.get(editorViewCtx);
        if (view.composing) return;
        if (gate.current.renderedMarkdown !== markdown) documentGenerationRef.current += 1;
        const originState = writingOriginPluginKey.getState(view.state) ?? { origin: "user" as const };
        const origin = originState.origin;
        if (!gate.current.markdownUpdated(generation, markdown, origin)) return;
        const performanceSequence = pendingTransactionSequenceRef.current;
        const performanceMetadata = performanceSequence === undefined ? {} : { sequence: performanceSequence };
        markAndMeasurePerf(
          PERF_MARKS.transactionToMarkdownEnd,
          PERF_MEASURES.transactionToMarkdown,
          PERF_MARKS.transactionStart,
          performanceMetadata,
        );
        markPerf(PERF_MARKS.mutationProofStart, performanceMetadata);
        const proof = assessWritingMutation(
          valueRef.current,
          markdown,
          origin,
          originState.structural?.context,
          {
            codec: {
              parse: (source) => ctx.get(parserCtx)(source),
              serialize: (document) => ctx.get(serializerCtx)(document),
            },
            document: view.state.doc,
          },
        );
        markAndMeasurePerf(
          PERF_MARKS.mutationProofEnd,
          PERF_MEASURES.mutationProof,
          PERF_MARKS.mutationProofStart,
          performanceMetadata,
        );
        const plan = windowPlanRef.current;
        const currentWindow = plan?.windows[activeWindowIndex];
        const replacement = plan && currentWindow && plan.source === fullValueRef.current &&
            plan.source.slice(currentWindow.from, currentWindow.to) === valueRef.current
          ? replaceWritingWindow(plan.source, plan.windows, activeWindowIndex, markdown)
          : undefined;
        if (!proof.editable || (plan && !replacement)) {
          capabilityRef.current = false;
          // Mutation rejection is not a new capability result for the
          // canonical document. Preserve the user's serializer output and let
          // the App ask what to do instead of forcing an automatic mode jump.
          const fallbackMarkdown = plan && currentWindow
            ? plan.source.slice(0, currentWindow.from) + markdown + plan.source.slice(currentWindow.to)
            : markdown;
          onLosslessFallbackRef.current?.(fallbackMarkdown, proof.editable
            ? { kind: "unsupported", editable: false, reason: "Writing changed a section boundary; use Source mode." }
            : proof, writingProofRef.current);
          return;
        }
        if (markdown === valueRef.current) return;
        const accepted = onChangeRef.current(replacement?.source ?? markdown, writingProofRef.current, performanceSequence);
        if (accepted === false) return;
        if (replacement && plan) {
          windowPlanRef.current = replacement;
          fullValueRef.current = replacement.source;
          fullProofCacheRef.current = { source: replacement.source, result: { kind: "lossless", editable: true } };
        }
        valueRef.current = markdown;
      },
    });
    markPerf(PERF_MARKS.milkdownCreateStart, {}, true);
    editor.create().then(() => {
      markAndMeasurePerf(
        PERF_MARKS.milkdownCreateEnd,
        PERF_MEASURES.milkdownCreate,
        PERF_MARKS.milkdownCreateStart,
        {},
        true,
      );
      measurePerf(PERF_MEASURES.milkdownTail, PERF_MARKS.milkdownViewReady, PERF_MARKS.milkdownCreateEnd, {}, true);
      if (cancelled) {
        void editor.destroy();
        return;
      }
      editorRef.current = editor;
      gate.current.finish(generation, editorValue);
      const result = synchronizeEditorValue(valueRef.current, true, writingProofRef.current);
      if (result?.kind === "unsupported" || editorRef.current !== editor) return;
      editor.action((ctx) => ctx.get(editorViewCtx).setProps({ editable: () => !readOnlyRef.current && capabilityRef.current }));
      applyPendingCommand();
      applyPendingInsert();
      applyHeadingNavigation();
      // Replacing the fast preview with a lazy editor otherwise leaves focus
      // on the host document. Restore the pre-split behavior so immediate
      // keyboard input is delivered to the newly mounted ProseMirror view.
      if (!readOnlyRef.current) editor.action((ctx) => ctx.get(editorViewCtx).focus());
      markWritingInteractive(editor.action((ctx) => ctx.get(editorViewCtx)));
    }).catch(() => { /* isolate editor initialization failure in its ErrorBoundary */ });
    return () => {
      cancelled = true;
      editorRef.current = undefined;
      void editor.destroy();
    };
    // The editor owns its lifecycle. Content updates are handled below so a
    // canonical update cannot recreate Milkdown and lose selection/history.
  }, [activeWindowIndex]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (gate.current.renderedMarkdown === editorValue) {
      // The canonical value already arrived through the current editor's
      // transaction and passed assessWritingMutation before it was committed.
      // Carry that proof to the new canonical identity instead of treating an
      // intentional empty paragraph (for example, after Enter) as an initial
      // Source normalization and forcing the user out of Writing.
      if (!sameWritingCapabilityProof(writingProofRef.current, writingProof)) {
        if (capabilityRef.current) {
          writingProofRef.current = writingProof;
          reportCapability({ kind: "lossless", editable: true }, true, editorValue, writingProof);
        } else {
          synchronizeEditorValue(editorValue, true, writingProof);
        }
      }
      return;
    }
    synchronizeEditorValue(editorValue, false, writingProof);
  }, [editorValue, writingProof]);

  useEffect(() => { applyPendingCommand(); }, [command?.id]);
  useEffect(() => { applyPendingInsert(); }, [insertPayload?.id]);

  useEffect(() => { applyHeadingNavigation(); }, [headingNavigation?.id]);

  useEffect(() => {
    const becameEditable = previousReadOnlyRef.current && !readOnly;
    previousReadOnlyRef.current = readOnly;
    editorRef.current?.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      markPerf(PERF_MARKS.writingEnableStart, {}, true);
      measurePerf(PERF_MEASURES.proofToEnable, PERF_MARKS.roundtripProofEnd, PERF_MARKS.writingEnableStart, {}, true);
      view.setProps({ editable: () => !readOnlyRef.current && capabilityRef.current });
      markAndMeasurePerf(PERF_MARKS.writingEnableEnd, PERF_MEASURES.writingEnable, PERF_MARKS.writingEnableStart, {}, true);
      // Writing starts read-only until its lossless round-trip proof is
      // available. With a lazy mount, that transition happens after the fast
      // preview has already received focus, so restore focus when admission
      // makes the editor interactive.
      markPerf(PERF_MARKS.writingFocusStart, {}, true);
      if (becameEditable) view.focus();
      markAndMeasurePerf(PERF_MARKS.writingFocusEnd, PERF_MEASURES.writingFocus, PERF_MARKS.writingFocusStart, {}, true);
      markWritingInteractive(view);
    });
    controlsRef.current.refresh();
  }, [readOnly]);

  // A link request captures an editable selection. Once the host locks the
  // note, that selection can no longer be acted on, so close the modal rather
  // than leaving a stale editing affordance over the read-only document.
  useEffect(() => {
    if (readOnly) setLinkDialog(undefined);
  }, [readOnly]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (readOnlyRef.current) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, input, a, select, textarea")) return;
    editorRef.current?.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      if (!view.hasFocus()) {
        view.focus();
      }
    });
  };

  const handleWindowedKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!windowPlanRef.current || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "a" && !event.shiftKey && onSelectWholeNote) {
      event.preventDefault();
      onSelectWholeNote();
    } else if (key === "f" && !event.shiftKey && onSearchWholeNote) {
      event.preventDefault();
      onSearchWholeNote();
    } else if (key === "z" && event.shiftKey && onRedoWholeNote) {
      event.preventDefault();
      onRedoWholeNote();
    } else if ((key === "y" || key === "z") && !event.shiftKey) {
      const action = key === "y" ? onRedoWholeNote : onUndoWholeNote;
      if (action) { event.preventDefault(); action(); }
    }
  };

  return <>
    {windowPlan ? <nav className="writing-window-nav" aria-label="Writing sections">
      <span>Editing part {activeWindowIndex + 1} of {windowPlan.windows.length}</span>
      <select
        aria-label="Editing section"
        value={activeWindowIndex}
        onChange={(event) => { setLinkDialog(undefined); setActiveWindowIndex(Number(event.target.value)); }}
      >
        {windowPlan.windows.map((window, index) => <option key={index} value={index}>{index + 1}. {window.label}</option>)}
      </select>
      <button type="button" disabled={activeWindowIndex === 0} onClick={() => setActiveWindowIndex(activeWindowIndex - 1)}>Previous</button>
      <button type="button" disabled={activeWindowIndex === windowPlan.windows.length - 1} onClick={() => setActiveWindowIndex(activeWindowIndex + 1)}>Next</button>
      <span title="Whole-note selection and search open Source mode">Whole-note tools: Source</span>
    </nav> : null}
    <div className={`milkdown-writing${readOnly ? " is-readonly" : ""}`} ref={host} onClick={handleClick} onKeyDownCapture={handleWindowedKeyDown} aria-label="Writing editor" />
    <LinkDialogModal
      isOpen={linkDialog !== undefined}
      initialValue={linkDialog?.initialValue ?? ""}
      onConfirm={(href) => {
        const pending = linkDialog;
        setLinkDialog(undefined);
        if (!pending || pending.generation !== generationRef.current) return;
        const editor = editorRef.current;
        if (!editor) return;
        editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          if (!canApplyWritingLink(view, { readOnlyRef, capabilityRef })) return;
          if (valueRef.current !== pending.sourceValue) return;
          let selection;
          try {
            selection = pending.bookmark.resolve(view.state.doc);
          } catch {
            return;
          }
          if (pending.range && (pending.range.from < 0 || pending.range.to < pending.range.from || pending.range.to > view.state.doc.content.size)) return;
          if (view.state.selection.from !== selection.from || view.state.selection.to !== selection.to) {
            view.dispatch(view.state.tr.setSelection(selection));
          }
          applyWritingCommand(view, "link", pending.range, href);
        });
      }}
      onCancel={cancelLinkDialog}
    />
  </>;
}
