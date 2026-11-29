# Deployment

How the family's two Macs run DrawTrail: the **Mac mini** is the primary (the one library that can be written to), the **MacBook** is a read-only replica (a full, verified second copy that also works when the mini is off). Decisions behind this: [ADR 0007](adr/0007-profiles-and-secure-context.md), [ADR 0008](adr/0008-portable-backup.md), [ADR 0012](adr/0012-read-only-replica.md).

> **What has and has not been tried.** The scripts were run end to end into a temporary directory with `--no-service`: build, install, update, snapshot, health check, rollback, uninstall. Loading the LaunchAgent, surviving a reboot, Tailscale Serve and the update over SSH have **not** been exercised yet. The installable app (section 3) was tried in desktop Chromium against the real server over `http://127.0.0.1`: manifest and icons, the service worker across reloads, the unreachable state and its recovery, an update of the build, the shortcut's address, and a share simulated as the form request Android sends. It has **not** run on Android Chrome, on iOS or iPadOS, from a home screen, through the Android share sheet or over Tailscale's HTTPS; the Tailscale steps for the phones are written from its documentation, not tried. The first real installation is that test (backlog M1-12, M1-17, and "First run on each device" below); correct this guide where it turns out wrong.

## What gets installed

| Where | What |
|---|---|
| `~/Library/Application Support/DrawTrail/versions/<version>/` | The server binary and the built web app of one version |
| `~/Library/Application Support/DrawTrail/current` | Link to the version the service runs; `previous` is the one before the last update |
| `~/Library/Application Support/DrawTrail/config.env` | Settings. Written once; yours to edit afterwards |
| `~/Library/LaunchAgents/dev.drawtrail.server.plist` | The service: starts at login, restarted if it stops |
| `~/Library/Logs/DrawTrail/server.log`, `server.err.log` | Logs. IDs and sizes only, never names or stories |
| `~/DrawTrail/library/` | **The library**: database and every original. Never touched by install, update or uninstall |
| `~/DrawTrail/backups/` | Database snapshots taken before each update (the newest 10) |

The library is deliberately outside `~/Documents`, `~/Desktop` and iCloud Drive: macOS guards those folders against background services, and a sync tool must never get hold of a live database.

Each machine needs, once: the Xcode command-line tools (`xcode-select --install`), [Rust](https://rustup.rs) (the repository's `rust-toolchain.toml` selects the version), [Bun](https://bun.sh) 1.4.2, and a clone of this repository. The guide assumes the clone is at `~/drawtrail`.

## 1. The Mac mini: primary

```bash
cd ~/drawtrail
scripts/install.sh
```

This builds the server and the web app, installs them, writes `config.env` (role `primary`, library `~/DrawTrail/library`, address `127.0.0.1:4780`), loads the service and waits until `http://127.0.0.1:4780/api/health` answers. Open `http://127.0.0.1:4780` on the mini to see the app.

Running `scripts/install.sh` again is safe: settings are kept and a new version is installed next to the old one. Other options: `scripts/install.sh --help`.

To change a setting later, edit `config.env` and restart the service:

```bash
launchctl kickstart -k gui/$(id -u)/dev.drawtrail.server
```

### The service starts at login, not at boot

It is a per-user LaunchAgent: it runs while its user is logged in. After a power cut the mini boots to the login window and DrawTrail is **not** running until someone logs in. Either:

- turn on automatic login for that user (System Settings → Users & Groups → Automatically log in as), which FileVault must be off for; or
- accept logging in once after a restart.

A system-wide LaunchDaemon would start at boot, but runs outside the user's session and needs `sudo` to install and update. It is not worth that here.

### Keep the mini awake

A sleeping mini serves nothing. In System Settings → Energy, turn on "Prevent automatic sleeping when the display is off" and "Start up automatically after a power failure". The same from a terminal:

```bash
sudo pmset -a sleep 0 disksleep 0 autorestart 1
pmset -g        # shows the settings in force
```

The display may still sleep; that does no harm. (The `pmset` line is written from memory of its manual page, not tried on the mini.)

## 2. One address for every device: Tailscale Serve

The server listens on loopback only. Tailscale Serve puts a private HTTPS address in front of it, reachable from the family's devices at home and away and from nowhere else. HTTPS is also what browsers require for recording audio and for installing the app on a phone (ADR 0007).

1. Create a Tailscale account and install Tailscale on the mini, the MacBook, the phone and the iPad; sign every device in to the same tailnet.
2. On the mini:

   ```bash
   tailscale serve --bg 4780
   tailscale serve status
   ```

   The first run offers a link to enable HTTPS certificates for the tailnet if they are not enabled yet; follow it. `--bg` keeps the configuration across restarts. `status` shows the address, of the form `https://<machine>.<tailnet>.ts.net`, proxying to `http://127.0.0.1:4780`.
3. Open that address on each device. To stop serving: `tailscale serve reset`.

The command forms above (`tailscale serve [flags] <target>` with a port as target, `--bg`, `status`, `reset`) were checked against Tailscale's documentation for the `serve` command on 2026-11-29, for clients 1.52 and later. Not checked: where the `tailscale` command is on a Mac. With the App Store or standalone app it may not be on the `PATH`; the app's menu has an item to install the command-line tool, and failing that it is inside the application bundle.

### The alternative: listening on the home network

Set `DRAWTRAIL_ADDR='0.0.0.0:4780'` in `config.env`, restart, and open `http://<the mini's local name or IP>:4780` from other devices. No Tailscale and no third party; but:

- it is plain HTTP, so the phone cannot record audio into the app or install it on the home screen;
- anyone on the home Wi-Fi, guests included, can use the app and fetch the whole library through the sync endpoints;
- it does not work away from home, and the address changes if the router hands out a new one.

Use it for a first look, not as the way the family reaches DrawTrail. Never forward the port on the router.

## 3. On the phones and the iPad

DrawTrail installs from the browser as an app: an icon on the home screen, its own window, the camera a tap away (ADR 0013). Installing needs the HTTPS address from step 2; over plain `http://` the browser offers nothing.

Every device needs Tailscale first, the Android phone included: the address exists only inside the tailnet.

### Tailscale on each device

| Device | Steps |
|---|---|
| Android phone | Install **Tailscale** from Google Play. Open it, sign in to the family's tailnet, allow the VPN connection when Android asks, and leave the switch on. To keep it on: Android Settings → Network & internet → VPN → Tailscale → **Always-on VPN**. |
| iPhone, iPad | Install **Tailscale** from the App Store. Open it, sign in, allow the VPN configuration, and leave it connected. In the Tailscale app's settings, **VPN On Demand** reconnects by itself. |

A child's device can be added without giving the child the account: sign in on it yourself, or invite the device from the Tailscale admin page. Check afterwards that the mini is listed in the app and that `https://<machine>.<tailnet>.ts.net` opens in the browser.

### Install DrawTrail

**Android (Chrome).**

1. Open `https://<machine>.<tailnet>.ts.net` in Chrome and choose who is here.
2. A card under the top bar says "Put DrawTrail on your home screen". Press **Install**, then confirm. (Without the card: Chrome's ⋮ menu → "Add to Home screen" → "Install".)
3. Open DrawTrail from the home screen. It asks "who's here?" once more only if Chrome's data was cleared.

What the installed app adds on Android:

- **Long-press the icon → Photograph** opens straight on the camera button.
- **Share → DrawTrail** from the gallery or the camera app adds the selected pictures as drawings of whoever is chosen in DrawTrail on that phone. They appear in the "Add drawings" list with progress, and pictures that are already in the library are flagged.

**iPhone and iPad (Safari).**

1. Open the address in Safari and choose who is here.
2. Tap **Share** (the square with the arrow), then **Add to Home Screen**, then Add. The card in the app shows the same two steps.
3. Open DrawTrail from the home screen and choose who is here again: on iOS the installed app keeps its own settings, apart from Safari's.

iOS and iPadOS have no "Share → DrawTrail" for web apps. Add pictures there with **+** (which also offers the photo library) or **Photograph**.

### How it behaves

- **The home screen icon needs the mini.** With Tailscale off, or the mini off or asleep, the app still opens and says "Can't reach the studio at home". It keeps trying and continues by itself; nothing is lost by waiting. Nothing can be added in that state (a capture queue for it is M4).
- **Updates arrive by themselves.** After `scripts/update.sh` on the mini, each device fetches the new version in the background the next time the app is opened (an app left open looks when it is brought to the front, at most every half hour). It then shows "A new version of DrawTrail is ready" with a **Reload** button; closing the app and opening it again does the same. If a device seems stuck on an old version: close the app completely and open it twice.
- **The hint can be closed for good.** "Don't show this again" is remembered on that device; installing later still works from the browser's menu.
- **Removing it** is removing the icon. On Android that also removes it from the share sheet.

### First run on each device

None of this can be tried on a development machine: Chrome on Android, Safari's home-screen mode, the Android share sheet and Tailscale's HTTPS only exist on the real devices. What was tried is listed at the top of this guide. Go through this once per device and correct the guide where it is wrong (backlog M1-12, M1-17).

Every device:

- [ ] Tailscale connected; the address opens in the browser with a valid certificate (no warning).
- [ ] Installed; the icon shows the DrawTrail picture, not a letter or a screenshot.
- [ ] Opens from the icon without browser bars. The top bar is clear of the status bar and the notch; the Photograph button is clear of the home indicator. Turn the device sideways and check again.
- [ ] Light and dark: switch the device's appearance. The status bar area matches the page in both.
- [ ] **Photograph** opens the camera, not the file list. Take three drawings in a row with "Another one"; the screen does not dim or lock in between. All three are on the wall, full resolution, upright.
- [ ] Turn Tailscale off and open the app: "Can't reach the studio at home" appears instead of a browser error. Turn it on: the app continues by itself within a quarter of a minute, or at once with "Try again".
- [ ] On the mini run `scripts/update.sh` with any newer commit. Close the app and open it: "A new version of DrawTrail is ready" appears within a minute; Reload shows the new version.

Android phone only:

- [ ] The "Install" card appeared by itself (if not: note what Chrome's menu offered instead).
- [ ] Long-press the icon: "Photograph a drawing" and "Studio" are offered, with their own small icons. Photograph leads to one big button, and that to the camera.
- [ ] In the gallery select one picture → Share → DrawTrail: it is added under the right name. Then five pictures at once, one of them the same as before: all arrive, the repeat is flagged as already in the library.
- [ ] Share to DrawTrail while Tailscale is off: the app opens and says it can't reach the studio. Turn Tailscale on: the app continues and the shared pictures are added by themselves, none missing.
- [ ] Share a photo taken as HEIC or in the camera's highest quality: it arrives and gets a thumbnail (HEIC thumbnails need the mini to be a Mac, ADR 0003).

iPhone and iPad only:

- [ ] The card shows the two steps (Share, Add to Home Screen) in Safari, and is gone inside the installed app.
- [ ] After installing, "who's here?" is asked once in the installed app and then remembered across restarts of the device.
- [ ] Leave the installed app unused for a week or more, then open it: it still knows who is here. (iOS may clear the data of web apps that are not used; if it does, note it here.)

## 4. The MacBook: replica

```bash
cd ~/drawtrail
scripts/install.sh --role replica --primary-url https://<machine>.<tailnet>.ts.net
```

The replica starts with an empty library, takes on the primary's identity at its first pull, and from then on pulls every five minutes while the primary is reachable: first the originals it lacks (each checked against its SHA-256 before it is stored), then a snapshot of the database, which replaces its own in one transaction. A pull that fails leaves the previous copy in place and keeps what it had fetched.

Open `http://127.0.0.1:4780` on the MacBook. The copy is read-only: every change is refused with `read_only_replica`. Its state:

```bash
curl -s http://127.0.0.1:4780/api/sync/status          # last pull, counts, last error
curl -s -X POST 'http://127.0.0.1:4780/api/sync/pull?wait=true'   # pull now
```

`last_error` values: `primary_unreachable` (the mini is off or Tailscale is disconnected: normal, the next pull will do), `schema_mismatch` (the mini runs a newer version: update the MacBook), `library_mismatch` (this copy belongs to a different library and is never overwritten), `original_corrupt`, `snapshot_invalid`.

A replica can serve Tailscale too (`tailscale serve --bg 4780` on the MacBook) if the family should be able to browse the copy from other devices while the mini is away.

## 5. Updating

Update the replica after the primary, or both together. A replica that is older than its primary stops pulling (`schema_mismatch`) until it is updated; it keeps serving the copy it has.

**On the machine itself:**

```bash
cd ~/drawtrail
scripts/update.sh
```

It pulls the checkout's branch (`git pull --ff-only`), builds, writes a snapshot of the database to `~/DrawTrail/backups/`, installs the new version, restarts the service and waits for the health check. If the new version does not answer, the previous one is put back and the script fails.

**The mini from the MacBook, in one command:**

```bash
scripts/remote-update.sh <ssh-host> [repo-path]
# for example: scripts/remote-update.sh mini.<tailnet>.ts.net drawtrail
```

This runs `scripts/update.sh` on the mini over SSH. It needs:

- Remote Login on the mini: System Settings → General → Sharing → Remote Login, allowed for the mini's user;
- the same user logged in at the mini's screen (the service belongs to that login session);
- an SSH key from the MacBook in the mini's `~/.ssh/authorized_keys`, or typing the password each time;
- your changes pushed: the mini pulls from the repository's remote, not from the MacBook.

`repo-path` is the checkout on the mini, absolute or relative to the home directory there; the default is `drawtrail`.

### If an update fails

`update.sh` puts the previous version back by itself. One case it cannot repair: a new version that changed the database layout and then failed. The old program refuses a database from the future, and the script says so and names the snapshot it took before the update. To go back by hand:

```bash
launchctl bootout gui/$(id -u)/dev.drawtrail.server
cd ~/DrawTrail/library
mkdir ../failed-update && mv drawtrail.sqlite* ../failed-update/
cp ../backups/drawtrail-<timestamp>.sqlite drawtrail.sqlite
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.drawtrail.server.plist
```

Originals are never rewritten by an update, so only the database needs putting back. Anything added between the snapshot and the failure is in `failed-update/`; keep it until you know nothing is missing.

## 6. If the Mac mini dies

The MacBook has the whole library. Make it the primary:

1. In `~/Library/Application Support/DrawTrail/config.env` on the MacBook set `DRAWTRAIL_ROLE='primary'` (the `DRAWTRAIL_PRIMARY_URL` line may stay; a primary ignores it).
2. Restart: `launchctl kickstart -k gui/$(id -u)/dev.drawtrail.server`.
3. Check the copy before adding to it:

   ```bash
   DRAWTRAIL_LIBRARY=~/DrawTrail/library \
     ~/Library/Application\ Support/DrawTrail/current/bin/drawtrail-server verify
   ```

4. Run `tailscale serve --bg 4780` on the MacBook and give the family its address.

Nothing is converted: a replica's library is a library. What is lost is whatever was added on the mini after the MacBook's last successful pull (`last_sync_at`).

When there is a mini again: install it as a **replica** of the MacBook, let it pull, then swap the roles in the two `config.env` files, old primary first. Two primaries must never run on the same library at once: there is no merging.

## 7. Export and restore

An export is the portable form of the library (ADR 0008): one `manifest.json` with every row of every table, and `originals/<sha256>` with every imported file. It needs no DrawTrail to read. It does not contain thumbnails (they are rebuilt) or PIN hashes (a restored library has no PINs; set them again).

**Take an export**

- From a browser, as an adult profile: open `https://<address>/api/export?profile=<profile id>` (profile IDs: `/api/profiles`; without `profile` the first profile acts). A ZIP downloads. A download that breaks off is not a valid archive and restore will say so.
- From a terminal, on either machine, while the service runs:

  ```bash
  export DRAWTRAIL_LIBRARY=~/DrawTrail/library
  server=~/Library/Application\ Support/DrawTrail/current/bin/drawtrail-server
  "$server" export --out ~/Desktop/drawtrail-export.zip    # or a directory name
  ```

Keep a copy somewhere that is not in the house.

**Restore**

Restore creates the library; the target must not exist yet (or be an empty directory). Stop the service first if it would otherwise create an empty library there.

```bash
launchctl bootout gui/$(id -u)/dev.drawtrail.server      # if installed and running
export DRAWTRAIL_LIBRARY=~/DrawTrail/library
"$server" restore --from ~/Desktop/drawtrail-export.zip
"$server" verify
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.drawtrail.server.plist
```

Restore checks every file against its checksum and every row against the rows it refers to before anything appears at the target. It prints a JSON report; with `"ok": false` nothing was created and `problems` lists what is wrong, by code and path.

**Check a library at any time**

```bash
"$server" verify
```

Re-hashes every original. Exit status 1 and `"ok": false` when the database is damaged or a file is `missing` or `corrupt`. `orphans` (files no work refers to, left by an interrupted import or a removed page) are listed and are not an error.

## Uninstall

```bash
scripts/uninstall.sh
```

Removes the service and the installed files. The library, its backups and the logs stay where they are.
