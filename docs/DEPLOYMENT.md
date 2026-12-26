# Deployment

How the family's machines run DrawTrail. The **parent's MacBook** is the primary: the one library that can be written to. The **Mac mini** shows it as a desktop app for the son to edit in, and keeps a read-only copy as a backup. The phones use the installed web app. Decisions: [ADR 0014](adr/0014-macbook-primary-and-device-queue.md), [ADR 0015](adr/0015-cloudflare-tunnel-and-access.md), [ADR 0007](adr/0007-profiles-and-secure-context.md), [ADR 0008](adr/0008-portable-backup.md), [ADR 0012](adr/0012-read-only-replica.md), [ADR 0013](adr/0013-installable-web-app.md).

> **What has and has not been tried.** The scripts were run end to end into a temporary directory with `--no-service`: build, install, update, snapshot, health check, rollback, uninstall. Loading the LaunchAgent, surviving a reboot, Cloudflare Tunnel + Access and the update over SSH have **not** been exercised. The installable app, the upload queue (studio stopped and started again, lost answers, reloads), the "Set up this device" page and the links between the live app and the copy were tried in desktop Chromium against the real server over `http://127.0.0.1`. It has **not** run on Android Chrome, on iOS, from a home screen, through the share sheet or over Cloudflare Tunnel HTTPS. The iOS Shortcut is written from the Shortcuts app's documented actions and has not been built on an iPhone yet. The first real installation is the test: correct this guide where it turns out wrong.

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

Each Mac needs, once: the Xcode command-line tools (`xcode-select --install`), [Rust](https://rustup.rs) (stable, 1.100 or later; if a build says that it needs a newer Rust, run `rustup update stable`), [Bun](https://bun.sh) 1.4.2, and a clone of this repository. The guide assumes the clone is at `~/drawtrail`.

## 1. The MacBook: primary

```bash
cd ~/drawtrail
scripts/install.sh --allowed-hosts drawtrail.vitavision.dev
```

This builds the server and the web app, installs them, writes `config.env` (role `primary`, library `~/DrawTrail/library`, address `127.0.0.1:4780`, allowed host `drawtrail.vitavision.dev`), loads the service and waits until `http://127.0.0.1:4780/api/health` answers. Open that address on the MacBook to see the app. Running the script again is safe: settings are kept and a new version is installed next to the old one. Options: `scripts/install.sh --help`.

To change a setting later, edit `config.env` and restart the service:

```bash
launchctl kickstart -k gui/$(id -u)/dev.drawtrail.server
```

### A laptop sleeps

A sleeping or shut MacBook serves nothing. The phones and the mini then say "Can't reach the studio at home". Nothing is lost, but with the lid closed **nothing can be edited**: pictures added from a phone wait on the phone (the upload queue) and arrive when the MacBook is back, and the mini's copy can be browsed meanwhile. If this gets in the way, swap the roles (section 6).

Optional, to keep it reachable while it sits on its charger with the lid open: System Settings → Battery → Options → "Prevent automatic sleeping on power adapter when the display is off". The family does not need it to use DrawTrail.

### The service starts at login, not at boot

It is a per-user LaunchAgent: it runs while its user is logged in. After a restart DrawTrail is **not** running until that user logs in. Log in once after a restart — **keep FileVault enabled** on the MacBook so family drawings, names, birth dates, voice recordings, and tunnel credentials remain encrypted at rest if the laptop is lost or stolen. A system-wide LaunchDaemon would start at boot but needs `sudo` to install and update. It is not worth that here.

## 2. One address for every device: Cloudflare Tunnel + Access

The server listens on loopback only (`127.0.0.1:4780`). A remotely managed **Cloudflare Tunnel** (`cloudflared`) exposes `https://drawtrail.vitavision.dev` without opening any router ports, and **Cloudflare Access** gates it behind a family email allowlist (One-Time PIN). All drawings and the SQLite database remain strictly local in `~/DrawTrail/library/` (mode `700`). Browsers require HTTPS for recording audio and for installing the app ([ADR 0015](adr/0015-cloudflare-tunnel-and-access.md)).

### Step 1: Lock it down with Cloudflare Access FIRST (email allowlist)

Create the Access application **before** creating the Tunnel hostname so the studio is never exposed to the public internet without authentication, even briefly.

1. In Zero Trust Dashboard (`https://one.dash.cloudflare.com/`) → **Settings → Authentication → Login methods**, confirm **One-time PIN** is enabled (default).
2. Go to **Access → Policies → Add a policy** (reusable policy):
   - **Policy name:** `DrawTrail Family`
   - **Action:** `Allow`
   - **Session duration:** `1 month`
   - **Include rule:** Selector **Emails**, add each family member's email address.
   - Save.
3. Go to **Access → Applications → Add an application → Self-hosted**:
   - **Application name:** `DrawTrail`
   - **Application domain:** `drawtrail.vitavision.dev`
   - **Session duration:** `1 month`
   - **Policies:** attach `DrawTrail Family`.
   - **Authentication:** enable **One-time PIN**.
   - Keep cookie settings at defaults (`HttpOnly` on, `SameSite=Lax`).
   - Save, then copy the **Application Audience (AUD) Tag** from the application overview and note your Zero Trust **team name** (`<team>.cloudflareaccess.com`).
4. In the Cloudflare dashboard for `vitavision.dev` → **SSL/TLS → Edge Certificates**, enable **Always Use HTTPS** and **HTTP Strict Transport Security (HSTS)**.

### Step 2: Create the Cloudflare Tunnel

1. In the **Cloudflare Zero Trust Dashboard**, go to **Networks → Tunnels → Create a tunnel**.
2. Choose **Cloudflared**, name it (for example `drawtrail-macbook`), and click **Save tunnel**.
3. Under **Install and run a connector**, pick **macOS** and copy the token command (`sudo cloudflared service install <TUNNEL_TOKEN>`).
4. Open the **Public Hostname** tab and click **Add a public hostname**:
   - **Subdomain:** `drawtrail`
   - **Domain:** `vitavision.dev`
   - **Service Type:** `HTTP`
   - **URL:** `127.0.0.1:4780`
   - Save. Cloudflare creates the proxied DNS CNAME automatically.

### Step 3: Install and start `cloudflared` on the MacBook

```bash
brew install cloudflared
sudo cloudflared service install <YOUR_TUNNEL_TOKEN>
sudo chmod 600 /Library/LaunchDaemons/com.cloudflare.cloudflared.plist
```

Restricting the plist file to mode `600` prevents other local accounts on the Mac from reading the tunnel token. Logs live at `/Library/Logs/com.cloudflare.cloudflared.out.log` and `/Library/Logs/com.cloudflare.cloudflared.err.log`. Wait until the tunnel shows **Healthy** in the Zero Trust dashboard.

### Step 4: (Optional) Separate Service Tokens for the Mac mini replica & iPhone Shortcut

Non-browser clients cannot enter an email OTP code. Create **separate** Service Tokens so each device gets only the permissions it needs (never share one token between the replica and the Shortcut):

1. Zero Trust Dashboard → **Access → Service Auth → Service Tokens → Create Service Token**:
   - Name: `DrawTrail Replica` (for the Mac mini read-only copy). Copy its **Client ID** and **Client Secret** immediately.
   - Name: `DrawTrail iPhone Shortcut` (for the iPhone Share Shortcut, if you use it). Copy its **Client ID** and **Client Secret** immediately.
2. Create a reusable policy named `DrawTrail Devices` with **Action: Service Auth**, **Include: Service Token → `DrawTrail Replica` and `DrawTrail iPhone Shortcut`**, and attach it to the `DrawTrail` application alongside `DrawTrail Family`.

### Server-side JWT verification & read-only visitors

Add these lines to `~/Library/Application Support/DrawTrail/config.env` on the MacBook and restart:

```bash
# Recommended: verify Cloudflare Access RS256 JWTs on the MacBook so a misconfigured Access
# policy fails closed (401 auth_required) instead of trusting raw headers.
DRAWTRAIL_CF_ACCESS_TEAM='<your-team-name>'
DRAWTRAIL_CF_ACCESS_AUD='<application-aud-tag>'

# Optional: restrict editing to specific emails (everyone else is strictly read-only: no writes,
# no trash, no ZIP export, no raw GPS-bearing image originals or project-file downloads).
DRAWTRAIL_WRITER_EMAILS='parent@example.com,artist@example.com'
# Optional: allow the Mac mini replica token to read /api/sync/* and /api/media/*/original only.
#DRAWTRAIL_REPLICA_SERVICE_TOKENS='<replica-client-id>'
# Optional: allow the iPhone Shortcut token to upload photos/pages only (no delete/edit/export).
#DRAWTRAIL_UPLOAD_SERVICE_TOKENS='<shortcut-client-id>'
```

```bash
launchctl kickstart -k gui/$(id -u)/dev.drawtrail.server
```

Direct local access on the MacBook (`http://127.0.0.1:4780` with no Cloudflare proxy or identity headers) stays writable.

**Limits to keep in mind.** Cloudflare's Free plan caps single HTTP request bodies at **100 MB** (`413 Payload Too Large`). Normal phone photos fit easily; upload very large native project files or long time-lapses directly on the MacBook at `http://127.0.0.1:4780` (which keeps the 512 MB limit). Also, even on home Wi-Fi, devices using `https://drawtrail.vitavision.dev` need internet access; on the MacBook itself `http://127.0.0.1:4780` works offline.

**The alternative: the home network.** Set `DRAWTRAIL_ADDR='0.0.0.0:4780'` in `config.env`, restart, and open `http://<the MacBook's local name or IP>:4780`. No third party, but it is plain HTTP (no audio recording, no installing on a home screen), anyone on the home Wi-Fi can use the app and fetch the whole library, and it does not work away from home. For a first look only. Never forward the port on the router.

**Names the server answers to.** By default (loopback bind), the server refuses any request whose host is not `localhost`, a loopback IP address (`127.0.0.0/8`, `::1`), or a name explicitly listed in `DRAWTRAIL_ALLOWED_HOSTS`, with `403 host_not_allowed` (ADR 0007, ADR 0015). Wildcard `*.local` names are refused because mDNS can be spoofed on shared Wi-Fi; if you need a specific `<macname>.local`, list it explicitly in `DRAWTRAIL_ALLOWED_HOSTS`. `scripts/install.sh --allowed-hosts drawtrail.vitavision.dev` writes this line on first install; afterwards edit `config.env` and restart.

## 3. The phones and the iPad

DrawTrail installs from the browser: an icon on the home screen, its own window, the camera a tap away (ADR 0013). No VPN app is needed.

1. Open `https://drawtrail.vitavision.dev` in the phone's browser.
2. Enter an allowlisted email address, then enter the 6-digit One-Time PIN Cloudflare emails you. The session lasts up to 1 month; when it expires, DrawTrail shows a **Sign in** banner without losing queued uploads.

**Android (Chrome).** Open the address, sign in, and choose who is here. Press **Install** on the card under the top bar (or Chrome's ⋮ menu → "Add to Home screen" → "Install"). Long-press the icon for **Photograph**. **Share → DrawTrail** from the gallery adds the selected pictures.

**iPhone and iPad (Safari).** Open the address, sign in, tap **Share**, then **Add to Home Screen**. Open the app from the home screen, sign in once more if asked (the installed app keeps its own cookies and settings, apart from Safari's), and choose who is here. iOS web apps have no "Share → DrawTrail"; on the iPhone use the Shortcut below, anywhere use **+** and **Photograph** in the app.

**Set up this device** (profile menu → "Set up this device", or `/setup`): sets whose drawings this device adds (by default the first child; the camera, **+** and shares all use it, and a capture or a batch can still pick someone else), shows the install steps for this device, and on an iPhone or iPad the Shortcut below with its values to copy. Do it once on every device.

### The iPhone Shortcut: "Add to DrawTrail"

This is the share path iOS web apps lack. It relies on the server rule `on_duplicate=skip`: sending the same picture again for the same artist answers the work it already made, so a re-run of the Shortcut adds nothing twice. In the Shortcuts app on the iPhone:

1. New Shortcut. In its details turn on **Show in Share Sheet** and accept **Images**. Name it "Add to DrawTrail".
2. Add **Repeat with Each**, over the Shortcut Input.
3. Inside the repeat add **Get Contents of URL**:
   - URL: `https://drawtrail.vitavision.dev/api/artworks` (copy it from "Set up this device")
   - Method: **POST**
   - Headers:
     - `X-Drawtrail-Profile` = the "added by" profile ID from "Set up this device" (without it the library's first profile is recorded as the importer)
     - `CF-Access-Client-Id` = the `DrawTrail iPhone Shortcut` Service Token Client ID (from Section 2, Step 4)
     - `CF-Access-Client-Secret` = the `DrawTrail iPhone Shortcut` Service Token Client Secret
   - Request Body: **Form**, with three fields: `file`, type File, value *Repeat Item*; `artist_id`, type Text, the artist's ID; `on_duplicate`, type Text, `skip`.
4. End Repeat.
5. After the repeat add **Show Notification**: "Sent to DrawTrail" (optional).

In Apple Photos, select pictures, tap Share, then "Add to DrawTrail". In **Google Photos** on iPhone, select pictures, tap **Share**, tap **Share to…** (the native iOS Share Sheet), then **Add to DrawTrail**. Running it twice on the same pictures is harmless: a picture the artist already has is answered with the existing work and nothing new is made. The MacBook must be awake and the phone online. This path has no queue: if it fails, run the Shortcut again.

On a Mac, you can also import a **Google Takeout** folder directly using **+ → Choose a whole folder**.

### Optional: in-app Google Photos Picker

To pick photos directly from Google Photos inside DrawTrail's **+** sheet (without storing tokens on disk or exposing your whole library — [ADR 0016](adr/0016-google-photos-picker-import.md)):

1. Create a free project in Google Cloud Console and enable the **Google Photos Picker API**.
2. Create an **OAuth 2.0 Client ID** (type: Web application) and add the authorized redirect URI:
   - `https://drawtrail.vitavision.dev/api/google-photos/callback`
   - (Optional for local testing on the MacBook: `http://127.0.0.1:4780/api/google-photos/callback`)
3. Add these variables to `~/Library/Application Support/DrawTrail/config.env` on the MacBook (keep mode `600`) and restart the service:

```bash
DRAWTRAIL_GOOGLE_CLIENT_ID='<client-id>.apps.googleusercontent.com'
DRAWTRAIL_GOOGLE_CLIENT_SECRET='<client-secret>'
# Optional: override the derived callback URL
#DRAWTRAIL_GOOGLE_REDIRECT_URI='https://drawtrail.vitavision.dev/api/google-photos/callback'
```

```bash
launchctl kickstart -k gui/$(id -u)/dev.drawtrail.server
```

Only writers see the **Google Photos** button inside **Add drawings**. OAuth tokens stay in server memory only and clear on disconnect or server restart.

### How the app behaves

- **It needs the MacBook.** With the MacBook off or asleep (Cloudflare returns HTTP `530`), or the device offline, the app opens and says "Can't reach the studio at home", keeps trying and continues by itself. A device that has reached the server once opens all the same, from its own copy of the profiles; the wall says it shows when the studio is reachable. Pictures captured, picked, shared or added as pages meanwhile wait on the device and are sent when the server answers; "N waiting to be sent" under the top bar opens the list, where an item can be retried or removed. Where the browser keeps no site data (some private modes) or the device is full, the app says the pictures are not kept: then keep the app open until they are sent.
- **When sign-in expires** (after about a month), the app shows "Your sign-in expired." with a **Sign in** button and pauses outgoing uploads without marking them failed. After entering the email OTP code, uploads resume automatically.
- **Updates arrive by themselves.** After `scripts/update.sh` on the MacBook, each device fetches the new version in the background the next time the app is opened and shows "A new version of DrawTrail is ready" with **Reload**. If a device seems stuck: close the app completely and open it twice.
- **Removing it** is removing the icon. On Android that also removes it from the share sheet.

### First run on each device

Go through this once per device and correct the guide where it is wrong (backlog M1-12, M1-17).

Every device:

- [ ] `https://drawtrail.vitavision.dev` opens with a valid certificate and prompts for Cloudflare Access email OTP.
- [ ] An unlisted email receives no OTP code and cannot enter.
- [ ] Installed; the icon shows the DrawTrail picture, not a letter.
- [ ] Opens from the icon without browser bars. The top bar is clear of the status bar and the notch; the Photograph button is clear of the home indicator. Turn the device sideways and check again.
- [ ] Light and dark: the status bar area matches the page in both.
- [ ] **Photograph** opens the camera. Take three drawings in a row; the screen does not lock between them. All three are on the wall, full resolution, upright.
- [ ] Turn Wi-Fi/cellular off and open the app: "Can't reach the studio at home" appears. Turn it on: the app continues within a quarter of a minute, or at once with "Try again".
- [ ] **Lid closed.** Put the MacBook to sleep (Cloudflare returns `530`). On the phone capture a drawing with two pages, and close the app. Open it again: "2 waiting to be sent" shows. Wake the MacBook: the drawing arrives by itself, once, with both pages and no duplicate.
- [ ] **Expired session.** Revoke the session in Zero Trust Dashboard (or clear cookies): the app shows "Your sign-in expired." and tapping **Sign in** goes through `/cdn-cgi/access/login` back to the app.
- [ ] **Set up this device**: the artist shown is the right one; a capture and **+** start with that artist.
- [ ] On the MacBook run `scripts/update.sh` with any newer commit. Close the app and open it: "A new version of DrawTrail is ready" appears; Reload shows the new version.

Android phone only:

- [ ] The "Install" card appeared by itself (if not: note what Chrome's menu offered).
- [ ] Long-press the icon: "Photograph a drawing" and "Studio" are offered.
- [ ] Gallery → five pictures, one already added → Share → DrawTrail: all arrive under the right name, the repeat is flagged.
- [ ] Share while offline: the pictures wait and arrive after connectivity returns, none missing.
- [ ] A HEIC or highest-quality photo arrives and gets a thumbnail (HEIC thumbnails need the server to be a Mac, ADR 0003).

iPhone and iPad only:

- [ ] The card shows the two steps in Safari, and is gone inside the installed app.
- [ ] "Who's here?" is asked once in the installed app and remembered across restarts of the device.
- [ ] Left unused for a week or more, the app still knows who is here and still holds what was queued (iOS may clear the data of unused web apps; if it does, note it here).
- [ ] iPhone: the Shortcut sends one photo, then five (with Service Token headers); running it again on the same five creates nothing new.

## 4. The Mac mini: live app and a second copy

The mini does two jobs. Neither needs the other.

**The live studio, for editing.** Open `https://drawtrail.vitavision.dev` in Chrome and install it (Chrome's menu → Cast, save and share → Install page as app), or in Safari choose File → Add to Dock. Sign in with an allowlisted email. This is the son's everyday app. It edits the one library on the MacBook.

**The copy: a read-only replica.**

```bash
cd ~/drawtrail
scripts/install.sh --role replica --primary-url https://drawtrail.vitavision.dev
```

Then edit `~/Library/Application Support/DrawTrail/config.env` on the mini (keep it mode `600`), uncomment and fill in the `DrawTrail Replica` Service Token from Section 2, Step 4, and restart the service:

```bash
DRAWTRAIL_CF_ACCESS_CLIENT_ID='<client-id>'
DRAWTRAIL_CF_ACCESS_CLIENT_SECRET='<client-secret>'
```

```bash
launchctl kickstart -k gui/$(id -u)/dev.drawtrail.server
```

The replica starts with an empty library, takes on the primary's identity at its first pull, and from then on pulls every five minutes while the MacBook is reachable: first the originals it lacks (each checked against its SHA-256 before it is stored), then, if anything changed on the MacBook since the last one, a snapshot of the database, which replaces its own in one transaction. A pull with nothing new transfers no snapshot; after the MacBook's server restarts, the first pull takes one in full. A pull that fails leaves the previous copy in place. The copy holds no PINs: an adult's PIN is checked only on the MacBook.

Open `http://127.0.0.1:4780` on the mini for the copy. It is read-only: every change is refused with `read_only_replica`. The copy's banner links to the live studio, and the live app's "Can't reach the studio" screen offers the copy on this Mac. Its state:

```bash
curl -s http://127.0.0.1:4780/api/sync/status                    # last pull, counts, last error
curl -s -X POST 'http://127.0.0.1:4780/api/sync/pull?wait=true'  # pull now
```

`last_error` values: `primary_unreachable` (the MacBook is asleep or offline: normal, the next pull will do), `primary_error` (for example HTTP `530`, a bad or missing Service Token, or a login redirect), `schema_mismatch` (the MacBook runs a newer version: update the mini), `library_mismatch` (this copy belongs to a different library and is never overwritten), `original_corrupt`, `snapshot_invalid`. A sleeping mini only delays the next pull.

## 5. Updating

Update the replica after the primary, or both together. A replica older than its primary stops pulling (`schema_mismatch`) until it is updated; it keeps serving the copy it has.

**On the machine itself:**

```bash
cd ~/drawtrail
scripts/update.sh
```

It pulls the checkout's branch (`git pull --ff-only`), builds, writes a snapshot of the database to `~/DrawTrail/backups/`, installs the new version, restarts the service and waits for the health check. If the new version does not answer, the previous one is put back and the script fails.

**Another Mac over SSH:**

```bash
scripts/remote-update.sh <ssh-host> [repo-path]
```

It runs `scripts/update.sh` there. It needs Remote Login on that Mac (System Settings → General → Sharing), the same user logged in at its screen, an SSH key in its `~/.ssh/authorized_keys`, and your changes pushed: it pulls from the repository's remote. `repo-path` defaults to `drawtrail`.

### If an update fails

`update.sh` puts the previous version back by itself. One case it cannot repair: a new version that changed the database layout and then failed. The old program refuses a database from the future, and the script says so and names the snapshot it took. To go back by hand:

```bash
launchctl bootout gui/$(id -u)/dev.drawtrail.server
cd ~/DrawTrail/library
mkdir ../failed-update && mv drawtrail.sqlite* ../failed-update/
cp ../backups/drawtrail-<timestamp>.sqlite drawtrail.sqlite
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.drawtrail.server.plist
```

Originals are never rewritten by an update, so only the database needs putting back. Anything added between the snapshot and the failure is in `failed-update/`; keep it until you know nothing is missing.

## 6. Swapping roles, and if a machine dies

A replica's library is a full library; nothing is converted. What is lost is whatever was added on the old primary after the copy's last successful pull (`last_sync_at`).

**If the MacBook dies, or the mini should become the primary.** On the mini:

1. In `~/Library/Application Support/DrawTrail/config.env` set `DRAWTRAIL_ROLE='primary'` (the `DRAWTRAIL_PRIMARY_URL` line may stay; a primary ignores it).
2. Restart: `launchctl kickstart -k gui/$(id -u)/dev.drawtrail.server`.
3. Check the copy before adding to it:

   ```bash
   DRAWTRAIL_LIBRARY=~/DrawTrail/library \
     ~/Library/Application\ Support/DrawTrail/current/bin/drawtrail-server verify
   ```

4. Ensure `DRAWTRAIL_ALLOWED_HOSTS='drawtrail.vitavision.dev'` is set in `config.env`, then install the `cloudflared` tunnel connector on the mini (using the same tunnel token, or a new tunnel pointed to `drawtrail.vitavision.dev`). Stop the old MacBook connector so only the new primary answers. Because the public URL does not change, the phones' installed apps and Shortcut keep working. Adults' PINs are not in a copy; set them again.

**When the MacBook is back,** install it as a **replica** of the mini, let it pull, then swap the roles in the two `config.env` files, old primary first. Two primaries must never run on the same library at once: there is no merging.

**If the mini dies,** nothing is lost: it held a copy. Install it again as in section 4.

## 7. Export and restore

An export is the portable form of the library (ADR 0008): one `manifest.json` with every row of every table, and `originals/<sha256>` with every imported file. It needs no DrawTrail to read. It does not contain thumbnails (they are rebuilt) or PIN hashes (a restored library has no PINs; set them again).

**Take an export**

- From a browser, as an adult profile: open `https://<address>/api/export?profile=<profile id>` (profile IDs: `/api/profiles`; without `profile` the first profile acts). A ZIP downloads. A download that breaks off is not a valid archive and restore will say so.
- From a terminal, on either Mac, while the service runs:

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

**Check a library at any time:** `"$server" verify` re-hashes every original. Exit status 1 and `"ok": false` when the database is damaged or a file is `missing` or `corrupt`. `orphans` (files no work refers to) are listed and are not an error.

## Uninstall

```bash
scripts/uninstall.sh
```

Removes the service and the installed files. The library, its backups and the logs stay where they are.
