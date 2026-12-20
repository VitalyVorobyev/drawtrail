import { afterEach, expect, test, vi } from "vitest";

import { ApiError } from "./errors";
import { ANSWER_MS, STALL_MS, sendUpload } from "./upload";

interface FakeRequest {
  fields: Record<string, string>;
  headers: Record<string, string>;
  url: string;
  progress: (loaded: number, total: number) => void;
  allSent: () => void;
  respond: (status: number, body: unknown) => void;
  respondText: (status: number, text: string) => void;
}

/** An `XMLHttpRequest` the test drives: progress, end of upload, answer. */
function stubXhr(): FakeRequest[] {
  const requests: FakeRequest[] = [];
  class FakeXhr {
    status = 0;
    responseText = "";
    responseType = "";
    readonly #on = new Map<string, (() => void)[]>();
    readonly #upload = new Map<string, ((event: { lengthComputable: boolean; loaded: number; total: number }) => void)[]>();
    readonly #headers: Record<string, string> = {};
    #url = "";
    upload = {
      addEventListener: (type: string, listener: (event: { lengthComputable: boolean; loaded: number; total: number }) => void) => {
        this.#upload.set(type, [...(this.#upload.get(type) ?? []), listener]);
      },
    };
    open = (_method: string, url: string) => {
      this.#url = url;
    };
    setRequestHeader = (name: string, value: string) => {
      this.#headers[name] = value;
    };
    addEventListener = (type: string, listener: () => void) => {
      this.#on.set(type, [...(this.#on.get(type) ?? []), listener]);
    };
    #fire = (type: string) => {
      for (const listener of this.#on.get(type) ?? []) listener();
    };
    abort = () => this.#fire("abort");
    send = (form: FormData) => {
      const fields: Record<string, string> = {};
      for (const [name, value] of form.entries()) if (typeof value === "string") fields[name] = value;
      requests.push({
        fields,
        headers: this.#headers,
        url: this.#url,
        progress: (loaded, total) => {
          for (const listener of this.#upload.get("progress") ?? []) listener({ lengthComputable: true, loaded, total });
        },
        allSent: () => {
          for (const listener of this.#upload.get("load") ?? []) listener({ lengthComputable: true, loaded: 1, total: 1 });
        },
        respond: (status, body) => {
          this.status = status;
          this.responseText = JSON.stringify(body);
          this.#fire("load");
        },
        respondText: (status, text) => {
          this.status = status;
          this.responseText = text;
          this.#fire("load");
        },
      });
    };
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  return requests;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const picture = new File(["x"], "a.jpg", { type: "image/jpeg" });
const signal = new AbortController().signal;

test("a new work asks the studio not to make a second copy, as the profile that added it, and says whether it was new", async () => {
  const requests = stubXhr();
  const sent = sendUpload({
    file: picture,
    target: { kind: "work", artistId: "artist-1" },
    actingId: "parent",
    signal,
    onProgress: () => {},
  });
  expect(requests[0]?.url).toBe("/api/artworks");
  expect(requests[0]?.fields).toEqual({ artist_id: "artist-1", on_duplicate: "skip" });
  expect(requests[0]?.headers["X-Drawtrail-Profile"]).toBe("parent");
  expect(requests[0]?.headers["X-Requested-With"]).toBe("XMLHttpRequest");
  requests[0]?.respond(200, { id: "w-old" });
  expect(await sent).toEqual({ status: 200, detail: { id: "w-old" } });
});

test("a page carries its label, and asks the studio not to add it twice", async () => {
  const requests = stubXhr();
  const sent = sendUpload({
    file: picture,
    target: { kind: "page", artworkId: "w 1", label: "Back" },
    actingId: null,
    signal,
    onProgress: () => {},
  });
  expect(requests[0]?.url).toBe("/api/artworks/w%201/pages");
  expect(requests[0]?.fields).toEqual({ label: "Back", on_duplicate: "skip" });
  requests[0]?.respond(201, { id: "w 1" });
  expect((await sent).status).toBe(201);
});

test("a success whose answer is not a work did not surely happen: it is to be sent again", async () => {
  const requests = stubXhr();
  const notJson = sendUpload({ file: picture, target: { kind: "work", artistId: "a" }, actingId: null, signal, onProgress: () => {} });
  requests[0]?.respondText(200, "<html>proxy</html>");
  await expect(notJson).rejects.toEqual(new ApiError(200, "bad_answer"));
  const notAWork = sendUpload({ file: picture, target: { kind: "work", artistId: "a" }, actingId: null, signal, onProgress: () => {} });
  requests[1]?.respond(201, { ok: true });
  await expect(notAWork).rejects.toEqual(new ApiError(201, "bad_answer"));
});

test("a big file keeps going as long as bytes move; an upload that stops moving is given up", async () => {
  vi.useFakeTimers();
  const requests = stubXhr();
  const progress: number[] = [];
  const sent = sendUpload({
    file: picture,
    target: { kind: "work", artistId: "a" },
    actingId: null,
    signal,
    onProgress: (fraction) => progress.push(fraction),
  });
  const outcome = sent.catch((error: unknown) => error);
  for (let step = 1; step <= 5; step += 1) {
    await vi.advanceTimersByTimeAsync(STALL_MS - 1);
    requests[0]?.progress(step, 10);
  }
  expect(progress).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
  await vi.advanceTimersByTimeAsync(STALL_MS);
  expect(await outcome).toEqual(new ApiError(0, "timeout"));
});

test("once every byte is out, the studio has longer to answer", async () => {
  vi.useFakeTimers();
  const requests = stubXhr();
  const outcome = sendUpload({
    file: picture,
    target: { kind: "work", artistId: "a" },
    actingId: null,
    signal,
    onProgress: () => {},
  }).catch((error: unknown) => error);
  requests[0]?.allSent();
  await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
  requests[0]?.respond(201, { id: "w1" });
  expect(await outcome).toEqual({ status: 201, detail: { id: "w1" } });
});
