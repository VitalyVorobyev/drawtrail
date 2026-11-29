/**
 * One capture: a photo that becomes a work the moment it is taken, further photos that become
 * its pages, and the few things said about it on the review screen. Everything is sent in the
 * background, in order, while the person carries on; nothing typed is lost if it is typed before
 * the work exists. No React and no network here: the calls are injected.
 */

export type ShotStatus = "queued" | "uploading" | "done" | "failed";

export interface Shot {
  id: number;
  status: ShotStatus;
  /** 0 to 1. */
  progress: number;
  /** Whatever the upload rejected with, for the error catalogue. */
  error: unknown;
  /** The photo as the device can show it straight away (an object URL the caller owns), if any. */
  previewUrl: string | null;
}

/** What the review screen can set. Sent once the work exists, and again whenever it changes. */
export interface CaptureFields {
  title: string;
  artistId: string;
}

export type CapturePhase = "empty" | "saving" | "saved" | "failed";

export interface CaptureState<Detail> {
  /** Photos in the order taken: the first is the work, the rest its pages. */
  shots: readonly Shot[];
  fields: CaptureFields;
  /** The work as the server last described it; `null` until the first photo is stored. */
  detail: Detail | null;
  phase: CapturePhase;
}

type Progress = (fraction: number) => void;

export interface CaptureCalls<Detail> {
  createArtwork: (file: File, artistId: string, onProgress: Progress) => Promise<Detail>;
  addPage: (artworkId: string, file: File, onProgress: Progress) => Promise<Detail>;
  saveFields: (artworkId: string, fields: Partial<CaptureFields>) => Promise<Detail>;
  idOf: (detail: Detail) => string;
  /** Called with the work after it is created (`created: true`) and after every later change. */
  onDetail?: (detail: Detail, created: boolean) => void;
}

function phaseOf(shots: readonly Shot[], dirty: boolean, fieldsFailed: boolean): CapturePhase {
  if (shots.length === 0) return "empty";
  if (shots.some((shot) => shot.status === "failed") || fieldsFailed) return "failed";
  if (dirty || shots.some((shot) => shot.status !== "done")) return "saving";
  return "saved";
}

export class CaptureSession<Detail> {
  readonly #calls: CaptureCalls<Detail>;
  readonly #files = new Map<number, File>();
  readonly #listeners = new Set<() => void>();
  readonly #waiting = new Set<() => void>();
  #state: CaptureState<Detail>;
  /** What the server has been told. */
  #sent: CaptureFields;
  #fieldsFailed = false;
  #running = false;
  #nextId = 1;

  constructor(calls: CaptureCalls<Detail>, artistId: string) {
    this.#calls = calls;
    this.#sent = { title: "", artistId };
    this.#state = { shots: [], fields: { title: "", artistId }, detail: null, phase: "empty" };
  }

  getSnapshot = (): CaptureState<Detail> => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Adds a photo: the first becomes the work, each later one a page at its end. */
  add(file: File, previewUrl: string | null = null): void {
    const id = this.#nextId;
    this.#nextId += 1;
    this.#files.set(id, file);
    this.#update({ shots: [...this.#state.shots, { id, status: "queued", progress: 0, error: null, previewUrl }] });
    void this.#pump();
  }

  setTitle(title: string): void {
    this.#update({ fields: { ...this.#state.fields, title } });
    void this.#pump();
  }

  setArtist(artistId: string): void {
    this.#update({ fields: { ...this.#state.fields, artistId } });
    void this.#pump();
  }

  /** Takes over a newer description of the work, made outside the session (the corner editor). */
  adopt(detail: Detail): void {
    this.#update({ detail });
  }

  /** Tries again whatever failed. */
  retry(): void {
    this.#fieldsFailed = false;
    this.#update({
      shots: this.#state.shots.map((shot) => (shot.status === "failed" ? { ...shot, status: "queued", progress: 0, error: null } : shot)),
    });
    void this.#pump();
  }

  /** Resolves with the state once nothing is on its way: everything saved, or something failed. */
  settled(): Promise<CaptureState<Detail>> {
    if (!this.#running) return Promise.resolve(this.#state);
    return new Promise((resolve) => {
      this.#waiting.add(() => resolve(this.#state));
    });
  }

  #dirty(): boolean {
    const { title, artistId } = this.#state.fields;
    return title.trim() !== this.#sent.title || artistId !== this.#sent.artistId;
  }

  #update(patch: Partial<Omit<CaptureState<Detail>, "phase">>): void {
    const next = { ...this.#state, ...patch };
    this.#state = { ...next, phase: phaseOf(next.shots, next.detail !== null && this.#dirty(), this.#fieldsFailed) };
    for (const listener of this.#listeners) listener();
  }

  #patchShot(id: number, patch: Partial<Shot>): void {
    this.#update({ shots: this.#state.shots.map((shot) => (shot.id === id ? { ...shot, ...patch } : shot)) });
  }

  /** One thing at a time, in order: pages must land in the order they were photographed. */
  async #pump(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      for (;;) {
        // A failed photo stops the line: the pages after it wait for the retry, so order holds.
        if (this.#state.shots.some((shot) => shot.status === "failed")) return;
        const next = this.#state.shots.find((shot) => shot.status === "queued");
        const file = next && this.#files.get(next.id);
        if (next && file) {
          await this.#send(next.id, file);
          continue;
        }
        const detail = this.#state.detail;
        if (detail === null || !this.#dirty() || this.#fieldsFailed) return;
        await this.#saveFields(this.#calls.idOf(detail));
      }
    } finally {
      this.#running = false;
      // Re-evaluate the phase now that nothing is in flight, then wake whoever waits.
      this.#update({});
      for (const wake of this.#waiting) wake();
      this.#waiting.clear();
    }
  }

  async #send(id: number, file: File): Promise<void> {
    this.#patchShot(id, { status: "uploading", progress: 0 });
    const onProgress = (fraction: number) => this.#patchShot(id, { progress: Math.min(1, Math.max(0, fraction)) });
    try {
      const existing = this.#state.detail;
      let detail: Detail;
      if (existing === null) {
        const artistId = this.#state.fields.artistId;
        detail = await this.#calls.createArtwork(file, artistId, onProgress);
        this.#sent = { ...this.#sent, artistId };
      } else {
        detail = await this.#calls.addPage(this.#calls.idOf(existing), file, onProgress);
      }
      this.#files.delete(id);
      this.#update({
        detail,
        shots: this.#state.shots.map((shot) => (shot.id === id ? { ...shot, status: "done", progress: 1 } : shot)),
      });
      this.#calls.onDetail?.(detail, existing === null);
    } catch (error) {
      this.#patchShot(id, { status: "failed", error });
    }
  }

  async #saveFields(artworkId: string): Promise<void> {
    const wanted: CaptureFields = { title: this.#state.fields.title.trim(), artistId: this.#state.fields.artistId };
    const change: Partial<CaptureFields> = {
      ...(wanted.title === this.#sent.title ? {} : { title: wanted.title }),
      ...(wanted.artistId === this.#sent.artistId ? {} : { artistId: wanted.artistId }),
    };
    try {
      const detail = await this.#calls.saveFields(artworkId, change);
      this.#sent = wanted;
      this.#update({ detail });
      this.#calls.onDetail?.(detail, false);
    } catch {
      this.#fieldsFailed = true;
      this.#update({});
    }
  }
}

/** Who a capture is for by default: the one acting if a child, else whoever was captured for last, else the only child. */
export function defaultCaptureArtist(
  acting: { id: string; kind: "child" | "adult" },
  profiles: readonly { id: string; kind: "child" | "adult" }[],
  remembered: string | null,
): string {
  if (acting.kind === "child") return acting.id;
  if (remembered && profiles.some((profile) => profile.id === remembered)) return remembered;
  const children = profiles.filter((profile) => profile.kind === "child");
  return children.length === 1 && children[0] ? children[0].id : acting.id;
}
