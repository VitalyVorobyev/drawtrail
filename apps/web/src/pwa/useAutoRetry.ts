import { useEffect, useRef } from "react";

import { retryDelaySeconds } from "./reachability";

/**
 * While `failing`, calls `retry` again by itself: after growing pauses, and at once when the
 * device gets a network back or the app returns to the front. Stops as soon as `failing` ends.
 */
export function useAutoRetry(failing: boolean, retry: () => void): void {
  const latest = useRef(retry);
  useEffect(() => {
    latest.current = retry;
  });

  useEffect(() => {
    if (!failing) return;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          attempt += 1;
          // A hidden app does not knock on the server; it tries when it is looked at again.
          if (document.visibilityState === "visible") latest.current();
          schedule();
        },
        retryDelaySeconds(attempt) * 1000,
      );
    };
    const now = () => {
      if (document.visibilityState === "visible") latest.current();
    };
    schedule();
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", now);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", now);
    };
  }, [failing]);
}
