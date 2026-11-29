import { createContext, use } from "react";

import type { UploadItem } from "./uploadQueue";

export interface ImportContextValue {
  /** Everything added in this session and not cleared, oldest first. */
  items: readonly UploadItem[];
  /** Whose works the next files become. Starts as the acting profile. */
  artistId: string;
  setArtistId: (id: string) => void;
  /** Queue files for upload. */
  addFiles: (files: readonly File[]) => void;
  retry: (id: number) => void;
  clearFinished: () => void;
  /** Moves the copies that duplicate earlier works to the trash: one item, or every flagged one. */
  removeCopies: (id?: number) => void;
  openSheet: () => void;
}

export const ImportContext = createContext<ImportContextValue | null>(null);

export function useImport(): ImportContextValue {
  const value = use(ImportContext);
  if (!value) throw new Error("useImport must be used inside <ImportProvider>.");
  return value;
}
