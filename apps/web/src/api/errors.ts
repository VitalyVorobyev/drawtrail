import { isMessageKey, t } from "../messages";
import type { MessageKey } from "../messages";

/** Codes the client itself produces, next to the server's. */
export const NETWORK_ERROR = "network";
export const CANCELLED = "cancelled";
/** An upload that stopped moving and was given up on. */
export const TIMEOUT = "timeout";
/** A success whose answer was not the work it should be: tried again (safely, with `on_duplicate=skip`). */
export const BAD_ANSWER = "bad_answer";
/** A waiting picture whose bytes this device can no longer read. */
export const UNREADABLE = "unreadable";
/** A later page of a work whose first picture is gone from this device without reaching the studio. */
export const ORPHANED = "orphaned";
/** An authentication proxy in front of the server (Cloudflare Access) needs a fresh sign-in. */
export const AUTH_REQUIRED = "auth_required";

/** A failed API call: the server's stable `code` (ADR 0011), never prose. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field: string | null;

  constructor(status: number, code: string, field: string | null = null) {
    super(`API error ${status}: ${code}${field ? ` (${field})` : ""}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

/** Reads an error body leniently: a proxy or a crash may answer with something else. */
export function errorFromBody(status: number, body: unknown): ApiError {
  if (typeof body === "object" && body !== null && "code" in body && typeof body.code === "string") {
    const field = "field" in body && typeof body.field === "string" ? body.field : null;
    return new ApiError(status, body.code, field);
  }
  if (status === 401) return new ApiError(status, AUTH_REQUIRED);
  return new ApiError(status, status === 413 ? "payload_too_large" : "unknown");
}

/**
 * The catalogue key for an error: the most specific of `error.<code>.<field>`, `error.<code>`,
 * and `error.unknown`.
 */
export function errorMessageKey(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    const specific = `error.${error.code}.${error.field ?? ""}`;
    if (isMessageKey(specific)) return specific;
    const general = `error.${error.code}`;
    if (isMessageKey(general)) return general;
  }
  return "error.unknown";
}

/** What to tell the person when `error` happened. */
export function errorMessage(error: unknown): string {
  return t(errorMessageKey(error));
}
