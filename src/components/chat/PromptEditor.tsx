import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { Fragment, Schema, Slice, type Node } from "@tiptap/pm/model";
import { EditorState, Plugin, Selection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { baseKeymap } from "@tiptap/pm/commands";
import { closeHistory, history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";

import { ProjectReferenceBadge } from "@/components/chat/ProjectReferenceBadge";
import { projectPathName, projectReferenceSpans, referenceToken, type ProjectPath } from "@/lib/project-references";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph" },
    paragraph: { content: "inline*", whitespace: "pre", toDOM: () => ["div", 0], parseDOM: [{ tag: "div", preserveWhitespace: "full" }] },
    text: { group: "inline" },
    mention: {
      group: "inline",
      inline: true,
      atom: true,
      selectable: false,
      attrs: { path: {}, directory: { default: false }, suffix: { default: "" } },
      leafText: (node) => referenceToken(mentionPath(node)) + String(node.attrs.suffix),
      toDOM: (node) => ["span", projectPathName(String(node.attrs.path)) + String(node.attrs.suffix)],
    },
  },
});

function mentionPath(node: Node): ProjectPath {
  return { path: String(node.attrs.path), directory: Boolean(node.attrs.directory) };
}

const lineRange = /^:[Ll]?\d*(?:[-–][Ll]?\d*)?/;
const mentionRanges = new Plugin({
  appendTransaction(transactions, _, state) {
    if (!transactions.some((transaction) => transaction.docChanged)) return null;
    const transaction = state.tr;
    let mention: { node: Node; position: number } | undefined;
    state.doc.firstChild?.forEach((node, offset) => {
      if (mention && !mention.node.attrs.directory && node.isText) {
        const previous = String(mention.node.attrs.suffix);
        const match = lineRange.exec(previous + node.text)?.[0];
        if (match && match.length > previous.length) {
          const position = transaction.mapping.map(mention.position);
          transaction.setNodeMarkup(position, undefined, { ...mention.node.attrs, suffix: match });
          transaction.delete(position + 1, position + 1 + match.length - previous.length);
        }
      }
      mention = node.type === schema.nodes.mention ? { node, position: offset + 1 } : undefined;
    });
    return transaction.docChanged ? transaction : null;
  },
});

function documentNodes(text: string) {
  const nodes: Node[] = [];
  let written = 0;
  for (const span of projectReferenceSpans(text)) {
    if (!span.quoted) continue;
    if (span.from > written) nodes.push(schema.text(text.slice(written, span.from)));
    const tokenEnd = span.from + referenceToken(span).length;
    const suffix = span.directory ? "" : lineRange.exec(text.slice(tokenEnd))?.[0] ?? "";
    nodes.push(schema.nodes.mention.create({ path: span.path, directory: span.directory, suffix }));
    written = tokenEnd + suffix.length;
  }
  if (text.length > written) nodes.push(schema.text(text.slice(written)));
  return nodes;
}

function docFromText(text: string) {
  return schema.nodes.doc.create(null, schema.nodes.paragraph.create(null, documentNodes(text)));
}

function editorPosition(doc: Node, textOffset: number) {
  let offset = 0;
  let position = 1;
  doc.firstChild?.forEach((node) => {
    const length = node.isText ? node.nodeSize : node.type.spec.leafText?.(node).length ?? 0;
    const remaining = textOffset - offset;
    if (remaining > 0) position += node.isText ? Math.min(remaining, node.nodeSize) : 1;
    offset += length;
  });
  return position;
}

export interface PromptEditorHandle {
  focus(): void;
  focusEnd(): void;
  insertReference(from: number, to: number, reference: ProjectPath): void;
}

interface PromptEditorProps {
  ref: Ref<PromptEditorHandle>;
  value: string;
  placeholder: string;
  controls?: string;
  activeOption?: string;
  onChange: (value: string, caret: number) => void;
  onCaret: (caret: number) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onFocus: () => void;
  onBlur: () => void;
  onPasteFiles: (files: FileList) => void;
}

function editorAttributes({ placeholder, value, controls, activeOption }: PromptEditorProps): Record<string, string> {
  return {
    class: "ela-prompt-editor min-h-14 max-h-[280px] w-full overflow-y-auto break-words px-4 pt-3.5 pb-1 text-[15px] leading-relaxed text-foreground caret-primary outline-none [@media(pointer:coarse)]:text-base",
    role: "textbox",
    "aria-label": "Message",
    "aria-multiline": "true",
    "aria-autocomplete": "list",
    "data-placeholder": placeholder,
    "data-empty": String(!value),
    ...(controls && { "aria-controls": controls }),
    ...(activeOption && { "aria-activedescendant": activeOption }),
  };
}

export function PromptEditor(props: PromptEditorProps) {
  const { ref, value } = props;
  const mount = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const badgeSequence = useRef(0);
  const [badges, setBadges] = useState<ReadonlyMap<HTMLSpanElement, Node>>(() => new Map());
  const latest = useRef(props);
  latest.current = props;

  useLayoutEffect(() => {
    if (!mount.current) return;
    const view = new EditorView(mount.current, {
      state: EditorState.create({
        doc: docFromText(latest.current.value),
        plugins: [history(), mentionRanges, keymap({ "Mod-z": undo, "Mod-Shift-z": redo, "Mod-y": redo }), keymap(baseKeymap)],
      }),
      nodeViews: {
        mention(node) {
          const dom = document.createElement("span");
          dom.contentEditable = "false";
          dom.dataset.projectReference = String(node.attrs.path);
          dom.dataset.directory = String(node.attrs.directory);
          dom.dataset.mentionId = String(++badgeSequence.current);
          const update = (next: Node) => setBadges((previous) => new Map(previous).set(dom, next));
          update(node);
          return {
            dom,
            ignoreMutation: () => true,
            update(next) {
              if (next.type !== node.type || next.attrs.path !== node.attrs.path || next.attrs.directory !== node.attrs.directory) return false;
              if (next !== node) update(next);
              node = next;
              return true;
            },
            destroy() {
              setBadges((previous) => {
                const next = new Map(previous);
                next.delete(dom);
                return next;
              });
            },
          };
        },
      },
      attributes: editorAttributes(latest.current),
      dispatchTransaction(transaction) {
        const state = view.state.apply(transaction);
        view.updateState(state);
        const caret = state.doc.textBetween(0, state.selection.head).length;
        if (transaction.docChanged) latest.current.onChange(state.doc.textContent, caret);
        else latest.current.onCaret(caret);
      },
      handleKeyDown(view, event) {
        if (view.composing || event.isComposing || event.keyCode === 229) return false;
        latest.current.onKeyDown(event);
        if (event.defaultPrevented) return true;
        const { state } = view;
        const previous = state.selection.$from.nodeBefore;
        if (event.key === "Backspace" && state.selection.empty && previous?.type === schema.nodes.mention && previous.attrs.suffix) {
          view.dispatch(state.tr.setNodeMarkup(state.selection.from - 1, undefined, {
            ...previous.attrs, suffix: String(previous.attrs.suffix).slice(0, -1),
          }));
          return true;
        }
        if (event.key === "Enter" && event.shiftKey) {
          view.dispatch(view.state.tr.insertText("\n"));
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        focus: () => { latest.current.onFocus(); return false; },
        blur: () => { latest.current.onBlur(); return false; },
      },
      handlePaste(view, event) {
        const clipboard = event.clipboardData;
        if (!clipboard) return false;
        if (clipboard.files.length) {
          latest.current.onPasteFiles(clipboard.files);
          return true;
        }
        const text = clipboard.getData("text/plain").replace(/\r\n?/g, "\n");
        if (text) view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.from(documentNodes(text)), 0, 0)));
        return true;
      },
    });
    editor.current = view;
    return () => { view.destroy(); editor.current = null; };
  }, []);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    if (view.state.doc.textContent !== value) {
      const { state } = view;
      view.updateState(state.apply(state.tr.replaceWith(0, state.doc.content.size, docFromText(value).content)
        .setMeta("addToHistory", false)));
    }
    view.setProps({ attributes: editorAttributes(latest.current) });
  }, [value, props.placeholder, props.controls, props.activeOption]);

  useImperativeHandle(ref, () => ({
    focus() { editor.current?.focus(); },
    focusEnd() {
      const view = editor.current;
      if (!view) return;
      view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
      view.focus();
    },
    insertReference(from, to, reference) {
      const view = editor.current;
      if (!view) return;
      const { state } = view;
      const start = editorPosition(state.doc, from);
      const suffix = state.doc.textContent.slice(to);
      const transaction = closeHistory(state.tr).replaceWith(start, editorPosition(state.doc, to), [
        schema.nodes.mention.create({ ...reference }),
        ...(suffix.startsWith(" ") ? [] : [schema.text(" ")]),
      ]);
      view.dispatch(transaction.setSelection(Selection.near(transaction.doc.resolve(start + 1))));
      view.dispatch(closeHistory(view.state.tr));
      view.focus();
    },
  }), []);

  return <>
    <div ref={mount} />
    {Array.from(badges, ([dom, node]) => createPortal(
      <ProjectReferenceBadge reference={mentionPath(node)} suffix={String(node.attrs.suffix)} />, dom, dom.dataset.mentionId
    ))}
  </>;
}
