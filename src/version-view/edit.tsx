/**
 * Editing the newest version in the page (`specs/done/viewer-editing.md`, Phase 2). In `rendered` mode, the `compact` and
 * `slack` views give each of the newest version's messages a bar (edit, move up or down, join with the next, add a
 * reply after, delete), and a click on a message (or `e` on the current change) opens it in an editor: its Markdown in
 * a textarea, a preview under it drawn as the pane draws messages, and "split at cursor". Saving writes the thread file
 * (`Api.edits`); nothing is committed or sent, so the edit shows as the `uncommitted` version, as an editor's would.
 *
 * Each edit is the engine's (`applyEdit`) on the file as the page last read it, written only if the file is still that
 * on disk. If it changed (an editor, an agent, a `pull`), nothing is written: the page reloads the message and says so,
 * with the unsaved text to copy from.
 *
 * The rail's `local edits` entry can discard them: each edited thread file goes back to its text in the newest commit,
 * written the same way (only if it's still what the page read).
 */
import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { applyEdit, EditError, editOps, messageBodies, type EditOp, type MessageOps } from "../versions/index.js";
import { strip } from "../versions/py.js";
import type { EditFile, EditFiles, Edits } from "./data.js";
import { msgLabel, Tip } from "./render.js";

/** A message the editor is open on: `index` itself, or a new reply after it (`insert`). `base` and `body` are the
 * file's blob id and the message's body when it opened, to tell whether a save would overwrite a change made since. */
export interface Open {
  file: string;
  index: number;
  insert: boolean;
  base: string;
  body: string;
}

export interface Notice {
  file: string;
  text: string;
  /** The text that wasn't saved, to copy from. */
  unsaved?: string;
}

/** Draws a draft of a message as the pane draws one; `open` says which message it would replace (none for a new
 * reply). */
export type Preview = (md: string, open: Open) => ReactNode;

export interface EditCtl {
  /** What can be done to each message of `file`; `null` while it can't be edited (not the newest version, catching up
   * with a change, a save in flight, or a file that doesn't parse). */
  ops(file: string | undefined): MessageOps[] | null;
  /** `file` as the pane draws it. */
  drawn(file: string): EditFile | undefined;
  open: Open | null;
  start(file: string, index: number, insert?: boolean): void;
  close(): void;
  /** Apply `op` to `file` and write it, unless the message `expect` names changed since the page drew it. */
  run(file: string, op: EditOp, expect: Open): Promise<void>;
  busy: boolean;
  notice: Notice | null;
  dismiss(): void;
  /** Bumped when the open editor is reloaded from the file. */
  generation: number;
  /** The thread files `discard` would put back as committed: none unless the newest version is the working tree, the
   * page may write, and nothing else is in flight. */
  discardable: string[];
  /** Write each of `discardable` back as it is in the newest commit. */
  discard(): Promise<void>;
}

export const EditContext = createContext<EditCtl | null>(null);

const bodyAt = (text: string, index: number): string => messageBodies(text)[index] ?? "";

/**
 * The editing state, for `edits` (none: the hosted viewer). `files` is the newest version as drawn; `settled` whether
 * the page may write and `files` is the newest version loaded, `live` whether the pane also shows it, settled
 * (`rendered` mode, an editable view, not catching up with a change). `refresh` reloads the history, once a write lands
 * or is refused.
 */
export function useEditor(
  edits: Edits | undefined,
  files: EditFiles | null,
  settled: boolean,
  live: boolean,
  refresh: () => Promise<void>,
): EditCtl | null {
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [generation, setGeneration] = useState(0);
  if (edits === undefined) return null;
  const current = (file: string) => edits.files()?.files[file];
  const reopen = (o: Open, text: string, base: string) => {
    setOpen({ ...o, base, body: bodyAt(text, o.index) });
    setGeneration((g) => g + 1);
  };
  const run = async (file: string, op: EditOp, expect: Open) => {
    const unsaved = "body" in op ? op.body : undefined;
    const f = current(file);
    if (f === undefined) {
      setNotice({ file, text: `${file} isn't in the newest version any more`, unsaved });
      return;
    }
    if (f.base !== expect.base && bodyAt(f.text, expect.index) !== expect.body) {
      setNotice({ file, text: `${msgLabel(expect.index)} changed in ${file} since it was drawn (an editor, an agent, or a pull): reloaded, and nothing was saved.`, unsaved });
      if (open !== null && open.file === file) reopen(open, f.text, f.base);
      return;
    }
    let next: string;
    try {
      next = applyEdit(f.text, op);
    } catch (e) {
      if (!(e instanceof EditError)) throw e;
      setNotice({ file, text: e.message, unsaved });
      return;
    }
    setBusy(true);
    try {
      const out = await edits.write(file, f.base, next);
      if (out.kind === "saved") {
        setOpen(null);
        setNotice(null);
        await refresh();
        return;
      }
      if (out.kind === "failed") {
        setNotice({ file, text: out.error, unsaved });
        return;
      }
      await refresh();
      setNotice({ file, text: `${out.error} (an editor, an agent, or a pull): reloaded, and nothing was saved.`, unsaved });
      const g = current(file);
      if (open !== null && open.file === file) {
        if (g === undefined) setOpen(null);
        else reopen(open, g.text, g.base);
      }
    } finally {
      setBusy(false);
    }
  };
  const discard = async () => {
    setNotice(null);
    setBusy(true);
    try {
      const kept = await discardEdits(edits);
      await refresh();
      if (kept !== null) setNotice(kept);
    } finally {
      setBusy(false);
    }
  };
  return {
    ops(file) {
      const f = file === undefined ? undefined : files?.files[file];
      // One edit at a time: while the editor is open, the rest of the thread waits (opening another would drop it).
      if (!live || busy || open !== null || f === undefined) return null;
      try {
        return editOps(f.text);
      } catch {
        return null;
      }
    },
    drawn: (file) => files?.files[file],
    open,
    start(file, index, insert = false) {
      const f = current(file);
      if (f === undefined || open !== null) return;
      setNotice(null);
      setOpen({ file, index, insert, base: f.base, body: bodyAt(f.text, index) });
    },
    close: () => setOpen(null),
    run,
    busy,
    notice,
    dismiss: () => setNotice(null),
    generation,
    discardable: settled && !busy && open === null ? discardable(files) : [],
    discard,
  };
}

/** `files`' thread files that have local edits a discard would drop: those with a committed text to go back to. */
export const discardable = (files: EditFiles | null): string[] =>
  files === null ? [] : Object.keys(files.files).filter((name) => files.files[name]!.committed !== null).sort();

/** Write each of `edits`' edited thread files back as committed, each only if it's still what the page read; what
 * wasn't, as a notice (`null`: all were). */
export async function discardEdits(edits: Edits): Promise<Notice | null> {
  const files = edits.files();
  const names = discardable(files);
  const kept: string[] = [];
  for (const name of names) {
    const f = files!.files[name]!;
    const out = await edits.write(name, f.base, f.committed!);
    if (out.kind === "stale") kept.push(`${name} changed on disk since the page read it (an editor, an agent, or a pull), so its edits were kept`);
    else if (out.kind === "failed") kept.push(`${name}: ${out.error}`);
  }
  return kept.length ? { file: names[0]!, text: `Not discarded: ${kept.join("; ")}.` } : null;
}

/** The rail's `local edits` entry's control: discard them (asks once more), where the thread files have any. */
export function Discard(): ReactNode {
  const ctl = useContext(EditContext);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(false), 4000);
    return () => clearTimeout(t);
  }, [confirm]);
  const files = ctl?.discardable ?? [];
  if (!files.length) return null;
  const which = files.length === 1 ? files[0]! : `${files.length} thread files`;
  return (
    <span className="tve-discard-at">
      <Tip
        tip={
          confirm
            ? `Put ${which} back as committed. The local edits are lost: git never had them.`
            : `Put ${files.join(", ")} back as committed, dropping the local edits (asks once more)`
        }
      >
        <button
          type="button"
          className={`tpv-link tve-discard${confirm ? " tve-danger" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            if (confirm) {
              setConfirm(false);
              void ctl!.discard();
            } else setConfirm(true);
          }}
        >
          {confirm ? "discard them?" : "discard"}
        </button>
      </Tip>
    </span>
  );
}

/** Clicks on these open what they are, not the editor. */
const INTERACTIVE = "a, button, select, input, textarea, summary, label";

/**
 * Message `index` of `file` in the newest version: drawn as `children`, with its edit bar, or the editor in its place
 * while it's open; and the editor for a new reply after it, while that's open. Anything else draws as `children`.
 */
export function Editable({ file, index, preview, children }: { file: string | undefined; index: number | null; preview: Preview; children: ReactNode }): ReactNode {
  const ctl = useContext(EditContext);
  if (ctl === null || file === undefined || index === null) return children;
  const open = ctl.open;
  const here = open !== null && open.file === file && open.index === index;
  const ops = ctl.ops(file)?.[index];
  const editor = here && <Editor key={`${file}:${index}:${open.insert}:${ctl.generation}`} open={open} preview={preview} />;
  let self: ReactNode = children;
  if (here && !open.insert) self = editor;
  else if (ops !== undefined) {
    const onClick = (e: MouseEvent) => {
      if (!ops.edit || (e.target as HTMLElement).closest(INTERACTIVE) || (window.getSelection()?.toString() ?? "") !== "") return;
      ctl.start(file, index);
    };
    self = (
      <div className="tve-msg" data-edit-file={file} data-edit-index={index} data-can-edit={ops.edit || undefined} onClick={onClick}>
        {children}
        <EditBar file={file} index={index} ops={ops} />
      </div>
    );
  }
  return (
    <>
      {self}
      {here && open.insert && editor}
    </>
  );
}

/** The bar a message shows on hover: each edit its place in the thread allows. */
function EditBar({ file, index, ops }: { file: string; index: number; ops: MessageOps }): ReactNode {
  const ctl = useContext(EditContext)!;
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(false), 4000);
    return () => clearTimeout(t);
  }, [confirm]);
  const expect = (): Open => {
    const f = ctl.drawn(file);
    return { file, index, insert: false, base: f?.base ?? "", body: f === undefined ? "" : bodyAt(f.text, index) };
  };
  const run = (op: EditOp) => () => void ctl.run(file, op, expect());
  const button = (tip: string, label: string, onClick: () => void, cls?: string) => (
    <Tip tip={tip}>
      <button type="button" className={cls} onClick={onClick}>
        {label}
      </button>
    </Tip>
  );
  return (
    <span className="tve-bar">
      {ops.edit && button("Edit its Markdown (or click the message; e edits the current change)", "edit", () => ctl.start(file, index))}
      {ops.up && button("Move it up", "↑", run({ op: "move", index, by: -1 }))}
      {ops.down && button("Move it down", "↓", run({ op: "move", index, by: 1 }))}
      {ops.join && button(`Join it with ${msgLabel(index + 1)}`, "join ↓", run({ op: "join", index }))}
      {button("Add a reply after it", "+ reply", () => ctl.start(file, index, true))}
      {ops.delete &&
        (confirm
          ? button("Delete it from the file (git still has it)", `delete ${msgLabel(index)}?`, run({ op: "delete", index }), "tve-danger")
          : button("Delete it (asks once more)", "delete", () => setConfirm(true)))}
    </span>
  );
}

function Editor({ open, preview }: { open: Open; preview: Preview }): ReactNode {
  const ctl = useContext(EditContext)!;
  const [text, setText] = useState(open.insert ? "" : open.body);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollIntoView({ block: "nearest" });
  }, []);
  const empty = !strip(text);
  const save = () => {
    if (empty) return;
    if (!open.insert && strip(text) === strip(open.body)) return ctl.close();
    void ctl.run(open.file, open.insert ? { op: "insert", index: open.index, body: text } : { op: "set", index: open.index, body: text }, open);
  };
  const split = () => void ctl.run(open.file, { op: "split", index: open.index, body: text, at: ref.current?.selectionStart ?? text.length }, open);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      ctl.close();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      save();
    }
  };
  const notice = ctl.notice !== null && ctl.notice.file === open.file ? ctl.notice : null;
  return (
    <div className="tve-editor">
      <div className="tve-head">
        <b>{open.insert ? `New reply after ${msgLabel(open.index)}` : `Editing ${msgLabel(open.index)}`}</b>
        <span className="tpv-muted">{open.file}</span>
      </div>
      {notice && <NoticeView notice={notice} />}
      <textarea
        ref={ref}
        value={text}
        rows={Math.min(30, Math.max(3, text.split("\n").length + 1))}
        spellCheck
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="tve-actions">
        <button type="button" className="tpv-btn tve-save" disabled={ctl.busy || empty} onClick={save}>
          save
        </button>
        {!open.insert && (
          <Tip tip="The text after the cursor becomes the next message">
            <button type="button" className="tpv-btn" disabled={ctl.busy} onClick={split}>
              split at cursor
            </button>
          </Tip>
        )}
        <button type="button" className="tpv-btn" onClick={() => ctl.close()}>
          cancel
        </button>
        <span className="tpv-muted">⌘↵ saves, esc cancels. Saves go to the file: nothing is committed or sent.</span>
      </div>
      {!empty && <div className="tve-preview">{preview(text, open)}</div>}
    </div>
  );
}

export function NoticeView({ notice, onDismiss }: { notice: Notice; onDismiss?: () => void }): ReactNode {
  return (
    <div className="tve-notice">
      {notice.text}
      {onDismiss && (
        <button type="button" className="tpv-link" onClick={onDismiss}>
          dismiss
        </button>
      )}
      {notice.unsaved !== undefined && strip(notice.unsaved) !== "" && (
        <details>
          <summary>your unsaved text</summary>
          <pre>{notice.unsaved}</pre>
        </details>
      )}
    </div>
  );
}
