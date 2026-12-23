# Operations: environment, backups, interfaces

This is the operator's reference for the Ghostmaxxing backend. It is written to
render as a JSDoc `@tutorial` (point `npx jsdoc` at `tutorials/`) but reads fine
as plain Markdown.

## Environment variables

### Networking & identity
- **`HOST`** (default `0.0.0.0`) — bind address. `0.0.0.0` allows LAN access.
- **`PORT`** (default `4040`) — HTTP port. nginx proxies to `127.0.0.1:PORT`.
- **`LAB_BASE_URL`** — the public HTTPS origin embedded in actor and post IDs
  (e.g. `https://ghostmaxxing.vecna.eu`). This is the federated identity origin,
  not the CLI target. Changing it changes every actor id.
- **`LAB_API_URL`** (default = base) — where CLIs (`manual-*.js`) send control
  requests. Keep this local (`http://127.0.0.1:PORT`) even when `LAB_BASE_URL`
  is public, to avoid DNS hairpin/TLS/proxy surprises.

### Storage locations
- **`LAB_DATA_DIR`** (default `./data`) — durable state (see backups).
- **`GSTMXX_GHOSTYLES_RATE_WINDOW_MS`** (default `900000` = 15 min) and
  **`GSTMXX_GHOSTYLES_RATE_MAX`** (default `120`) — per-IP limit on the public
  Ghostyle list, entry, and file endpoints.
- **`GSTMXX_GHOSTYLE_SUBMIT_RATE_WINDOW_MS`** (default `3600000` = 1 hour) and
  **`GSTMXX_GHOSTYLE_SUBMIT_RATE_MAX`** (default `10`) — per-IP limit on
  `POST /api/ghostyle-submissions`, the Ghostyles sent from Ghostyle Showroom
  and Ghostyle Editor.
- **`GSTMXX_STORAGE_DIR`** (default `./storage`) — media.
- **`LAB_CLIENT_INTERFACE_DIR`** / **`GSTMXX_CLIENT_INTERFACE_DIR`** — optional
  path to the built static client, served as a top-priority layer for
  single-process development. In production nginx serves the client instead.

### Auth & secrets
- **`LAB_POST_TOKEN`** — Bearer token guarding the control API
  (`POST /api/posts`, `/api/posts/:id/announce`, `/api/digests/run`). Set a
  strong value whenever the port is reachable from the internet. Reads stay
  public.
- **`GSTMXX_ADMIN_USER`** / **`GSTMXX_ADMIN_PASS`** — HTTP Basic Auth for the
  moderation UI and the news composer under `/api/admin`. **Change the
  defaults.**

### Behaviour tuning
- **`GSTMXX_FILTERS`** — comma-separated filter-actor handles to enable
  (default: `ghostyles-pictures,ghostyles-video,ghostyles-daily,ghostyles-weekly,ghostyles-top-rated`).
  A handle's behaviour is derived by parsing it; add a new one just by listing
  it. Unparseable handles are ignored.
- **`GSTMXX_DIGEST_INTERVAL_MS`** (default `300000` = 5 min) — how often the
  in-process scheduler checks whether any digest window is due.
- **`GSTMXX_STALE_DAYS`** (default `14`) — pending uploads older than this are
  swept (media removed, ledger marked deleted).
- **`GSTMXX_UPLOAD_RATE_WINDOW_MS`** (default `900000` = 15 min) and
  **`GSTMXX_UPLOAD_RATE_MAX`** (default `20`) — per-IP limit on `POST
  /api/uploads`.

### Face sets for research
See `tutorials/face-sets.md` for the whole feature.
- **`GSTMXX_FACE_CHECK_PYTHON`** (default `python3`) — the Python that has the
  `mediapipe` package. Without it `POST /api/face-sets` answers 503.
- **`GSTMXX_FACE_LANDMARKER_MODEL`** — path of `face_landmarker.task`. Default:
  `lab-js/vendor/` in the client folder, then in `../ghostmaxxing`.
- **`GSTMXX_FACE_CHECK_ISOLATE`** (`unshare` or unset) — run the face check in
  a network namespace with no interface. Recommended on Linux.
- **`GSTMXX_FACE_SETS_RATE_WINDOW_MS`** (default `86400000` = 24 h) and
  **`GSTMXX_FACE_SETS_RATE_MAX`** (default `5`) — per-IP limit on `POST
  /api/face-sets`.
- The 30 days before a pending face set is deleted are not a setting: the
  consent text promises that number.

### Diagnostics (optional) and test-only
- **`DEBUG`** — enable structured logs, e.g. `DEBUG=gstmxx:flow` (also `http`,
  `store`, `activitypub`). Tokens and post bodies are never logged.
- **`NODE_ENV=test`** plus **`GSTMXX_MOCK_VIDEO_PROCESSING=1`** and
  **`GSTMXX_MOCK_FFPROBE=video|other`** bypass ffmpeg/ffprobe in the test suite.
  Never set these in production.

## nginx and JavaScript modules

The static client uses `.js` and `.mjs` files. nginx must serve both with a
JavaScript MIME type. Older nginx MIME tables may only include `.js`. Add `mjs`
to the existing JavaScript entry in `/etc/nginx/mime.types`:

```nginx
application/javascript js mjs;
```

Then check and reload nginx:

```sh
sudo nginx -t && sudo systemctl reload nginx
curl -I https://ghostmaxxing.vecna.eu/lab-js/ghostyle-format.mjs
```

The response must be `200` with a JavaScript content type.

## What to back up

Back up, treated as **secrets** where noted:
- **`data/`** — the whole directory:
  - `data/posts/` — published posts.
  - `data/uploads/` — the moderation ledger.
  - `data/keys.json` **(secret)** and `data/followers.json` — the **federated
    identity**. Lose these and the instance changes identity; every remote
    follower must re-follow.
  - `data/fedify-kv.json` — federation KV (inbox dedup, delivery queue).
  - `data/digests.json` — per-filter digest state.
  - `data/ghostyles/` — the published Ghostyles, one JSON file for each.
  - `data/ghostyle-submissions/` — Ghostyles sent from Ghostyle Showroom and
    Ghostyle Editor that wait for a review.
- **`storage/approved/`** and **`storage/thumbnails/`** — published media.

- **`data/face-sets/`** — the ledger of the face sets given for research.
- **`storage/research/`** — public synthetic research data (also in git).

Decide before you back up:
- **`storage/face-sets/approved/`** — faces of volunteers. A backup keeps a
  face after its owner deleted it. Leave it out, or keep these backups
  encrypted and short-lived (`tutorials/face-sets.md`).

Do **not** back up:
- **`storage/face-sets/incoming/`** and **`storage/face-sets/exports/`** —
  temporary copies of faces.
- **`storage/incoming/`** — ephemeral pre-moderation media.
- the built static client — regenerate it from the client repo.

## The interfaces

1. **Public web + preview.** `GET /posts/:id` is content-negotiated: browsers
   get an Open Graph HTML page, fediverse servers get the ActivityPub object.
   The HTML uses the installed site's shared stylesheet. Cached HTML checks
   the live post API and displays the removal notice when the post is gone.
   The nginx post cache key is versioned to replace old cached HTML on deploy.
   Plus `/feed/<actor>.xml` and `/feed/all.xml` (RSS), and the media paths
   `/videos/`, `/clipboard/`, `/thumbnails/`.
2. **Federation (server-to-server).** `/.well-known/webfinger`, the actor
   documents and inboxes under `/federation/`, for both raw actors (`video`,
   `ghostyles`, `news`, `clipboard`) and the enabled filter actors. Handles
   Follow/Undo, Like/Undo(Like), and delivers Create/Announce/Delete.
3. **Media moderation.** Open `/api/admin/` with the moderation login. Select
   Pending, Approved or both, then select the media types. Each change refreshes
   the list. Review the public caption and the optional Ghostyle ID before
   approval. Approval saves edits and publishes the caption as both the post
   and attachment text. An empty caption uses the default text.
   To revise a published upload, select **Withdraw for review**. The server
   removes the post, moves the media and thumbnail back to `storage/incoming/`
   and requests deletion from followers. A remote server or cache may retain
   a copy. The pending expiry period starts again. Rejection deletes the files.
   Approval reuses the processed files and creates a new post. The original
   receipt still works. Keep incoming, approved and thumbnails on one filesystem
   so the server can rename files between them.
4. **News composer.** `/api/admin/compose` (Basic Auth): staff authoring of text
   + image updates, published directly without the moderation queue.
5. **Control API.** `POST /api/posts`, `/api/posts/:id/announce`,
   `/api/announce/:handle`, `/api/digests/run` — Bearer `LAB_POST_TOKEN`.
6. **CLIs.** `node manual-add-post.js`, `node manual-quote-picture.js` for
   scripted posting/quoting against `LAB_API_URL`.
7. **Ghostyle list API.** `GET /api/ghostyles` provides stable, paginated
   entries; `GET /api/ghostyles/:id` provides one entry; and
   `GET /api/ghostyles/:id/ghostyle.json` serves the file. To publish a
   Ghostyle, check it in a ghostmaxxing checkout with
   `npm run validate:ghostyle -- <file>`, then copy it to
   `data/ghostyles/<id>.json`. The id matches
   `^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$` and is unique: a second file with the
   same id is not possible. Files stay within 256 KiB. The server returns
   CORS headers because the files may be read from a mirrored site. A
   Ghostyle is data: the client parses and checks it and runs no code from
   it.
8. **Ghostyles sent for a review.** A person can send a Ghostyle that they
   made in Ghostyle Showroom or in Ghostyle Editor. Review them at
   `/api/admin/ghostyles/` with the moderation login. **Accept, publish and
   announce** writes `data/ghostyles/<id>.json` and publishes a post of
   `@ghostyles`; **Reject** removes the Ghostyle. Reject a Ghostyle whose
   shapes draw a word, a symbol or an insult on the face. If the delivery to
   the followers fails, the post stays: send it again with
   `POST /api/posts/<post id>/announce`.

## Upgrade to the JSON Ghostyles

This version serves Ghostyles as JSON files and refuses Ghostyle source code.
Do these steps on the backend host, with the same `LAB_DATA_DIR` as the
service, before you start the new version:

1. Delete the Ghostyles of the JavaScript format. The new list reads every
   `.json` file in `data/ghostyles/` as a Ghostyle, so `catalog.json` stops
   the list with an error:

   ```sh
   rm -r data/ghostyles/catalog.json data/ghostyles/modules
   ```

2. Find the fuzzer results of the legacy `2026-11-v1` package. They are
   private and some of them contain Ghostyle source code:

   ```sh
   grep -l '"consentVersion": "2026-11-v1"' data/fuzzer-results/*.json
   ```

   Delete the files that the command lists. Do not delete the other files:
   they are the Public Research.

3. Publish the new Ghostyles as `data/ghostyles/<id>.json`, as in the
   Ghostyle list API section above.

## Upgrade: Ghostyles without a description

This version removes `description` from the Ghostyle format and requires
`generator.tool`: the tool that made the Ghostyle. A published file with a
`description`, or without `generator.tool`, stops the list with an error.
Check each file in a ghostmaxxing checkout of the same version:

```sh
npm run validate:ghostyle -- /path/to/data/ghostyles/*.json
```

Remove `description` from each file that the command reports, add a
`generator` such as `{ "tool": "ghostyle-fuzz" }` if the file has none, and
check the files again.
