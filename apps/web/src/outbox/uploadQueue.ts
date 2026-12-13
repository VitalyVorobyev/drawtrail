/**
 * The one upload engine. Every picture that goes to the studio passes through here: photos from
 * the camera, picked files, pictures shared from another app, pages added to a work.
 *
 * - Each picture is written to the outbox (outboxStore.ts) before anything is sent, and taken out
 *   only after the server answered 2xx. What is left when the app closes is sent at the next start.
 * - A few at a time; the pages of one work strictly in order, after the work exists.
 * - No answer, or a proxy's 502/503/504: tried again by itself after growing pauses, and at once
 *   when the caller says the network or the app is back (`wake`). A refusal of the server (4xx)
 *   is final: the item stays in the list, failed, until it is retried or removed by hand.
 * - One item's failure never stops the others.
 *
 * New works are sent with `on_duplicate=skip`, so sending the same picture again (its answer was
 * lost on the way) returns the work made the first time instead of a copy. That is what makes the
 * later pages of a capture safe to send after a lost answer. An older server ignores the field
 * and makes a copy, which the list flags as before.
 *
 * No React and no network here: sending is injected.
 */
import { ApiError } from "../api/errors";
import type { ArtworkDetail } from "../api/types";
import { retryDelaySeconds } from "../pwa/reachability";
import { byAge, isQuotaError, newRecordId } from "./outboxStore";
import type { OutboxRecord, OutboxSource, OutboxStore, OutboxTarget } from "./outboxStore";

export type UploadStatus = "queued" | "uploading" | "done" | "failed";

export interface UploadItem {
  id: string;
  /** Order of arrival in this list; grows. */
  seq: number;
  /** File name as picked. Shown in the list; never used as a path. */
  name: string;
  size: number;
  source: OutboxSource;
  target: OutboxTarget;
  /**
   * `queued`: waiting its turn, or (with `error`) waiting to be tried again. `failed`: the server
   * refused it; not tried again by itself.
   */
  status: UploadStatus;
  /** 0 to 1. */
  progress: number;
  /** Why the last attempt did not work, for the error catalogue; `null` if it has not failed. */
  error: unknown;
  attempts: number;
  /** When it is tried again by itself, if it is waiting after a failure. */
  retryAt: number | null;
  /** Kept on the device, so it survives the app closing. */
  durable: boolean;
  /** Done, and the server already had these exact bytes in another work: a copy was made (an older server). */
  duplicate: boolean;
  /** Done, and the server already had this picture for this artist: nothing new was made. */
  existed: boolean;
  /** The work it created or joined, once done. */
  resultId: string | null;
  /** The work as the server answered, once done. */
  detail: ArtworkDetail | null;
  /** The duplicate copy this upload made was moved to the trash from the list. */
  copyRemoved: boolean;
}

/** Whether what is waiting survives the app closing. */
export type StorageState = "opening" | "durable" | "memory" | "full";

export interface OutboxState {
  /** Everything waiting, on its way, failed, and done since the list was last cleared. Oldest first. */
  items: readonly UploadItem[];
  storage: StorageState;
  /** The outbox has been read: what was left from before is in `items`. */
  loaded: boolean;
  /** Nothing is being sent: the studio has not said yet that it takes drawings, or another tab sends. */
  paused: boolean;
}

export type SendTarget = { kind: "work"; artistId: string } | { kind: "page"; artworkId: string; label: string | null };

export interface SendRequest {
  file: File;
  target: SendTarget;
  actingId: string | null;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

/** The server's answer to an upload: `200` when it already had the picture (nothing made), `201` for a new work or page. */
export interface Sent {
  status: number;
  detail: ArtworkDetail;
}

export type SendFn = (request: SendRequest) => Promise<Sent>;
export type PatchFn = (artworkId: string, change: { title?: string; artistId?: string }, actingId: string | null) => Promise<ArtworkDetail>;

export interface UploadQueueOptions {
  store: OutboxStore | Promise<OutboxStore>;
  send: SendFn;
  /** Gives a new work its name (and artist, if changed after it was sent). */
  patch: PatchFn;
  /** How many uploads run at once. Defaults to 3. */
  concurrency?: number;
  /** Called as each item lands; `created` when it made a new work. */
  onLanded?: (item: UploadItem, detail: ArtworkDetail, created: boolean) => void;
  /** Called after the engine changed the outbox, so other tabs can look again. */
  onStoreChanged?: () => void;
  /** Milliseconds before attempt `n + 1` after `n` failures. */
  retryDelayMs?: (failures: number) => number;
  /** Starts paused: nothing is sent until `setPaused(false)`. */
  paused?: boolean;
}

export interface EnqueueOptions {
  source: OutboxSource;
  actingId: string | null;
  /** Identifies a file, to notice the same one being added twice. Without it nothing is skipped. */
  keyOf?: (file: File) => string;
}

export interface UploadCounts {
  total: number;
  done: number;
  failed: number;
  /** Queued or uploading. */
  active: number;
  /** Done, and the server already had the same bytes (copies not yet taken off). */
  duplicates: number;
  /** Done, and nothing new was made: the studio had it already. */
  existed: number;
}

export function countUploads(items: readonly UploadItem[]): UploadCounts {
  const counts: UploadCounts = { total: items.length, done: 0, failed: 0, active: 0, duplicates: 0, existed: 0 };
  for (const item of items) {
    if (item.duplicate && !item.copyRemoved) counts.duplicates += 1;
    if (item.existed) counts.existed += 1;
    if (item.status === "done") counts.done += 1;
    else if (item.status === "failed") counts.failed += 1;
    else counts.active += 1;
  }
  return counts;
}

/** Items not yet in the studio: queued, on their way, or refused. */
export function waitingItems(items: readonly UploadItem[]): UploadItem[] {
  return items.filter((item) => item.status !== "done");
}

/** A refusal of the server itself: the same request will not do better, so it is not repeated by itself. */
export function isRefusal(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

/** No answer at all, or a proxy saying the server behind it is not there. */
export function isUnreachableError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status === 502 || error.status === 503 || error.status === 504);
}

function errorCode(error: unknown): string {
  return error instanceof ApiError ? error.code : "unknown";
}

function defaultRetryDelayMs(failures: number): number {
  // 2 s, 4 s, 8 s, then every 15 s, as the shell's own retries; then out to a minute for an item that keeps failing.
  return failures <= 4 ? retryDelaySeconds(failures - 1) * 1000 : Math.min(60, 15 * (failures - 3)) * 1000;
}

interface Entry {
  record: OutboxRecord;
  item: UploadItem;
  /** Still being written to the outbox: not sent before it is. */
  writing: boolean;
  controller: AbortController | null;
  /** Bumped whenever the name or artist of a pending work changes, so a change made mid-send is sent too. */
  version: number;
  /** The artist the work was created with, while that is known. */
  createdArtist: string | null;
}

function fileOf(record: OutboxRecord): File {
  if (record.blob instanceof File && record.blob.name === record.name) return record.blob;
  return new File([record.blob], record.name, { type: record.type, lastModified: record.lastModified });
}

function itemOf(record: OutboxRecord, seq: number, durable: boolean): UploadItem {
  return {
    id: record.id,
    seq,
    name: record.name,
    size: record.blob.size,
    source: record.source,
    target: record.target,
    status: record.failed ? "failed" : "queued",
    progress: 0,
    error: record.lastError ? new ApiError(0, record.lastError) : null,
    attempts: record.attempts,
    retryAt: null,
    durable,
    duplicate: false,
    existed: false,
    resultId: null,
    detail: null,
    copyRemoved: false,
  };
}

/** The work an item belongs to, for keeping the pages of one work in order. */
function workKey(record: OutboxRecord): string {
  const { target } = record;
  if (target.kind === "work") return record.createdId ? `artwork:${record.createdId}` : `item:${record.id}`;
  return target.artworkId ? `artwork:${target.artworkId}` : `item:${target.workItemId ?? record.id}`;
}

export class UploadQueue {
  readonly #options: UploadQueueOptions;
  readonly #concurrency: number;
  readonly #retryDelayMs: (failures: number) => number;
  readonly #entries = new Map<string, Entry>();
  readonly #done: UploadItem[] = [];
  /** Items this engine sent or removed: a read of the outbox from just before must not bring them back. */
  readonly #gone = new Set<string>();
  /** The file keys of done items, so picking the same file again is still noticed. */
  readonly #doneKeys = new Map<string, string>();
  readonly #listeners = new Set<() => void>();
  #store: OutboxStore | null = null;
  #state: OutboxState = { items: [], storage: "opening", loaded: false, paused: true };
  #running = 0;
  #seq = 1;
  #lastCreatedAt = 0;
  #paused: boolean;
  /** No new sends before this time: the server did not answer. */
  #pauseUntil = 0;
  #unanswered = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #storageFull = false;
  /** Whose works shared pictures become: this device's artist. `null`: they wait. */
  #shareArtist: string | null = null;

  constructor(options: UploadQueueOptions) {
    this.#options = options;
    this.#concurrency = Math.max(1, options.concurrency ?? 3);
    this.#retryDelayMs = options.retryDelayMs ?? defaultRetryDelayMs;
    this.#paused = options.paused ?? false;
    this.#state = { ...this.#state, paused: this.#paused };
    void Promise.resolve(options.store).then(
      (store) => {
        this.#store = store;
        void this.refresh();
      },
      () => {
        this.#loaded("memory");
      },
    );
  }

  getSnapshot = (): OutboxState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Sets whose works shared pictures become (this device's artist). Until then they wait. */
  setShareArtist(artistId: string | null): void {
    if (this.#shareArtist === artistId) return;
    this.#shareArtist = artistId;
    this.#pump();
  }

  /** Stops or resumes sending. Adding to the outbox goes on either way. */
  setPaused(paused: boolean): void {
    if (this.#paused === paused) return;
    this.#paused = paused;
    this.#emit();
    if (paused) this.#schedule();
    else this.#pump();
  }

  /**
   * Reads the outbox again and takes in what another tab or the service worker put there. Items
   * this engine knows but that are gone from the outbox were sent or removed elsewhere.
   */
  async refresh(): Promise<void> {
    const store = this.#store;
    if (!store) return;
    let records: OutboxRecord[];
    try {
      records = await store.list();
    } catch {
      records = [];
    }
    const present = new Set(records.map((record) => record.id));
    let changed = false;
    if (this.#state.loaded) {
      for (const [id, entry] of this.#entries) {
        if (present.has(id) || entry.writing || entry.controller || !entry.item.durable) continue;
        this.#entries.delete(id);
        changed = true;
      }
    }
    for (const record of records) {
      if (this.#entries.has(record.id) || this.#gone.has(record.id)) continue;
      this.#entries.set(record.id, {
        record,
        item: itemOf(record, this.#seq++, store.durable),
        writing: false,
        controller: null,
        version: 0,
        createdArtist: null,
      });
      this.#lastCreatedAt = Math.max(this.#lastCreatedAt, record.createdAt);
      changed = true;
    }
    if (!this.#state.loaded) this.#loaded(store.durable ? "durable" : "memory");
    else if (changed) this.#emit();
    this.#pump();
  }

  /**
   * Adds pictures to the outbox, in order. Returns their IDs, and how many were skipped because
   * the same file is already in the list (waiting, on its way or done). A skipped file that had
   * failed is tried again.
   */
  enqueue(files: Iterable<File>, target: OutboxTarget, options: EnqueueOptions): { ids: string[]; skipped: number } {
    const ids: string[] = [];
    const retried: string[] = [];
    let skipped = 0;
    const known = new Map<string, UploadItem>();
    if (options.keyOf) {
      for (const entry of this.#entries.values()) if (entry.record.key) known.set(entry.record.key, entry.item);
      for (const item of this.#done) {
        const key = this.#doneKeys.get(item.id);
        if (key) known.set(key, item);
      }
    }
    for (const file of files) {
      const key = options.keyOf?.(file) ?? null;
      const existing = key === null ? undefined : known.get(key);
      if (existing) {
        if (existing.status === "failed") retried.push(existing.id);
        skipped += 1;
        continue;
      }
      const createdAt = Math.max(Date.now(), this.#lastCreatedAt + 1);
      this.#lastCreatedAt = createdAt;
      const record: OutboxRecord = {
        id: newRecordId(),
        blob: file,
        name: file.name,
        type: file.type,
        lastModified: file.lastModified,
        target: { ...target },
        source: options.source,
        actingId: options.actingId,
        createdAt,
        attempts: 0,
        lastError: null,
        failed: false,
        createdId: null,
        key,
      };
      const entry: Entry = {
        record,
        // Assumed kept until the write says otherwise, so a write in progress does not read as a warning.
        item: itemOf(record, this.#seq++, this.#store?.durable ?? true),
        writing: true,
        controller: null,
        version: 0,
        createdArtist: null,
      };
      this.#entries.set(record.id, entry);
      if (key !== null) known.set(key, entry.item);
      ids.push(record.id);
      void this.#write(entry);
    }
    if (ids.length > 0) this.#emit();
    for (const id of retried) this.retry(id);
    return { ids, skipped };
  }

  /**
   * Changes the name or the artist of a work that is still in the outbox. Returns `false` when it
   * is not (any more): the work exists and the caller changes it on the server.
   */
  updateWork(id: string, change: { title?: string; artistId?: string }): boolean {
    const entry = this.#entries.get(id);
    if (entry?.record.target.kind !== "work") return false;
    const target = {
      ...entry.record.target,
      ...(change.title === undefined ? {} : { title: change.title }),
      ...(change.artistId === undefined ? {} : { artistId: change.artistId }),
    };
    entry.record = { ...entry.record, target };
    entry.version += 1;
    this.#patchItem(entry, { target });
    void this.#persist(entry);
    return true;
  }

  /** Tries an item again now: one the server refused, or one waiting for its next attempt. */
  retry(id: string): void {
    const entry = this.#entries.get(id);
    if (!entry || entry.item.status === "uploading") return;
    entry.record = { ...entry.record, failed: false };
    this.#patchItem(entry, { status: "queued", retryAt: null });
    this.#pauseUntil = 0;
    void this.#persist(entry);
    this.#pump();
  }

  /** The network or the app is back, or the server answers again: try everything waiting now. */
  wake(): void {
    this.#pauseUntil = 0;
    this.#unanswered = 0;
    for (const entry of this.#entries.values()) {
      if (entry.item.retryAt !== null) this.#patchItem(entry, { retryAt: null });
    }
    this.#pump();
  }

  /**
   * Takes an item out of the outbox for good, stopping it if it is on its way. If it was to create
   * a work whose later pages wait behind it, the next page takes its place and makes the work.
   */
  remove(id: string): void {
    const entry = this.#entries.get(id);
    if (!entry) {
      const index = this.#done.findIndex((item) => item.id === id);
      if (index >= 0) {
        this.#done.splice(index, 1);
        this.#emit();
      }
      return;
    }
    entry.controller?.abort();
    this.#entries.delete(id);
    this.#gone.add(id);
    const { record } = entry;
    if (record.target.kind === "work" && record.createdId === null) {
      const dependents = [...this.#entries.values()]
        .filter((other) => other.record.target.kind === "page" && other.record.target.workItemId === id)
        .sort((a, b) => byAge(a.record, b.record));
      const [heir, ...rest] = dependents;
      if (heir) {
        this.#retarget(heir, { kind: "work", artistId: record.target.artistId, title: record.target.title });
        for (const other of rest) this.#retarget(other, { kind: "page", artworkId: null, workItemId: heir.record.id, label: null });
      }
    }
    void this.#forget(id);
    this.#emit();
    this.#pump();
  }

  /** Records that the duplicate copy an upload made was taken off the wall again. */
  markCopyRemoved(id: string): void {
    const index = this.#done.findIndex((item) => item.id === id);
    const item = this.#done[index];
    if (!item) return;
    this.#done[index] = { ...item, copyRemoved: true };
    this.#emit();
  }

  /** Drops what is done from the list (only the items `which` picks, if given). What still waits, and what was refused, stays. */
  clearFinished(which?: (item: UploadItem) => boolean): void {
    const kept = this.#done.filter((item) => which !== undefined && !which(item));
    for (const item of this.#done) if (!kept.includes(item)) this.#doneKeys.delete(item.id);
    this.#done.splice(0, this.#done.length, ...kept);
    this.#emit();
  }

  /** Stops the retry timer. For tests and teardown; the engine is not used afterwards. */
  dispose(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#paused = true;
    for (const entry of this.#entries.values()) entry.controller?.abort();
  }

  #loaded(storage: StorageState): void {
    this.#state = { ...this.#state, storage: this.#storageFull ? "full" : storage, loaded: true };
    for (const entry of this.#entries.values()) {
      if (!entry.writing && storage !== "durable") entry.item = { ...entry.item, durable: false };
    }
    this.#emit();
    this.#pump();
  }

  #emit(): void {
    const items = [...this.#done, ...[...this.#entries.values()].map((entry) => entry.item)].sort((a, b) => a.seq - b.seq);
    this.#state = { ...this.#state, items, storage: this.#storageFull ? "full" : this.#state.storage, paused: this.#paused };
    for (const listener of this.#listeners) listener();
  }

  #patchItem(entry: Entry, patch: Partial<UploadItem>): void {
    entry.item = { ...entry.item, ...patch };
    this.#emit();
  }

  #retarget(entry: Entry, target: OutboxTarget): void {
    entry.record = { ...entry.record, target };
    this.#patchItem(entry, { target });
    void this.#persist(entry);
  }

  async #storeReady(): Promise<OutboxStore | null> {
    if (this.#store) return this.#store;
    try {
      return await Promise.resolve(this.#options.store);
    } catch {
      return null;
    }
  }

  /** First write of a new item. Until it is done the item is not sent: nothing leaves that is not kept. */
  async #write(entry: Entry): Promise<void> {
    const store = await this.#storeReady();
    let durable = false;
    if (store) {
      try {
        await store.put(entry.record);
        durable = store.durable;
        this.#options.onStoreChanged?.();
      } catch (error) {
        // Out of space, or the store broke: the picture still goes, from memory, and the person is told.
        if (isQuotaError(error) || store.durable) this.#storageFull = true;
      }
    }
    entry.writing = false;
    if (this.#entries.get(entry.record.id) !== entry) {
      // Removed while it was being written.
      void this.#forget(entry.record.id);
      return;
    }
    this.#patchItem(entry, { durable });
    this.#pump();
  }

  async #persist(entry: Entry): Promise<void> {
    if (entry.writing || !entry.item.durable) return;
    const store = await this.#storeReady();
    if (!store || this.#entries.get(entry.record.id) !== entry) return;
    try {
      await store.put(entry.record);
      this.#options.onStoreChanged?.();
    } catch {
      // The earlier copy stays; at worst a counter or a retarget is redone after a restart.
    }
  }

  async #forget(id: string): Promise<void> {
    const store = await this.#storeReady();
    if (!store) return;
    try {
      await store.delete(id);
      this.#options.onStoreChanged?.();
    } catch {
      // Left in the outbox: sent again at the next start, where `on_duplicate=skip` keeps it from becoming a copy.
    }
  }

  /** Whether an item has to wait for another one: the work it belongs to does not exist yet, or an earlier page is still on its way. */
  #blocked(entry: Entry): boolean {
    const { record } = entry;
    const { target } = record;
    if (target.kind === "page" && !target.artworkId) {
      const creator = target.workItemId ? this.#entries.get(target.workItemId) : undefined;
      // The work it was to join is gone without a trace: nothing to add the page to.
      if (!creator) return true;
      if (creator.record.createdId === null) return true;
    }
    if (target.kind === "work" && target.artistId === null && record.createdId === null && !this.#shareArtist) return true;
    const key = workKey(record);
    for (const other of this.#entries.values()) {
      if (other === entry || other.item.status === "failed") continue;
      if (byAge(other.record, record) >= 0) continue;
      if (workKey(other.record) === key || (target.kind === "page" && target.workItemId === other.record.id)) return true;
    }
    return false;
  }

  #pump(): void {
    if (this.#paused || !this.#state.loaded) return;
    const now = Date.now();
    if (now < this.#pauseUntil) {
      this.#schedule();
      return;
    }
    const waiting = [...this.#entries.values()]
      .filter((entry) => entry.item.status === "queued" && !entry.writing)
      .sort((a, b) => byAge(a.record, b.record));
    for (const entry of waiting) {
      if (this.#running >= this.#concurrency) break;
      if (entry.item.retryAt !== null && entry.item.retryAt > now) continue;
      if (this.#blocked(entry)) continue;
      void this.#run(entry);
    }
    this.#schedule();
  }

  #schedule(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#paused) return;
    const now = Date.now();
    let next = this.#pauseUntil > now ? this.#pauseUntil : Number.POSITIVE_INFINITY;
    for (const entry of this.#entries.values()) {
      const at = entry.item.retryAt;
      if (entry.item.status === "queued" && at !== null && at > now) next = Math.min(next, Math.max(at, this.#pauseUntil));
    }
    if (next === Number.POSITIVE_INFINITY) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#pump();
    }, next - now);
  }

  async #run(entry: Entry): Promise<void> {
    const controller = new AbortController();
    entry.controller = controller;
    this.#running += 1;
    this.#patchItem(entry, { status: "uploading", progress: 0 });
    const id = entry.record.id;
    const onProgress = (fraction: number) => {
      if (this.#entries.get(id) === entry) this.#patchItem(entry, { progress: Math.min(1, Math.max(0, fraction)) });
    };
    try {
      const { detail, created, existed, duplicate } = await this.#deliver(entry, controller.signal, onProgress);
      if (this.#entries.get(id) !== entry) return;
      this.#entries.delete(id);
      this.#gone.add(id);
      const item: UploadItem = {
        ...entry.item,
        status: "done",
        progress: 1,
        error: null,
        retryAt: null,
        resultId: detail.id,
        detail,
        existed,
        duplicate,
      };
      this.#done.push(item);
      if (entry.record.key) this.#doneKeys.set(id, entry.record.key);
      this.#unanswered = 0;
      this.#emit();
      await this.#forget(id);
      this.#options.onLanded?.(item, detail, created);
    } catch (error) {
      if (this.#entries.get(id) !== entry) return;
      const attempts = entry.record.attempts + 1;
      if (isRefusal(error)) {
        entry.record = { ...entry.record, attempts, lastError: errorCode(error), failed: true };
        this.#patchItem(entry, { status: "failed", error, attempts, retryAt: null });
      } else {
        entry.record = { ...entry.record, attempts, lastError: errorCode(error) };
        const retryAt = Date.now() + this.#retryDelayMs(attempts);
        this.#patchItem(entry, { status: "queued", error, attempts, retryAt, progress: 0 });
        if (isUnreachableError(error)) {
          this.#unanswered += 1;
          this.#pauseUntil = Math.max(this.#pauseUntil, Date.now() + this.#retryDelayMs(this.#unanswered));
        }
      }
      void this.#persist(entry);
    } finally {
      entry.controller = null;
      this.#running -= 1;
      this.#pump();
    }
  }

  /** Sends one item: creates the work or adds the page, then names a new work if it has a name waiting. */
  async #deliver(
    entry: Entry,
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
  ): Promise<{ detail: ArtworkDetail; created: boolean; existed: boolean; duplicate: boolean }> {
    const { record } = entry;
    const file = fileOf(record);
    const { target } = record;
    if (target.kind === "page") {
      const artworkId = target.artworkId;
      if (!artworkId) throw new ApiError(0, "unknown");
      const sent = await this.#options.send({
        file,
        target: { kind: "page", artworkId, label: target.label },
        actingId: record.actingId,
        signal,
        onProgress,
      });
      return { detail: sent.detail, created: false, existed: false, duplicate: false };
    }

    let detail: ArtworkDetail | null = null;
    let existed = false;
    let duplicate = false;
    if (record.createdId === null) {
      const artistId = target.artistId ?? this.#shareArtist;
      if (!artistId) throw new ApiError(0, "unknown");
      const sent = await this.#options.send({ file, target: { kind: "work", artistId }, actingId: record.actingId, signal, onProgress });
      detail = sent.detail;
      existed = sent.status === 200;
      duplicate = !existed && sent.detail.duplicate_of.length > 0;
      entry.createdArtist = artistId;
      entry.record = { ...entry.record, createdId: sent.detail.id, target: { ...entry.record.target, artistId } as OutboxTarget };
      // Later pages of this work can go now; written down first, so a restart sends them to it too.
      for (const other of this.#entries.values()) {
        if (other.record.target.kind === "page" && other.record.target.workItemId === record.id) {
          this.#retarget(other, { ...other.record.target, artworkId: sent.detail.id, workItemId: null });
        }
      }
    }
    // The name typed on the capture screen, and an artist changed after the photo was sent.
    for (;;) {
      const current = entry.record.target;
      const createdId = entry.record.createdId;
      if (current.kind !== "work" || !createdId) break;
      const title = current.title.trim();
      const change = {
        ...(title ? { title } : {}),
        ...(current.artistId && current.artistId !== entry.createdArtist ? { artistId: current.artistId } : {}),
      };
      if (Object.keys(change).length === 0) break;
      const seen = entry.version;
      if (!detail || title !== (detail.title ?? "") || change.artistId) {
        void this.#persist(entry);
        detail = await this.#options.patch(createdId, change, record.actingId);
        entry.createdArtist = change.artistId ?? entry.createdArtist;
      }
      if (entry.version === seen) break;
    }
    if (!detail) throw new ApiError(0, "unknown");
    return { detail, created: !existed, existed, duplicate };
  }
}
