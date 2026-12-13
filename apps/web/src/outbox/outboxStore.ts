/**
 * The outbox: pictures waiting on this device to be sent to the studio.
 *
 * Every picture is written here before anything is sent, and taken out only after the server has
 * answered that it has it. So a reload, the phone closing the app or the studio being asleep loses
 * nothing: the next start sends what is left. The page and the service worker (pictures shared
 * from another app) write to the same store.
 *
 * Plain IndexedDB, no library. Where IndexedDB cannot be used (some private modes, blocked site
 * data) a store in memory stands in, and says that it does not keep anything (`durable: false`).
 * Uses only what both a page and a worker have.
 */

/** A new work for an artist. `artistId` is `null` for a share, until the app assigns this device's artist. */
export interface WorkTarget {
  kind: "work";
  artistId: string | null;
  /** A name given on the capture screen; sent once the work exists. Empty for none. */
  title: string;
}

/**
 * A page at the end of a work. The work is either known (`artworkId`) or is being created by
 * another item of the outbox (`workItemId`): the later pages of a capture whose first photo has
 * not reached the studio yet.
 */
export interface PageTarget {
  kind: "page";
  artworkId: string | null;
  workItemId: string | null;
  label: string | null;
}

export type OutboxTarget = WorkTarget | PageTarget;

/** Where a picture came from; decides which list shows it. */
export type OutboxSource = "capture" | "import" | "share" | "pages";

export interface OutboxRecord {
  /** Random, unique on this device. */
  id: string;
  /** The picture's bytes, exactly as picked. */
  blob: Blob;
  name: string;
  type: string;
  lastModified: number;
  target: OutboxTarget;
  source: OutboxSource;
  /** Who was acting when it was added, sent as the acting profile. `null`: whoever is acting when it is sent. */
  actingId: string | null;
  /** When it was added (ms since 1970). Sets the order in which items are sent. */
  createdAt: number;
  attempts: number;
  /** The error code of the last attempt, if it failed. */
  lastError: string | null;
  /** The server refused it (4xx): not tried again by itself. */
  failed: boolean;
  /** The work this item created, once created: a retry then only finishes what is left (the name). */
  createdId: string | null;
  /** Identifies a picked file, to notice the same one picked twice (import). */
  key: string | null;
}

export interface OutboxStore {
  /** Whether what is put here survives the app being closed. */
  readonly durable: boolean;
  /** Everything waiting, oldest first. */
  list: () => Promise<OutboxRecord[]>;
  /** Adds or replaces a record. Rejects when the device is out of space. */
  put: (record: OutboxRecord) => Promise<void>;
  delete: (id: string) => Promise<void>;
}

export function byAge(a: OutboxRecord, b: OutboxRecord): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Whether an error means the device has no room left for the picture. */
export function isQuotaError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "QuotaExceededError";
}

/** A store that lives as long as the page. The stand-in where IndexedDB is not available, and for tests. */
export class MemoryOutboxStore implements OutboxStore {
  readonly durable: boolean;
  readonly records = new Map<string, OutboxRecord>();

  constructor(durable = false) {
    this.durable = durable;
  }

  list = (): Promise<OutboxRecord[]> => Promise.resolve([...this.records.values()].sort(byAge));

  put = (record: OutboxRecord): Promise<void> => {
    this.records.set(record.id, { ...record, target: { ...record.target } });
    return Promise.resolve();
  };

  delete = (id: string): Promise<void> => {
    this.records.delete(id);
    return Promise.resolve();
  };
}

export const OUTBOX_DB = "drawtrail";
const OUTBOX_DB_VERSION = 1;
const OUTBOX_STORE = "outbox";

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error ?? new Error("IndexedDB request failed")));
  });
}

/** Resolves when a write transaction is on disk; rejects with its error (a full disk among them). */
function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("error", () => reject(transaction.error ?? new Error("IndexedDB transaction failed")));
    transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("IndexedDB transaction aborted")));
  });
}

class IndexedDbOutboxStore implements OutboxStore {
  readonly durable = true;
  readonly #db: IDBDatabase;

  constructor(db: IDBDatabase) {
    this.#db = db;
  }

  list = async (): Promise<OutboxRecord[]> => {
    const transaction = this.#db.transaction(OUTBOX_STORE, "readonly");
    const records = await requestResult(transaction.objectStore(OUTBOX_STORE).getAll() as IDBRequest<OutboxRecord[]>);
    return records.sort(byAge);
  };

  put = (record: OutboxRecord): Promise<void> => {
    const transaction = this.#db.transaction(OUTBOX_STORE, "readwrite");
    const done = committed(transaction);
    transaction.objectStore(OUTBOX_STORE).put(record);
    return done;
  };

  delete = (id: string): Promise<void> => {
    const transaction = this.#db.transaction(OUTBOX_STORE, "readwrite");
    const done = committed(transaction);
    transaction.objectStore(OUTBOX_STORE).delete(id);
    return done;
  };
}

/** Opens the outbox in IndexedDB. Rejects where IndexedDB is missing or refuses (private mode, blocked site data). */
export async function openIndexedDbOutbox(factory: IDBFactory | undefined = globalThis.indexedDB): Promise<OutboxStore> {
  if (!factory) throw new Error("IndexedDB is not available");
  const request = factory.open(OUTBOX_DB, OUTBOX_DB_VERSION);
  request.addEventListener("upgradeneeded", () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
  });
  const db = await requestResult(request);
  // Another tab with a newer version asks to upgrade: step aside rather than block it.
  db.addEventListener("versionchange", () => db.close());
  // A list proves the store can be read; some browsers open and then fail on first use.
  const store = new IndexedDbOutboxStore(db);
  await store.list();
  return store;
}

/** The outbox of this device: IndexedDB if it works, else memory (`durable: false`). Never rejects. */
export async function openOutbox(factory?: IDBFactory): Promise<OutboxStore> {
  try {
    return await openIndexedDbOutbox(factory);
  } catch {
    return new MemoryOutboxStore(false);
  }
}

/** A random ID for a new record. */
export function newRecordId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Tells other tabs of the app (and the page, from the service worker) that the outbox changed. */
export const OUTBOX_CHANNEL = "drawtrail-outbox";

/** `from` names the sender, so a tab can ignore its own news. */
export function announceOutboxChange(from = "worker"): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(OUTBOX_CHANNEL);
    channel.postMessage({ from });
    channel.close();
  } catch {
    // Nobody to tell.
  }
}
