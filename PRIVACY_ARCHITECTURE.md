# Privacy & Security Architecture — Aria Companion

This document describes how Aria isolates user data, protects server credentials, prevents cross-user or cross-session leaks, and guarantees permanent deletion across browser and server storage layers.

## 1. Trust Boundaries & Data Flow

```text
+-----------------------------------+        Same-Origin HTTPS + X-Aria-Client: 1        +----------------------------------+
| Browser Client (React SPA + PWA)  |  ----------------------------------------------->  | Express API Server (server.ts)   |
| - Scoped localStorage profiles    |                                                    | - Server-only process.env keys   |
| - Ephemeral memory & React state  |  <-----------------------------------------------  | - Per-IP & per-route rate limits |
| - Service Worker (NetworkOnly /api|        JSON responses (no-store, no stack trace)    | - Endpoint URL & size validation |
+-----------------------------------+                                                    +----------------------------------+
                                                                                                       |
                                                                                                       v (Server-side only)
                                                                                           Gemini API / Resend / Public Feeds
```

### Key Architectural Boundaries
- **Server-Only Secrets:** Private credentials (`GEMINI_API_KEY`, `RESEND_API_KEY`, and optional `ARIA_API_TOKEN`) live exclusively in server `process.env`. Client source (`src/`) and production bundles (`dist/`) never reference or embed server secrets.
- **Public Firebase Client Config:** `firebase-applet-config.json` contains standard public Firebase web client routing identifiers (protected by `firestore.rules` ownership and verified-email checks rather than client secrecy).
- **No Cookie Sessions or Persistent Client Tokens:** The browser app does not set cookies (`document.cookie` is unused) and strips any `modelProvider.apiKey` property before persisting `settings` to `localStorage` or exporting JSON backups.

## 2. Client Storage Isolation (`src/lib/storageVault.ts`)

- **Profile Registry (`aria_profiles_registry_v1`):** Tracks distinct local user profiles on the same browser origin and the active `activeProfileId`.
- **Profile-Scoped Keys (`aria_v2_p_<profileId>_<domain>`):** Every persistent client domain (`settings`, `messages`, `study_messages`, `study_prefs`, `tech_messages`, `tech_prefs`, `memories`, `knowledge`, `studio_artworks`, `studio_tracks`, `studio_local_music`) is partitioned under the active profile's namespace.
- **One-Time Legacy Migration:** Legacy unscoped keys (`aria_companion_*`, `aria_study_*`, `aria_tech_*`, `aria.studio.*`) are migrated once into `default` and deleted so no shared keys remain.
- **Atomic Hydration Guards (`src/App.tsx`, `src/components/StudioPanel.tsx`):** Profile creation and switching pause React persistence effects (`hydratedProfileRef` and `suppressPersistRef`) until target profile state is hydrated, preventing cross-profile writes during transitions.

## 3. Cloud Isolation Rules (`firestore.rules` & `security_spec.md`)

When Firebase/Firestore is used:
- **Deny-by-Default Root Rule:** Unspecified paths are denied (`allow read, write: if false`).
- **Owner & Verified-Email Enforcement:** Every user record (`/users/{userId}` and nested `private`, `companions`, `messages`, `memories`, `knowledge`, `usageEvents`) requires `request.auth != null`, `request.auth.token.email_verified == true`, and matching `request.auth.uid == userId`.
- **Strict Field Allowlists:** Writes reject unexpected or spoofed keys (`hasOnly(...)`) and enforce immutable `ownerId`, `uid`, and server timestamps (`request.time`).

## 4. Permanent Deletion Architecture

Triggering **Clear All Conversations & Memories** (`handleClearAllData` -> `wipeAllAriaData`) clears five storage layers atomically:
1. **Browser `localStorage`:** Removes all legacy `v1`/`v2` keys, all profile namespaces (`aria_v2_p_*`), `aria_*`, `aria.*`, and `firebase:*` keys.
2. **Browser `sessionStorage`:** Calls `sessionStorage.clear()`.
3. **Browser `IndexedDB`:** Enumerates all databases via `indexedDB.databases()` plus known Aria, Workbox, and Firebase database names and deletes each store.
4. **Service Worker Cache Storage:** Iterates `caches.keys()` and deletes every cached bucket; `/api/*` requests use Workbox `NetworkOnly` (`vite.config.ts`) so API responses are never cached offline.
5. **Server Memory & Disk Indexes:** Calls `POST /api/autonomous/clear` and `POST /api/self-train/clear` to wipe in-memory arrays and overwrite/truncate `.aria-data/autonomous-library.json`, `.aria-data/self-training.json`, and `.aria-data/auto-training-dataset.jsonl`.

Post-wipe resurrection is prevented via `suppressPersistRef`, `didMountPersistRef`, remounting Studio components with a bumped `wipeNonce`, and removing default starter memory seeding on empty storage.

## 5. Backend API & Outbound Network Safeguards (`server.ts`, `server/rateLimiter.ts`, `server/modelProviders.ts`)

- **Request Verification & Origin Guards:** Every `/api/*` response sets `Cache-Control: no-store`. Middleware blocks `Sec-Fetch-Site: cross-site` (`403`), cross-origin `Origin` headers (`403`), mutating requests lacking `X-Aria-Client: 1` (`403`), and invalid/missing Bearer tokens when `ARIA_API_TOKEN` is set (`401` via `crypto.timingSafeEqual`).
- **Rate Limiting:** `trust proxy` enabled with isolated per-IP buckets: `120/min` global `/api`, `45/min` news/search, `30/min` AI generation & mutations, `20/min` model provider & local music proxy tests, and `10/hr` feedback submissions, emitting `X-RateLimit-*` and `Retry-After` headers.
- **Payload Caps:** `256KB` default JSON body limit on `/api/*` and `6MB` exclusively on `/api/chat` for image attachments, returning structured JSON `413` responses.
- **Outbound URL & Error Hygiene:** Provider and web-reader URLs block non-HTTP(S) schemes, embedded credentials, cloud metadata addresses, private/VPC IP ranges, redirects, and app self-port targets. Server `X-Powered-By` is disabled and catch blocks return sanitized error strings free of stack traces, internal file paths, and environment variable names.
