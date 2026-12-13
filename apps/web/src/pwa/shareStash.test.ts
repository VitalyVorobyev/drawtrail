// @vitest-environment node
// Node's own Request and FormData parse a multipart body the way a service worker's do.
import { expect, test } from "vitest";

import { MemoryOutboxStore } from "../outbox/outboxStore";
import { FakeCache } from "./fakeCache";
import {
  SHARE_FIELD,
  SHARE_TARGET_PATH,
  filesOfShare,
  receiveShare,
  sharedOutcome,
  readStashedFiles,
  stashFilesLegacy,
} from "./shareStash";

const ORIGIN = "http://drawtrail.test";

function picture(name: string, bytes: number[], type = "image/jpeg", lastModified = 1_700_000_000_000): File {
  return new File([new Uint8Array(bytes)], name, { type, lastModified });
}

/** The request Android sends for Share → DrawTrail: a multipart form with every file in one field. */
function shareRequest(files: File[], extra?: (form: FormData) => void): Request {
  const form = new FormData();
  extra?.(form);
  for (const file of files) form.append(SHARE_FIELD, file, file.name);
  return new Request(`${ORIGIN}${SHARE_TARGET_PATH}`, { method: "POST", body: form });
}

async function bytesOf(file: Blob): Promise<number[]> {
  return [...new Uint8Array(await file.arrayBuffer())];
}

test("a share goes into the outbox whole, in the order shared, as new works waiting for this device's artist", async () => {
  const store = new MemoryOutboxStore(true);
  const request = shareRequest([
    picture("IMG_0002.jpg", [2, 2, 2]),
    picture("рисунок №1 (дракон).heic", [1, 0, 255, 7], "image/heic", 1_600_000_000_000),
    picture("scan.png", [9], "image/png"),
  ]);

  const next = await receiveShare(request, () => Promise.resolve(store), 5_000);
  expect(next).toBe("/?shared=3");

  const records = await store.list();
  expect(records.map((record) => record.name)).toEqual(["IMG_0002.jpg", "рисунок №1 (дракон).heic", "scan.png"]);
  expect(records.map((record) => record.type)).toEqual(["image/jpeg", "image/heic", "image/png"]);
  expect(await bytesOf((await store.bytes(records[1]?.id ?? "")) ?? new Blob())).toEqual([1, 0, 255, 7]);
  expect(records.map((record) => record.size)).toEqual([3, 4, 1]);
  expect(records.every((record) => record.source === "share" && record.actingId === null)).toBe(true);
  expect(records.map((record) => record.target)).toEqual(Array(3).fill({ kind: "work", artistId: null, title: "" }));
});

test("two shares before the app opens are both kept, the earlier one first", async () => {
  const store = new MemoryOutboxStore(true);
  const open = () => Promise.resolve(store);
  await receiveShare(shareRequest([picture("first-a.jpg", [1]), picture("first-b.jpg", [1, 1])]), open, 1_000);
  await receiveShare(shareRequest([picture("second.jpg", [2])]), open, 2_000);
  expect((await store.list()).map((record) => record.name)).toEqual(["first-a.jpg", "first-b.jpg", "second.jpg"]);
});

test("only files in the share's field count: text fields and empty files are left out", () => {
  const form = new FormData();
  form.append("title", "A drawing");
  form.append(SHARE_FIELD, "not a file");
  form.append(SHARE_FIELD, picture("empty.jpg", []));
  form.append(SHARE_FIELD, picture("real.jpg", [1]));
  form.append("other", picture("elsewhere.jpg", [1]));
  expect(filesOfShare(form).map((file) => file.name)).toEqual(["real.jpg"]);
});

test("a share that cannot be read or kept still opens the app, which is told it failed", async () => {
  const store = new MemoryOutboxStore(true);
  const open = () => Promise.resolve(store);

  const noFiles = shareRequest([], (form) => form.append("text", "just words"));
  expect(await receiveShare(noFiles, open)).toBe("/?shared=failed");

  const notAForm = new Request(`${ORIGIN}${SHARE_TARGET_PATH}`, {
    method: "POST",
    body: "{}",
    headers: { "Content-Type": "application/json" },
  });
  expect(await receiveShare(notAForm, open)).toBe("/?shared=failed");

  const full = new MemoryOutboxStore(true);
  full.add = () => Promise.reject(new DOMException("no room", "QuotaExceededError"));
  expect(await receiveShare(shareRequest([picture("a.jpg", [1])]), () => Promise.resolve(full))).toBe("/?shared=failed");

  // No IndexedDB in the worker: a store in memory would be gone when the worker stops.
  const forgetful = new MemoryOutboxStore(false);
  expect(await receiveShare(shareRequest([picture("a.jpg", [1])]), () => Promise.resolve(forgetful))).toBe("/?shared=failed");
  expect(forgetful.records.size).toBe(0);
  expect(store.records.size).toBe(0);
});

test("a share is written in one go: a failure half-way keeps none of it", async () => {
  const store = new MemoryOutboxStore(true);
  const add = store.add;
  let calls = 0;
  store.add = (items) => {
    calls += 1;
    return items.length === 2 ? Promise.reject(new DOMException("no room", "QuotaExceededError")) : add(items);
  };
  expect(await receiveShare(shareRequest([picture("a.jpg", [1]), picture("b.jpg", [2])]), () => Promise.resolve(store))).toBe(
    "/?shared=failed",
  );
  expect(calls).toBe(1);
  expect(store.records.size).toBe(0);
});

test("what an older version left in Cache Storage is read, bytes and names intact, and left there", async () => {
  const cache = new FakeCache();
  await stashFilesLegacy(cache, [picture("a b%20c.jpg", [5, 6], "image/jpeg", 1_650_000_000_123), picture("no-type", [1], "")], "batch");
  const [first, second] = await readStashedFiles(cache);
  expect(first?.name).toBe("a b%20c.jpg");
  expect(first?.lastModified).toBe(1_650_000_000_123);
  expect(await bytesOf(first as File)).toEqual([5, 6]);
  expect(second?.type).toBe("application/octet-stream");
  // Taken out only once they are safe in the outbox (sharedFiles.ts).
  expect(cache.entries.size).toBe(2);
});

test("a failure while reading the old stash leaves it as it was", async () => {
  const cache = new FakeCache();
  await stashFilesLegacy(cache, [picture("a.jpg", [1]), picture("b.jpg", [2])], "batch");
  const match = cache.match;
  let calls = 0;
  cache.match = (request) => {
    calls += 1;
    return calls === 2 ? Promise.reject(new Error("read failed")) : match(request);
  };
  await expect(readStashedFiles(cache)).rejects.toThrow("read failed");
  expect(cache.entries.size).toBe(2);
});

test("the address says whether shared files wait", () => {
  expect(sharedOutcome("")).toBe("none");
  expect(sharedOutcome("?sort=made")).toBe("none");
  expect(sharedOutcome("?shared=3")).toBe("waiting");
  expect(sharedOutcome("?fav=1&shared=failed")).toBe("failed");
});
