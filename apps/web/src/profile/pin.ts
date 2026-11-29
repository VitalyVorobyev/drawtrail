/** PIN rules and the steps of setting one. Pure; the server has the last word (`PUT /profiles/{id}/pin`). */
import { ApiError } from "../api/errors";
import type { MessageKey } from "../messages";

export const PIN_MIN = 4;
export const PIN_MAX = 8;

/** 4 to 8 digits, as the server accepts. */
export function isValidPin(pin: string): boolean {
  return /^\d+$/.test(pin) && pin.length >= PIN_MIN && pin.length <= PIN_MAX;
}

/** What went wrong with a PIN, as the pad should say it; `null` when the error is about something else. */
export function pinProblemKey(error: unknown): MessageKey | null {
  if (!(error instanceof ApiError)) return null;
  switch (error.code) {
    case "pin_incorrect":
      return "pin.problem.incorrect";
    case "pin_required":
      return "pin.problem.required";
    case "adult_required":
      return "pin.problem.adultRequired";
    case "pin_not_set":
      return "pin.problem.notSet";
    case "invalid_request":
      return error.field === "pin" || error.field === "current_pin" ? "pin.problem.invalid" : null;
    default:
      return null;
  }
}

/** Whether the server wants the PIN in force before it will act. */
export function needsPin(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "pin_required" || error.code === "pin_incorrect");
}

export type PinChangeStep = "current" | "new" | "repeat";

export interface PinChangeState {
  step: PinChangeStep;
  /** The PIN in force, once entered; `null` when there is none. */
  current: string | null;
  /** The new PIN, waiting to be typed a second time. */
  next: string | null;
  /** The second typing did not match the first. */
  mismatch: boolean;
}

/** Setting a PIN where there is none starts at the new PIN; changing one starts by asking for the old. */
export function startPinChange(hasPin: boolean): PinChangeState {
  return { step: hasPin ? "current" : "new", current: null, next: null, mismatch: false };
}

export interface PinChangeRequest {
  current_pin: string | null;
  pin: string;
}

/**
 * Takes one entry of the pad. Returns the next state and, once the new PIN was typed twice the
 * same, the request to send. A mismatch goes back to choosing the new PIN.
 */
export function enterPin(state: PinChangeState, entry: string): { state: PinChangeState; request: PinChangeRequest | null } {
  switch (state.step) {
    case "current":
      return { state: { ...state, step: "new", current: entry, mismatch: false }, request: null };
    case "new":
      return { state: { ...state, step: "repeat", next: entry, mismatch: false }, request: null };
    case "repeat":
      if (entry !== state.next) return { state: { ...state, step: "new", next: null, mismatch: true }, request: null };
      return { state, request: { current_pin: state.current, pin: entry } };
  }
}

/** After the server refused the PIN in force: ask for it again, keep nothing. */
export function restartPinChange(): PinChangeState {
  return { step: "current", current: null, next: null, mismatch: false };
}
