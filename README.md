# Watch Sync for Lampa

<p align="center">
  <img src="assets/cover-en.jpg" alt="Watch Sync for Lampa" width="100%">
</p>

[![CI](https://github.com/mo3g666/watch-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/mo3g666/watch-sync/actions/workflows/ci.yml)
[![Pages](https://github.com/mo3g666/watch-sync/actions/workflows/pages.yml/badge.svg)](https://github.com/mo3g666/watch-sync/actions/workflows/pages.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

English | [Русский](README.ru.md)

**Watch Sync** keeps Lampa playback progress — exact timecode, season and episode — in sync across devices using Firebase Realtime Database or a self-hosted PocketBase server.

[Features](#features) • [Installation](#installation) • [Settings](#settings) • [Backends](#backends) • [How it works](#how-it-works) • [Development](#development)

## Features

- **Cross-device progress sync** — resume a movie or episode on any device from the same second.
- **Profiles** — each profile keeps its own watch history. Switch profiles from a button in the Lampa header.
- **Continue watching** — unfinished movies and series of the active profile appear on the home screen with posters, episode badges and progress bars.
- **Remove from Continue watching** — uncheck “History” in the card action menu of a Watch Sync card to delete the title from the profile, Lampa history and the cloud on all devices.
- **CUB sync off** — while Watch Sync is enabled and configured, Lampa’s CUB sync is disabled and the built-in home “Continue watching” row is hidden in favour of the Watch Sync row.
- **Lampa history sync** — the local `Timeline` and “History” bookmarks are rebuilt from the active profile, so stale records from other profiles do not leak in.
- **Bookmarks, Favorites and Watch Later** — the `book`, `like` and `wath` categories are synced between devices of the active profile. CUB marks (`look`, `viewed`, `scheduled`, `continued`, `thrown`) and `history` are not synced and are never lost. Checkbox changes in an open action menu are applied only after the menu closes, using the final checkbox state.
- **Works offline** — local mirror and a persistent outbox keep changes until the network is back.
- **Two storage backends** — Firebase Realtime Database (Spark-friendly REST) or self-hosted PocketBase.
- **Localized UI** — Russian for Russian Lampa, English for all other languages.
- **Header cleanup** — optionally hide the standard CUB button in the header while keeping the Watch Sync profile button.

## Installation

> [!TIP]
> The latest build from `main` is published to GitHub Pages and can be used directly in Lampa:
>
> `https://mo3g666.github.io/watch-sync/watch-sync.js`

1. Open **Settings → Extensions → Add plugin** in Lampa.
2. Paste the URL above and confirm.
3. Restart Lampa and open **Settings → Watch Sync**.

Tested with Lampa 4.56. The bundle is a self-contained ES5 IIFE and uses Lampa’s built-in jQuery.

### Build from source

Requires Node.js 22.12+.

```sh
npm ci
npm run build
```

The build produces `dist/watch-sync.js`. Host it over HTTPS and use its URL as the plugin URL. For a full local verification:

```sh
npm run typecheck && npm run build && npm run check:es5 && npm test
```

## Settings

Open **Settings → Watch Sync** in Lampa.

| Field | Description |
| --- | --- |
| Enable sync | Share progress with the configured database. |
| Backend | Firebase or PocketBase. |
| Database URL | Root HTTPS address of the RTDB or PocketBase, without `.json`, `/api` or `/_/` suffixes. This is not the plugin file URL. |
| Secret key | Same value on all devices and in the database rules. Use a random string of at least 24 characters. |
| Show “Continue watching” row | Controls visibility of the row on the home screen. |
| Hide CUB button in header | Hides the standard CUB button in the top bar; the Watch Sync button stays visible. Enabled by default. |
| Debug | Shows background read errors and runs a test read (`ping`) when enabled. A successful check does not guarantee write permission. |

> [!IMPORTANT]
> All devices must use the same backend, database URL and key. Settings apply without restarting Lampa; synchronization does not start without HTTPS and a non-empty key.

> [!NOTE]
> The plugin interface is localized: Russian when Lampa’s language is Russian, English for all other languages. Profile names and stored records are shown as saved in the database.

## Backends

### Firebase Realtime Database

1. In the [Firebase console](https://console.firebase.google.com/) create a **Realtime Database**, not Firestore, and copy its root URL, for example `https://example-default-rtdb.europe-west1.firebasedatabase.app`.
2. Under **Rules**, publish the rules below and replace both occurrences of `YOUR_SECRET_KEY` with your key.

```json
{
  "rules": {
    "lampa_sync": {
      "$secret": {
        ".read": "$secret === 'YOUR_SECRET_KEY'",
        ".write": "$secret === 'YOUR_SECRET_KEY'",
        "history": {
          "$profile": { ".indexOn": "updatedAt" }
        }
      }
    }
  }
}
```

3. Select **Firebase** in Lampa, enter the database URL and the same key. The plugin adds `/lampa_sync/<key>/` automatically and creates the initial profile on first connection to an empty database.

> [!WARNING]
> If you add the `lampa_sync` branch to an existing shared database, make sure its ancestors do not grant broader read or write access. The `updatedAt` index is required for loading the latest watches. Favorites are stored under `favorites/<profile>/<category>/<id>.json` and are covered by the same `$secret` rules.

### PocketBase

Install [PocketBase](https://pocketbase.io/docs/) on a server or in a container (for Proxmox there is a [community LXC script](https://community-scripts.org/scripts/pocketbase)) and publish it over HTTPS through a reverse proxy that passes the `X-Sync-Key` header and CORS preflight requests.

Create four Base collections:

| Collection | Fields |
| --- | --- |
| `sync_profiles` | `name` — required Text; `avatar` — Text; `created`, `updated` — Autodate. |
| `sync_settings` | `default_profile` — Relation to `sync_profiles`, max 1, no cascade delete. The adapter creates record `lwssyncsettings` when needed. |
| `sync_history` | `profile` — required Relation to `sync_profiles`, max 1, Cascade delete; `content_key` (required), `content_id`, `title`, `img`, `source`, `hash`, `component`, `device` — Text; `season`, `episode`, `time`, `duration`, `percent` — Number; `completed` — Bool; `card` — JSON; `updated` — Autodate. |
| `sync_favorites` | `profile` — required Relation to `sync_profiles`, max 1, Cascade delete; `category` (required) and `content_key` (required), `device` — Text; `card` — JSON; `created`, `updated` — Autodate. |

Enable autofill on create for `created`, and on create and update for `updated`. Add these unique indexes:

```sql
CREATE UNIQUE INDEX idx_sync_history_profile_content ON sync_history (profile, content_key);
CREATE UNIQUE INDEX idx_sync_favorites_profile_category_key ON sync_favorites (profile, category, content_key);
```

On all four collections set the same non-empty API rule for **List, View, Create, Update, Delete**, substituting your key:

```text
@request.headers.x_sync_key = "<key>"
```

Select **PocketBase** in Lampa, enter the root HTTPS proxy URL and the key. Do not use the PocketBase administrator password as the key.

## How it works

- Progress is uploaded with a 15-second debounce; failed uploads retry after 5 seconds.
- The active profile’s cloud history is polled every 60 seconds.
- The local mirror stores the active profile’s records, so the “Continue watching” row and history work without a network connection.
- Lampa’s `Timeline` and “History” bookmarks are rebuilt from the active profile’s cloud/mirror records.
- Clicking a card resumes playback from the saved timecode, season and episode.
- Removing a title is queued locally and sent as a cloud deletion with the same retry timer as progress uploads; on the next poll with an authoritative history snapshot (see Limitations), other devices drop records that are no longer in the cloud while keeping their pending changes.
- Favorites (`book`, `like`, `wath`) are synced as separate cloud records keyed by `String(card.id)`. Merging is last-write-wins by modification time, while local changes and deletions live in their own `lws_fav_*` queue. The first successful pull merges existing local favorites with the cloud without dropping cloud records. Checkboxes unchecked and rechecked in an open action menu are not sent, and the cloud projection is not written into native `favorite` while the menu is open.

## Development

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | TypeScript type check (no emit). |
| `npm run build` | Compile to ES5 and bundle `dist/watch-sync.js`. |
| `npm run check:es5` | Check the bundle for ES5 syntax and forbidden APIs. |
| `npm test` | Run the Vitest suite. |

The project uses TypeScript, esbuild, Vitest and Lampa’s global `$`; jQuery is not bundled.

## Limitations

- The local mirror, selected profile, snapshots and queues are isolated by backend, URL and key. Returning to the same connection reopens its local data; changing the key even on the same host selects a different space. The local fingerprint is not credential protection. There is no import from another space: on upgrade, old unscoped mirrors/drafts and the interim deletion queue are not replayed. Saved cloud history is downloaded again; unsent changes from the old format must be repeated if needed.
- HTTPS only. Data is not encrypted by the plugin on the server; HTTPS protects it in transit.
- One shared key grants full access to all profiles’ data, including deletion. The key is stored in `Lampa.Storage`; Firebase sends it in the URL, PocketBase in the `X-Sync-Key` header.
- While Watch Sync is enabled and configured, CUB bookmarks, timecodes, achievements and watch history are not synced to the CUB account; the built-in `continue_watch` row is hidden only on the home screen (category screens keep it). If another device uploads progress that was recorded before the deletion, the title can reappear.
- Reconciliation uses the latest history window, not a server deletion feed. Conversely, an older deletion delivered by an offline device may remove a newer watch on another device. A timed-out mutation is not confirmed or ordered by the client: the local retry delay only reduces the chance of overlap. Firebase retention cleanup requires an ETag and skips the record if it is unavailable; PocketBase rechecks the row under the local mutation slot but cannot make the final check and DELETE atomic across devices without server support.
- Removal is bound to the connection space, profile and row mount generation: cards from an old connection or a recreated profile cannot affect the new database. Deletion intent and acknowledgement are stored separately from the outbox/mirror, so a failed local cleanup cannot let an old draft resurrect the title. Mutations re-check the expected profile generation/record version (using ETag/`If-Match` where the API allows), and an uncertain outcome is not blindly retried.
- On a cold start without a verified local cache (first run, upgrade, new connection, profile read failure) the plugin does not rebuild Lampa’s native `Timeline` and bookmarks from an empty mirror; offline replay of pending intents still works. A failed bookmark read does not overwrite other bookmark categories.
- PocketBase can return an empty HTTP 200 page when a list rule hides records. Watch Sync does not treat an ambiguous empty history or lookup as proof of deletion; a truly empty history can leave cached entries visible, or keep a deletion in the queue, until there is positive evidence or new local playback replaces it.
- Firebase creates the initial profile only if absent and then reads the winning generation. Renaming a Firebase profile requires an ETag and cannot overwrite a recreated generation. A delayed successful history mutation is acknowledged only for its original intent and profile generation. If storage cannot retain a confirmation, only the previously recorded DELETE version is eligible for retry; old scoped deletion intents without version tracking are not blindly sent.
- A next-episode placeholder replacing a pending deletion shields the previous episode even if the cloud timestamp is ahead of the TV clock. Copies of row cards can remove a title only with the token of the still-mounted card.
- Favorites are keyed by the card `id`, like Lampa itself, so collisions of identical `id` values from different sources are inherited from Lampa. A profile’s favorites list is limited to `FAVORITES_LIMIT = 200` records; when the response is exactly at the limit, missing records are not treated as deleted. The stored card is a snapshot taken when it was added; source metadata changes do not rewrite an existing record until it is updated.
- Player events with a distinguishable title, episode or hash cannot replace the active playback session. Identical timeline events with no session marker, and destroy events with no identity, cannot always be attributed to their original session.

---

Copyright © 2026 Nikita Kudiyarov
