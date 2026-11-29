/** What counts as a picture when importing, and how dropped folders are read. No React. */

/** What the picker offers. On phones and tablets `image/*` adds "take a photo" beside the library. */
export const IMPORT_ACCEPT = "image/*,.heic,.heif";

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "tif", "tiff", "bmp", "avif"]);

/** Whether a file from a folder is worth sending: by type when the browser knows it, else by extension. */
export function looksLikeImage(file: { name: string; type: string }): boolean {
  if (file.type.startsWith("image/")) return true;
  const extension = file.name.includes(".") ? (file.name.split(".").pop()?.toLowerCase() ?? "") : "";
  return IMAGE_EXTENSIONS.has(extension);
}

/** Hidden and system files that come along with a folder. */
export function isClutter(name: string): boolean {
  return name.startsWith(".") || name === "Thumbs.db" || name === "desktop.ini";
}

/** The pictures of a folder's files, in a steady order (by path, numbers in their natural order). */
export function picturesOf(files: readonly File[]): File[] {
  const path = (file: File) => file.webkitRelativePath || file.name;
  return files
    .filter((file) => !isClutter(file.name) && looksLikeImage(file))
    .sort((a, b) => path(a).localeCompare(path(b), undefined, { numeric: true }));
}

/** Identifies a picked file well enough to notice the same one being added twice in a session. */
export function fileKey(file: { name: string; size: number; lastModified: number }): string {
  return `${file.name}\n${file.size}\n${file.lastModified}`;
}

function entryFile(entry: FileSystemFileEntry): Promise<File | null> {
  return new Promise((resolve) => entry.file(resolve, () => resolve(null)));
}

async function entryChildren(entry: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = entry.createReader();
  const all: FileSystemEntry[] = [];
  // A reader hands out its entries in batches and signals the end with an empty one.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

async function walk(entry: FileSystemEntry, into: File[]): Promise<void> {
  if (entry.isFile) {
    const file = await entryFile(entry as FileSystemFileEntry);
    if (file) into.push(file);
  } else if (entry.isDirectory) {
    const children = await entryChildren(entry as FileSystemDirectoryEntry);
    children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const child of children) await walk(child, into);
  }
}

/**
 * The files of a drop. Where the browser can open dropped folders (`webkitGetAsEntry`), they are
 * read all the way down and only their pictures are kept; files dropped directly come as they are,
 * so a wrong file still gets its own "not a picture" answer from the server.
 */
export async function filesFromDrop(transfer: DataTransfer | null): Promise<File[]> {
  if (!transfer) return [];
  const entries: FileSystemEntry[] = [];
  // Entries must be taken synchronously: the transfer's items are gone after the first await.
  for (const item of Array.from(transfer.items)) {
    const entry = item.kind === "file" && typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
    if (entry) entries.push(entry);
  }
  if (!entries.some((entry) => entry.isDirectory)) return Array.from(transfer.files);

  const files: File[] = [];
  for (const entry of entries) {
    if (entry.isDirectory) {
      const inside: File[] = [];
      await walk(entry, inside);
      files.push(...inside.filter((file) => !isClutter(file.name) && looksLikeImage(file)));
    } else {
      const file = await entryFile(entry as FileSystemFileEntry);
      if (file) files.push(file);
    }
  }
  return files;
}
