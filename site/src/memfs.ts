/**
 * The little filesystem isomorphic-git needs, in memory, for the Worker's clones (it has no disk, and a clone lives as
 * long as one request). Paths are absolute and `/`-separated; errors carry the `code`s isomorphic-git checks.
 */
import type { PromiseFsClient } from "isomorphic-git";

type Node = { kind: "file"; data: Uint8Array; mtimeMs: number } | { kind: "dir"; mtimeMs: number };

function fail(code: string, path: string): never {
  throw Object.assign(new Error(`${code}: ${path}`), { code });
}

const norm = (path: string): string => "/" + path.split("/").filter((p) => p && p !== ".").join("/");
const parent = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

export function memfs(): PromiseFsClient {
  const nodes = new Map<string, Node>([["/", { kind: "dir", mtimeMs: Date.now() }]]);
  const get = (path: string): Node => nodes.get(norm(path)) ?? fail("ENOENT", path);
  const dirOf = (path: string): void => {
    const p = nodes.get(parent(norm(path)));
    if (p === undefined) fail("ENOENT", path);
    if (p.kind !== "dir") fail("ENOTDIR", path);
  };
  const stat = (path: string) => {
    const n = get(path);
    const size = n.kind === "file" ? n.data.length : 0;
    return {
      type: n.kind === "file" ? "file" : "dir",
      mode: n.kind === "file" ? 0o100644 : 0o40000,
      size,
      ino: 0,
      mtimeMs: n.mtimeMs,
      ctimeMs: n.mtimeMs,
      uid: 1,
      gid: 1,
      dev: 1,
      isFile: () => n.kind === "file",
      isDirectory: () => n.kind === "dir",
      isSymbolicLink: () => false,
    };
  };
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return {
    promises: {
      async readFile(path: string, opts?: { encoding?: string } | string) {
        const n = get(path);
        if (n.kind !== "file") fail("EISDIR", path);
        const encoding = typeof opts === "string" ? opts : opts?.encoding;
        return encoding === "utf8" ? decoder.decode(n.data) : n.data;
      },
      async writeFile(path: string, data: Uint8Array | string) {
        dirOf(path);
        nodes.set(norm(path), { kind: "file", data: typeof data === "string" ? encoder.encode(data) : new Uint8Array(data), mtimeMs: Date.now() });
      },
      async unlink(path: string) {
        if (get(path).kind !== "file") fail("EISDIR", path);
        nodes.delete(norm(path));
      },
      async readdir(path: string) {
        const p = norm(path);
        if (get(p).kind !== "dir") fail("ENOTDIR", path);
        const prefix = p === "/" ? "/" : p + "/";
        return [...nodes.keys()].filter((k) => k !== p && k.startsWith(prefix) && !k.slice(prefix.length).includes("/")).map((k) => k.slice(prefix.length));
      },
      async mkdir(path: string) {
        if (nodes.has(norm(path))) fail("EEXIST", path);
        dirOf(path);
        nodes.set(norm(path), { kind: "dir", mtimeMs: Date.now() });
      },
      async rmdir(path: string) {
        const p = norm(path);
        if (get(p).kind !== "dir") fail("ENOTDIR", path);
        if ([...nodes.keys()].some((k) => k.startsWith(p + "/"))) fail("ENOTEMPTY", path);
        nodes.delete(p);
      },
      async stat(path: string) {
        return stat(path);
      },
      async lstat(path: string) {
        return stat(path);
      },
      async readlink(path: string) {
        return fail("EINVAL", path);
      },
      async symlink(_target: string, path: string) {
        return fail("EPERM", path);
      },
      async chmod() {},
    },
  } as unknown as PromiseFsClient;
}
