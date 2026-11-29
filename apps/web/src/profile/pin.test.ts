import { describe, expect, test } from "vitest";

import { ApiError, errorMessageKey } from "../api/errors";
import { enterPin, isValidPin, needsPin, pinProblemKey, restartPinChange, startPinChange } from "./pin";

test("a PIN is 4 to 8 digits", () => {
  expect(isValidPin("1234")).toBe(true);
  expect(isValidPin("12345678")).toBe(true);
  expect(isValidPin("123")).toBe(false);
  expect(isValidPin("123456789")).toBe(false);
  expect(isValidPin("12a4")).toBe(false);
  expect(isValidPin("")).toBe(false);
});

describe("setting a PIN", () => {
  test("without one in force: choose, repeat, send", () => {
    let flow = enterPin(startPinChange(false), "2468");
    expect(flow.state.step).toBe("repeat");
    expect(flow.request).toBeNull();
    flow = enterPin(flow.state, "2468");
    expect(flow.request).toEqual({ current_pin: null, pin: "2468" });
  });

  test("with one in force: the old PIN is asked first and sent along", () => {
    let flow = enterPin(startPinChange(true), "1111");
    expect(flow.state.step).toBe("new");
    flow = enterPin(flow.state, "2222");
    flow = enterPin(flow.state, "2222");
    expect(flow.request).toEqual({ current_pin: "1111", pin: "2222" });
  });

  test("a second typing that differs sends nothing and starts the new PIN again, keeping the old one", () => {
    let flow = enterPin(startPinChange(true), "1111");
    flow = enterPin(flow.state, "2222");
    flow = enterPin(flow.state, "2223");
    expect(flow.request).toBeNull();
    expect(flow.state).toEqual({ step: "new", current: "1111", next: null, mismatch: true });
    flow = enterPin(flow.state, "3333");
    expect(flow.state.mismatch).toBe(false);
    flow = enterPin(flow.state, "3333");
    expect(flow.request).toEqual({ current_pin: "1111", pin: "3333" });
  });

  test("after the server refused the old PIN the flow starts from it again", () => {
    expect(restartPinChange()).toEqual({ step: "current", current: null, next: null, mismatch: false });
  });
});

describe("error codes", () => {
  test("each PIN refusal has its own words on the pad", () => {
    expect(pinProblemKey(new ApiError(403, "pin_incorrect"))).toBe("pin.problem.incorrect");
    expect(pinProblemKey(new ApiError(403, "pin_required"))).toBe("pin.problem.required");
    expect(pinProblemKey(new ApiError(403, "adult_required"))).toBe("pin.problem.adultRequired");
    expect(pinProblemKey(new ApiError(409, "pin_not_set"))).toBe("pin.problem.notSet");
    expect(pinProblemKey(new ApiError(400, "invalid_request", "pin"))).toBe("pin.problem.invalid");
  });

  test("other failures are not PIN problems", () => {
    expect(pinProblemKey(new ApiError(400, "invalid_request", "display_name"))).toBeNull();
    expect(pinProblemKey(new ApiError(0, "network"))).toBeNull();
    expect(pinProblemKey(new Error("boom"))).toBeNull();
  });

  test("only a missing or wrong PIN asks for the PIN again", () => {
    expect(needsPin(new ApiError(403, "pin_required"))).toBe(true);
    expect(needsPin(new ApiError(403, "pin_incorrect"))).toBe(true);
    expect(needsPin(new ApiError(403, "adult_required"))).toBe(false);
  });

  test("every code the Studio API can refuse with has a message of its own", () => {
    for (const code of [
      "adult_required",
      "pin_required",
      "pin_incorrect",
      "pin_not_set",
      "last_adult",
      "last_page",
      "asset_in_use",
      "not_author",
      "artwork_trashed",
      "read_only_replica",
      "not_a_replica",
    ]) {
      expect(errorMessageKey(new ApiError(409, code))).toBe(`error.${code}`);
    }
    for (const field of ["title", "created_date", "corners", "labels", "text", "pin", "birth_date", "label"]) {
      expect(errorMessageKey(new ApiError(400, "invalid_request", field))).toBe(`error.invalid_request.${field}`);
    }
  });
});
