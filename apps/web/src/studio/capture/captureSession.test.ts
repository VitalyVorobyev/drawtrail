import { describe, expect, test, vi } from "vitest";

import { CaptureSession, defaultCaptureArtist } from "./captureSession";
import type { CaptureCalls, CaptureFields } from "./captureSession";

interface Work {
  id: string;
  pages: string[];
  title: string;
  artistId: string;
}

interface Deferred<T> {
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function file(name: string): File {
  return new File(["x"], name, { type: "image/jpeg" });
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A stand-in server whose every answer is released by the test. */
function setup(artistId = "mika") {
  const pending: { kind: string; name: string; work: Deferred<Work>; progress?: (fraction: number) => void }[] = [];
  let stored: Work | null = null;
  const wait = (kind: string, name: string, progress?: (fraction: number) => void) =>
    new Promise<Work>((resolve, reject) => {
      pending.push({ kind, name, work: { resolve, reject }, ...(progress ? { progress } : {}) });
    });
  const onDetail = vi.fn<(detail: Work, created: boolean) => void>();
  const calls: CaptureCalls<Work> = {
    createArtwork: (photo, artist, onProgress) =>
      wait("create", photo.name, onProgress).then((work) => {
        stored = { ...work, artistId: artist };
        return stored;
      }),
    addPage: (_id, photo, onProgress) =>
      wait("page", photo.name, onProgress).then(() => {
        stored = { ...(stored as Work), pages: [...(stored as Work).pages, photo.name] };
        return stored;
      }),
    saveFields: (_id, fields: Partial<CaptureFields>) =>
      wait("fields", JSON.stringify(fields)).then(() => {
        stored = { ...(stored as Work), ...fields };
        return stored;
      }),
    idOf: (work) => work.id,
    onDetail,
  };
  const session = new CaptureSession(calls, artistId);
  const release = () => {
    const next = pending.shift();
    if (!next) throw new Error("nothing is waiting");
    next.work.resolve({ id: "w1", pages: [next.name], title: "", artistId });
    return next;
  };
  const fail = (reason: unknown) => pending.shift()?.work.reject(reason);
  return { session, pending, release, fail, onDetail, stored: () => stored };
}

describe("CaptureSession", () => {
  test("starts empty and is saved once the first photo is stored", async () => {
    const { session, pending, release, onDetail } = setup();
    expect(session.getSnapshot().phase).toBe("empty");

    session.add(file("a.jpg"));
    expect(session.getSnapshot().phase).toBe("saving");
    expect(session.getSnapshot().shots.map((shot) => shot.status)).toEqual(["uploading"]);
    expect(pending.map((call) => call.kind)).toEqual(["create"]);

    pending[0]?.progress?.(0.4);
    expect(session.getSnapshot().shots[0]?.progress).toBe(0.4);

    release();
    await settle();
    expect(session.getSnapshot().phase).toBe("saved");
    expect(session.getSnapshot().detail?.id).toBe("w1");
    expect(onDetail).toHaveBeenCalledWith(expect.objectContaining({ id: "w1" }), true);
  });

  test("later photos become pages of the same work, one at a time and in the order taken", async () => {
    const { session, pending, release, stored } = setup();
    session.add(file("a.jpg"));
    session.add(file("b.jpg"));
    session.add(file("c.jpg"));
    // Nothing overtakes the photo that creates the work.
    expect(pending.map((call) => `${call.kind}:${call.name}`)).toEqual(["create:a.jpg"]);
    release();
    await settle();
    expect(pending.map((call) => `${call.kind}:${call.name}`)).toEqual(["page:b.jpg"]);
    release();
    await settle();
    release();
    await settle();
    expect(stored()?.pages).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("a title typed before the work exists is sent once it does, trimmed, and only the last version", async () => {
    const { session, pending, release, stored } = setup();
    session.add(file("a.jpg"));
    session.setTitle("Dra");
    session.setTitle("  Dragon ");
    expect(pending.map((call) => call.kind)).toEqual(["create"]);
    release();
    await settle();
    expect(pending.map((call) => `${call.kind}:${call.name}`)).toEqual([`fields:{"title":"Dragon"}`]);
    expect(session.getSnapshot().phase).toBe("saving");
    release();
    await settle();
    expect(stored()?.title).toBe("Dragon");
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("the artist chosen before the upload goes with it; a later change is sent afterwards", async () => {
    const { session, pending, release, stored } = setup("sam");
    session.setArtist("mika");
    session.add(file("a.jpg"));
    release();
    await settle();
    expect(stored()?.artistId).toBe("mika");
    expect(pending).toHaveLength(0);

    session.setArtist("sam");
    expect(pending.map((call) => call.name)).toEqual([`{"artistId":"sam"}`]);
    release();
    await settle();
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("a failed photo stops the line, keeps its error, and retry carries on from it", async () => {
    const { session, pending, release, fail, stored } = setup();
    session.add(file("a.jpg"));
    session.add(file("b.jpg"));
    const boom = new Error("offline");
    fail(boom);
    await settle();
    expect(session.getSnapshot().phase).toBe("failed");
    expect(session.getSnapshot().shots.map((shot) => shot.status)).toEqual(["failed", "queued"]);
    expect(session.getSnapshot().shots[0]?.error).toBe(boom);
    expect(pending).toHaveLength(0);

    session.retry();
    expect(pending.map((call) => `${call.kind}:${call.name}`)).toEqual(["create:a.jpg"]);
    release();
    await settle();
    release();
    await settle();
    expect(stored()?.pages).toEqual(["a.jpg", "b.jpg"]);
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("a title that cannot be saved shows as failed and is tried again on retry", async () => {
    const { session, release, fail } = setup();
    session.add(file("a.jpg"));
    release();
    await settle();
    session.setTitle("Dragon");
    fail(new Error("offline"));
    await settle();
    expect(session.getSnapshot().phase).toBe("failed");
    session.retry();
    release();
    await settle();
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("settled waits for everything in flight", async () => {
    const { session, release } = setup();
    session.add(file("a.jpg"));
    session.add(file("b.jpg"));
    let done = false;
    const waiting = session.settled().then((state) => {
      done = true;
      return state;
    });
    release();
    await settle();
    expect(done).toBe(false);
    release();
    expect((await waiting).phase).toBe("saved");
    expect((await session.settled()).phase).toBe("saved");
  });

  test("tells subscribers about every change with a new snapshot", () => {
    const { session } = setup();
    const seen: unknown[] = [];
    const stop = session.subscribe(() => seen.push(session.getSnapshot()));
    session.add(file("a.jpg"), "blob:local");
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen).size).toBe(seen.length);
    expect(session.getSnapshot().shots[0]?.previewUrl).toBe("blob:local");
    stop();
    const count = seen.length;
    session.setTitle("x");
    expect(seen).toHaveLength(count);
  });
});

describe("defaultCaptureArtist", () => {
  const mika = { id: "mika", kind: "child" } as const;
  const noa = { id: "noa", kind: "child" } as const;
  const sam = { id: "sam", kind: "adult" } as const;

  test("a child captures as themselves", () => {
    expect(defaultCaptureArtist(mika, [sam, mika, noa], "noa")).toBe("mika");
  });

  test("a grown-up captures for whoever they captured for last, else the only child, else themselves", () => {
    expect(defaultCaptureArtist(sam, [sam, mika, noa], "noa")).toBe("noa");
    expect(defaultCaptureArtist(sam, [sam, mika], null)).toBe("mika");
    expect(defaultCaptureArtist(sam, [sam, mika], "gone")).toBe("mika");
    expect(defaultCaptureArtist(sam, [sam, mika, noa], null)).toBe("sam");
    expect(defaultCaptureArtist(sam, [sam], null)).toBe("sam");
  });
});
