import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { THRDS_HASH, contentKey, msgHash } from "../src/core";
import { hash53Bytes } from "../src/hash";
import {
  CustomSenderFilesError,
  FILE_HASHES,
  FileNotProcessedError,
  FileSwapError,
  FilesNotAttachedError,
  SlackClient,
  UploadLengthError,
  assertFilesAttachable,
  isProcessed,
  withFiles,
} from "../src/slack";
import { memoryStore, tagSlot, upsert, upsertFile, upsertFiles } from "../src/slots";
import { image, section, versionedUrl } from "../src/mrkdwn";
import { fakeSlack } from "../src/testing";
import { fakeChannel, timeoutError } from "./helpers";

const bytes = (s: string) => new TextEncoder().encode(s);
const streamOf = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(bytes(x));
      c.close();
    },
  });

describe("upload", () => {
  it("unshared by default: get an upload URL, send the bytes, complete without a channel, wait until processed", async () => {
    const { client, calls, files, messages } = fakeChannel();
    const id = await client.upload("fleet.png", bytes("PNG!"), { altText: "fleet" });
    expect([id, calls, [...files.values()], messages]).toEqual([
      "F101",
      [
        { method: "files.getUploadURLExternal", http: "POST", body: { filename: "fleet.png", length: "4", alt_txt: "fleet" } },
        { method: "upload_url", http: "POST", body: { file: "F101" }, bytes: bytes("PNG!") },
        { method: "files.completeUploadExternal", http: "POST", body: { files: [{ id: "F101", title: "fleet.png" }] } },
        { method: "files.info", http: "GET", body: { file: "F101" } },
      ],
      [{ id: "F101", name: "fleet.png", title: "fleet.png", mimetype: "image/png", bytes: bytes("PNG!") }],
      [],
    ]);
  });

  it("shares into a channel (a file message) with a comment, in a thread, without waiting (no files.info); strings go as UTF-8", async () => {
    const { client, calls, messages } = fakeChannel({ messages: [{ ts: "1.000000", text: "parent" }] });
    await client.upload("notes.txt", "héllo", { channel: "C1", initialComment: "notes", threadTs: "1.000000", title: "Notes" });
    expect([calls.map((c) => c.bytes?.byteLength ?? c.body), messages]).toEqual([
      [
        { filename: "notes.txt", length: "6" },
        6,
        { files: [{ id: "F101", title: "Notes" }], channel_id: "C1", initial_comment: "notes", thread_ts: "1.000000" },
      ],
      [
        { ts: "1.000000", text: "parent" },
        { ts: "101.000000", text: "notes", bot_id: "B_BOT", files: [{ id: "F101", name: "notes.txt" }], thread_ts: "1.000000" },
      ],
    ]);
  });

  it("a stream goes out as it's read, with its length as Content-Length", async () => {
    const { client, calls } = fakeChannel({ messages: [{ ts: "1.000000", text: "post" }] });
    const id = await client.upload("clip.mp4", { stream: streamOf(["vid", "eo!"]), length: 6 }, { channel: "C1", threadTs: "1.000000" });
    expect([id, calls]).toEqual([
      "F101",
      [
        { method: "files.getUploadURLExternal", http: "POST", body: { filename: "clip.mp4", length: "6" } },
        { method: "upload_url", http: "POST", body: { file: "F101" }, bytes: bytes("video!"), length: 6 },
        { method: "files.completeUploadExternal", http: "POST", body: { files: [{ id: "F101", title: "clip.mp4" }], channel_id: "C1", thread_ts: "1.000000" } },
      ],
    ]);
  });

  it("a stream that yields more or fewer bytes than its length fails the upload, without a retry", async () => {
    const short = fakeChannel();
    const e1 = await short.client.upload("a.mp4", { stream: streamOf(["abc"]), length: 6 }).catch((x) => x);
    const long = fakeChannel();
    let opened = 0;
    const e2 = await long.client.upload("a.mp4", { stream: () => (opened++, streamOf(["abcd", "efg"])), length: 6 }).catch((x) => x);
    const negative = await fakeChannel().client.upload("a.mp4", { stream: streamOf([]), length: -1 }).catch((x) => x);
    expect([
      [e1 instanceof UploadLengthError, e1.message, e1.yielded, e1.over],
      [e2 instanceof UploadLengthError, e2.message, e2.yielded, e2.over, opened],
      [short.calls.map((c) => c.method), short.files.size],
      [negative.name, negative.message],
    ]).toEqual([
      [true, "upload: the stream yielded 3 bytes, not its length 6", 3, false],
      [true, "upload: the stream yielded more than 6 bytes", 7, true, 1],
      [["files.getUploadURLExternal"], 1],
      ["RangeError", "upload: length -1 isn't a byte count"],
    ]);
  });

  it("a failed POST re-sends a stream from a function (a fresh one each time), not a bare stream", async () => {
    const replies = [{ status: 503, body: "" }];
    const { client, calls } = fakeChannel({ intercept: ({ method }) => (method === "upload_url" ? replies.shift() : undefined) });
    let opened = 0;
    const id = await client.upload("a.png", { stream: () => (opened++, streamOf(["A"])), length: 1 });
    const bare = fakeChannel({ intercept: ({ method }) => (method === "upload_url" ? { status: 503, body: "" } : undefined) });
    const e = await bare.client.upload("a.png", { stream: streamOf(["A"]), length: 1 }).catch((x) => x);
    expect([
      id,
      opened,
      calls.filter((c) => c.method === "upload_url").map((c) => c.bytes),
      [e.message, bare.calls.filter((c) => c.method === "upload_url").length],
    ]).toEqual(["F101", 2, [bytes("A"), bytes("A")], ["upload_url: http_503", 1]]);
  });

  it("an error the stream function throws (its source failed) is rethrown as-is, without a retry", async () => {
    const { client, calls } = fakeChannel();
    const waits: number[] = [];
    const gone = new Error("source: 404");
    let opened = 0;
    const e = await client
      .with({ sleep: async (ms) => void waits.push(ms) })
      .upload("a.mp4", {
        stream: async () => {
          opened++;
          throw gone;
        },
        length: 1,
      })
      .catch((x) => x);
    expect([e === gone, opened, calls.map((c) => c.method), waits]).toEqual([true, 1, ["files.getUploadURLExternal"], []]);
  });

  it("over Node's fetch, a stream reaches the upload URL with a Content-Length, not chunked", async () => {
    const seen: unknown[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        seen.push({ length: req.headers["content-length"], chunked: req.headers["transfer-encoding"] ?? null, body: Buffer.concat(chunks).toString() });
        res.end("OK - 6");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const slack = fakeSlack({
      "files.getUploadURLExternal": { body: { ok: true, file_id: "F1", upload_url: `http://127.0.0.1:${port}/upload` } },
      "files.completeUploadExternal": { body: { ok: true, files: [{ id: "F1" }] } },
    });
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) =>
      String(input).startsWith("https://slack.com/") ? slack.fetch(input, init) : fetch(input, init)) as typeof fetch;
    try {
      await new SlackClient({ token: "xoxb-t", channel: "C1", fetch: fetchImpl }).upload("clip.mp4", { stream: streamOf(["vid", "eo!"]), length: 6 }, { channel: "C1" });
    } finally {
      server.close();
    }
    expect(seen).toEqual([{ length: "6", chunked: null, body: "video!" }]);
  });

  it("waiting for processing without files:read says so, and deletes the unshared upload", async () => {
    const { client, calls, files } = fakeChannel({
      intercept: ({ method }) => (method === "files.info" ? { body: { ok: false, error: "missing_scope", needed: "files:read" } } : undefined),
    });
    const e = await client.upload("a.png", bytes("A")).catch((x) => x);
    expect([e.message, e.cause.code, calls.map((c) => c.method), files.size]).toEqual([
      "upload: waiting for Slack to process F101 (files.info) needs files:read on this token; add the scope, or pass { processed: false } (deleted the upload)",
      "missing_scope",
      ["files.getUploadURLExternal", "upload_url", "files.completeUploadExternal", "files.info", "files.delete"],
      0,
    ]);
  });

  it("polls files.info until Slack reports a mimetype (by default), and times out with a bound", async () => {
    const { client, calls } = fakeChannel({ processedAfter: 2 });
    const { sleep, waits } = { waits: [] as number[], sleep: async (ms: number) => void waits.push(ms) };
    let t = 0;
    const timed = client.with({ sleep: async (ms) => void (t += ms, sleep(ms)), now: () => t });
    const id = await timed.upload("a.png", bytes("A"));
    const slow = fakeChannel({ processedAfter: 99 });
    let t2 = 0;
    const e = await slow.client
      .with({ sleep: async (ms) => void (t2 += ms), now: () => t2 })
      .upload("b.png", bytes("B"), { processed: { timeoutMs: 2500, intervalMs: 1000 } })
      .catch((x) => x);
    expect([
      id,
      calls.filter((c) => c.method === "files.info").length,
      waits,
      [e instanceof FileNotProcessedError, e.message, e.fileId, e.waitedMs, e.deleted],
      [slow.calls.filter((c) => c.method === "files.info").length, t2, slow.files.size],
    ]).toEqual([
      "F101",
      3,
      [500, 500],
      [true, "Slack hadn't processed file F101 after 2 s (deleted it)", "F101", 2000, true],
      [3, 2000, 0],
    ]);
  });

  it("a fake sleep (a clock that never advances) still stops after timeoutMs / intervalMs polls", async () => {
    const { client, calls } = fakeChannel({ processedAfter: 99 });
    const e = await client.upload("a.png", bytes("A"), { processed: { timeoutMs: 2000, intervalMs: 500 } }).catch((x) => x);
    expect([e.name, calls.filter((c) => c.method === "files.info").length]).toEqual(["FileNotProcessedError", 5]);
  });

  it("an image is processed once it has a mimetype and thumbnails; other files need only the mimetype", () => {
    expect([
      isProcessed({ mimetype: "" }),
      isProcessed({ mimetype: "image/png" }),
      isProcessed({ mimetype: "image/png", thumb_64: "u", thumb_360: "u" }),
      isProcessed({ mimetype: "image/png", thumb_tiny: "x" }),
      isProcessed({ mimetype: "text/plain" }),
    ]).toEqual([false, false, true, false, true]);
  });

  it("the bytes POST retries a 5xx / 429 / timeout (safe before completeUploadExternal), but not a 4xx", async () => {
    const replies = [{ status: 504, body: "" }, { status: 429, headers: { "Retry-After": "2" }, body: "" }];
    const retries: unknown[] = [];
    const { client, calls } = fakeChannel({
      intercept: ({ method }) => (method === "upload_url" ? replies.shift() : undefined),
      clientOptions: { onRetry: (info) => void retries.push(info) },
    });
    const id = await client.upload("a.png", bytes("A"));
    const refused = fakeChannel({ intercept: ({ method }) => (method === "upload_url" ? { status: 413, body: "" } : undefined) });
    const e = await refused.client.upload("a.png", bytes("A")).catch((x) => x);
    expect([
      id,
      calls.filter((c) => c.method === "upload_url").length,
      retries,
      [e.message, refused.calls.filter((c) => c.method === "upload_url").length],
    ]).toEqual([
      "F101",
      3,
      [
        { method: "upload_url", attempt: 1, waitMs: 1000, reason: "server_error" },
        { method: "upload_url", attempt: 2, waitMs: 2000, reason: "http_429" },
      ],
      ["upload_url: http_413", 1],
    ]);
  });

  it("an upload URL that fails is an http error naming it", async () => {
    const { client } = fakeChannel({ intercept: ({ method }) => (method === "upload_url" ? { status: 500, body: "" } : undefined) });
    const e = await client.upload("a.png", bytes("A")).catch((x) => x);
    expect([e.message, e.kind, e.definite]).toEqual(["upload_url: http_500", "http", false]);
  });

  it("a transport failure is surfaced as a timeout", async () => {
    const { client } = fakeChannel({
      intercept: ({ method }) => {
        if (method === "upload_url") throw timeoutError();
        return undefined;
      },
    });
    expect((await client.upload("a.png", bytes("A")).catch((x) => x)).message).toBe("upload_url: timeout");
  });
});

describe("uploadFiles", () => {
  it("shares several files as one message with one comment, in a thread: each file uploaded, then one completeUploadExternal", async () => {
    const { client, calls, messages } = fakeChannel({ messages: [{ ts: "1.000000", text: "post" }] });
    const ids = await client.uploadFiles(
      [
        { name: "1.jpg", data: bytes("one"), altText: "first" },
        { name: "2.mp4", data: { stream: streamOf(["tw", "o!"]), length: 4 }, title: "Second" },
      ],
      { channel: "C1", initialComment: "caption", threadTs: "1.000000" },
    );
    expect([ids, calls, messages]).toEqual([
      ["F101", "F102"],
      [
        { method: "files.getUploadURLExternal", http: "POST", body: { filename: "1.jpg", length: "3", alt_txt: "first" } },
        { method: "upload_url", http: "POST", body: { file: "F101" }, bytes: bytes("one") },
        { method: "files.getUploadURLExternal", http: "POST", body: { filename: "2.mp4", length: "4" } },
        { method: "upload_url", http: "POST", body: { file: "F102" }, bytes: bytes("two!"), length: 4 },
        {
          method: "files.completeUploadExternal",
          http: "POST",
          body: {
            files: [
              { id: "F101", title: "1.jpg" },
              { id: "F102", title: "Second" },
            ],
            channel_id: "C1",
            initial_comment: "caption",
            thread_ts: "1.000000",
          },
        },
      ],
      [
        { ts: "1.000000", text: "post" },
        {
          ts: "101.000000",
          text: "caption",
          bot_id: "B_BOT",
          files: [
            { id: "F101", name: "1.jpg" },
            { id: "F102", name: "2.mp4" },
          ],
          thread_ts: "1.000000",
        },
      ],
    ]);
  });

  it("sends `concurrency` files' bytes at a time (default 1)", async () => {
    const order = async (concurrency?: number) => {
      const { client, calls } = fakeChannel();
      await client.uploadFiles(
        ["a", "b", "c"].map((x) => ({ name: `${x}.png`, data: bytes(x) })),
        { processed: false, ...(concurrency === undefined ? {} : { concurrency }) },
      );
      return calls.map((c) => `${c.method === "upload_url" ? "send" : c.method === "files.getUploadURLExternal" ? "url" : c.method} ${c.body.filename ?? c.body.file ?? ""}`.trim());
    };
    expect([await order(), await order(2)]).toEqual([
      ["url a.png", "send F101", "url b.png", "send F102", "url c.png", "send F103", "files.completeUploadExternal"],
      ["url a.png", "url b.png", "send F101", "send F102", "url c.png", "send F103", "files.completeUploadExternal"],
    ]);
  });

  it("a file that fails to upload stops the rest and completes none (Slack discards uploads never completed)", async () => {
    const { client, calls, files } = fakeChannel({
      intercept: ({ method, body }) => (method === "upload_url" && body["file"] === "F102" ? { status: 400, body: "" } : undefined),
    });
    const e = await client.uploadFiles(["a", "b", "c"].map((x) => ({ name: `${x}.png`, data: bytes(x) }))).catch((x) => x);
    expect([e.message, calls.map((c) => c.method), [...files.keys()]]).toEqual([
      "upload_url: http_400",
      ["files.getUploadURLExternal", "upload_url", "files.getUploadURLExternal", "upload_url"],
      ["F101", "F102"],
    ]);
  });

  it("unshared: waits until every file is processed; one that isn't in time deletes them all", async () => {
    const ok = fakeChannel({ processedAfter: 1 });
    const ids = await ok.client.uploadFiles([
      { name: "a.png", data: bytes("A") },
      { name: "b.png", data: bytes("B") },
    ]);
    const slow = fakeChannel({ processedAfter: 99 });
    let t = 0;
    const e = await slow.client
      .with({ sleep: async (ms) => void (t += ms), now: () => t })
      .uploadFiles(
        [
          { name: "a.png", data: bytes("A") },
          { name: "b.png", data: bytes("B") },
        ],
        { processed: { timeoutMs: 1000, intervalMs: 500 } },
      )
      .catch((x) => x);
    expect([
      ids,
      ok.calls.filter((c) => c.method === "files.info").map((c) => c.body.file),
      [e instanceof FileNotProcessedError, e.message, e.fileId, e.waitedMs, e.deleted, e.uploads],
      [slow.calls.filter((c) => c.method === "files.info").length, slow.calls.filter((c) => c.method === "files.delete").map((c) => c.body.file), slow.files.size],
    ]).toEqual([
      ["F101", "F102"],
      ["F101", "F102", "F101", "F102"],
      [true, "Slack hadn't processed file F101 after 1 s (deleted all 2 uploads)", "F101", 1000, true, 2],
      [6, ["F101", "F102"], 0],
    ]);
  });

  it("no files is an error, before any call", async () => {
    const { client, calls } = fakeChannel();
    const e = await client.uploadFiles([]).catch((x) => x);
    expect([e instanceof RangeError, e.message, calls]).toEqual([true, "uploadFiles: no files", []]);
  });
});

describe("attached files", () => {
  it("edit sends `file_ids` only when `files` is given; `[]` detaches", async () => {
    const { client, calls, messages } = fakeChannel({ messages: [{ ts: "1.000000", text: "card", bot_id: "B_BOT" }] });
    const a = await client.upload("a.png", bytes("A"));
    const b = await client.upload("b.png", bytes("B"));
    const fileIds = () => calls.filter((c) => c.method === "chat.update").map((c) => c.body["file_ids"] ?? null);
    const seen: unknown[] = [];
    await client.edit("1.000000", { text: "card", files: [a] });
    seen.push(messages[0]!.files);
    await client.edit("1.000000", { text: "card", files: [b] });
    seen.push(messages[0]!.files);
    await client.edit("1.000000", "card, text only");
    seen.push(messages[0]!.files);
    await client.edit("1.000000", { text: "card", files: [] });
    seen.push(messages[0]!.files);
    expect([fileIds(), seen]).toEqual([
      [["F101"], ["F102"], null, []],
      [[{ id: "F101", name: "a.png" }], [{ id: "F102", name: "b.png" }], [{ id: "F102", name: "b.png" }], undefined],
    ]);
  });

  it("files make a message rich: hashed, and a different file is a different hash", () => {
    const plain = { text: "card" };
    expect([
      msgHash({ ...plain, files: ["F1"] }) === msgHash({ ...plain, files: ["F2"] }),
      msgHash({ ...plain, files: [] }) === msgHash(plain),
      contentKey({ ...plain, files: ["F1"] }) === "card",
    ]).toEqual([false, false, false]);
  });

  it("post with files: post stamped without them, then an edit attaches them and re-stamps", async () => {
    const { client, calls, messages } = fakeChannel();
    const f = await client.upload("a.png", bytes("A"));
    const msg = { text: "fleet", blocks: [section("*fleet*")], files: [f] };
    const sent = await client.post(msg);
    const writes = calls.filter((c) => c.method.startsWith("chat.")).map((c) => [c.method, c.body["file_ids"] ?? null, (c.body["metadata"] as { event_payload: Record<string, unknown> }).event_payload[THRDS_HASH]]);
    const { files: _files, ...bare } = msg;
    expect([sent, writes, messages[0]!.files]).toEqual([
      { id: "101.000000", content: "fleet", key: contentKey(msg) },
      [
        ["chat.postMessage", null, msgHash(bare)],
        ["chat.update", [f], msgHash(msg)],
      ],
      [{ id: f, name: "a.png" }],
    ]);
  });

  it("an attach that fails after the post landed throws FilesNotAttachedError; upsert adopts and attaches next run", async () => {
    let failAttach = true;
    const { client, messages } = fakeChannel({
      intercept: ({ method }) => (method === "chat.update" && failAttach ? { status: 503, body: "" } : undefined),
    });
    const store = memoryStore();
    const f = await client.upload("a.png", bytes("A"));
    const card = { text: "fleet", files: [f] };
    const now = () => 101_000;
    const e = await upsert(client, store, "fleet", card, { now }).catch((x) => x);
    const afterFail = [e instanceof FilesNotAttachedError, e.ts, e.cause.code, messages[0]!.files];
    failAttach = false;
    const r = await upsert(client, store, "fleet", card, { now });
    expect([afterFail, r, messages.map((m) => [m.ts, m.files]), (await store.get("fleet"))!.parent!.hash]).toEqual([
      [true, "101.000000", "http_503", undefined],
      { status: "synced", ts: "101.000000", action: "EDIT" },
      [["101.000000", [{ id: f, name: "a.png" }]]],
      msgHash(tagSlot(card, "fleet", null)),
    ]);
  });
});

describe("deleteFile", () => {
  it("deletes, and a file that's already gone is fine", async () => {
    const { client, files, calls } = fakeChannel();
    const f = await client.upload("a.png", bytes("A"));
    await client.deleteFile(f);
    await client.deleteFile(f);
    expect([files.size, calls.filter((c) => c.method === "files.delete")]).toEqual([
      0,
      [
        { method: "files.delete", http: "POST", body: { file: "F101" } },
        { method: "files.delete", http: "POST", body: { file: "F101" } },
      ],
    ]);
  });

  it("other failures throw", async () => {
    const { client } = fakeChannel({ intercept: ({ method }) => (method === "files.delete" ? { body: { ok: false, error: "cant_delete_file" } } : undefined) });
    expect((await client.deleteFile("F1").catch((x) => x)).code).toBe("cant_delete_file");
  });
});

describe("replaceFile(s)", () => {
  it("uploads, edits with only the new file attached, then deletes the files the message had", async () => {
    const { client, messages, files, writes } = fakeChannel({ messages: [{ ts: "1.000000", text: "card", bot_id: "B_BOT" }] });
    const old = await client.upload("old.png", bytes("old"));
    await client.edit("1.000000", { text: "card", files: [old] });
    const swap = await client.replaceFile("1.000000", { name: "new.png", data: bytes("new") }, "card v2");
    expect([swap, messages[0]!.files, messages[0]!.metadata, [...files.keys()], writes.slice(1)]).toEqual([
      { fileIds: ["F102"], uploaded: ["F102"], deleted: [old], undeleted: [], fileId: "F102" },
      [{ id: "F102", name: "new.png" }],
      { event_type: "thrds", event_payload: { [FILE_HASHES]: [hash53Bytes(bytes("new"))], thrds_hash: msgHash(withFiles("card v2", ["F102"], [hash53Bytes(bytes("new"))])) } },
      ["F102"],
      [["edit", "card v2"], ["delete_file", old]],
    ]);
  });

  it("reads the message's files and their hashes back: unchanged bytes are reused, reordered without uploads", async () => {
    const { client, calls, messages, files } = fakeChannel({ messages: [{ ts: "1.000000", text: "card", bot_id: "B_BOT" }] });
    const panel = (s: string) => ({ name: `${s}.png`, data: bytes(s) });
    await client.replaceFiles("1.000000", [panel("a"), panel("b"), panel("c")], "card");
    const n = calls.length;
    const swap = await client.replaceFiles("1.000000", [panel("c"), panel("a"), panel("b2")], "card");
    expect([
      swap,
      calls.slice(n).map((c) => c.method),
      messages[0]!.files!.map((f) => f.name),
      [...files.keys()],
    ]).toEqual([
      { fileIds: ["F103", "F101", "F104"], uploaded: ["F104"], deleted: ["F102"], undeleted: [] },
      ["conversations.replies", "files.getUploadURLExternal", "upload_url", "files.completeUploadExternal", "files.info", "chat.update", "files.delete"],
      ["c.png", "a.png", "b2.png"],
      ["F101", "F103", "F104"],
    ]);
  });

  it("an edit Slack refused deletes the new upload; one that may have landed keeps it; neither touches the old file", async () => {
    const run = async (reply: () => never | { body: unknown; status?: number }) => {
      const { client, files } = fakeChannel({
        messages: [{ ts: "1.000000", text: "card", bot_id: "B_BOT" }],
        intercept: ({ method, body }) => (method === "chat.update" && (body["file_ids"] as string[])[0] === "F102" ? reply() : undefined),
      });
      const old = await client.upload("old.png", bytes("old"));
      await client.edit("1.000000", { text: "card", files: [old] });
      const e = await client.replaceFile("1.000000", { name: "new.png", data: bytes("new") }, "card v2").catch((x) => x);
      return [e instanceof FileSwapError, e.message, e.fileIds, e.fileId, e.deleted, e.cause.code, [...files.keys()]];
    };
    expect([
      await run(() => ({ body: { ok: false, error: "msg_too_long" } })),
      await run(() => {
        throw timeoutError();
      }),
    ]).toEqual([
      [true, "attaching file F102 failed (deleted the upload)", ["F102"], "F102", true, "msg_too_long", ["F101"]],
      [true, "attaching file F102 failed (kept the upload: the write may have landed)", ["F102"], "F102", false, "timeout", ["F101", "F102"]],
    ]);
  });

  it("a replaced file that's already gone is fine; other delete failures are reported, not thrown", async () => {
    const { client } = fakeChannel({
      messages: [{ ts: "1.000000", text: "card", bot_id: "B_BOT" }],
      intercept: ({ method, body }) => (method === "files.delete" && body["file"] === "F9" ? { body: { ok: false, error: "cant_delete_file" } } : undefined),
    });
    const swap = await client.replaceFile("1.000000", { name: "a.png", data: bytes("A") }, "card", { previous: [{ id: "F8" }, { id: "F9" }] });
    expect([swap.fileId, swap.deleted, swap.undeleted.map((u) => [u.id, (u.error as { code: string }).code])]).toEqual([
      "F101",
      ["F8"],
      [["F9", "cant_delete_file"]],
    ]);
  });
});

describe("upsertFile(s)", () => {
  const card = (n: number) => ({ text: "Fleet", blocks: [section(`*Fleet* run ${n}`)] });
  const panel = (s: string) => ({ name: `${s}.png`, data: bytes(s) });
  const uploads = (calls: Array<{ method: string }>, from = 0) => calls.slice(from).filter((c) => c.method === "files.getUploadURLExternal").length;

  it("one file: posts with it, skips unchanged bytes without uploading, swaps changed bytes and deletes the old file", async () => {
    const { client, calls, messages, files } = fakeChannel();
    const store = memoryStore();
    const methods = (from: number) => calls.slice(from).map((c) => c.method);
    const r1 = await upsertFile(client, store, "fleet", card(1), { name: "fleet.png", data: bytes("png-1") });
    let n = calls.length;
    const r2 = await upsertFile(client, store, "fleet", card(1), { name: "fleet.png", data: bytes("png-1") });
    const skipped = methods(n);
    n = calls.length;
    const r3 = await upsertFile(client, store, "fleet", card(1), { name: "fleet.png", data: bytes("png-2") });
    const swapped = methods(n);
    expect([
      [r1.action, r1.fileId, r1.deleted],
      [r2.action, r2.fileId, r2.uploaded, skipped],
      [r3.action, r3.fileId, r3.deleted, swapped],
      messages.map((m) => [m.ts, m.files]),
      [...files.keys()],
      (await store.get("fleet"))!.parent,
    ]).toEqual([
      ["POST", "F101", []],
      ["SKIP", "F101", [], []],
      ["EDIT", "F102", ["F101"], ["files.getUploadURLExternal", "upload_url", "files.completeUploadExternal", "files.info", "chat.update", "files.delete"]],
      [["101.000000", [{ id: "F102", name: "fleet.png" }]]],
      ["F102"],
      {
        ts: "101.000000",
        hash: msgHash(tagSlot(withFiles(card(1), ["F102"], [hash53Bytes(bytes("png-2"))]), "fleet", null)),
        files: ["F102"],
        fileHashes: [hash53Bytes(bytes("png-2"))],
      },
    ]);
  });

  it("a changed message with the same bytes edits, reusing the attached file", async () => {
    const { client, calls, files } = fakeChannel();
    const store = memoryStore();
    await upsertFile(client, store, "fleet", "Fleet 1", { name: "f.png", data: bytes("same") });
    const n = calls.length;
    const r = await upsertFile(client, store, "fleet", "Fleet 2", { name: "f.png", data: bytes("same") });
    expect([r.action, r.fileId, r.uploaded, r.deleted, uploads(calls, n), [...files.keys()]]).toEqual(["EDIT", "F101", [], [], 0, ["F101"]]);
  });

  it("several files: only changed ones upload, order follows the list, removed ones are deleted", async () => {
    const { client, calls, messages, files } = fakeChannel();
    const store = memoryStore();
    const names = () => messages[0]!.files!.map((f) => f.name);
    const r1 = await upsertFiles(client, store, "fleet", card(1), [panel("a"), panel("b"), panel("c"), panel("d")]);
    let n = calls.length;
    const same = await upsertFiles(client, store, "fleet", card(1), [panel("a"), panel("b"), panel("c"), panel("d")]);
    const sameUploads = uploads(calls, n);
    n = calls.length;
    const one = await upsertFiles(client, store, "fleet", card(1), [panel("a"), panel("b2"), panel("c"), panel("d")]);
    const oneUploads = uploads(calls, n);
    const afterOne = names();
    n = calls.length;
    const reordered = await upsertFiles(client, store, "fleet", card(1), [panel("d"), panel("c"), panel("b2"), panel("a")]);
    const reorderUploads = uploads(calls, n);
    const afterReorder = names();
    const removed = await upsertFiles(client, store, "fleet", card(1), [panel("d"), panel("a")]);
    expect([
      [r1.action, r1.fileIds, r1.uploaded],
      [same.action, same.uploaded, sameUploads],
      [one.action, one.fileIds, one.uploaded, one.deleted, oneUploads, afterOne],
      [reordered.action, reordered.fileIds, reordered.uploaded, reordered.deleted, reorderUploads, afterReorder],
      [removed.action, removed.fileIds, removed.deleted, names()],
      [...files.keys()],
    ]).toEqual([
      ["POST", ["F101", "F102", "F103", "F104"], ["F101", "F102", "F103", "F104"]],
      ["SKIP", [], 0],
      ["EDIT", ["F101", "F105", "F103", "F104"], ["F105"], ["F102"], 1, ["a.png", "b2.png", "c.png", "d.png"]],
      ["EDIT", ["F104", "F103", "F105", "F101"], [], [], 0, ["d.png", "c.png", "b2.png", "a.png"]],
      ["EDIT", ["F104", "F101"], ["F103", "F105"], ["d.png", "a.png"]],
      ["F101", "F104"],
    ]);
  });

  it("an upload failing partway deletes this run's uploads and writes nothing", async () => {
    const { client, files, writes } = fakeChannel({
      intercept: ({ method, body }) => (method === "files.getUploadURLExternal" && body["filename"] === "c.png" ? { body: { ok: false, error: "invalid_name" } } : undefined),
    });
    const e = await upsertFiles(client, memoryStore(), "fleet", card(1), [panel("a"), panel("b"), panel("c")]).catch((x) => x);
    expect([e.code, [...files.keys()], writes]).toEqual(["invalid_name", [], [["delete_file", "F101"], ["delete_file", "F102"]]]);
  });

  it("a refused write deletes only this run's uploads, never the reused files", async () => {
    let refuse = false;
    const { client, files } = fakeChannel({
      intercept: ({ method }) => (method === "chat.update" && refuse ? { body: { ok: false, error: "msg_too_long" } } : undefined),
    });
    const store = memoryStore();
    await upsertFiles(client, store, "fleet", card(1), [panel("a"), panel("b")]);
    refuse = true;
    const e = await upsertFiles(client, store, "fleet", card(1), [panel("a"), panel("b2")]).catch((x) => x);
    expect([e instanceof FileSwapError, e.fileIds, e.deleted, [...files.keys()], (await store.get("fleet"))!.parent!.files]).toEqual([
      true,
      ["F103"],
      true,
      ["F101", "F102"],
      ["F101", "F102"],
    ]);
  });

  it("a write that fails without new uploads rethrows the error as-is", async () => {
    let refuse = false;
    const { client } = fakeChannel({
      intercept: ({ method }) => (method === "chat.update" && refuse ? { body: { ok: false, error: "msg_too_long" } } : undefined),
    });
    const store = memoryStore();
    await upsertFiles(client, store, "fleet", "Fleet 1", [panel("a")]);
    refuse = true;
    const e = await upsertFiles(client, store, "fleet", "Fleet 2", [panel("a")]).catch((x) => x);
    expect([e.name, e.code]).toEqual(["SlackApiError", "msg_too_long"]);
  });

  it("a record without fileHashes (e.g. from an older upsertFile) re-uploads once, then dedupes", async () => {
    const { client, calls } = fakeChannel();
    const store = memoryStore();
    await upsertFiles(client, store, "fleet", "Fleet", [panel("a")]);
    const state = (await store.get("fleet"))!;
    delete state.parent!.fileHashes;
    await store.put("fleet", state);
    let n = calls.length;
    const first = await upsertFiles(client, store, "fleet", "Fleet", [panel("a")]);
    const firstUploads = uploads(calls, n);
    n = calls.length;
    const second = await upsertFiles(client, store, "fleet", "Fleet", [panel("a")]);
    expect([[first.action, first.deleted, firstUploads], [second.action, uploads(calls, n)]]).toEqual([
      ["EDIT", ["F101"], 1],
      ["SKIP", 0],
    ]);
  });

  it("uploads `concurrency` at a time", async () => {
    let inFlight = 0;
    let peak = 0;
    const { client } = fakeChannel();
    const slow = client.with({});
    const upload = slow.upload.bind(slow);
    slow.upload = async (...args: Parameters<typeof upload>) => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      try {
        return await upload(...args);
      } finally {
        inFlight--;
      }
    };
    const r = await upsertFiles(slow, memoryStore(), "fleet", "Fleet", [panel("a"), panel("b"), panel("c"), panel("d")], { concurrency: 2 });
    expect([r.fileIds.length, peak]).toEqual([4, 2]);
  });

  it("with create: false and no record, posts nothing and uploads nothing", async () => {
    const { client, calls } = fakeChannel();
    const r = await upsertFile(client, memoryStore(), "fleet", "Fleet", { name: "f.png", data: bytes("x") }, { create: false });
    expect([r, calls.map((c) => c.method)]).toEqual([
      { status: "missing", ts: "", action: null, fileIds: [], uploaded: [], deleted: [], undeleted: [], fileId: null },
      [],
    ]);
  });
});

describe("sender overrides (bot_message): Slack shows no files, so thrds refuses", () => {
  const digest = { ts: "1.000000", text: "digest", bot_id: "B_BOT", username: "cw", subtype: "bot_message" };
  const refusal = (override: string, ts?: string) =>
    `Slack won't attach files to ${ts === undefined ? "a message" : `message ${ts}`} with a sender override (${override}): ` +
    "chat.update returns ok, but the message shows no files. Post it without `username` / `iconEmoji` / `iconUrl`";

  it("the fake behaves like Slack: chat.update file_ids is ok, echoes files: [], and the bot_message shows none", async () => {
    const { client, messages } = fakeChannel({ messages: [{ ...digest }] });
    const id = await client.upload("a.png", bytes("A"));
    const r = await client.api("chat.update", { channel: "C1", ts: "1.000000", text: "digest", file_ids: [id] });
    expect([r["message"], messages]).toEqual([
      { ts: "1.000000", text: "digest", subtype: "bot_message", username: "cw", files: [] },
      [{ ...digest }],
    ]);
  });

  it("post with files and any sender override (msg or client: username, iconEmoji, iconUrl) throws before posting", async () => {
    const { client, calls } = fakeChannel();
    const tries = [
      client.post({ text: "d", username: "cw", files: ["F1"] }),
      client.with({ username: "cw" }).post({ text: "d", files: ["F1"] }),
      client.post({ text: "d", iconEmoji: ":robot_face:", files: ["F1"] }),
      client.with({ iconUrl: "https://x.test/i.png" }).post({ text: "d", files: ["F1"] }),
    ];
    const errors = await Promise.all(tries.map((p) => p.catch((x) => x)));
    const plain = await client.with({ username: "cw" }).post({ text: "d", files: [] });
    expect([
      errors.map((e) => [e instanceof CustomSenderFilesError, e.message, e.override, e.ts]),
      plain.id,
      calls.map((c) => c.method),
    ]).toEqual([
      [
        [true, refusal('username "cw"'), 'username "cw"', undefined],
        [true, refusal('username "cw"'), 'username "cw"', undefined],
        [true, refusal('icon_emoji ":robot_face:"'), 'icon_emoji ":robot_face:"', undefined],
        [true, refusal("icon_url"), "icon_url", undefined],
      ],
      "101.000000",
      ["chat.postMessage"],
    ]);
  });

  it("edit with files from a client with an override throws before writing; detaching ([]) is allowed", async () => {
    const { client, calls } = fakeChannel({ messages: [{ ...digest }] });
    const cw = client.with({ username: "cw" });
    const e = await cw.edit("1.000000", { text: "digest", files: ["F1"] }).catch((x) => x);
    await cw.edit("1.000000", { text: "digest", files: [] });
    expect([e.message, calls.map((c) => c.method)]).toEqual([refusal('username "cw"'), ["chat.update"]]);
  });

  it("edit from a plain client on a bot_message: the update lands, its response shows no files, so it throws", async () => {
    const { client, calls } = fakeChannel({ messages: [{ ...digest }] });
    const id = await client.upload("a.png", bytes("A"));
    const e = await client.edit("1.000000", { text: "digest", files: [id] }).catch((x) => x);
    expect([e.message, e.ts, calls.at(-1)!.method]).toEqual([refusal('username "cw"', "1.000000"), "1.000000", "chat.update"]);
  });

  it("replaceFiles on a bot_message (as read back) throws before uploading", async () => {
    const { client, calls, files } = fakeChannel({ messages: [{ ...digest }] });
    const e = await client.replaceFiles("1.000000", [{ name: "a.png", data: bytes("A") }], "digest").catch((x) => x);
    expect([e.message, calls.map((c) => c.method), files.size]).toEqual([
      refusal('username "cw"', "1.000000"),
      ["conversations.replies", "auth.test"],
      0,
    ]);
  });

  it("replaceFiles with `previous` (no read) learns from the update's response, and deletes its upload", async () => {
    const { client, files } = fakeChannel({ messages: [{ ...digest }] });
    const e = await client.replaceFiles("1.000000", [{ name: "a.png", data: bytes("A") }], "digest", { previous: [] }).catch((x) => x);
    expect([e instanceof FileSwapError, e.message, e.cause?.message, files.size]).toEqual([
      true,
      "attaching file F101 failed (deleted the upload)",
      refusal('username "cw"', "1.000000"),
      0,
    ]);
  });

  it("upsertFiles with a client override throws before uploading or posting", async () => {
    const { client, calls } = fakeChannel();
    const e = await upsertFiles(client.with({ iconEmoji: ":robot_face:" }), memoryStore(), "digest", "digest", [{ name: "a.png", data: bytes("A") }]).catch((x) => x);
    expect([e.message, calls]).toEqual([refusal('icon_emoji ":robot_face:"'), []]);
  });

  it("assertFilesAttachable: no override and a plain message pass", () => {
    expect([
      assertFilesAttachable({}),
      assertFilesAttachable({ username: undefined }, { id: "1.0", subtype: "thread_broadcast" }),
      assertFilesAttachable({}, null),
    ]).toEqual([undefined, undefined, undefined]);
  });
});

describe("image blocks", () => {
  it("by URL, by Slack file id or URL; versionedUrl sets a cache-busting query param", () => {
    expect([
      image("https://x.test/fleet.png?sig=abc", "fleet"),
      image({ slackFile: "F1" }, "fleet"),
      image({ slackFileUrl: "https://files.slack.com/files-pri/T1-F1/f.png" }, "fleet", "Fleet"),
      versionedUrl("https://x.test/fleet.png?sig=abc", "2026-11-20T01"),
      versionedUrl("https://x.test/fleet.png?v=1", 2),
    ]).toEqual([
      { type: "image", alt_text: "fleet", image_url: "https://x.test/fleet.png?sig=abc" },
      { type: "image", alt_text: "fleet", slack_file: { id: "F1" } },
      { type: "image", alt_text: "fleet", slack_file: { url: "https://files.slack.com/files-pri/T1-F1/f.png" }, title: { type: "plain_text", text: "Fleet", emoji: true } },
      "https://x.test/fleet.png?sig=abc&v=2026-11-20T01",
      "https://x.test/fleet.png?v=2",
    ]);
  });
});
