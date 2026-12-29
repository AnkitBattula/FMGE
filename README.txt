# FMGE Render project

This project serves the FMGE video library and its API from one Node.js service. Sign-in order is: Telegram OTP (and 2FA password if enabled) -> CGAuth license key -> library. A valid license cookie skips the license screen on refresh and (by default) across restarts.

## Render deployment

- Runtime: Node
- Build command: `npm ci`
- Start command: `npm start`
- Root directory: repository root

Render reads the secret variables from its Environment settings. Add these from the CGAuth panel:

- `CGAUTH_API_KEY`
- `CGAUTH_API_SECRET`
- `CGAUTH_SSL_KEY` — the current SHA-256 certificate fingerprint is set in `render.yaml`; update it if CGAuth rotates its certificate.
- `CGAUTH_APP_NAME` — exact app name shown by CGAuth under My Applications
- `CGAUTH_APP_VERSION` — must match the version returned by CGAuth (default `1.0.0`)

The API secret and SSL key are used only by `server.js`; they are never sent to the browser or included in the deployment ZIP. Do not commit `.env`. `render.yaml` declares the CGAuth values as unsynchronized secrets so Render prompts for them.

CGAuth binds a license to a per-browser random device ID saved in local storage. Browsers do not expose a hardware serial number. Clearing local storage or using a different browser can therefore require a CGAuth HWID reset.

A successful CGAuth license check creates a signed, HTTP-only session cookie for up to 12 hours or until the license expires. The session cookie is validated on each page load, so once a license is verified, users do not need to re-enter it on page refresh or after server restarts. The cookie persists in the browser and is automatically validated by the server.

## Telegram course service

The video library uses the Telegram TDLib account configured on the server. Set `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_PHONE_NUMBER`, and (if two-step verification is enabled) `TELEGRAM_PASSWORD` as private Render environment variables. They are server-side only and are not sent to the page or stored in the repository. The sign-in screen never asks for the phone number: it goes straight to the Telegram OTP, then the CGAuth license screen, then the library.

The Render Free service has no persistent disk and can sleep. TDLib session files are saved to a snapshot (see below) and restored on wake-up, so a saved snapshot resumes the Telegram session without a new OTP. If no usable snapshot exists (first deployment, or the session was revoked), the user is shown the OTP box and must enter the code Telegram sends.

## Surviving Render free-tier sleep and restarts

The free Web Service sleeps after inactivity and has an ephemeral disk, so the TDLib database would normally be lost on every wake-up. `persist.js` snapshots the TDLib database directory (`data/database`) to:

- **Render Key Value** (`REDIS_URL`, 25 MB free plan) — primary store, snapshot base64-encoded and capped at 20 MB.
- **Render Postgres** (`DATABASE_URL`, 1 GB free for 30 days) — durable fallback in the `app_state` table. Recreate/upgrade the database after the 30-day free window if you rely on it.

Snapshots are taken right after Telegram sign-in completes, every `SESSION_SNAPSHOT_INTERVAL_MS` (default 5 minutes) while idle, and on `SIGTERM`/`SIGINT` (Render sends `SIGTERM` when scaling down or restarting). TDLib is closed gracefully before each snapshot and reopened afterwards. On boot the server restores the latest snapshot from Key Value, falling back to Postgres, so the Telegram account stays signed in without a new login code.

Screen saver / spin-down behavior is unchanged: the first request after sleep may take a few seconds while the service starts and restores the snapshot. `GET /healthz` reports the Telegram auth state, restore source, and whether Key Value/Postgres are connected.

By default the Telegram session **and** the 12-hour CGAuth license cookie both survive restarts/wakes (`OTP_ONLY_LOGIN=false` and `LICENSE_REQUIRE_LOGIN_AFTER_RESTART=false`). Set `OTP_ONLY_LOGIN=true` only if you explicitly want a fresh Telegram OTP on every boot, or `LICENSE_REQUIRE_LOGIN_AFTER_RESTART=true` to require the license key again after every restart.

`render.yaml` defines a single Web Service (which serves both the API and the frontend from `public/`), a Key Value instance, and a Postgres instance. The old separate static site (`fmge-web`) is no longer needed.

## Local setup

Copy `.env.example` to `.env`, fill in private values, then run `npm ci` and `npm start`. The `.env` file is ignored by Git and is not included in the ZIP.

