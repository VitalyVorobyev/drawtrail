/** Which outbox the app opens. One per page; tests put a store of their own in its place. */
import { openOutbox } from "./outboxStore";
import type { OutboxStore } from "./outboxStore";

let opener: () => Promise<OutboxStore> = () => openOutbox();

export function openDeviceOutbox(): Promise<OutboxStore> {
  return opener();
}

/** Replaces how the outbox is opened; returns a function that puts the default back. */
export function setOutboxOpener(open: () => Promise<OutboxStore>): () => void {
  opener = open;
  return () => {
    opener = () => openOutbox();
  };
}
