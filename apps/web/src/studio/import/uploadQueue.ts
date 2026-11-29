/**
 * The import queue: uploads files a few at a time, tracks each one separately, and never lets
 * one failure stop the rest. No React and no network here: the upload itself is injected.
 */

export type UploadStatus = "queued" | "uploading" | "done" | "failed";

export interface UploadItem {
  id: number;
  /** File name as picked. Shown in the list; never used as a path. */
  name: string;
  size: number;
  artistId: string;
  status: UploadStatus;
  /** 0 to 1. */
  progress: number;
  /** Whatever the upload rejected with, for the error catalogue. */
  error: unknown;
  /** The server already had these exact bytes in another work. The new work is kept: nothing is merged by itself. */
  duplicate: boolean;
  /** ID of what the upload created, once done. */
  resultId: string | null;
  /** The duplicate copy this upload made was moved to the trash from the list. */
  copyRemoved: boolean;
}

export type UploadFn<Result> = (file: File, artistId: string, onProgress: (fraction: number) => void) => Promise<Result>;

export interface UploadQueueOptions<Result> {
  upload: UploadFn<Result>;
  /** How many uploads run at once. Defaults to 3. */
  concurrency?: number;
  /** Called as each file completes. */
  onUploaded?: (result: Result, item: UploadItem) => void;
  /** Reads from a result what the list shows about it. */
  inspect?: (result: Result) => { id: string; duplicate: boolean };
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
}

export function countUploads(items: readonly UploadItem[]): UploadCounts {
  const counts: UploadCounts = { total: items.length, done: 0, failed: 0, active: 0, duplicates: 0 };
  for (const item of items) {
    if (item.duplicate && !item.copyRemoved) counts.duplicates += 1;
    if (item.status === "done") counts.done += 1;
    else if (item.status === "failed") counts.failed += 1;
    else counts.active += 1;
  }
  return counts;
}

export class UploadQueue<Result> {
  readonly #options: UploadQueueOptions<Result>;
  readonly #concurrency: number;
  readonly #files = new Map<number, File>();
  readonly #keys = new Map<number, string>();
  readonly #listeners = new Set<() => void>();
  #items: readonly UploadItem[] = [];
  #running = 0;
  #nextId = 1;

  constructor(options: UploadQueueOptions<Result>) {
    this.#options = options;
    this.#concurrency = Math.max(1, options.concurrency ?? 3);
  }

  /** The current items, oldest first. A new array whenever anything changes. */
  getSnapshot = (): readonly UploadItem[] => this.#items;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * Queues files. A file that is already in the list (waiting, on its way or done) is not sent a
   * second time, so choosing the same folder again after an interruption only adds what is
   * missing; one that failed before is tried again. Returns how many were skipped.
   */
  add(files: Iterable<File>, artistId: string): number {
    const added: UploadItem[] = [];
    const retried: number[] = [];
    let skipped = 0;
    const known = new Map<string, UploadItem>();
    for (const item of this.#items) {
      const key = this.#keys.get(item.id);
      if (key !== undefined) known.set(key, item);
    }
    for (const file of files) {
      const key = this.#options.keyOf?.(file);
      const existing = key === undefined ? undefined : known.get(key);
      if (existing) {
        if (existing.status === "failed") retried.push(existing.id);
        skipped += 1;
        continue;
      }
      const id = this.#nextId;
      this.#nextId += 1;
      this.#files.set(id, file);
      const item: UploadItem = {
        id,
        name: file.name,
        size: file.size,
        artistId,
        status: "queued",
        progress: 0,
        error: null,
        duplicate: false,
        resultId: null,
        copyRemoved: false,
      };
      if (key !== undefined) {
        this.#keys.set(id, key);
        known.set(key, item);
      }
      added.push(item);
    }
    if (added.length > 0) this.#set([...this.#items, ...added]);
    for (const id of retried) this.retry(id);
    this.#pump();
    return skipped;
  }

  /** Records that the duplicate copy an upload made was taken off the wall again. */
  markCopyRemoved(id: number): void {
    this.#patch(id, { copyRemoved: true });
  }

  /** Queues a failed item again. */
  retry(id: number): void {
    const item = this.#items.find((candidate) => candidate.id === id);
    if (item?.status !== "failed" || !this.#files.has(id)) return;
    this.#patch(id, { status: "queued", progress: 0, error: null });
    this.#pump();
  }

  /** Drops finished and failed items from the list; queued and uploading ones stay. */
  clearFinished(): void {
    const kept = this.#items.filter((item) => item.status === "queued" || item.status === "uploading");
    for (const item of this.#items) {
      if (!kept.includes(item)) {
        this.#files.delete(item.id);
        this.#keys.delete(item.id);
      }
    }
    this.#set(kept);
  }

  #set(items: readonly UploadItem[]): void {
    this.#items = items;
    for (const listener of this.#listeners) listener();
  }

  #patch(id: number, patch: Partial<UploadItem>): void {
    this.#set(this.#items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  #pump(): void {
    while (this.#running < this.#concurrency) {
      const next = this.#items.find((item) => item.status === "queued");
      const file = next && this.#files.get(next.id);
      if (!next || !file) return;
      this.#running += 1;
      this.#patch(next.id, { status: "uploading", progress: 0 });
      void this.#run(next.id, file, next.artistId);
    }
  }

  async #run(id: number, file: File, artistId: string): Promise<void> {
    try {
      const result = await this.#options.upload(file, artistId, (fraction) => {
        this.#patch(id, { progress: Math.min(1, Math.max(0, fraction)) });
      });
      this.#files.delete(id);
      const seen = this.#options.inspect?.(result);
      this.#patch(id, { status: "done", progress: 1, duplicate: seen?.duplicate ?? false, resultId: seen?.id ?? null });
      const item = this.#items.find((candidate) => candidate.id === id);
      if (item) this.#options.onUploaded?.(result, item);
    } catch (error) {
      this.#patch(id, { status: "failed", error });
    } finally {
      this.#running -= 1;
      this.#pump();
    }
  }
}
