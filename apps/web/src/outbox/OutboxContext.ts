import { createContext, use } from "react";

import type { OutboxState, UploadQueue } from "./uploadQueue";

export interface OutboxContextValue {
  /** The one upload engine of the app. */
  engine: UploadQueue;
  state: OutboxState;
  /** Opens the list of what waits to be sent. */
  openList: () => void;
}

export const OutboxContext = createContext<OutboxContextValue | null>(null);

export function useOutbox(): OutboxContextValue {
  const value = use(OutboxContext);
  if (!value) throw new Error("useOutbox must be used inside <OutboxProvider>.");
  return value;
}
