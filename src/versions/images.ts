/**
 * Trailing standalone image lines: `thrds.imageblock`'s `split_trailing_images` / `image_line`, and the `image` block
 * a message payload carries.
 */
import { rstrip, strip, WS } from "./py.js";

export interface ImageRef {
  alt: string;
  url: string;
  bust: boolean;
}

const IMAGE_LINE_RE = new RegExp(`^!\\[([^\\]\\n]*)\\]\\(([^)${WS}]+)\\)(\\{bust\\})?[ \\t]*$`, "u");
const EMOJI_ALT_RE = /^:[a-z0-9_+-]+:$/;

export function parseImageLine(line: string): ImageRef | null {
  const m = IMAGE_LINE_RE.exec(line);
  if (m === null || EMOJI_ALT_RE.test(m[1]!)) return null;
  return { alt: m[1]!, url: m[2]!, bust: m[3] !== undefined };
}

export const imageLine = (ref: ImageRef): string => `![${ref.alt}](${ref.url})` + (ref.bust ? "{bust}" : "");

/** `(body, images)`: the trailing run of standalone image lines lifted off `content`. */
export function splitTrailingImages(content: string): [string, ImageRef[]] {
  const lines = content.split("\n");
  const refs: ImageRef[] = [];
  let i = lines.length;
  while (i > 0) {
    const line = lines[i - 1]!;
    if (!strip(line)) {
      i--;
      continue;
    }
    const ref = parseImageLine(line);
    if (ref === null) break;
    refs.push(ref);
    i--;
  }
  if (!refs.length) return [content, []];
  refs.reverse();
  return [rstrip(lines.slice(0, i).join("\n"), "\n"), refs];
}

export const UPLOAD_TAG = "#thrds_sha=";
const ALT_SEP = "⁣";

/** An `image` block for `ref`. An uploaded file's (`<path>#thrds_sha=<sha>`) references a placeholder file id, since
 * nothing is uploaded offline. `token` busts a `{bust}` URL's cache. */
export function imageBlock(ref: ImageRef, token: string | null, fileId: (ref: ImageRef) => string): Record<string, unknown> {
  if (ref.url.includes(UPLOAD_TAG)) {
    return { type: "image", slack_file: { id: fileId(ref) }, alt_text: `${ref.alt}${ALT_SEP}${ref.url}` };
  }
  const url = ref.bust && token !== null ? bustUrl(ref.url, token) : ref.url;
  return { type: "image", image_url: url, alt_text: ref.alt };
}

/** `bust_url(url, token)`: `?thrds_bust=<token>` appended, replacing any prior one. */
export function bustUrl(url: string, token: string): string {
  const hash = url.indexOf("#");
  const frag = hash >= 0 ? url.slice(hash) : "";
  const noFrag = hash >= 0 ? url.slice(0, hash) : url;
  const q = noFrag.indexOf("?");
  const base = q >= 0 ? noFrag.slice(0, q) : noFrag;
  const params = new URLSearchParams(q >= 0 ? noFrag.slice(q + 1) : "");
  const kept = [...params].filter(([k]) => k !== "thrds_bust");
  kept.push(["thrds_bust", token]);
  return `${base}?${new URLSearchParams(kept).toString()}${frag}`;
}
