# 0007 — Profiles without accounts; HTTPS through Tailscale

- Status: Accepted (Tailscale agreed by the family, 2026-11-29)
- Date: 2026-11-29

## Context

One family uses the app on a home network. Real accounts and passwords would add friction and little safety. But two things do need attention:

- The app must know who is acting, to keep the artist's voice and the parent's apart.
- Browsers allow microphone recording and installing a web app only over HTTPS. A plain `http://192.168…` address is not enough. Camera capture through a file input is not affected.

## Decision

**Profiles (accepted)**

- No accounts, e-mail addresses or passwords. A profile picker selects who is acting.
- Adult profiles may set a PIN. It guards destructive actions: emptying the trash, restore, settings.
- The network is the trust boundary. The app is never exposed to the public internet.

**Secure context (accepted)**

- Use Tailscale Serve on the primary (the Mac mini here; *the parent's MacBook since ADR 0014*). It gives a stable `https://` name with a valid certificate, reachable from the family's devices at home and away, and from nowhere else.

Alternative: a home-made certificate authority (for example mkcert) with its root installed on each device. No third party; more set-up per device; no access away from home.

## Consequences

- The PIN is a guard against accidents, not against a determined family member.
- Tailscale needs a free account and its coordination service. Artwork never passes through it in readable form, but this is a third-party service, which the family has agreed to.
- Development and first use work over plain HTTP at home; audio recording and installing the app on a phone need the Tailscale address.

## Outcome (M1-6, server)

- A PIN is 4 to 8 digits, stored as a salted Argon2id hash (`argon2` crate, default parameters) in `profile.pin_hash`. The API returns only `has_pin`.
- Changing or removing a PIN needs the PIN in force. There is no recovery path in the API yet; a forgotten PIN is cleared in the database by hand.
- Emptying the trash needs an adult acting profile and, if that profile has a PIN, the PIN. A profile without a PIN is not asked for one.
- One adult profile must always remain. A profile changed from adult to child loses its PIN.
- No rate limit on PIN attempts: the PIN guards against accidents (see Consequences).

## Outcome (deployment)

- The server keeps listening on loopback by default (`DRAWTRAIL_ADDR=127.0.0.1:4780`); Tailscale Serve on the same machine is the only way in. Listening on the home network (`0.0.0.0:4780`) is a setting, documented with its costs in [DEPLOYMENT](../DEPLOYMENT.md): plain HTTP, and open to every device on the Wi-Fi.
- `GET /api/export` needs an adult acting profile, not a PIN: it reads, and the same data is available to the replica without either.
