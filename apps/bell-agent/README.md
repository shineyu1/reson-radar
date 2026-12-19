# `@reson/bell-agent`

Standalone lightweight X Web Push passive listener skeleton.

## Architecture
- Launches slimmed headless Chromium (`about:blank` + background `sw.js` Service Worker; ~100–160MB per account).
- **100% passive read-only**: never clicks, follows, or mutates X account state.
- **Never** sets `--disable-background-networking` (required for FCM / Web Push).
- Strips all video URLs; retains only text, external links, and photo URLs.
- Signs and posts deduplicated payloads to `POST /api/v1/internal/bell-event` with `X-Internal-Token` + `X-Bell-Signature` (HMAC-SHA256) and sends 60s heartbeats to `POST /api/v1/internal/bell-heartbeat`.
