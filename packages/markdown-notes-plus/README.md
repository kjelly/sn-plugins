# Markdown Notes+

> 完整功能說明手冊請見 [docs/user-guide.md](docs/user-guide.md)。
> Writing mode 的穩定性契約與回歸矩陣請見
> [docs/superpowers/plans/2026-09-16-writing-mode-stability-contract.md](docs/superpowers/plans/2026-09-16-writing-mode-stability-contract.md)。

This package is a Vite-built React Standard Notes editor. The runtime entry is
`src/main.tsx`, which starts `EditorRuntime`, `EditorKitBridge`, and
`EditorKitRuntime`. `EditorKitBridge` is the only package-owned host
transport/save, lock, and theme notification owner. `EditorKitRuntime` wraps
the pinned `@standardnotes/component-relay` package (`StandardNotesEditorKit`)
for standard hosts (and `?sn-legacy-mobile-transport=1`), and uses the
package-owned `AndroidCompatibleEditorKit` / `AndroidCompatibleComponentRelay`
on Android hosts (or `?sn-android-compat=1`). `@standardnotes/editor-kit` is
not used and has been removed from dependencies. `src/index.ts` only re-exports
`App`, `CanonicalDocument`, `PositionMap`, `markdown/analysis`, and
`EditorKitBridge`; it does not contain a legacy relay implementation.

The durable source is the exact Markdown string in `CanonicalDocument` and
Standard Notes `content.text`. Milkdown owns Writing mode, CodeMirror 6 owns
Source mode, and Markmap owns the derived SVG Mind Map. Task, outline, map,
Kanban, and Flashcards projections are derived from the shared
container-aware Markdown analysis.

Flashcards is a read-only projection. A note exposes the mode when it contains
an exact `Q&A`, `Q & A`, `Q＆A`, `QA`, or `Questions & Answers` heading.
Complete `Q:` / `A:` pairs below those headings become study cards; answers
may contain multiline GFM Markdown. Revealing, navigation, shuffle, Known,
Again, reset, and section filters never change or save the canonical Markdown.
Study state is session-only: it may reset when leaving/reloading and is not
synchronized or scheduled with FSRS/SM-2.

```markdown
## Q&A

Q: What is a Kubernetes Pod?

A: Kubernetes 中最小的部署單位，可以包含一個或多個 container。

Q: Deployment 和 StatefulSet 的主要差異？

A:
Deployment 適合 stateless workload。

StatefulSet 提供：

- stable identity
- stable storage
- ordered deployment
```

Flashcards shortcuts are `Space` (show/hide), left/right arrows, `K` (Known),
`A` (Again), `S` (shuffle), and `R` (reset). Raw HTML is omitted, unsafe link
schemes are not clickable, and Markdown images are shown as non-fetching
placeholders.

Writing mode preserves only documents whose actual Milkdown serializer output
matches the canonical Markdown. Remote replacements are applied with a
transaction provenance tag; their normalized serializer callback is ignored,
so raw remote text remains canonical and is shown in Source mode when needed.
Empty paragraphs created with Enter between top-level blocks, at the start,
or at the end of a note are restored from Writing's LF spacing on reload.
When that spacing round-trips exactly, Writing stays editable without a
normalization prompt; opening the note does not rewrite or save its Markdown.
When switching from Source to Writing, bare HTTP(S) URLs recognized by GFM
are included in the normalization preview. Confirming converts them to
Markdown links. Staying in Source leaves the original URLs untouched.
Lists and tasks marked with `+` or `*`, including nested items, can be
converted to `-` after preview and confirmation when Milkdown proves the
same document structure and stable output. Code block contents are excluded
from bullet conversion.
If Writing cannot open a note, Source shows a manual fix for the first
recognized blocker (HTML, reference syntax, unsupported extensions, or an
unclosed code fence). The line button selects the affected line. Fixing it
refreshes the guidance. If the editor cannot identify a specific line, it
shows the reason without guessing a location. For large notes, the preview
and confirmation apply to the whole note, including sections outside the
current Writing view.
Explicit table, fenced-code, and divider commands establish a stable structural
editing context, and subsequent edits are accepted only while that structure
remains serializer-safe. If a user mutation cannot be proven lossless, the app
keeps the rendered input in a local Source fallback buffer and switches to
Source immediately; the canonical document and bridge are unchanged until the
user explicitly edits that Source buffer.

Completed task rows in Writing use a local hidden-row projection: the task
checkbox, delete action, and non-list content are hidden while nested lists
remain visible and actionable. The canonical Markdown is unchanged, and the
completed task remains available in the Completed panel. Save scheduling is
owned by `EditorKitBridge`; the app flushes pending edits on blur, hidden-page,
unload, and teardown. A save request
already sent to the Standard Notes host cannot be cancelled or treated as host
confirmation because the pinned `@standardnotes/component-relay` transport exposes neither capability.

Current-section selection is anchored to the exact heading position from
Source or Outline mode and is reconciled through canonical edit maps. Writing
mode does not expose a live source cursor; it may follow the last Source or
Outline anchor, but does not claim live cursor tracking.

Limitations:

- The projection scanner covers the supported GFM task forms (including
  blockquotes, nested containers, fences, HTML blocks, tables, and Setext
  headings), but it is not a complete CommonMark/GFM parser. Unsupported
  Markdown remains source-only and is preserved verbatim.
- Host transport behavior has been checked against the pinned
  `@standardnotes/component-relay` source and local build, but not against
  every Standard Notes Web/Desktop/mobile host.
- Host-level integration and real sync race semantics remain acceptance work.

Install the package lock and run the local checks with:

```sh
mise install
mise run deps
mise run typecheck
mise run test:unit
mise run build
mise exec -- node --check dist/assets/<generated-index>.js
```

All documented test entry points are Mise tasks; use `mise tasks ls` to list
them. `mise run test:unit` intentionally runs the existing Bun compatibility/projection
regression suite. It does not claim full browser or Standard Notes host
integration coverage.

## Standard Notes SDK & Dependency Audit

- **Production SDK**: `@standardnotes/component-relay` (`2.3.2`, pinned at
  `github:standardnotes/component-relay#164428640ba59e31e7ca3ca932b7d7521594f17c`)
  is the only active Standard Notes SDK dependency. It is imported by
  `src/standardnotes/EditorKitRuntime.ts` (`StandardNotesEditorKit`) for
  standard hosts and `?sn-legacy-mobile-transport=1`. Android hosts (and
  `?sn-android-compat=1`) use the package-owned `AndroidCompatibleEditorKit` /
  `AndroidCompatibleComponentRelay`.
- **Removed unused SDK**: `@standardnotes/editor-kit` (`2.3.3`, previously
  pinned at `626d7a6e63d4ada48be36676c466fea46d7709d3`) had zero imports in
  `src/`, `tests/`, `scripts/`, or `vite.config.ts` and has been removed.
- **Tests**: Unit and integration tests inject fake `EditorKitFactory` /
  `EditorKitDelegate` implementations into `EditorKitBridge` and do not import
  `@standardnotes/*`.
- **`jsonwebtoken` paths and reachability**:
  - `jsonwebtoken@8.5.1` (High: `GHSA-8cf7-32gw-wr33`, `GHSA-hjrf-2m68-5959`,
    `GHSA-qwph-4952-7xr6`):
    `@standardnotes/component-relay@2.3.2` → `@standardnotes/features@1.54.0` →
    `@standardnotes/auth@3.19.4` → `jsonwebtoken@8.5.1`.
  - `jsonwebtoken@9.0.3` (not flagged):
    `@standardnotes/component-relay@2.3.2` → `@standardnotes/features@1.54.0` →
    `@standardnotes/security@1.17.4` → `jsonwebtoken@9.0.3`.
  - `@standardnotes/component-relay/dist/dist.js` is a prebuilt Webpack bundle
    containing only `lib/ComponentRelay.ts`, `lib/Logger.ts`, `lib/Utils.ts`,
    `lib/Types/*`, and `uuid`; its `.d.ts` files only `import type` from
    `@standardnotes/snjs`. Neither `dist/dist.js` nor the built editor assets
    under `dist/assets/*.js` contain `jsonwebtoken`, `@standardnotes/auth`,
    `@standardnotes/features`, or `@standardnotes/security`.
    `jsonwebtoken@8.5.1` is unreachable in the browser runtime.
- **Post-change production audit (`mise exec -- npm audit --omit=dev`)**:
  13 vulnerabilities (3 low, 9 moderate, 1 high), down from 14 after removing
  `@standardnotes/editor-kit`. The sole High finding is the unbundled
  `jsonwebtoken@8.5.1` path above (causing moderate transitive findings on
  `@standardnotes/auth`, `@standardnotes/features`, and
  `@standardnotes/component-relay`). Remaining unrelated findings are `css-what`
  (moderate, via `markmap-lib`) and `katex` (low, via `markmap-lib` and
  `mermaid`).
- **Decision & residual risk**:
  - Upstream `standardnotes/component-relay` HEAD (`632daf1a`, `2.4.1`) was not
    adopted because it still pins `@standardnotes/features@1.54.0` (so it does
    not remove `jsonwebtoken@8.5.1`) while introducing unrelated `ttag`,
    scroll-to-bottom, and caret-restoration changes.
  - No npm `overrides` were added for `jsonwebtoken` v9 or
    `@standardnotes/features` to avoid an unvalidated major-version override on
    `@standardnotes/auth@3.19.4` for code that is not bundled or executed.
  - Residual risk: `npm audit --omit=dev` continues to report the unbundled
    `jsonwebtoken@8.5.1` advisory chain until the transitive dependency is
    updated or removed.
- **Follow-up tracking conditions**:
  Revisit when upstream `standardnotes/component-relay` updates
  `@standardnotes/features` to `>=1.58.2` (or removes it), or if this package
  migrates standard hosts to a package-owned relay with full host validation.

## Standard Notes Web host E2E

The Web-host smoke test uses a real running fork of
[`standardnotes/app`](https://github.com/standardnotes/app), not the local
mock host. It installs `Markdown Notes+` from a test-only manifest, creates a
note, changes that note's type, and writes through the actual host transport.

Start Standard Notes Web in one terminal (the upstream README uses port 3001),
then run this package's test in another:

```sh
E2E_STANDARDNOTES_WEB_URL=http://127.0.0.1:3001 mise run test:e2e:standardnotes-web
```

The script builds this editor, starts its static preview at `127.0.0.1:5173`, and exposes
`/e2e/standardnotes-web.ext.json`. That manifest is generated only for this
test and points at the local editor URL; `public/ext.json` remains the Android
emulator manifest (`10.0.2.2`). The test creates an offline workspace when the
first-run **Use Offline** action is displayed. For a preconfigured account,
open the host URL in the same browser profile or set up its initial state
before running the test.

If the editor must be served from a different reachable origin (for example,
when the Standard Notes host runs in a container), set `E2E_EDITOR_ORIGIN`; the
test-only manifest and iframe assertion use that same origin.

## Android E2E Testing with Official Standard Notes APK

To run end-to-end integration tests using the official release APK of Standard Notes on an Android emulator:

1. **Prepare a dedicated emulator**
   Disconnect other devices. Start with a fresh offline workspace for each run.
   The runner preserves existing app data and expects a new plugin installation.

2. **Download Official Standard Notes APK**:
   ```bash
   bash packages/markdown-notes-plus/scripts/download-official-sn-apk.sh
   ```

3. **Run the host suite** from the repository root. Leave ports 5173 and 4723 free.
   The runner builds the selected editor, serves a production preview and
   starts Appium. With no connected device it starts the preconfigured
   `android_test_avd` emulator in read-only mode. Use a dedicated emulator
   with synthetic data. The manifest at `/e2e/android.ext.json` uses the
   emulator gateway `10.0.2.2`.

   ```bash
   mise run test:e2e:android-app
   E2E_EDITOR=journal-editor mise run test:e2e:android-app
   ```

### Selecting the editor for host tests

Both host suites accept `E2E_EDITOR=markdown-notes-plus` (default),
`E2E_EDITOR=journal-editor` or `E2E_EDITOR=planner-editor`. Web tests need a running Standard Notes Web
instance and a fresh offline workspace. The Web suite skips when the host
URL is unset during ordinary browser tests.

```bash
E2E_EDITOR=journal-editor E2E_STANDARDNOTES_WEB_URL=http://127.0.0.1:3001 mise run test:e2e:standardnotes-web
```

The shared target definitions live in [host-editor.ts](../../scripts/host-editor.ts).
The Web and Android suites use host controls for installation and editor
selection, then exercise each editor's own controls and reopen the saved note.
The local manifests are dev/preview routes only. They do not replace the
published manifest or change the package's static `ext.json`.
