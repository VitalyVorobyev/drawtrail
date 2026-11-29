// @vitest-environment node
// Node's own Request and FormData parse a multipart body the way a service worker's do.
import { expect, test } from "vitest";

import { FakeCache } from "./fakeCache";
import {
  SHARE_FIELD,
  SHARE_TARGET_PATH,
  filesOfShare,
  newBatch,
  receiveShare,
  sharedOutcome,
  stashFiles,
  takeStashedFiles,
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

async function bytesOf(file: File): Promise<number[]> {
  return [...new Uint8Array(await file.arrayBuffer())];
}

test("a share is put aside whole and handed over in the order it was shared", async () => {
  const cache = new FakeCache();
  const request = shareRequest([
    picture("IMG_0002.jpg", [2, 2, 2]),
    picture("рисунок №1 (дракон).heic", [1, 0, 255, 7], "image/heic", 1_600_000_000_000),
    picture("scan.png", [9], "image/png"),
  ]);

  const next = await receiveShare(request, () => Promise.resolve(cache), "batch-a");
  expect(next).toBe("/?shared=3");
  expect(cache.entries.size).toBe(3);

  const files = await takeStashedFiles(cache);
  expect(files.map((file) => file.name)).toEqual(["IMG_0002.jpg", "рисунок №1 (дракон).heic", "scan.png"]);
  expect(files.map((file) => file.type)).toEqual(["image/jpeg", "image/heic", "image/png"]);
  expect(await bytesOf(files[1] as File)).toEqual([1, 0, 255, 7]);
  // The date survives where the browser sends it; a multipart form does not carry it.
  expect(files.every((file) => file.lastModified > 0)).toBe(true);

  // Taken once: the stash is empty afterwards.
  expect(cache.entries.size).toBe(0);
  expect(await takeStashedFiles(cache)).toEqual([]);
});

test("the stash keeps name, type, date and bytes exactly", async () => {
  const cache = new FakeCache();
  await stashFiles(cache, [picture("a b%20c.jpg", [5, 6], "image/jpeg", 1_650_000_000_123), picture("no-type", [1], "")], "batch");
  const [first, second] = await takeStashedFiles(cache);
  expect(first?.name).toBe("a b%20c.jpg");
  expect(first?.lastModified).toBe(1_650_000_000_123);
  expect(await bytesOf(first as File)).toEqual([5, 6]);
  expect(second?.name).toBe("no-type");
  expect(second?.type).toBe("application/octet-stream");
});

test("two shares before the app opens are both kept, the earlier one first", async () => {
  const cache = new FakeCache();
  const open = () => Promise.resolve(cache);
  await receiveShare(shareRequest([picture("second-share.jpg", [2])]), open, newBatch(2_000, 0.1));
  await receiveShare(shareRequest([picture("first-share-a.jpg", [1]), picture("first-share-b.jpg", [1, 1])]), open, newBatch(1_000, 0.9));
  expect((await takeStashedFiles(cache)).map((file) => file.name)).toEqual(["first-share-a.jpg", "first-share-b.jpg", "second-share.jpg"]);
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

test("a share that cannot be read or stored still opens the app, which is told it failed", async () => {
  const cache = new FakeCache();
  const open = () => Promise.resolve(cache);

  const noFiles = shareRequest([], (form) => form.append("text", "just words"));
  expect(await receiveShare(noFiles, open)).toBe("/?shared=failed");

  const notAForm = new Request(`${ORIGIN}${SHARE_TARGET_PATH}`, {
    method: "POST",
    body: "{}",
    headers: { "Content-Type": "application/json" },
  });
  expect(await receiveShare(notAForm, open)).toBe("/?shared=failed");

  const full = () => Promise.reject(new DOMException("no room", "QuotaExceededError"));
  expect(await receiveShare(shareRequest([picture("a.jpg", [1])]), full)).toBe("/?shared=failed");
  expect(cache.entries.size).toBe(0);
});

test("a failure while reading leaves the stash as it was", async () => {
  const cache = new FakeCache();
  await stashFiles(cache, [picture("a.jpg", [1]), picture("b.jpg", [2])], "batch");
  const match = cache.match;
  let calls = 0;
  cache.match = (request) => {
    calls += 1;
    return calls === 2 ? Promise.reject(new Error("read failed")) : match(request);
  };
  await expect(takeStashedFiles(cache)).rejects.toThrow("read failed");
  expect(cache.entries.size).toBe(2);
});

test("the address says whether shared files wait", () => {
  expect(sharedOutcome("")).toBe("none");
  expect(sharedOutcome("?sort=made")).toBe("none");
  expect(sharedOutcome("?shared=3")).toBe("waiting");
  expect(sharedOutcome("?fav=1&shared=failed")).toBe("failed");
});
