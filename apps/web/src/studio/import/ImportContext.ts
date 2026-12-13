import { createContext, use } from "react";

import type { UploadItem } from "../../outbox/uploadQueue";

export interface ImportContextValue {
  /** Picked and shared pictures added in this session and not cleared, and those left in the outbox from before. Oldest first. */
  items: readonly UploadItem[];
  /** Whose works the next files become. Starts as this device's artist. */
  artistId: string;
  setArtistId: (id: string) => void;
  /** Queue files for upload. */
  addFiles: (files: readonly File[]) => void;
  retry: (id: string) => void;
  /** Takes a picture that has not reached the studio out of the outbox. */
  remove: (id: string) => void;
  clearFinished: () => void;
  /** Moves the copies that duplicate earlier works to the trash: one item, or every flagged one. */
  removeCopies: (id?: string) => void;
  openSheet: () => void;
}

export const ImportContext = createContext<ImportContextValue | null>(null);

export function useImport(): ImportContextValue {
  const value = use(ImportContext);
  if (!value) throw new Error("useImport must be used inside <ImportProvider>.");
  return value;
}
