import { afterEach, describe, expect, test, vi } from "vitest";

import { ApiError } from "../../api/errors";
import type { ArtworkDetail } from "../../api/types";
import { MemoryOutboxStore } from "../../outbox/outboxStore";
import { UploadQueue } from "../../outbox/uploadQueue";
import type { SendRequest, Sent } from "../../outbox/uploadQueue";
import { detailOf, work } from "../../test/harness";
import { CaptureSession } from "./captureSession";
import type { CaptureFields } from "./captureSession";

function photo(name: string): File {
  return new File([name], name, { type: "image/jpeg" });
}

const settle = async () => {
  for (let index = 0; index < 5; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

interface Call {
  request: SendRequest;
  resolve: (sent: Sent) => void;
  reject: (error: unknown) => void;
}

const engines: UploadQueue[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
});

/** A capture over the real outbox engine, with a studio whose every answer the test releases. */
async function setup(artistId = "mika") {
  const calls: Call[] = [];
  let stored: ArtworkDetail | null = null;
  const patches: { id: string; change: unknown }[] = [];
  const engine = new UploadQueue({
    store: new MemoryOutboxStore(true),
    send: (request) =>
      new Promise<Sent>((resolve, reject) => {
        calls.push({ request, resolve, reject });
      }),
    patch: (id, change) => {
      patches.push({ id, change });
      stored = { ...(stored as ArtworkDetail), ...(change.title === undefined ? {} : { title: change.title }) };
      return Promise.resolve(stored);
    },
    retryDelayMs: () => 60_000,
  });
  engines.push(engine);
  await settle();
  const saveFields = vi.fn((_id: string, fields: Partial<CaptureFields>) => {
    stored = {
      ...(stored as ArtworkDetail),
      ...(fields.title === undefined ? {} : { title: fields.title }),
      ...(fields.artistId === undefined ? {} : { artist_id: fields.artistId }),
    };
    return Promise.resolve(stored);
  });
  const session = new CaptureSession(engine, { saveFields }, artistId, "parent");
  /** The studio takes the next waiting photo: a new work, or a page at its end. */
  const release = async () => {
    const call = calls.shift();
    if (!call) throw new Error("nothing is waiting");
    const { target } = call.request;
    if (target.kind === "work") {
      stored = { ...detailOf(work("w1")), artist_id: target.artistId, title: null };
    } else {
      const current = stored as ArtworkDetail;
      stored = {
        ...current,
        pages: [...current.pages, { ...(current.pages[0] as ArtworkDetail["pages"][number]), id: call.request.file.name }],
      };
    }
    call.resolve({ status: 201, detail: stored });
    await settle();
    return call;
  };
  const fail = async (error: unknown) => {
    calls.shift()?.reject(error);
    await settle();
  };
  return { session, engine, calls, release, fail, saveFields, patches, stored: () => stored };
}

describe("CaptureSession", () => {
  test("starts empty and is saved once the first photo is stored", async () => {
    const { session, calls, release } = await setup();
    expect(session.getSnapshot().phase).toBe("empty");

    session.add(photo("a.jpg"), "blob:local");
    await settle();
    expect(session.getSnapshot().phase).toBe("saving");
    expect(session.getSnapshot().shots.map((shot) => [shot.status, shot.previewUrl])).toEqual([["uploading", "blob:local"]]);
    expect(calls[0]?.request.target).toEqual({ kind: "work", artistId: "mika" });
    expect(calls[0]?.request.actingId).toBe("parent");

    calls[0]?.request.onProgress(0.4);
    expect(session.getSnapshot().shots[0]?.progress).toBe(0.4);

    await release();
    expect(session.getSnapshot().phase).toBe("saved");
    expect(session.getSnapshot().detail?.id).toBe("w1");
  });

  test("later photos become pages of the same work, one at a time and in the order taken", async () => {
    const { session, calls, release, stored } = await setup();
    session.add(photo("a.jpg"));
    session.add(photo("b.jpg"));
    session.add(photo("c.jpg"));
    await settle();
    // Nothing overtakes the photo that creates the work.
    expect(calls.map((call) => call.request.file.name)).toEqual(["a.jpg"]);
    await release();
    expect(calls.map((call) => [call.request.file.name, call.request.target])).toEqual([
      ["b.jpg", { kind: "page", artworkId: "w1", label: null }],
    ]);
    await release();
    await release();
    expect(stored()?.pages.map((page) => page.id)).toEqual(["page-1", "b.jpg", "c.jpg"]);
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("a name typed before the work exists rides with the waiting photo and is sent once the work exists", async () => {
    const { session, release, patches, saveFields } = await setup();
    session.add(photo("a.jpg"));
    session.setTitle("Dra");
    session.setTitle("  Dragon ");
    await settle();
    await release();
    expect(patches).toEqual([{ id: "w1", change: { title: "Dragon" } }]);
    expect(saveFields).not.toHaveBeenCalled();
    expect(session.getSnapshot().detail?.title).toBe("Dragon");
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("the artist chosen before the upload goes with it; a later change is sent to the work", async () => {
    const { session, calls, release, saveFields } = await setup("sam");
    session.setArtist("mika");
    session.add(photo("a.jpg"));
    await settle();
    expect(calls[0]?.request.target).toEqual({ kind: "work", artistId: "mika" });
    await release();

    session.setArtist("sam");
    await settle();
    expect(saveFields).toHaveBeenCalledWith("w1", { artistId: "sam" });
    expect(session.getSnapshot().detail?.artist_id).toBe("sam");
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("no answer from the studio: the photos are held on the device, and retry sends them at once", async () => {
    const { session, calls, release, fail, stored } = await setup();
    session.add(photo("a.jpg"));
    session.add(photo("b.jpg"));
    await settle();
    await fail(new ApiError(0, "network"));
    expect(session.getSnapshot().phase).toBe("held");
    expect(await session.settled()).toMatchObject({ phase: "held" });
    expect(calls).toHaveLength(0);

    session.retry();
    await settle();
    expect(calls.map((call) => call.request.file.name)).toEqual(["a.jpg"]);
    await release();
    await release();
    expect(stored()?.pages).toHaveLength(2);
    expect(session.getSnapshot().phase).toBe("saved");
  });

  test("a photo the studio refuses shows as failed, with its reason", async () => {
    const { session, fail } = await setup();
    session.add(photo("a.jpg"));
    await settle();
    const refusal = new ApiError(415, "unsupported_media_type");
    await fail(refusal);
    expect(session.getSnapshot().phase).toBe("failed");
    expect(session.getSnapshot().shots[0]?.error).toBe(refusal);
  });

  test("a change that cannot be saved shows as failed and is tried again on retry", async () => {
    const { session, release, saveFields } = await setup();
    session.add(photo("a.jpg"));
    await settle();
    await release();
    saveFields.mockRejectedValueOnce(new ApiError(0, "network"));
    session.setTitle("Dragon");
    await settle();
    expect(session.getSnapshot().phase).toBe("failed");
    session.retry();
    await settle();
    expect(session.getSnapshot().phase).toBe("saved");
    expect(session.getSnapshot().detail?.title).toBe("Dragon");
  });

  test("settled waits for everything in flight", async () => {
    const { session, release } = await setup();
    session.add(photo("a.jpg"));
    session.add(photo("b.jpg"));
    await settle();
    let done = false;
    const waiting = session.settled().then((state) => {
      done = true;
      return state;
    });
    await release();
    expect(done).toBe(false);
    await release();
    expect((await waiting).phase).toBe("saved");
  });

  test("tells subscribers about every change with a new snapshot, until disposed", async () => {
    const { session, calls } = await setup();
    const seen: unknown[] = [];
    const stop = session.subscribe(() => seen.push(session.getSnapshot()));
    session.add(photo("a.jpg"), "blob:local");
    await settle();
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen).size).toBe(seen.length);
    stop();
    session.dispose();
    const count = seen.length;
    calls[0]?.request.onProgress(0.5);
    expect(seen).toHaveLength(count);
  });
});
