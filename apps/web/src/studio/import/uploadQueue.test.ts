import { describe, expect, test, vi } from "vitest";

import { UploadQueue, countUploads } from "./uploadQueue";
import type { UploadFn } from "./uploadQueue";

interface Pending {
  name: string;
  progress: (fraction: number) => void;
  resolve: (value: string) => void;
  reject: (error: unknown) => void;
}

/** An upload function whose calls stay pending until the test settles them. */
function controlledUpload() {
  const pending: Pending[] = [];
  const upload: UploadFn<string> = (file, _artistId, onProgress) =>
    new Promise<string>((resolve, reject) => {
      pending.push({ name: file.name, progress: onProgress, resolve, reject });
    });
  const take = (name: string): Pending => {
    const index = pending.findIndex((entry) => entry.name === name);
    const [entry] = pending.splice(index, 1);
    if (index < 0 || !entry) throw new Error(`No pending upload named ${name}`);
    return entry;
  };
  return { upload, pending, take };
}

function files(...names: string[]): File[] {
  return names.map((name) => new File(["synthetic"], name, { type: "image/png" }));
}

/** Lets the queue's promise callbacks run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const statuses = (queue: UploadQueue<string>) => queue.getSnapshot().map((item) => `${item.name}:${item.status}`);

describe("UploadQueue", () => {
  test("runs at most `concurrency` uploads at once and starts the next as one finishes", async () => {
    const { upload, pending, take } = controlledUpload();
    const queue = new UploadQueue({ upload, concurrency: 2 });

    queue.add(files("a", "b", "c", "d"), "artist");
    expect(pending.map((entry) => entry.name)).toEqual(["a", "b"]);
    expect(statuses(queue)).toEqual(["a:uploading", "b:uploading", "c:queued", "d:queued"]);

    take("a").resolve("A");
    await settle();
    expect(pending.map((entry) => entry.name)).toEqual(["b", "c"]);
    expect(statuses(queue)).toEqual(["a:done", "b:uploading", "c:uploading", "d:queued"]);

    take("b").resolve("B");
    take("c").resolve("C");
    await settle();
    take("d").resolve("D");
    await settle();
    expect(countUploads(queue.getSnapshot())).toEqual({ total: 4, done: 4, failed: 0, active: 0, duplicates: 0 });
  });

  test("one failing file does not stop the others", async () => {
    const { upload, take } = controlledUpload();
    const onUploaded = vi.fn();
    const queue = new UploadQueue({ upload, concurrency: 1, onUploaded });

    queue.add(files("good-1", "bad", "good-2"), "artist");
    take("good-1").resolve("one");
    await settle();
    const failure = new Error("unsupported");
    take("bad").reject(failure);
    await settle();
    take("good-2").resolve("two");
    await settle();

    expect(statuses(queue)).toEqual(["good-1:done", "bad:failed", "good-2:done"]);
    expect(queue.getSnapshot()[1]?.error).toBe(failure);
    expect(onUploaded.mock.calls.map(([result]) => result as string)).toEqual(["one", "two"]);
  });

  test("an upload that throws synchronously is a failed item, not a crash", async () => {
    const queue = new UploadQueue<string>({
      upload: () => {
        throw new Error("boom");
      },
    });
    queue.add(files("a", "b"), "artist");
    await settle();
    expect(statuses(queue)).toEqual(["a:failed", "b:failed"]);
  });

  test("reports progress per file, clamped to 0..1", () => {
    const { upload, pending } = controlledUpload();
    const queue = new UploadQueue({ upload, concurrency: 2 });
    queue.add(files("a", "b"), "artist");

    pending[0]?.progress(0.4);
    pending[1]?.progress(7);
    expect(queue.getSnapshot().map((item) => item.progress)).toEqual([0.4, 1]);
  });

  test("passes each file's artist to the upload", () => {
    const upload = vi.fn<UploadFn<string>>(() => new Promise(() => {}));
    const queue = new UploadQueue({ upload });
    queue.add(files("a"), "artist-1");
    queue.add(files("b"), "artist-2");
    expect(upload.mock.calls.map(([file, artistId]) => [file.name, artistId])).toEqual([
      ["a", "artist-1"],
      ["b", "artist-2"],
    ]);
  });

  test("retry uploads a failed file again", async () => {
    const { upload, take } = controlledUpload();
    const queue = new UploadQueue({ upload });
    queue.add(files("a"), "artist");
    take("a").reject(new Error("network"));
    await settle();
    const [failed] = queue.getSnapshot();
    expect(failed?.status).toBe("failed");

    queue.retry(failed?.id ?? -1);
    expect(statuses(queue)).toEqual(["a:uploading"]);
    expect(queue.getSnapshot()[0]?.error).toBeNull();
    take("a").resolve("A");
    await settle();
    expect(statuses(queue)).toEqual(["a:done"]);
  });

  test("clearFinished keeps what is still in flight", async () => {
    const { upload, take } = controlledUpload();
    const queue = new UploadQueue({ upload, concurrency: 1 });
    queue.add(files("a", "b", "c"), "artist");
    take("a").resolve("A");
    await settle();

    queue.clearFinished();
    expect(statuses(queue)).toEqual(["b:uploading", "c:queued"]);
  });

  test("notifies subscribers with a new snapshot on every change", async () => {
    const { upload, take } = controlledUpload();
    const queue = new UploadQueue({ upload });
    const seen: unknown[] = [];
    const unsubscribe = queue.subscribe(() => seen.push(queue.getSnapshot()));

    queue.add(files("a"), "artist");
    take("a").resolve("A");
    await settle();
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seen).size).toBe(seen.length);

    unsubscribe();
    const before = seen.length;
    queue.add(files("b"), "artist");
    expect(seen).toHaveLength(before);
  });
});

describe("duplicates and re-runs", () => {
  const picked = (name: string, size = 1) => new File(["x".repeat(size)], name, { lastModified: 7 });
  const keyOf = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;

  test("flags what the server already had, without dropping it", async () => {
    const queue = new UploadQueue<{ id: string; dup: boolean }>({
      upload: (file) => Promise.resolve({ id: `w-${file.name}`, dup: file.name === "old.jpg" }),
      inspect: (result) => ({ id: result.id, duplicate: result.dup }),
    });
    queue.add([picked("old.jpg"), picked("new.jpg")], "artist");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const items = queue.getSnapshot();
    expect(items.map((item) => [item.status, item.duplicate, item.resultId])).toEqual([
      ["done", true, "w-old.jpg"],
      ["done", false, "w-new.jpg"],
    ]);
    expect(countUploads(items).duplicates).toBe(1);

    const [first] = items;
    if (first) queue.markCopyRemoved(first.id);
    expect(countUploads(queue.getSnapshot()).duplicates).toBe(0);
    expect(queue.getSnapshot()[0]?.copyRemoved).toBe(true);
  });

  test("picking the same files again sends only what is missing and retries what failed", async () => {
    const sent: string[] = [];
    let failB = true;
    const queue = new UploadQueue<string>({
      upload: (file) => {
        sent.push(file.name);
        if (file.name === "b.jpg" && failB) return Promise.reject(new Error("offline"));
        return Promise.resolve(file.name);
      },
      keyOf,
    });
    expect(queue.add([picked("a.jpg"), picked("b.jpg")], "artist")).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queue.getSnapshot().map((item) => item.status)).toEqual(["done", "failed"]);

    failB = false;
    // The interrupted batch is chosen again, with one more file.
    expect(queue.add([picked("a.jpg"), picked("b.jpg"), picked("c.jpg")], "artist")).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual(["a.jpg", "b.jpg", "b.jpg", "c.jpg"]);
    expect(sent.filter((name) => name === "a.jpg")).toHaveLength(1);
    expect(queue.getSnapshot().map((item) => [item.name, item.status])).toEqual([
      ["a.jpg", "done"],
      ["b.jpg", "done"],
      ["c.jpg", "done"],
    ]);
  });

  test("the same name with different bytes is a different file", () => {
    const queue = new UploadQueue<string>({ upload: () => new Promise(() => {}), keyOf });
    expect(queue.add([picked("a.jpg", 1), picked("a.jpg", 2)], "artist")).toBe(0);
    expect(queue.getSnapshot()).toHaveLength(2);
  });

  test("once the list is cleared a file can be added afresh", async () => {
    const queue = new UploadQueue<string>({ upload: (file) => Promise.resolve(file.name), keyOf });
    queue.add([picked("a.jpg")], "artist");
    await new Promise((resolve) => setTimeout(resolve, 0));
    queue.clearFinished();
    expect(queue.add([picked("a.jpg")], "artist")).toBe(0);
  });
});
