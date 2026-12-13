// @vitest-environment node
// The real IndexedDB module against an in-memory IndexedDB (happy-dom has none). Node's own File
// and structured clone keep the bytes, as a browser's do.
import { IDBFactory, forceCloseDatabase } from "fake-indexeddb";
import { afterEach, expect, test } from "vitest";

import type { ArtworkDetail } from "../api/types";
import { openIndexedDbOutbox, openOutbox } from "./outboxStore";
import type { OutboxRecord } from "./outboxStore";
import { UploadQueue } from "./uploadQueue";
import type { SendFn } from "./uploadQueue";

function record(id: string, createdAt: number, name = `${id}.jpg`): OutboxRecord {
  return {
    id,
    name,
    type: "image/jpeg",
    lastModified: 1_700_000_000_000,
    size: 3,
    target: { kind: "work", artistId: "artist-1", title: "" },
    source: "capture",
    actingId: "parent",
    createdAt,
    attempts: 0,
    lastError: null,
    failed: false,
    serverErrors: 0,
    createdId: null,
    key: null,
  };
}

const bytesOf = async (blob: Blob | null) => [...new Uint8Array(await (blob ?? new Blob()).arrayBuffer())];
const picture = (bytes: number[]) => new Blob([new Uint8Array(bytes)]);

/** A factory that remembers the connections it opened, so a test can close one as the browser would. */
function watchedFactory() {
  const factory = new IDBFactory();
  const opened: IDBOpenDBRequest[] = [];
  const watched: IDBFactory = {
    open: (name: string, version?: number) => {
      const request = factory.open(name, version);
      opened.push(request);
      return request;
    },
    deleteDatabase: (name: string) => factory.deleteDatabase(name),
    cmp: (a: unknown, b: unknown) => factory.cmp(a, b),
    databases: () => factory.databases(),
  };
  return { factory, watched, opened };
}

const settle = async () => {
  for (let index = 0; index < 10; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const engines: UploadQueue[] = [];
afterEach(() => {
  for (const queue of engines.splice(0)) queue.dispose();
});

test("keeps every picture's bytes, name and target exactly, oldest first, across a reopen; listing never reads bytes", async () => {
  const factory = new IDBFactory();
  const store = await openIndexedDbOutbox(factory);
  expect(store.durable).toBe(true);
  await store.add([{ record: record("b", 2, "рисунок №2.heic"), bytes: picture([9, 8, 7]) }]);
  await store.add([{ record: record("a", 1), bytes: picture([0, 255, 1]) }]);

  // A reload: a fresh connection to the same database.
  const reopened = await openIndexedDbOutbox(factory);
  const records = await reopened.list();
  expect(records.map((item) => item.id)).toEqual(["a", "b"]);
  expect(records[1]?.name).toBe("рисунок №2.heic");
  expect(records[1]?.target).toEqual({ kind: "work", artistId: "artist-1", title: "" });
  expect(records.some((item) => "blob" in item || "bytes" in item)).toBe(false);
  expect(await bytesOf(await reopened.bytes("a"))).toEqual([0, 255, 1]);

  await reopened.apply({ delete: ["a"] });
  expect((await store.list()).map((item) => item.id)).toEqual(["b"]);
  expect(await store.bytes("a")).toBeNull();
});

test("a rewrite of a record another tab took out does not bring it back", async () => {
  const factory = new IDBFactory();
  const sender = await openIndexedDbOutbox(factory);
  const watcher = await openIndexedDbOutbox(factory);
  await sender.add([{ record: record("a", 1), bytes: picture([1]) }]);
  await sender.apply({ delete: ["a"] });
  await watcher.apply({ put: [{ ...record("a", 1), attempts: 3 }] });
  expect(await sender.list()).toEqual([]);
});

test("pictures left by the version that kept blobs inside the records are moved over, bytes intact", async () => {
  const factory = new IDBFactory();
  const old = factory.open("drawtrail", 1);
  old.addEventListener("upgradeneeded", () => old.result.createObjectStore("outbox", { keyPath: "id" }));
  const db = await new Promise<IDBDatabase>((resolve) => old.addEventListener("success", () => resolve(old.result)));
  const { size: _size, serverErrors: _errors, ...legacy } = record("old", 1);
  const written = db.transaction("outbox", "readwrite");
  written.objectStore("outbox").put({ ...legacy, blob: new File([new Uint8Array([5, 6, 7])], "old.jpg") });
  await new Promise((resolve) => written.addEventListener("complete", resolve));
  db.close();

  const store = await openIndexedDbOutbox(factory);
  const [moved] = await store.list();
  expect(moved).toMatchObject({ id: "old", name: "old.jpg", size: 3, serverErrors: 0 });
  expect(moved && "blob" in moved).toBe(false);
  expect(await bytesOf(await store.bytes("old"))).toEqual([5, 6, 7]);
});

test("a connection the browser closes is opened again for the next use", async () => {
  const { watched, opened } = watchedFactory();
  const store = await openIndexedDbOutbox(watched);
  await store.add([{ record: record("a", 1), bytes: picture([1, 2]) }]);
  const first = opened[0]?.result;
  if (!first) throw new Error("no connection");
  forceCloseDatabase(first as unknown as Parameters<typeof forceCloseDatabase>[0]);
  expect((await store.list()).map((item) => item.id)).toEqual(["a"]);
  expect(opened.length).toBe(2);
});

test("an open that hangs (another tab holds an old version open) is given up: the outbox falls back to memory", async () => {
  const factory = new IDBFactory();
  const old = factory.open("drawtrail", 1);
  // An older tab's connection that never steps aside.
  await new Promise((resolve) => old.addEventListener("success", resolve));
  const store = await openOutbox(factory, 50);
  expect(store.durable).toBe(false);
});

test("where IndexedDB is missing or refuses, the outbox lives in memory and says it keeps nothing", async () => {
  const missing = await openOutbox(undefined);
  // `globalThis.indexedDB` does not exist under Node: the default is the same case.
  expect(missing.durable).toBe(false);

  const refusing = {
    open: () => {
      throw new DOMException("blocked", "SecurityError");
    },
  } as unknown as IDBFactory;
  expect((await openOutbox(refusing)).durable).toBe(false);
});

test("a picture captured before a reload is sent after it, and the outbox is empty once the studio has it", async () => {
  const factory = new IDBFactory();
  const neverAnswers: SendFn = () => new Promise(() => {});
  const before = new UploadQueue({
    store: openIndexedDbOutbox(factory),
    send: neverAnswers,
    patch: () => Promise.reject(new Error("unused")),
  });
  engines.push(before);
  await settle();
  before.enqueue(
    [new File([new Uint8Array([4, 2])], "photo.jpg", { type: "image/jpeg" })],
    { kind: "work", artistId: "artist-1", title: "" },
    {
      source: "capture",
      actingId: "parent",
    },
  );
  await settle();
  before.dispose();

  const received: number[][] = [];
  const answer: SendFn = async ({ file }) => {
    received.push([...new Uint8Array(await file.arrayBuffer())]);
    return { status: 201, detail: { id: "w1", duplicate_of: [], title: null, artist_id: "artist-1" } as unknown as ArtworkDetail };
  };
  const after = new UploadQueue({ store: openIndexedDbOutbox(factory), send: answer, patch: () => Promise.reject(new Error("unused")) });
  engines.push(after);
  await settle();
  expect(received).toEqual([[4, 2]]);
  expect(after.getSnapshot().items.map((item) => item.status)).toEqual(["done"]);
  expect(await (await openIndexedDbOutbox(factory)).list()).toEqual([]);
});
