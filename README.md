# Watch Sync for Lampa

English | [Русский](README.ru.md)

Watch Sync synchronizes playback progress across devices through Firebase Realtime Database or PocketBase: timecode, season and episode. Each profile has its own history. The active profile is selected with a button in the Lampa header, and unfinished watches appear in the “Continue watching” row. When the network is temporarily unavailable, queued records stay on the device until the next successful upload.

## Build and installation

From the project root run:

```sh
npm ci
npm run build
```

The build produces `dist/watch-sync.js` — a self-contained ES5 bundle for Lampa. The latest build from `main` is published to GitHub Pages at `https://mo3g666.github.io/watch-sync/watch-sync.js`. You can also host the file on your own HTTPS server. On every device open “Settings → Extensions → Add plugin”, paste the file URL and restart Lampa.

For a local check run: `npm run typecheck && npm run build && npm run check:es5 && npm test`.

## Settings in Lampa

Open “Settings → Watch Sync”:

| Field | What to enter |
| --- | --- |
| Enable sync | Turn on progress exchange with the database. |
| Backend | Firebase or PocketBase. |
| Database URL | Root HTTPS address of the RTDB or PocketBase, without `.json`, `/api` or `/_/` suffixes. This is not the plugin file URL. |
| Secret key | The same value on every device and in the database rules. Use a random string of at least 24 characters; Latin letters and digits work with both backends. |
| Show “Continue watching” row | Controls visibility of the row on the home screen independently of the connection state. |
| Hide CUB button in header | Hides the standard CUB button in the top bar; the Watch Sync button stays visible. Enabled by default. |
| Debug | Shows background read errors. When enabled, a test read (`ping`) runs without writing test records. A successful check does not guarantee write permission. |

Settings are applied without restarting. All devices must use the same backend, URL and key. Without HTTPS or with an empty key cloud sync does not start.

## Language

The plugin interface is localized: Russian is used when Lampa’s language is Russian, and English is used for all other languages. Profile names and stored records are shown as saved in the database.

## Firebase Realtime Database

1. In the [Firebase console](https://console.firebase.google.com/) create a **Realtime Database**, not Firestore. Copy the base address, for example `https://example-default-rtdb.europe-west1.firebasedatabase.app`.
2. Under **Rules** publish the rules below, replacing both occurrences of `YOUR_SECRET_KEY` with your key. If you add the `lampa_sync` branch to an existing shared database, make sure its ancestors do not grant broader read or write access.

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

3. In Lampa select Firebase, enter the copied address and the same key. The plugin adds `/lampa_sync/<key>/` automatically and creates the initial profile on first connection to an empty database. The `updatedAt` index is required for loading the latest watches.

## PocketBase on your server

Install [PocketBase](https://pocketbase.io/docs/) on a server or in a container. For Proxmox there is a [community LXC script](https://community-scripts.org/scripts/pocketbase). Publish the server through an HTTPS reverse proxy with a certificate trusted by the devices. The proxy must pass the `X-Sync-Key` header and CORS preflight requests; if you restrict CORS, allow Lampa’s origin and the `X-Sync-Key` and `Content-Type` headers.

In the admin panel create three Base collections:

| Collection | Fields |
| --- | --- |
| `sync_profiles` | `name` — required Text; `avatar` — Text; `created` and `updated` — Autodate. |
| `sync_settings` | `default_profile` — Relation to `sync_profiles`, max 1, no cascade delete. The adapter creates record `lwssyncsettings` when needed; you do not need to add it manually. |
| `sync_history` | `profile` — required Relation to `sync_profiles`, max 1, Cascade delete enabled; `content_key` (required), `content_id`, `title`, `img`, `source`, `hash`, `component`, `device` — Text; `season`, `episode`, `time`, `duration`, `percent` — Number; `completed` — Bool; `card` — JSON; `updated` — Autodate. |

For `created` enable autofill on create; for `updated` enable autofill on create and update. The plugin uses `updated` as the server-side timestamp of the progress record. Add this index to `sync_history`:

```sql
CREATE UNIQUE INDEX idx_sync_history_profile_content ON sync_history (profile, content_key);
```

On all three collections set the same non-empty API rule for **List, View, Create, Update, Delete**, substituting your key:

```text
@request.headers.x_sync_key = "<key>"
```

In Lampa select PocketBase, enter the root HTTPS proxy address and the key. Do not use the PocketBase administrator password as the key.

## How it works

- Progress is saved to the cloud with a 15-second debounce; queued changes are retried after 5 seconds on failure.
- The active profile’s cloud history is polled every 60 seconds.
- Lampa’s local `Timeline` and “History” bookmarks are rebuilt from the active profile’s cloud/mirror records, so stale records from other profiles do not leak into the active profile.
- The “Continue watching” row shows unfinished records of the active profile with posters, episode badges and progress bars.
- The header profile button opens the profile list; the selected profile is kept locally and synchronized with the database.

## Limitations v1

- There is no history import or migration between backends. The local mirror and outbox are tied to profile identifiers rather than the database URL: do not point the same device at someone else’s database.
- HTTPS only. Data is not encrypted by the plugin on the server; HTTPS protects it in transit.
- One shared home key gives full access to all profiles’ data, including deletion. The key is stored in `Lampa.Storage`; Firebase sends it in the URL, PocketBase in the `X-Sync-Key` header. Do not publish the key, Firebase request URLs or network dumps; do not log the key on the proxy.

## License

Copyright (C) 2026 Nikita Kudiyarov ([@mo3g666](https://github.com/mo3g666)).

Licensed under the GNU General Public License v3.0. See [LICENSE](LICENSE).
