/**
 * The Mac that keeps a read-only copy of the library (ADR 0012) serves it on its own loopback
 * address. When the studio at home is asleep, a desktop browser on that Mac can still browse the
 * copy there. No React here.
 */
import { detectPlatform } from "./installHint";
import type { NavigatorFacts } from "./installHint";

/** Where a copy installed as a service listens on its own machine (scripts/install.sh). */
export const LOCAL_COPY_URL = "http://127.0.0.1:4780";

export function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || hostname === "::1" || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

export interface LocalCopyFacts {
  hostname: string;
  navigator: NavigatorFacts;
  /** A touch screen is the main pointer: a phone or a tablet. */
  coarsePointer: boolean;
}

/** Offer the copy on this machine: on a desktop only, and not when this page already comes from it. */
export function offerLocalCopy({ hostname, navigator, coarsePointer }: LocalCopyFacts): boolean {
  return detectPlatform(navigator) === "other" && !coarsePointer && !isLoopbackHost(hostname);
}

/** The same, from the running page. */
export function offerLocalCopyHere(): boolean {
  return offerLocalCopy({
    hostname: window.location.hostname,
    navigator,
    coarsePointer: typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches,
  });
}
