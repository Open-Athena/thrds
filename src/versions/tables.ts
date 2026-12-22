/**
 * Markdown pipe tables: `thrds.tableblock`'s parsing (`split_tables`) and printing (`table_markdown`), plus the
 * `table` block a message payload carries (`to_block`).
 */
import { inlineElements, type El } from "./inline.js";
import { strip, WS } from "./py.js";

export type Align = "left" | "center" | "right" | null;

export interface Table {
  table: true;
  rows: string[][];
  aligns: Align[];
  wrap: boolean[] | null;
}

export type Segment = string | Table;

export const isTable = (s: Segment): s is Table => typeof s !== "string";

const SEP_RE = new RegExp(`^[${WS}]*\\|?[${WS}]*:?-+:?[${WS}]*(\\|[${WS}]*:?-+:?[${WS}]*)*\\|?[${WS}]*$`, "u");
const STYLE_RE = new RegExp(`^[${WS}]*<!--[${WS}]*table:([^\\n]*?)-->[${WS}]*$`, "u");
const STYLE_VALUE_RE = /^(?:wrap|nowrap|wrap=\d+(?:,\d+)*)$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const PIPE_RE = /(?<!\\)\|/;

function cells(line: string): string[] {
  let s = strip(line);
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(PIPE_RE).map((c) => strip(c).replaceAll("\\|", "|"));
}

function align(cell: string): Align {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

function style(line: string): string | null {
  const m = STYLE_RE.exec(line);
  if (m === null) return null;
  const value = m[1]!.replace(new RegExp(`[${WS}]+`, "gu"), "");
  if (!STYLE_VALUE_RE.test(value)) {
    throw new Error(`Table style comment ${JSON.stringify(strip(line))}: expected \`wrap\`, \`nowrap\` or \`wrap=<columns>\``);
  }
  return value;
}

function wraps(value: string, width: number): boolean[] {
  if (value === "wrap") return Array<boolean>(width).fill(true);
  if (value === "nowrap") return Array<boolean>(width).fill(false);
  const columns = new Set(value.slice("wrap=".length).split(",").map(Number));
  const bad = [...columns].filter((c) => !(c >= 1 && c <= width)).sort((x, y) => x - y);
  if (bad.length) throw new Error(`Table style comment \`${value}\`: the table has ${width} columns, so no column ${bad[0]}`);
  return Array.from({ length: width }, (_, i) => columns.has(i + 1));
}

const isRow = (line: string): boolean => strip(line) !== "" && PIPE_RE.test(line);

function tableAt(lines: string[], i: number): number | null {
  if (i + 1 >= lines.length) return null;
  const header = lines[i]!;
  const sep = lines[i + 1]!;
  if (header.startsWith("    ") || !isRow(header) || !sep.includes("|") || !SEP_RE.test(sep)) return null;
  if (cells(header).length !== cells(sep).length) return null;
  let j = i + 2;
  while (j < lines.length && isRow(lines[j]!) && !FENCE_RE.test(lines[j]!)) j++;
  return j;
}

function parse(lines: string[], st: string | null): Table {
  const header = cells(lines[0]!);
  const width = header.length;
  const aligns = cells(lines[1]!).map(align);
  const rows = [header, ...lines.slice(2).map(cells)].map((r) => [...r, ...Array<string>(width).fill("")].slice(0, width));
  return { table: true, rows, aligns, wrap: st === null ? null : wraps(st, width) };
}

const stripNl = (s: string) => strip(s, "\n");

/** `split_tables(body)`: prose segments and tables, in order. */
export function splitTables(body: string): Segment[] {
  const lines = body.split("\n");
  const out: Segment[] = [];
  let proseStart = 0;
  let fence: string | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const m = FENCE_RE.exec(line);
    if (fence !== null) {
      if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && !strip(strip(line), fence[0])) fence = null;
      i++;
      continue;
    }
    if (m) {
      fence = m[1]!;
      i++;
      continue;
    }
    const st = style(line);
    const start = st !== null ? i + 1 : i;
    const end = tableAt(lines, start);
    if (end === null) {
      if (st !== null) throw new Error(`Table style comment ${JSON.stringify(strip(line))} isn't directly above a table`);
      i++;
      continue;
    }
    const prose = stripNl(lines.slice(proseStart, i).join("\n"));
    if (prose) out.push(prose);
    out.push(parse(lines.slice(start, end), st));
    proseStart = i = end;
  }
  if (!out.some(isTable)) return body ? [body] : [];
  const prose = stripNl(lines.slice(proseStart).join("\n"));
  if (prose) out.push(prose);
  return out;
}

const SEPARATORS: Record<string, string> = { null: "---", left: ":---", center: ":---:", right: "---:" };

/** `style_comment(wrap, default)`. */
export function styleComment(wrap: boolean[] | null, dflt = true): string | null {
  if (wrap === null || wrap.every((w) => w === dflt)) return null;
  let value: string;
  if (wrap.every(Boolean)) value = "wrap";
  else if (!wrap.some(Boolean)) value = "nowrap";
  else value = "wrap=" + wrap.flatMap((w, i) => (w ? [String(i + 1)] : [])).join(",");
  return `<!-- table: ${value} -->`;
}

/** `table_markdown(table, wrap=…, comment=…)`. */
export function tableMarkdown(table: Table, opts: { wrap?: boolean; comment?: boolean } = {}): string {
  const { wrap = true, comment = true } = opts;
  const row = (cs: string[]) => "| " + cs.map((c) => c.replaceAll("|", "\\|")).join(" | ") + " |";
  const lines: string[] = [];
  const st = comment ? styleComment(table.wrap, wrap) : null;
  if (st !== null) lines.push(st);
  lines.push(row(table.rows[0]!));
  lines.push("| " + table.aligns.map((a) => SEPARATORS[String(a)]).join(" | ") + " |");
  lines.push(...table.rows.slice(1).map(row));
  return lines.join("\n");
}

// --- `table` blocks ---

export const TABLE_ROWS_LIMIT = 100;
export const TABLE_COLUMNS_LIMIT = 20;
export const TABLE_CHARS_LIMIT = 10_000;
const EMPTY_CELL = { type: "raw_text", text: " " };

function bold(el: El): El {
  if (el.type !== "text" && el.type !== "link") return el;
  return { ...el, style: { ...((el.style as object | undefined) ?? {}), bold: true } };
}

/** `cell_block(md, header=…)`. */
export function cellBlock(md: string, header = false): Record<string, unknown> {
  if (!strip(md)) return EMPTY_CELL;
  let elements = inlineElements(strip(md));
  if (header) elements = elements.map(bold);
  else if (elements.length === 1 && elements[0]!.type === "text" && !("style" in elements[0]!)) {
    return { type: "raw_text", text: elements[0]!.text };
  }
  return { type: "rich_text", elements: [{ type: "rich_text_section", elements }] };
}

function cellChars(cell: Record<string, unknown>): number {
  const pyLen = (v: unknown) => [...String(v ?? "")].length;
  if (cell.type !== "rich_text") return pyLen(cell.text ?? "");
  const count = (el: Record<string, unknown>): number => {
    if ("elements" in el) return (el.elements as Record<string, unknown>[]).reduce((n, c) => n + count(c), 0);
    return pyLen(el.text || el.url || el.name || el.user_id || el.channel_id || el.usergroup_id || el.range || "");
  };
  return count(cell);
}

function tableLimitError(block: { rows: Record<string, unknown>[][] }): string | null {
  const rows = block.rows;
  if (rows.length > TABLE_ROWS_LIMIT) return `has ${rows.length} rows, over Slack's ${TABLE_ROWS_LIMIT} per table`;
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (width > TABLE_COLUMNS_LIMIT) return `has ${width} columns, over Slack's ${TABLE_COLUMNS_LIMIT} per table`;
  const chars = rows.flat().reduce((n, c) => n + cellChars(c), 0);
  if (chars > TABLE_CHARS_LIMIT) {
    return `has ${chars.toLocaleString("en-US")} characters of cell text, over Slack's ${TABLE_CHARS_LIMIT.toLocaleString("en-US")} per table`;
  }
  return null;
}

/** `to_block(table, wrap=…, name=…)`: a `table` block; the table's own style comment wins over `wrap`. */
export function tableToBlock(table: Table, opts: { wrap?: boolean; name?: string } = {}): Record<string, unknown> {
  const { wrap = true, name = "Table" } = opts;
  const rows = table.rows;
  const width = rows.length ? rows[0]!.length : 0;
  if (rows.some((r) => r.length !== width)) {
    const widths = [...new Set(rows.map((r) => r.length))].sort((x, y) => x - y);
    throw new Error(`${name} rows have [${widths.join(", ")}] cells; Slack needs every row the same width`);
  }
  const wraps = table.wrap !== null ? table.wrap : Array<boolean>(width).fill(wrap);
  const settings: Record<string, unknown>[] = [];
  for (let i = 0; i < width; i++) {
    const s: Record<string, unknown> = {};
    const a = i < table.aligns.length ? table.aligns[i] : null;
    if (a !== null && a !== undefined) s.align = a;
    if (i < wraps.length && wraps[i]) s.is_wrapped = true;
    settings.push(s);
  }
  while (settings.length && Object.keys(settings[settings.length - 1]!).length === 0) settings.pop();
  const block: Record<string, unknown> & { rows: Record<string, unknown>[][] } = {
    type: "table",
    rows: rows.map((row, i) => row.map((c) => cellBlock(c, i === 0))),
  };
  if (settings.length) block.column_settings = settings;
  const error = tableLimitError(block);
  if (error !== null) throw new Error(`${name} ${error}`);
  return block;
}
