import { beforeEach, expect, test } from "vitest";

import { INSTALL_HINT_KEY } from "../lib/storage";
import {
  detectPlatform,
  dismissInstallHint,
  getInstallState,
  installHintMode,
  isStandalone,
  listenForInstallPrompt,
  promptInstall,
} from "./installHint";

const UA = {
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1",
  ipadOld: "Mozilla/5.0 (iPad; CPU OS 12_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1",
  // iPadOS asks for desktop sites by default and then looks like a Mac.
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
  chromeIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.0.0 Mobile/15E148 Safari/604.1",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
};

beforeEach(() => window.localStorage.clear());

test("tells the family's devices apart", () => {
  expect(detectPlatform({ userAgent: UA.iphone, maxTouchPoints: 5 })).toBe("ios");
  expect(detectPlatform({ userAgent: UA.ipadOld, maxTouchPoints: 5 })).toBe("ios");
  expect(detectPlatform({ userAgent: UA.chromeIos, maxTouchPoints: 5 })).toBe("ios");
  expect(detectPlatform({ userAgent: UA.mac, maxTouchPoints: 5 })).toBe("ios");
  expect(detectPlatform({ userAgent: UA.mac, maxTouchPoints: 0 })).toBe("other");
  expect(detectPlatform({ userAgent: UA.mac })).toBe("other");
  expect(detectPlatform({ userAgent: UA.android, maxTouchPoints: 5 })).toBe("android");
  expect(detectPlatform({ userAgent: UA.windows, maxTouchPoints: 10 })).toBe("other");
});

function fakeWindow(displayMode: string | null, standalone?: boolean): Pick<Window, "matchMedia" | "navigator"> {
  return {
    matchMedia: (query: string) => ({ matches: displayMode !== null && query === `(display-mode: ${displayMode})` }) as MediaQueryList,
    navigator: (standalone === undefined ? {} : { standalone }) as Navigator,
  };
}

test("knows when it already runs from the home screen", () => {
  expect(isStandalone(fakeWindow(null))).toBe(false);
  expect(isStandalone(fakeWindow("browser"))).toBe(false);
  expect(isStandalone(fakeWindow("standalone"))).toBe(true);
  expect(isStandalone(fakeWindow("fullscreen"))).toBe(true);
  // Older iOS has no display-mode query for it.
  expect(isStandalone(fakeWindow(null, true))).toBe(true);
  expect(isStandalone(fakeWindow(null, false))).toBe(false);
});

test("the hint has a button where the browser offers one, steps on iOS, and is silent elsewhere", () => {
  const base = { standalone: false, dismissed: false, canPrompt: false };
  expect(installHintMode({ ...base, platform: "android", canPrompt: true })).toBe("prompt");
  expect(installHintMode({ ...base, platform: "other", canPrompt: true })).toBe("prompt");
  expect(installHintMode({ ...base, platform: "ios" })).toBe("ios");
  // Android without an offer (plain http, a browser that cannot install): nothing true to say.
  expect(installHintMode({ ...base, platform: "android" })).toBe("hidden");
  expect(installHintMode({ ...base, platform: "other" })).toBe("hidden");
});

test("never shown when installed or once dismissed", () => {
  for (const platform of ["ios", "android", "other"] as const) {
    expect(installHintMode({ platform, standalone: true, dismissed: false, canPrompt: true })).toBe("hidden");
    expect(installHintMode({ platform, standalone: false, dismissed: true, canPrompt: true })).toBe("hidden");
  }
});

function offer(outcome: "accepted" | "dismissed") {
  const calls = { prompted: 0, prevented: false };
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: () => {
      calls.prompted += 1;
      return Promise.resolve();
    },
    userChoice: Promise.resolve({ outcome }),
  });
  window.dispatchEvent(event);
  calls.prevented = event.defaultPrevented;
  return calls;
}

test("keeps the browser's install offer, uses it once, and does not ask again after an answer", async () => {
  listenForInstallPrompt();
  expect(getInstallState()).toEqual({ canPrompt: false, dismissed: false });

  const calls = offer("dismissed");
  // The browser's own banner is held back in favour of the hint's button.
  expect(calls.prevented).toBe(true);
  expect(getInstallState()).toEqual({ canPrompt: true, dismissed: false });

  await promptInstall();
  expect(calls.prompted).toBe(1);
  // Declined in the browser's dialog: that is an answer. No nagging.
  expect(getInstallState()).toEqual({ canPrompt: false, dismissed: true });
  expect(window.localStorage.getItem(INSTALL_HINT_KEY)).not.toBeNull();

  await promptInstall();
  expect(calls.prompted).toBe(1);
});

test("closing the hint is remembered on this device, also across a restart of the app", () => {
  listenForInstallPrompt();
  offer("accepted");
  dismissInstallHint();
  expect(getInstallState().dismissed).toBe(true);

  // A later visit: the offer comes again, the hint stays away.
  listenForInstallPrompt();
  offer("accepted");
  expect(installHintMode({ platform: "android", standalone: false, ...getInstallState() })).toBe("hidden");
});

test("installing from the browser's own menu closes the hint too", () => {
  listenForInstallPrompt();
  offer("accepted");
  window.dispatchEvent(new Event("appinstalled"));
  expect(getInstallState()).toEqual({ canPrompt: false, dismissed: true });
});
