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
}

export type UploadFn<Result> = (file: File, artistId: string, onProgress: (fraction: number) => void) => Promise<Result>;

export interface UploadQueueOptions<Result> {
  upload: UploadFn<Result>;
  /** How many uploads run at once. Defaults to 3. */
  concurrency?: number;
  /** Called as each file completes. */
  onUploaded?: (result: Result, item: UploadItem) => void;
}

export interface UploadCounts {
  total: number;
  done: number;
  failed: number;
  /** Queued or uploading. */
  active: number;
}

export function countUploads(items: readonly UploadItem[]): UploadCounts {
  const counts: UploadCounts = { total: items.length, done: 0, failed: 0, active: 0 };
  for (const item of items) {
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

  add(files: Iterable<File>, artistId: string): void {
    const added: UploadItem[] = [];
    for (const file of files) {
      const id = this.#nextId;
      this.#nextId += 1;
      this.#files.set(id, file);
      added.push({ id, name: file.name, size: file.size, artistId, status: "queued", progress: 0, error: null });
    }
    if (added.length === 0) return;
    this.#set([...this.#items, ...added]);
    this.#pump();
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
      if (!kept.includes(item)) this.#files.delete(item.id);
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
      this.#patch(id, { status: "done", progress: 1 });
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
