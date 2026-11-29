# Deployment

How the family's two Macs run DrawTrail: the **Mac mini** is the primary (the one library that can be written to), the **MacBook** is a read-only replica (a full, verified second copy that also works when the mini is off). Decisions behind this: [ADR 0007](adr/0007-profiles-and-secure-context.md), [ADR 0008](adr/0008-portable-backup.md), [ADR 0012](adr/0012-read-only-replica.md).

> **What has and has not been tried.** The scripts were run end to end into a temporary directory with `--no-service`: build, install, update, snapshot, health check, rollback, uninstall. Loading the LaunchAgent, surviving a reboot, Tailscale Serve, the home-screen app and the update over SSH have **not** been exercised yet. The first real installation is that test (backlog M1-12); correct this guide where it turns out wrong.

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

## 3. On the phone and the iPad

1. Install Tailscale from the App Store, sign in, and leave it connected.
2. Open the `https://<machine>.<tailnet>.ts.net` address in Safari.
3. Share → Add to Home Screen. DrawTrail then opens full-screen like an app.

The icon needs Tailscale connected to reach the mini; at home and away alike.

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
