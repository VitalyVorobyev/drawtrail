/**
 * The outbox: pictures waiting on this device to be sent to the studio.
 *
 * Every picture is written here before anything is sent, and taken out only after the server has
 * answered that it has it. So a reload, the phone closing the app or the studio being asleep loses
 * nothing: the next start sends what is left. The page and the service worker (pictures shared
 * from another app) write to the same store.
 *
 * Plain IndexedDB, no library. Two object stores: `outbox` holds what is known about each picture
 * (small; read whole to list), `bytes` holds the picture itself as an `ArrayBuffer` under the same
 * ID, read only when it is sent. Bytes are kept as an `ArrayBuffer` rather than a `File` or `Blob`
 * because some WebKit versions lost the contents of stored blobs in home-screen apps.
 *
 * Where IndexedDB cannot be used (some private modes, blocked site data) a store in memory stands
 * in, and says that it does not keep anything (`durable: false`). Uses only what both a page and a
 * worker have.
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

/** What is known about a waiting picture. Its bytes are kept apart (`OutboxStore.bytes`). */
export interface OutboxRecord {
  /** Random, unique on this device. */
  id: string;
  name: string;
  type: string;
  lastModified: number;
  /** Bytes. */
  size: number;
  target: OutboxTarget;
  source: OutboxSource;
  /** Who was acting when it was added, sent as the acting profile. `null`: whoever is acting when it is sent. */
  actingId: string | null;
  /** When it was added (ms since 1970). Sets the order in which items are sent. */
  createdAt: number;
  attempts: number;
  /** The error code of the last attempt, if it failed. */
  lastError: string | null;
  /** Not tried again by itself: the server refused it, kept failing, or it cannot be sent. */
  failed: boolean;
  /** Answers in a row that were the server's own error (500, or a 2xx it could not have meant). */
  serverErrors: number;
  /** The work this item created, once created: a retry then only finishes what is left (the name). */
  createdId: string | null;
  /** Identifies a picked file, to notice the same one picked twice (import). */
  key: string | null;
}

/** A picture to add: what is known about it, and its bytes. */
export interface NewOutboxItem {
  record: OutboxRecord;
  bytes: Blob;
}

/** Changes made together: all of them, or none. */
export interface OutboxChange {
  /** Records to rewrite. Only those still in the outbox: one taken out meanwhile stays out. */
  put?: readonly OutboxRecord[];
  /** Records to take out, with their bytes. */
  delete?: readonly string[];
}

export interface OutboxStore {
  /** Whether what is put here survives the app being closed. */
  readonly durable: boolean;
  /** Everything waiting, oldest first. Without the bytes. */
  list: () => Promise<OutboxRecord[]>;
  /** The bytes of a picture; `null` when there are none. */
  bytes: (id: string) => Promise<Blob | null>;
  /** Adds pictures, all in one go. Rejects when the device is out of space, or the bytes cannot be read. */
  add: (items: readonly NewOutboxItem[]) => Promise<void>;
  /** Rewrites and takes out records in one go. */
  apply: (change: OutboxChange) => Promise<void>;
}

export function byAge(a: OutboxRecord, b: OutboxRecord): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Whether an error means the device has no room left for the picture. */
export function isQuotaError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "QuotaExceededError";
}

function copyRecord(record: OutboxRecord): OutboxRecord {
  return { ...record, target: { ...record.target } };
}

/** A store that lives as long as the page. The stand-in where IndexedDB is not available, and for tests. */
export class MemoryOutboxStore implements OutboxStore {
  readonly durable: boolean;
  readonly records = new Map<string, OutboxRecord>();
  readonly data = new Map<string, Blob>();

  constructor(durable = false) {
    this.durable = durable;
  }

  list = (): Promise<OutboxRecord[]> => Promise.resolve([...this.records.values()].map(copyRecord).sort(byAge));

  bytes = (id: string): Promise<Blob | null> => Promise.resolve(this.data.get(id) ?? null);

  add = (items: readonly NewOutboxItem[]): Promise<void> => {
    for (const { record, bytes } of items) {
      this.records.set(record.id, copyRecord(record));
      this.data.set(record.id, bytes);
    }
    return Promise.resolve();
  };

  apply = (change: OutboxChange): Promise<void> => {
    for (const record of change.put ?? []) if (this.records.has(record.id)) this.records.set(record.id, copyRecord(record));
    for (const id of change.delete ?? []) {
      this.records.delete(id);
      this.data.delete(id);
    }
    return Promise.resolve();
  };
}

export const OUTBOX_DB = "drawtrail";
/** 1: records with their blob inside. 2: records, and bytes as `ArrayBuffer` in a store of their own. */
const OUTBOX_DB_VERSION = 2;
const RECORDS = "outbox";
const BYTES = "bytes";
/** An open that neither succeeds nor fails in this time (another tab holds an old version, a stuck database) is given up. */
export const OPEN_TIMEOUT_MS = 5000;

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

/** Version 1 kept the blob inside the record: move it to the bytes store, as it is (it cannot be read during an upgrade). */
function upgrade(db: IDBDatabase, transaction: IDBTransaction, oldVersion: number): void {
  if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: "id" });
  if (!db.objectStoreNames.contains(BYTES)) db.createObjectStore(BYTES);
  if (oldVersion !== 1) return;
  const records = transaction.objectStore(RECORDS);
  const bytes = transaction.objectStore(BYTES);
  const cursorRequest = records.openCursor();
  cursorRequest.addEventListener("success", () => {
    const cursor = cursorRequest.result;
    if (!cursor) return;
    const { blob, ...rest } = cursor.value as OutboxRecord & { blob?: unknown };
    if (blob instanceof Blob) bytes.put(blob, rest.id);
    cursor.update({ ...rest, size: blob instanceof Blob ? blob.size : 0, serverErrors: rest.serverErrors ?? 0 });
    cursor.continue();
  });
}

/** Opens the database, upgrading it if needed. Rejects on refusal, and on no answer in `timeoutMs`. */
function openDatabase(factory: IDBFactory, timeoutMs: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      reject(new DOMException("IndexedDB did not open", "TimeoutError"));
    }, timeoutMs);
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(OUTBOX_DB, OUTBOX_DB_VERSION);
    } catch (error) {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error("IndexedDB refused"));
      return;
    }
    request.addEventListener("upgradeneeded", (event) => {
      if (request.transaction) upgrade(request.result, request.transaction, event.oldVersion);
    });
    // "blocked": an older connection elsewhere has not closed yet. Wait for it, up to the timeout.
    request.addEventListener("success", () => {
      clearTimeout(timer);
      if (settled) {
        // Too late: whoever asked has moved on.
        request.result.close();
        return;
      }
      settled = true;
      resolve(request.result);
    });
    request.addEventListener("error", () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(request.error ?? new Error("IndexedDB refused"));
    });
  });
}

/** An error after which the same operation on a fresh connection may work (the connection was closed or lost). */
function worthReopening(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("name" in error)) return true;
  return error.name !== "QuotaExceededError" && error.name !== "DataCloneError" && error.name !== "NotReadableError";
}

class IndexedDbOutboxStore implements OutboxStore {
  readonly durable = true;
  readonly #factory: IDBFactory;
  readonly #timeoutMs: number;
  #db: Promise<IDBDatabase> | null = null;

  constructor(factory: IDBFactory, timeoutMs: number) {
    this.#factory = factory;
    this.#timeoutMs = timeoutMs;
  }

  /** The open connection, opening one if there is none (first use, or the last one was closed or lost). */
  #connection(): Promise<IDBDatabase> {
    if (!this.#db) {
      const opening = openDatabase(this.#factory, this.#timeoutMs).then((db) => {
        const drop = () => {
          if (this.#db === opening) this.#db = null;
        };
        // Another tab with a newer version asks to upgrade: step aside rather than block it, and open again when needed.
        db.addEventListener("versionchange", () => {
          db.close();
          drop();
        });
        // Closed by the browser (iOS: "Connection to Indexed Database server lost").
        db.addEventListener("close", drop);
        return db;
      });
      opening.catch(() => {
        if (this.#db === opening) this.#db = null;
      });
      this.#db = opening;
    }
    return this.#db;
  }

  /** Runs `operation` on the connection; once more on a fresh one if the connection was the problem. */
  async #run<T>(operation: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await this.#connection();
    try {
      return await operation(db);
    } catch (error) {
      if (!worthReopening(error)) throw error;
      if (this.#db) {
        const stale = this.#db;
        this.#db = null;
        void stale.then((old) => old.close()).catch(() => {});
      }
      return operation(await this.#connection());
    }
  }

  list = (): Promise<OutboxRecord[]> =>
    this.#run(async (db) => {
      const transaction = db.transaction(RECORDS, "readonly");
      const records = await requestResult(transaction.objectStore(RECORDS).getAll() as IDBRequest<OutboxRecord[]>);
      return records.sort(byAge);
    });

  bytes = (id: string): Promise<Blob | null> =>
    this.#run(async (db) => {
      const transaction = db.transaction(BYTES, "readonly");
      const value: unknown = await requestResult(transaction.objectStore(BYTES).get(id));
      if (value instanceof ArrayBuffer) return new Blob([value]);
      // Moved from version 1 as it was.
      if (value instanceof Blob) return value;
      return null;
    });

  add = async (items: readonly NewOutboxItem[]): Promise<void> => {
    // Read before the transaction: a transaction ends by itself when it waits on anything else.
    const buffers = await Promise.all(items.map(({ bytes }) => bytes.arrayBuffer()));
    await this.#run((db) => {
      const transaction = db.transaction([RECORDS, BYTES], "readwrite");
      const done = committed(transaction);
      items.forEach(({ record }, index) => {
        transaction.objectStore(RECORDS).put(record);
        transaction.objectStore(BYTES).put(buffers[index], record.id);
      });
      return done;
    });
  };

  apply = (change: OutboxChange): Promise<void> =>
    this.#run((db) => {
      const transaction = db.transaction([RECORDS, BYTES], "readwrite");
      const done = committed(transaction);
      const records = transaction.objectStore(RECORDS);
      for (const record of change.put ?? []) {
        // Only if it is still there: a record another tab took out meanwhile is not brought back.
        const current = records.getKey(record.id);
        current.addEventListener("success", () => {
          if (current.result !== undefined) records.put(record);
        });
      }
      for (const id of change.delete ?? []) {
        records.delete(id);
        transaction.objectStore(BYTES).delete(id);
      }
      return done;
    });
}

/**
 * Opens the outbox in IndexedDB. Rejects where IndexedDB is missing, refuses (private mode,
 * blocked site data) or does not answer within `timeoutMs`.
 */
export async function openIndexedDbOutbox(
  factory: IDBFactory | undefined = globalThis.indexedDB,
  timeoutMs = OPEN_TIMEOUT_MS,
): Promise<OutboxStore> {
  if (!factory) throw new Error("IndexedDB is not available");
  const store = new IndexedDbOutboxStore(factory, timeoutMs);
  // A list proves the store can be read; some browsers open and then fail on first use.
  await store.list();
  return store;
}

/** The outbox of this device: IndexedDB if it works, else memory (`durable: false`). Never rejects. */
export async function openOutbox(factory?: IDBFactory, timeoutMs?: number): Promise<OutboxStore> {
  try {
    return await openIndexedDbOutbox(factory, timeoutMs);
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
