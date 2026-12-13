# 0013 — An installable web app with a hand-written service worker

- Status: Accepted
- Date: 2026-11-29
- Amended: the list of stored files leaves out the fonts' non-Latin ranges (`pwa/precache.ts`); they load from the server on demand. The viewer and the correction editor are separate chunks, all stored
- Amended by 0014: shared and captured files wait in an IndexedDB upload queue, not in Cache Storage; the app starts from a cached profile list; iOS gets a Shortcut in the share sheet
- Builds on: 0001 (web client), 0007 (HTTPS through Tailscale)

## Context

The artist photographs drawings with an Android phone; the parent has an iPhone; there is an iPad. The web app should sit on the home screen and feel like an app: open at once, lead to the camera, take pictures shared from the gallery. It must still hold no data of its own (ADR 0001; *amended by 0014: apart from pictures waiting to be sent*), use no third-party service, and never keep the family on an old version without saying so.

Alternatives considered:

- **A Vite PWA plugin (Workbox).** Generates the worker and its file list. It is a large dependency tree for what is needed here, its support for the current Vite major has to be watched at every upgrade, and its caching recipes invite caching the API, which this app must not do.
- **A native companion app.** Best capture; a second codebase and app-store distribution. Stays possible later (ADR 0001).
- **A server endpoint for shared pictures.** The share would be a plain form POST to the server. But a form POST carries no profile, so the server would have to hold files nobody owns yet and the app would need a second import path beside the queue.

## Decision

- **Manifest and icons** are static files in `apps/web/public/`. The icons are drawn by `apps/web/scripts/make-icons.mjs` (no dependencies; colours read from the design tokens) and checked in.
- **One hand-written service worker**, `apps/web/src/sw/sw.ts`, built by a small step in `vite.config.ts` into `/sw.js` with the list of the build's files and a version made from their contents written in. Production builds only; the development server has none.
- **It stores the app's own files and nothing else.** Opening the app at any address is answered with the stored `index.html`; the build's files come from the store. Requests to `/api` (JSON and media alike) are never answered or stored by the worker: the server is the source of truth and HTTP caching already covers the immutable media. The rule is one tested function, `pwa/swRoutes.ts`.
- **Unreachable server:** the app opens from the device and says "can't reach the studio at home" itself, retrying on its own (growing pauses, and at once when the network or the app comes back) and on request. No answer, or a proxy's 502/503/504, counts as unreachable; any answer of the server itself does not.
- **Updates:** any change to the build changes `sw.js`, which the server sends `no-cache` like `index.html` and the manifest. The browser installs the new worker beside the old one. It takes over when the app has been closed, or when the person presses "Reload" on the notice the shell shows. A running app is never switched by itself: a photo could be on its way. Until the switch the old version runs whole from its own store. A long-open app looks for an update when it returns to the front, at most every 30 minutes.
- **Shared pictures (Android):** the manifest's `share_target` posts a multipart form to `/share-target`. The worker answers it (*amended by 0014*): it writes the files, all of one share in one transaction, into the outbox in IndexedDB, the same store the app's own uploads wait in, and redirects into the app. The app sends them as new works by this device's artist ("Set up this device"). With nobody chosen yet the files wait; with the server out of reach they wait in the outbox and go when it answers. Files an older version left in Cache Storage are moved into the outbox once, and that stash is deleted only after they are kept there. If the POST reaches the server because the worker is gone, the server reads it to its end, keeps nothing and redirects to the app, which says the share did not arrive.
- **Capture:** stays the file input with the camera hint (SYSTEM_DESIGN). The manifest's "Photograph" shortcut opens `/?do=capture`, a full screen with one button; a page cannot open the camera without a tap. The screen is kept on during a capture session where the Wake Lock API exists.
- **Install hint:** a card under the top bar, with a real Install button where the browser offers one (`beforeinstallprompt`), the two Share-menu steps on iOS, and nothing elsewhere. Closing it, declining or installing is remembered on the device; it is not shown again.

## Consequences

- From the home screen the camera is two taps away (icon, then Photograph), or a long-press and two taps through the shortcut. One tap is not possible in a browser.
- "Offline" still means "the library needs the home server" (ADR 0001). The worker makes that state legible (*amended by 0014*): a device that has reached the server once starts from a cached profile list, and captures, imports and shares queue in the outbox until the server answers. The wall says it shows when the studio is reachable.
- Shared and captured files live in the browser's storage until the server has them. If the browser evicts site data in between, they are gone; the originals are still in the phone's gallery.
- iOS and iPadOS have no share target and no install prompt for web apps. Installing is by hand; sharing goes through an iOS Shortcut in the Photos share sheet that sends straight to the server (ADR 0014), whose values and steps are on "Set up this device" (`/setup`). The Shortcut does not queue.
- The worker is ours to maintain: the file list step in `vite.config.ts` and about 70 lines of worker. No Workbox, no new runtime or build dependency.
- Android Chrome, iOS Safari's standalone mode, the Android share sheet and Tailscale's HTTPS cannot be exercised in CI; they are checked by hand on the family's devices ([DEPLOYMENT](../DEPLOYMENT.md), "First run on each device").
