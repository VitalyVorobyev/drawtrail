/**
 * One capture: a photo that becomes a work, further photos that become its pages, and the few
 * things said about it on the review screen. The photos go into the outbox (the app's one upload
 * engine), which keeps them on the device and sends them in order, the first making the work; this
 * session only follows them. A name or artist chosen before the work exists is written into the
 * waiting item, so it survives the app closing; once the work exists, a change is sent at once.
 * No React and no network here: the engine and the call are injected.
 */
import type { ArtworkDetail } from "../../api/types";
import type { OutboxTarget } from "../../outbox/outboxStore";
import type { EnqueueOptions, OutboxState, UploadStatus } from "../../outbox/uploadQueue";

export type ShotStatus = UploadStatus;

export interface Shot {
  /** The outbox item. */
  id: string;
  status: ShotStatus;
  /** 0 to 1. */
  progress: number;
  /** Why the last attempt did not work, for the error catalogue. */
  error: unknown;
  /** The photo as the device can show it straight away (an object URL the caller owns), if any. */
  previewUrl: string | null;
}

/** What the review screen can set. */
export interface CaptureFields {
  title: string;
  artistId: string;
}

/**
 * `held`: kept on the device, waiting for the studio to answer; it goes by itself. `failed`: the
 * studio refused a photo, or a change to the work could not be saved.
 */
export type CapturePhase = "empty" | "saving" | "held" | "saved" | "failed";

export interface CaptureState {
  /** Photos in the order taken: the first is the work, the rest its pages. */
  shots: readonly Shot[];
  fields: CaptureFields;
  /** The work as the server last described it; `null` until the first photo is stored. */
  detail: ArtworkDetail | null;
  phase: CapturePhase;
}

/** The part of the upload engine a capture uses. */
export interface CaptureEngine {
  enqueue: (files: Iterable<File>, target: OutboxTarget, options: EnqueueOptions) => { ids: string[]; skipped: number };
  updateWork: (id: string, change: { title?: string; artistId?: string }) => boolean;
  retry: (id: string) => void;
  wake: () => void;
  getSnapshot: () => OutboxState;
  subscribe: (listener: () => void) => () => void;
}

export interface CaptureCalls {
  /** Changes the name or the artist of the work once it exists. */
  saveFields: (artworkId: string, fields: Partial<CaptureFields>) => Promise<ArtworkDetail>;
  /** Called with the work after such a change. */
  onDetail?: (detail: ArtworkDetail) => void;
}

function phaseOf(shots: readonly Shot[], fieldsBusy: boolean, fieldsFailed: boolean, sending: boolean): CapturePhase {
  if (shots.length === 0) return "empty";
  if (fieldsFailed || shots.some((shot) => shot.status === "failed")) return "failed";
  if (fieldsBusy || shots.some((shot) => shot.status === "uploading")) return "saving";
  // One photo waits for the studio to answer: the ones behind it wait with it.
  // So do they all while nothing is being sent (the studio has not answered since the app opened).
  if (shots.some((shot) => shot.status === "queued" && (shot.error !== null || !sending))) return "held";
  if (shots.some((shot) => shot.status === "queued")) return "saving";
  return "saved";
}

export class CaptureSession {
  readonly #engine: CaptureEngine;
  readonly #calls: CaptureCalls;
  readonly #actingId: string | null;
  readonly #listeners = new Set<() => void>();
  readonly #waiting = new Set<() => void>();
  readonly #previews = new Map<string, string | null>();
  readonly #unsubscribe: () => void;
  #state: CaptureState;
  /** The outbox item that makes the work. */
  #creatorId: string | null = null;
  /** What the server has, once the work exists. */
  #sent: CaptureFields | null = null;
  #fieldsFailed = false;
  #saving = false;

  constructor(engine: CaptureEngine, calls: CaptureCalls, artistId: string, actingId: string | null = null) {
    this.#engine = engine;
    this.#calls = calls;
    this.#actingId = actingId;
    this.#state = { shots: [], fields: { title: "", artistId }, detail: null, phase: "empty" };
    this.#unsubscribe = engine.subscribe(() => this.#follow());
  }

  getSnapshot = (): CaptureState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Adds a photo: the first becomes the work, each later one a page at its end. */
  add(file: File, previewUrl: string | null = null): void {
    const options = { source: "capture" as const, actingId: this.#actingId };
    let target: OutboxTarget;
    if (this.#creatorId === null) {
      target = { kind: "work", artistId: this.#state.fields.artistId, title: this.#state.fields.title.trim() };
    } else {
      const artworkId = this.#state.detail?.id ?? null;
      target = { kind: "page", artworkId, workItemId: artworkId ? null : this.#creatorId, label: null };
    }
    const [id] = this.#engine.enqueue([file], target, options).ids;
    if (!id) return;
    this.#creatorId ??= id;
    this.#previews.set(id, previewUrl);
    this.#follow();
  }

  setTitle(title: string): void {
    this.#setFields({ ...this.#state.fields, title });
  }

  setArtist(artistId: string): void {
    this.#setFields({ ...this.#state.fields, artistId });
  }

  /** Takes over a newer description of the work, made outside the session (the corner editor). */
  adopt(detail: ArtworkDetail): void {
    this.#update({ detail });
  }

  /** Tries again whatever failed or waits. */
  retry(): void {
    for (const shot of this.#state.shots) {
      if (shot.status === "failed") this.#engine.retry(shot.id);
    }
    this.#engine.wake();
    this.#fieldsFailed = false;
    this.#update({});
    void this.#saveFields();
  }

  /** Resolves with the state once nothing is on its way: everything saved, kept on the device to be sent later, or something failed. */
  settled(): Promise<CaptureState> {
    if (this.#state.phase !== "saving") return Promise.resolve(this.#state);
    return new Promise((resolve) => {
      this.#waiting.add(() => resolve(this.#state));
    });
  }

  /** Stops following the outbox. The photos go on without the session. */
  dispose(): void {
    this.#unsubscribe();
  }

  #setFields(fields: CaptureFields): void {
    this.#update({ fields });
    // Before the work exists the change rides along with the waiting photo, kept on the device.
    if (this.#creatorId !== null && this.#engine.updateWork(this.#creatorId, { title: fields.title.trim(), artistId: fields.artistId }))
      return;
    void this.#saveFields();
  }

  #dirty(): boolean {
    const sent = this.#sent;
    if (!sent) return false;
    const { title, artistId } = this.#state.fields;
    return title.trim() !== sent.title || artistId !== sent.artistId;
  }

  /** Reads how the photos are doing from the outbox. */
  #follow(): void {
    const items = new Map(this.#engine.getSnapshot().items.map((item) => [item.id, item]));
    let detail = this.#state.detail;
    const shots: Shot[] = [];
    for (const [id, previewUrl] of this.#previews) {
      const item = items.get(id);
      const before = this.#state.shots.find((shot) => shot.id === id);
      if (!item) {
        // Cleared from the list after it landed: it stays done. Removed by hand before: it is no longer part of this capture.
        if (before?.status === "done") shots.push(before);
        else if (!before) shots.push({ id, status: "queued", progress: 0, error: null, previewUrl });
        else this.#previews.delete(id);
        continue;
      }
      if (item.status === "done" && before?.status !== "done" && item.detail) {
        detail = item.detail;
        if (this.#sent === null) this.#sent = { title: item.detail.title ?? "", artistId: item.detail.artist_id };
      }
      shots.push({ id, status: item.status, progress: item.progress, error: item.error, previewUrl });
    }
    this.#update({ shots, detail });
    if (this.#dirty()) void this.#saveFields();
  }

  #update(patch: Partial<Omit<CaptureState, "phase">>): void {
    const next = { ...this.#state, ...patch };
    const sending = !this.#engine.getSnapshot().paused;
    this.#state = {
      ...next,
      phase: phaseOf(next.shots, this.#saving || (next.detail !== null && this.#dirty()), this.#fieldsFailed, sending),
    };
    for (const listener of this.#listeners) listener();
    if (this.#state.phase !== "saving") {
      for (const wake of this.#waiting) wake();
      this.#waiting.clear();
    }
  }

  /** Sends changes to an existing work, one at a time, until the server has what is on screen. */
  async #saveFields(): Promise<void> {
    if (this.#saving || this.#fieldsFailed) return;
    const detail = this.#state.detail;
    if (!detail || !this.#sent) return;
    this.#saving = true;
    try {
      while (this.#dirty() && this.#sent) {
        const wanted: CaptureFields = { title: this.#state.fields.title.trim(), artistId: this.#state.fields.artistId };
        const sent: CaptureFields = this.#sent;
        const change: Partial<CaptureFields> = {
          ...(wanted.title === sent.title ? {} : { title: wanted.title }),
          ...(wanted.artistId === sent.artistId ? {} : { artistId: wanted.artistId }),
        };
        const saved = await this.#calls.saveFields(detail.id, change);
        this.#sent = wanted;
        this.#state = { ...this.#state, detail: saved };
        this.#calls.onDetail?.(saved);
      }
    } catch {
      this.#fieldsFailed = true;
    } finally {
      this.#saving = false;
      this.#update({});
    }
  }
}
