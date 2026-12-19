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
  Ghostyle list, entry, and module endpoints.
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
  - `data/ghostyles/catalog.json` and `data/ghostyles/modules/` — published
    Ghostyle metadata and executable source modules.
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
   Plus `/feed/<actor>.xml` and `/feed/all.xml` (RSS), and the media paths
   `/videos/`, `/clipboard/`, `/thumbnails/`.
2. **Federation (server-to-server).** `/.well-known/webfinger`, the actor
   documents and inboxes under `/federation/`, for both raw actors (`video`,
   `ghostyles`, `news`, `clipboard`) and the enabled filter actors. Handles
   Follow/Undo, Like/Undo(Like), and delivers Create/Announce/Delete.
3. **Moderation.** `/api/admin/` (Basic Auth): the pending queue, authenticated
   media preview, approve (ffmpeg privacy-strip → publish → federate), reject.
4. **News composer.** `/api/admin/compose` (Basic Auth): staff authoring of text
   + image updates, published directly without the moderation queue.
5. **Control API.** `POST /api/posts`, `/api/posts/:id/announce`,
   `/api/announce/:handle`, `/api/digests/run` — Bearer `LAB_POST_TOKEN`.
6. **CLIs.** `node manual-add-post.js`, `node manual-quote-picture.js` for
   scripted posting/quoting against `LAB_API_URL`.
7. **Ghostyle list API.** `GET /api/ghostyles` provides stable, paginated
   metadata; `GET /api/ghostyles/:id` provides one entry; and
   `GET /api/ghostyles/:id/module.js` serves the module. To publish an entry,
   add its metadata to `data/ghostyles/catalog.json` and its UTF-8 module to
   `data/ghostyles/modules/<id>.js`. The catalog is a JSON array with IDs
   matching `^[a-z0-9][a-z0-9-]{0,63}$`; module files must include a complete
   `==Ghostyle==` / `==/Ghostyle==` header, avoid `import`, and stay within
   512 KiB. The server supplies the module URL and SHA-256, and returns CORS
   headers because modules may be read from a mirrored site. Only add reviewed
   modules: the client executes them in the page with access to camera data.
