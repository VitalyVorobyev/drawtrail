// @vitest-environment node
// The real IndexedDB module against an in-memory IndexedDB (happy-dom has none). Node's own File
// and structured clone keep the bytes, as a browser's do.
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test } from "vitest";

import type { ArtworkDetail } from "../api/types";
import { openIndexedDbOutbox, openOutbox } from "./outboxStore";
import type { OutboxRecord } from "./outboxStore";
import { UploadQueue } from "./uploadQueue";
import type { SendFn } from "./uploadQueue";

function record(id: string, createdAt: number, bytes: number[], name = `${id}.jpg`): OutboxRecord {
  return {
    id,
    blob: new File([new Uint8Array(bytes)], name, { type: "image/jpeg", lastModified: 1_700_000_000_000 }),
    name,
    type: "image/jpeg",
    lastModified: 1_700_000_000_000,
    target: { kind: "work", artistId: "artist-1", title: "" },
    source: "capture",
    actingId: "parent",
    createdAt,
    attempts: 0,
    lastError: null,
    failed: false,
    createdId: null,
    key: null,
  };
}

const settle = async () => {
  for (let index = 0; index < 10; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const engines: UploadQueue[] = [];
afterEach(() => {
  for (const queue of engines.splice(0)) queue.dispose();
});

test("keeps every picture's bytes, name and target exactly, oldest first, across a reopen", async () => {
  const factory = new IDBFactory();
  const store = await openIndexedDbOutbox(factory);
  expect(store.durable).toBe(true);
  await store.put(record("b", 2, [9, 8, 7], "рисунок №2.heic"));
  await store.put(record("a", 1, [0, 255, 1]));

  // A reload: a fresh connection to the same database.
  const reopened = await openIndexedDbOutbox(factory);
  const records = await reopened.list();
  expect(records.map((item) => item.id)).toEqual(["a", "b"]);
  expect(records[1]?.name).toBe("рисунок №2.heic");
  expect(records[1]?.target).toEqual({ kind: "work", artistId: "artist-1", title: "" });
  expect([...new Uint8Array(await (records[0]?.blob ?? new Blob()).arrayBuffer())]).toEqual([0, 255, 1]);

  await reopened.delete("a");
  expect((await store.list()).map((item) => item.id)).toEqual(["b"]);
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
