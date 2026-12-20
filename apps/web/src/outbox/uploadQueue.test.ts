import { afterEach, describe, expect, test, vi } from "vitest";

import { ApiError } from "../api/errors";
import type { ArtworkDetail } from "../api/types";
import { detailOf, work } from "../test/harness";
import { MemoryOutboxStore } from "./outboxStore";
import type { OutboxRecord, OutboxTarget } from "./outboxStore";
import { UploadQueue, countUploads } from "./uploadQueue";
import type { PatchFn, SendFn, SendRequest, Sent, UploadQueueOptions } from "./uploadQueue";

interface Call {
  request: SendRequest;
  resolve: (sent: Sent) => void;
  reject: (error: unknown) => void;
}

/** A send whose every call waits until the test answers it. */
function controlledSend() {
  const calls: Call[] = [];
  const send: SendFn = (request) =>
    new Promise<Sent>((resolve, reject) => {
      calls.push({ request, resolve, reject });
    });
  const take = (name: string): Call => {
    const index = calls.findIndex((call) => call.request.file.name === name);
    const [call] = index < 0 ? [] : calls.splice(index, 1);
    if (!call) throw new Error(`No pending upload named ${name}`);
    return call;
  };
  return { send, calls, take };
}

function file(name: string, bytes = "synthetic"): File {
  return new File([bytes], name, { type: "image/png", lastModified: 7 });
}

function made(id: string, overrides: Partial<ArtworkDetail> = {}): ArtworkDetail {
  return { ...detailOf(work(id)), ...overrides };
}

/** A record as an earlier start left it in the outbox. */
function stored(
  id: string,
  name: string,
  target: OutboxTarget,
  createdAt: number,
  source: OutboxRecord["source"] = "capture",
): OutboxRecord {
  return {
    id,
    name,
    type: "image/png",
    lastModified: 7,
    size: 9,
    target,
    source,
    actingId: null,
    createdAt,
    attempts: 0,
    lastError: null,
    failed: false,
    serverErrors: 0,
    createdId: null,
    key: null,
  };
}

const newWork = (artistId = "artist"): OutboxTarget => ({ kind: "work", artistId, title: "" });
const pageOf = (artworkId: string): OutboxTarget => ({ kind: "page", artworkId, workItemId: null, label: null });

/** Lets promise callbacks run. */
const settle = async () => {
  for (let index = 0; index < 5; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const unusedPatch: PatchFn = () => Promise.reject(new Error("no patch expected"));

const engines: UploadQueue[] = [];
function engine(options: Partial<UploadQueueOptions> & Pick<UploadQueueOptions, "send">): UploadQueue {
  const queue = new UploadQueue({ store: new MemoryOutboxStore(true), patch: unusedPatch, ...options });
  engines.push(queue);
  return queue;
}

afterEach(() => {
  for (const queue of engines.splice(0)) queue.dispose();
  vi.useRealTimers();
});

const statuses = (queue: UploadQueue) => queue.getSnapshot().items.map((item) => `${item.name}:${item.status}`);

describe("the outbox", () => {
  test("a picture is written to the outbox before it is sent, and leaves it only after the studio has it", async () => {
    const store = new MemoryOutboxStore(true);
    let releaseWrite = () => {};
    const add = store.add;
    store.add = (items) =>
      new Promise((resolve) => {
        releaseWrite = () => void add(items).then(resolve);
      });
    const { send, calls, take } = controlledSend();
    const queue = engine({ store, send });
    await settle();

    queue.enqueue([file("a.png")], newWork(), { source: "import", actingId: null });
    await settle();
    expect(calls).toHaveLength(0);

    releaseWrite();
    await settle();
    expect(calls).toHaveLength(1);
    expect(store.records.size).toBe(1);

    take("a.png").resolve({ status: 201, detail: made("w1") });
    await settle();
    expect(store.records.size).toBe(0);
    expect(statuses(queue)).toEqual(["a.png:done"]);
  });

  test("what is left when the app closes is sent at the next start, bytes and all", async () => {
    const store = new MemoryOutboxStore(true);
    const first = controlledSend();
    const before = engine({ store, send: first.send });
    await settle();
    before.enqueue([file("left.png", "exact bytes")], newWork("artist-1"), { source: "capture", actingId: "parent" });
    await settle();
    expect(first.calls).toHaveLength(1);
    // The app is closed mid-upload: the engine goes, the outbox stays.
    before.dispose();

    const second = controlledSend();
    const after = engine({ store, send: second.send });
    await settle();
    expect(statuses(after)).toEqual(["left.png:uploading"]);
    const [call] = second.calls;
    expect(call?.request.target).toEqual({ kind: "work", artistId: "artist-1" });
    expect(call?.request.actingId).toBe("parent");
    expect(await call?.request.file.text()).toBe("exact bytes");

    call?.resolve({ status: 201, detail: made("w1") });
    await settle();
    expect(store.records.size).toBe(0);
  });

  test("a read of the outbox from just before a picture landed does not send it again", async () => {
    const store = new MemoryOutboxStore(true);
    const { send, calls, take } = controlledSend();
    const queue = engine({ store, send });
    await settle();
    queue.enqueue([file("a.png")], pageOf("w1"), { source: "pages", actingId: null });
    await settle();
    const stale = await store.list();
    take("a.png").resolve({ status: 201, detail: made("w1") });
    await settle();
    store.list = () => Promise.resolve(stale);
    await queue.refresh();
    await settle();
    expect(calls).toHaveLength(0);
    expect(statuses(queue)).toEqual(["a.png:done"]);
  });

  test("runs at most `concurrency` uploads at once and starts the next as one finishes", async () => {
    const { send, calls, take } = controlledSend();
    const queue = engine({ send, concurrency: 2 });
    await settle();
    queue.enqueue([file("a"), file("b"), file("c"), file("d")], newWork(), { source: "import", actingId: null });
    await settle();
    expect(calls.map((call) => call.request.file.name)).toEqual(["a", "b"]);

    take("a").resolve({ status: 201, detail: made("wa") });
    await settle();
    expect(calls.map((call) => call.request.file.name)).toEqual(["b", "c"]);
    expect(statuses(queue)).toEqual(["a:done", "b:uploading", "c:uploading", "d:queued"]);
  });
});

describe("the pages of one work", () => {
  test("go in order and only after the work exists; another work does not wait for them", async () => {
    const { send, calls, take } = controlledSend();
    const queue = engine({ send, concurrency: 3 });
    await settle();
    const [first] = queue.enqueue([file("page-1")], newWork(), { source: "capture", actingId: null }).ids;
    const workItemId = first ?? "";
    const later: OutboxTarget = { kind: "page", artworkId: null, workItemId, label: null };
    queue.enqueue([file("page-2")], later, { source: "capture", actingId: null });
    queue.enqueue([file("page-3")], later, { source: "capture", actingId: null });
    queue.enqueue([file("other-work")], newWork(), { source: "import", actingId: null });
    await settle();
    expect(calls.map((call) => call.request.file.name)).toEqual(["page-1", "other-work"]);

    take("page-1").resolve({ status: 201, detail: made("w1") });
    await settle();
    expect(calls.map((call) => call.request.file.name)).toEqual(["other-work", "page-2"]);
    expect(calls[1]?.request.target).toEqual({ kind: "page", artworkId: "w1", label: null });

    take("page-2").resolve({ status: 201, detail: made("w1") });
    await settle();
    expect(calls.map((call) => call.request.file.name)).toEqual(["other-work", "page-3"]);
  });

  test("an answer lost for the first page: sent again, the studio gives back the same work, and the pages join it", async () => {
    // A studio that knows `on_duplicate=skip`: the same bytes for the same artist are the work it already has.
    const works = new Map<string, ArtworkDetail>();
    const pages: { artworkId: string; name: string }[] = [];
    let loseNextAnswer = true;
    const send: SendFn = async ({ file: picture, target }) => {
      const bytes = await picture.text();
      if (target.kind === "page") {
        pages.push({ artworkId: target.artworkId, name: picture.name });
        return { status: 201, detail: made(target.artworkId) };
      }
      const key = `${target.artistId}:${bytes}`;
      const known = works.get(key);
      if (known) return { status: 200, detail: known };
      const created = made(`w${works.size + 1}`);
      works.set(key, created);
      if (loseNextAnswer) {
        loseNextAnswer = false;
        throw new ApiError(0, "network");
      }
      return { status: 201, detail: created };
    };
    const queue = engine({ send, retryDelayMs: () => 60_000 });
    await settle();
    const [first] = queue.enqueue([file("page-1", "one")], newWork(), { source: "capture", actingId: null }).ids;
    queue.enqueue(
      [file("page-2", "two")],
      { kind: "page", artworkId: null, workItemId: first ?? "", label: null },
      { source: "capture", actingId: null },
    );
    await settle();
    expect(statuses(queue)).toEqual(["page-1:queued", "page-2:queued"]);
    expect(pages).toHaveLength(0);

    queue.wake();
    await settle();
    expect(works.size).toBe(1);
    expect(pages).toEqual([{ artworkId: "w1", name: "page-2" }]);
    expect(queue.getSnapshot().items.map((item) => [item.name, item.status, item.existed, item.resultId])).toEqual([
      ["page-1", "done", true, "w1"],
      ["page-2", "done", false, "w1"],
    ]);
  });

  test("removing the photo that was to make the work lets the next page make it", async () => {
    const { send, calls, take } = controlledSend();
    const queue = engine({ send, retryDelayMs: () => 60_000 });
    await settle();
    const [first] = queue.enqueue(
      [file("page-1")],
      { kind: "work", artistId: "artist", title: "Dragon" },
      { source: "capture", actingId: null },
    ).ids;
    const later: OutboxTarget = { kind: "page", artworkId: null, workItemId: first ?? "", label: null };
    queue.enqueue([file("page-2")], later, { source: "capture", actingId: null });
    queue.enqueue([file("page-3")], later, { source: "capture", actingId: null });
    await settle();
    take("page-1").reject(new ApiError(415, "unsupported_media_type"));
    await settle();
    expect(statuses(queue)).toEqual(["page-1:failed", "page-2:queued", "page-3:queued"]);
    expect(calls).toHaveLength(0);

    queue.remove(first ?? "");
    await settle();
    expect(calls.map((call) => [call.request.file.name, call.request.target])).toEqual([["page-2", { kind: "work", artistId: "artist" }]]);
  });
});

describe("failures", () => {
  test("a stalled upload is given up, kept, and tried again after a pause", async () => {
    vi.useFakeTimers();
    const { send, calls, take } = controlledSend();
    const queue = engine({ send, retryDelayMs: (failures) => failures * 1000 });
    await vi.advanceTimersByTimeAsync(0);
    queue.enqueue([file("big.jpg")], newWork(), { source: "import", actingId: null });
    await vi.advanceTimersByTimeAsync(0);
    take("big.jpg").reject(new ApiError(0, "timeout"));
    await vi.advanceTimersByTimeAsync(0);

    const [waiting] = queue.getSnapshot().items;
    expect(waiting?.status).toBe("queued");
    expect(waiting?.error).toEqual(new ApiError(0, "timeout"));
    expect(waiting?.attempts).toBe(1);
    expect(calls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((call) => call.request.file.name)).toEqual(["big.jpg"]);
    take("big.jpg").resolve({ status: 201, detail: made("w1") });
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses(queue)).toEqual(["big.jpg:done"]);
  });

  test("when the studio does not answer, nothing new starts until the pause is over or the caller wakes the queue", async () => {
    vi.useFakeTimers();
    const { send, calls, take } = controlledSend();
    const queue = engine({ send, concurrency: 1, retryDelayMs: () => 30_000 });
    await vi.advanceTimersByTimeAsync(0);
    queue.enqueue([file("a"), file("b")], newWork(), { source: "import", actingId: null });
    await vi.advanceTimersByTimeAsync(0);
    take("a").reject(new ApiError(0, "network"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(0);

    // The network is back, or the app is looked at again.
    queue.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => call.request.file.name)).toEqual(["a"]);
  });

  test("a refusal of the studio is final: shown, not retried by itself, and the others go on", async () => {
    vi.useFakeTimers();
    const { send, calls, take } = controlledSend();
    const queue = engine({ send, concurrency: 1, retryDelayMs: () => 1000 });
    await vi.advanceTimersByTimeAsync(0);
    queue.enqueue([file("good-1"), file("notes.txt"), file("good-2")], newWork(), { source: "import", actingId: null });
    await vi.advanceTimersByTimeAsync(0);
    take("good-1").resolve({ status: 201, detail: made("w1") });
    await vi.advanceTimersByTimeAsync(0);
    const refusal = new ApiError(415, "unsupported_media_type", "file");
    take("notes.txt").reject(refusal);
    await vi.advanceTimersByTimeAsync(0);
    take("good-2").resolve({ status: 201, detail: made("w2") });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(statuses(queue)).toEqual(["good-1:done", "notes.txt:failed", "good-2:done"]);
    expect(queue.getSnapshot().items[1]?.error).toBe(refusal);
    expect(calls).toHaveLength(0);

    const failedId = queue.getSnapshot().items[1]?.id ?? "";
    queue.retry(failedId);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => call.request.file.name)).toEqual(["notes.txt"]);
    take("notes.txt").reject(refusal);
    await vi.advanceTimersByTimeAsync(0);
    queue.remove(failedId);
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses(queue)).toEqual(["good-1:done", "good-2:done"]);
  });

  test("a device without room still sends the picture, from memory, and says it is not kept", async () => {
    const store = new MemoryOutboxStore(true);
    store.add = () => Promise.reject(new DOMException("no room", "QuotaExceededError"));
    const { send, calls } = controlledSend();
    const queue = engine({ store, send });
    await settle();
    queue.enqueue([file("a.png")], newWork(), { source: "capture", actingId: null });
    await settle();
    expect(queue.getSnapshot().storage).toBe("full");
    expect(queue.getSnapshot().items[0]?.durable).toBe(false);
    expect(calls).toHaveLength(1);
  });

  test("without IndexedDB the outbox lives in memory and says so", async () => {
    const queue = engine({ store: new MemoryOutboxStore(false), send: controlledSend().send });
    await settle();
    queue.enqueue([file("a.png")], newWork(), { source: "capture", actingId: null });
    await settle();
    expect(queue.getSnapshot().storage).toBe("memory");
    expect(queue.getSnapshot().items[0]?.durable).toBe(false);
  });
});

describe("answers", () => {
  test("200 and 201 are both done: 200 means the studio had it already, 201 with duplicates means an older studio made a copy", async () => {
    const answers: Record<string, Sent> = {
      "known.png": { status: 200, detail: made("w-old") },
      "new.png": { status: 201, detail: made("w-new") },
      "copy.png": { status: 201, detail: made("w-copy", { duplicate_of: ["w-old"] }) },
    };
    const landed = vi.fn<(name: string, created: boolean) => void>();
    const queue = engine({
      send: ({ file: picture }) => {
        const answer = answers[picture.name];
        return answer ? Promise.resolve(answer) : Promise.reject(new Error("unexpected"));
      },
      onLanded: (item, _detail, created) => landed(item.name, created),
    });
    await settle();
    queue.enqueue([file("known.png"), file("new.png"), file("copy.png")], newWork(), { source: "import", actingId: null });
    await settle();
    const items = queue.getSnapshot().items;
    expect(items.map((item) => [item.name, item.status, item.existed, item.duplicate, item.resultId])).toEqual([
      ["known.png", "done", true, false, "w-old"],
      ["new.png", "done", false, false, "w-new"],
      ["copy.png", "done", false, true, "w-copy"],
    ]);
    expect(countUploads(items)).toMatchObject({ done: 3, existed: 1, duplicates: 1 });
    expect(landed.mock.calls).toEqual([
      ["known.png", false],
      ["new.png", true],
      ["copy.png", true],
    ]);
  });

  test("a name given before the work exists is sent once it does, and a change during that is sent too", async () => {
    const patches: { id: string; change: unknown }[] = [];
    let releasePatch = () => {};
    const { send, take } = controlledSend();
    const queue = engine({
      send,
      patch: (id, change) => {
        patches.push({ id, change });
        return new Promise((resolve) => {
          releasePatch = () => resolve(made(id, { title: change.title ?? null }));
        });
      },
    });
    await settle();
    const [id] = queue.enqueue([file("a.png")], newWork(), { source: "capture", actingId: null }).ids;
    queue.updateWork(id ?? "", { title: "Dra" });
    await settle();
    take("a.png").resolve({ status: 201, detail: made("w1") });
    await settle();
    expect(patches).toEqual([{ id: "w1", change: { title: "Dra" } }]);

    queue.updateWork(id ?? "", { title: "Dragon" });
    releasePatch();
    await settle();
    expect(patches.at(-1)).toEqual({ id: "w1", change: { title: "Dragon" } });
    releasePatch();
    await settle();
    expect(queue.getSnapshot().items[0]?.detail?.title).toBe("Dragon");
    expect(queue.updateWork(id ?? "", { title: "Too late" })).toBe(false);
  });
});

describe("shared pictures", () => {
  test("wait until this device has an artist, then go as that artist's works", async () => {
    const store = new MemoryOutboxStore(true);
    await store.add([
      {
        record: stored("share-1", "from-gallery.jpg", { kind: "work", artistId: null, title: "" }, 1, "share"),
        bytes: file("from-gallery.jpg"),
      },
    ]);
    const { send, calls } = controlledSend();
    const queue = engine({ store, send });
    await settle();
    expect(statuses(queue)).toEqual(["from-gallery.jpg:queued"]);
    expect(calls).toHaveLength(0);

    queue.setShareArtist("artist-1");
    await settle();
    expect(calls[0]?.request.target).toEqual({ kind: "work", artistId: "artist-1" });
  });
});

describe("the list", () => {
  test("picking the same files again sends only what is missing and retries what failed", async () => {
    const sent: string[] = [];
    let failB = true;
    const keyOf = (picked: File) => `${picked.name}:${picked.size}`;
    const queue = engine({
      send: ({ file: picture }) => {
        sent.push(picture.name);
        if (picture.name === "b.jpg" && failB) return Promise.reject(new ApiError(415, "unsupported_media_type"));
        return Promise.resolve({ status: 201, detail: made(picture.name) });
      },
    });
    await settle();
    expect(queue.enqueue([file("a.jpg"), file("b.jpg")], newWork(), { source: "import", actingId: null, keyOf }).skipped).toBe(0);
    await settle();
    failB = false;
    expect(
      queue.enqueue([file("a.jpg"), file("b.jpg"), file("c.jpg")], newWork(), { source: "import", actingId: null, keyOf }).skipped,
    ).toBe(2);
    await settle();
    expect(sent).toEqual(["a.jpg", "b.jpg", "b.jpg", "c.jpg"]);
    expect(statuses(queue)).toEqual(["a.jpg:done", "b.jpg:done", "c.jpg:done"]);

    queue.clearFinished();
    expect(queue.enqueue([file("a.jpg")], newWork(), { source: "import", actingId: null, keyOf }).skipped).toBe(0);
  });

  test("clearing keeps what is waiting and what was refused", async () => {
    const { send, take } = controlledSend();
    const queue = engine({ send, concurrency: 1 });
    await settle();
    queue.enqueue([file("a"), file("b"), file("c")], newWork(), { source: "import", actingId: null });
    await settle();
    take("a").resolve({ status: 201, detail: made("wa") });
    await settle();
    take("b").reject(new ApiError(400, "invalid_request"));
    await settle();
    queue.clearFinished();
    expect(statuses(queue)).toEqual(["b:failed", "c:uploading"]);
  });

  test("progress per file is clamped to 0..1, and every change is a new snapshot", async () => {
    const { send, calls } = controlledSend();
    const queue = engine({ send, concurrency: 2 });
    await settle();
    const seen: unknown[] = [];
    const stop = queue.subscribe(() => seen.push(queue.getSnapshot()));
    queue.enqueue([file("a"), file("b")], pageOf("w1"), { source: "pages", actingId: null });
    await settle();
    calls[0]?.request.onProgress(0.4);
    expect(queue.getSnapshot().items.map((item) => item.progress)).toEqual([0.4, 0]);
    expect(new Set(seen).size).toBe(seen.length);
    stop();
    const count = seen.length;
    calls[0]?.request.onProgress(7);
    expect(queue.getSnapshot().items[0]?.progress).toBe(1);
    expect(seen).toHaveLength(count);
  });

  test("a paused engine adds to the outbox but sends nothing", async () => {
    const { send, calls } = controlledSend();
    const queue = engine({ send, paused: true });
    await settle();
    queue.enqueue([file("a")], newWork(), { source: "import", actingId: null });
    await settle();
    expect(calls).toHaveLength(0);
    queue.setPaused(false);
    await settle();
    expect(calls).toHaveLength(1);
  });
});

describe("never stranded", () => {
  /** A store whose first writes wait until the test lets them through, one by one. */
  function slowFirstWrites(store: MemoryOutboxStore, slow: (name: string) => boolean) {
    const held: (() => void)[] = [];
    const add = store.add;
    store.add = (items) =>
      items.some(({ record }) => slow(record.name))
        ? new Promise((resolve) => {
            held.push(() => void add(items).then(resolve));
          })
        : add(items);
    return () => held.shift()?.();
  }

  test("a page pointed at its work while its first write is still going is written pointing there before the work's item leaves", async () => {
    const store = new MemoryOutboxStore(true);
    const release = slowFirstWrites(store, (name) => name === "page-2");
    const { send, take } = controlledSend();
    const queue = engine({ store, send });
    await settle();
    const [creator] = queue.enqueue([file("page-1")], newWork(), { source: "capture", actingId: null }).ids;
    await settle();
    queue.enqueue(
      [file("page-2")],
      { kind: "page", artworkId: null, workItemId: creator ?? "", label: null },
      { source: "capture", actingId: null },
    );
    await settle();
    take("page-1").resolve({ status: 201, detail: made("w1") });
    await settle();
    // The work's item waits for the page's write: until then, both are in the outbox as they were.
    expect(store.records.has(creator ?? "")).toBe(true);

    release();
    await settle();
    const left = [...store.records.values()];
    expect(left.map((record) => [record.name, record.target])).toEqual([
      ["page-2", { kind: "page", artworkId: "w1", workItemId: null, label: null }],
    ]);
  });

  test("a failed write of the pointed pages does not matter: they go with the removal of the work's item, in one change", async () => {
    const store = new MemoryOutboxStore(true);
    const apply = store.apply;
    const changes: { put: string[]; delete: string[] }[] = [];
    let failNext = true;
    store.apply = (change) => {
      changes.push({ put: (change.put ?? []).map((record) => record.name), delete: [...(change.delete ?? [])] });
      if (failNext && (change.put ?? []).some((record) => record.name === "page-2")) {
        failNext = false;
        return Promise.reject(new DOMException("lost", "UnknownError"));
      }
      return apply(change);
    };
    const { send, take } = controlledSend();
    const queue = engine({ store, send });
    await settle();
    const [creator] = queue.enqueue([file("page-1")], newWork(), { source: "capture", actingId: null }).ids;
    queue.enqueue(
      [file("page-2")],
      { kind: "page", artworkId: null, workItemId: creator ?? "", label: null },
      { source: "capture", actingId: null },
    );
    await settle();
    take("page-1").resolve({ status: 201, detail: made("w1") });
    await settle();
    expect(changes.at(-1)).toEqual({ put: ["page-2"], delete: [creator] });
    expect([...store.records.values()].map((record) => record.target)).toEqual([
      { kind: "page", artworkId: "w1", workItemId: null, label: null },
    ]);
  });

  test("a name typed while the photo is still being written is written too", async () => {
    const store = new MemoryOutboxStore(true);
    const release = slowFirstWrites(store, () => true);
    const queue = engine({ store, send: controlledSend().send, paused: true });
    await settle();
    const [id] = queue.enqueue([file("a.png")], newWork(), { source: "capture", actingId: null }).ids;
    await settle();
    queue.updateWork(id ?? "", { title: "Dragon" });
    release();
    await settle();
    expect(store.records.get(id ?? "")?.target).toEqual({ kind: "work", artistId: "artist", title: "Dragon" });
  });

  test("a page whose first photo is gone from the outbox is shown as such, not left waiting; tried again it becomes a work of its own", async () => {
    const store = new MemoryOutboxStore(true);
    await store.add([
      { record: stored("p2", "page-2", { kind: "page", artworkId: null, workItemId: "lost", label: null }, 2), bytes: file("page-2") },
    ]);
    const { send, calls } = controlledSend();
    const queue = engine({ store, send });
    queue.setShareArtist("device-artist");
    await settle();
    expect(statuses(queue)).toEqual(["page-2:failed"]);
    expect(queue.getSnapshot().items[0]?.error).toEqual(new ApiError(0, "orphaned"));
    expect(store.records.get("p2")?.failed).toBe(true);
    expect(calls).toHaveLength(0);

    queue.retry("p2");
    await settle();
    expect(calls[0]?.request.target).toEqual({ kind: "work", artistId: "device-artist" });
  });
});

describe("the device's storage", () => {
  test("an outbox that cannot be read leaves the list as it is: a failed read is not an empty one", async () => {
    const store = new MemoryOutboxStore(true);
    const queue = engine({ store, send: controlledSend().send, paused: true });
    await settle();
    queue.enqueue([file("a.png"), file("b.png")], newWork(), { source: "capture", actingId: null });
    await settle();
    store.list = () => Promise.reject(new DOMException("Connection to Indexed Database server lost", "UnknownError"));
    await queue.refresh();
    expect(statuses(queue)).toEqual(["a.png:queued", "b.png:queued"]);
  });

  test("a stored picture this device can no longer read fails on its own, with its own message; the studio is not thought away", async () => {
    const store = new MemoryOutboxStore(true);
    const unreadable = {
      slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException("gone", "NotReadableError")) }),
    } as unknown as Blob;
    await store.add([
      { record: stored("broken", "broken.jpg", newWork(), 1), bytes: unreadable },
      { record: stored("fine", "fine.jpg", newWork(), 2), bytes: file("fine.jpg") },
    ]);
    const { send, calls } = controlledSend();
    const queue = engine({ store, send });
    await settle();
    expect(statuses(queue)).toEqual(["broken.jpg:failed", "fine.jpg:uploading"]);
    expect(queue.getSnapshot().items[0]?.error).toEqual(new ApiError(0, "unreadable"));
    expect(calls.map((call) => call.request.file.name)).toEqual(["fine.jpg"]);
  });

  test("a full device is told as full; another write failure only says the picture is not kept", async () => {
    const store = new MemoryOutboxStore(true);
    store.add = () => Promise.reject(new DOMException("broken", "UnknownError"));
    const queue = engine({ store, send: controlledSend().send, paused: true });
    await settle();
    queue.enqueue([file("a.png")], newWork(), { source: "capture", actingId: null });
    await settle();
    expect(queue.getSnapshot().storage).toBe("durable");
    expect(queue.getSnapshot().items[0]?.durable).toBe(false);
  });
});

describe("the studio's own errors", () => {
  test("a 500 is tried again, but after five it stops for a person; the pages behind it wait, other works go on", async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    const queue = engine({
      send: ({ file: picture }) => {
        sent.push(picture.name);
        return picture.name === "broken.png"
          ? Promise.reject(new ApiError(500, "internal"))
          : Promise.resolve({ status: 201, detail: made(`w-${picture.name}`) });
      },
      retryDelayMs: () => 1000,
    });
    await vi.advanceTimersByTimeAsync(0);
    queue.enqueue([file("broken.png")], newWork(), { source: "import", actingId: null });
    await vi.advanceTimersByTimeAsync(0);
    for (let round = 0; round < 6; round += 1) await vi.advanceTimersByTimeAsync(1000);
    expect(sent.filter((name) => name === "broken.png")).toHaveLength(5);
    expect(statuses(queue)).toEqual(["broken.png:failed"]);

    queue.enqueue([file("other.png")], newWork(), { source: "import", actingId: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses(queue)).toEqual(["broken.png:failed", "other.png:done"]);
  });

  test("a success whose answer did not come through is sent again (safe with skip), without pausing everything", async () => {
    let answers = 0;
    const queue = engine({
      send: () => {
        answers += 1;
        return answers === 1 ? Promise.reject(new ApiError(200, "bad_answer")) : Promise.resolve({ status: 200, detail: made("w1") });
      },
      retryDelayMs: () => 0,
    });
    await settle();
    queue.enqueue([file("a.png")], newWork(), { source: "capture", actingId: null });
    await settle();
    await settle();
    expect(answers).toBe(2);
    expect(queue.getSnapshot().items.map((item) => [item.status, item.existed])).toEqual([["done", true]]);
  });
});

describe("two tabs", () => {
  test("a tab that takes over sending reads what the other tab did first: a page it sent on is not taken for lost", async () => {
    const store = new MemoryOutboxStore(true);
    const { send, calls } = controlledSend();
    const watching = engine({ store, send, paused: true });
    await settle();
    const [creator] = watching.enqueue([file("page-1")], newWork(), { source: "capture", actingId: null }).ids;
    const [page] = watching.enqueue(
      [file("page-2")],
      { kind: "page", artworkId: null, workItemId: creator ?? "", label: null },
      { source: "capture", actingId: null },
    ).ids;
    await settle();

    // The other tab sent the first photo: the page now points at the work, the first photo is out.
    const pageRecord = store.records.get(page ?? "");
    if (!pageRecord) throw new Error("page not written");
    await store.apply({
      put: [{ ...pageRecord, target: { kind: "page", artworkId: "w1", workItemId: null, label: null } }],
      delete: [creator ?? ""],
    });

    watching.setPaused(false);
    await settle();
    expect(calls.map((call) => [call.request.file.name, call.request.target])).toEqual([
      ["page-2", { kind: "page", artworkId: "w1", label: null }],
    ]);
  });
});

describe("Cloudflare Tunnel and Access errors", () => {
  test("a 530 tunnel error or a 401 expired session keeps pictures queued instead of failing them", async () => {
    for (const status of [530, 401]) {
      let answers = 0;
      const queue = engine({
        send: () => {
          answers += 1;
          if (answers <= 6) return Promise.reject(new ApiError(status, status === 401 ? "auth_required" : "unknown"));
          return Promise.resolve({ status: 201, detail: made("w-ok") });
        },
        retryDelayMs: () => 0,
      });
      await settle();
      queue.enqueue([file(`a-${status}.png`)], newWork(), { source: "capture", actingId: null });
      await settle();
      await settle();
      expect(answers, `status ${status}`).toBe(7);
      expect(statuses(queue), `status ${status}`).toEqual([`a-${status}.png:done`]);
    }
  });
});
