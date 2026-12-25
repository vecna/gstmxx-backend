# Ghostmaxxing backend

A single Node/Express process that serves the Ghostmaxxing web, upload,
moderation, RSS, and ActivityPub surfaces. State is flat JSON plus media on
disk; there is no database. ActivityPub is handled by Fedify and bridged through
the same public origin as browser requests.

## The one idea

```text
published post record
└── data/posts/<uuid>.json
    ├── GET /posts/:id as HTML preview
    │   └── services/preview.js
    ├── GET /posts/:id as ActivityPub object
    │   └── server.js Fedify object builders
    ├── GET /feed/<actor>.xml
    │   ├── routes/feeds.js
    │   └── services/xml.js
    └── outbound federation delivery
        ├── @fedify/fedify
        └── data/fedify-kv.json
```

One published post lives in `data/posts/<uuid>.json` and becomes four things at
the same URL: an Open Graph web page, an ActivityPub object, an RSS item, and a
federated activity delivered to followers.

Raw actors are `video`, `ghostyles`, `news`, and `clipboard`. Filter actors are
derived from their handles by `lib/digest.js`: echo filters re-share matching
media immediately, and digest filters publish one quote-style pick per window.

## server.js

```text
npm start / npm run dev / npm run debug
└── server.js
    ├── package.json
    ├── env.example -> process.env
    ├── paths.js
    │   ├── data/posts/*.json
    │   ├── data/uploads/*.json
    │   ├── data/keys.json
    │   ├── data/followers.json
    │   ├── data/fedify-kv.json
    │   ├── data/digests.json
    │   ├── data/fuzzer-results/*.json
    │   └── storage/{incoming,approved,thumbnails}/
    ├── postStore.js -> debugLog.js
    ├── uploadStore.js -> debugLog.js
    ├── digestStore.js
    ├── lib/digest.js
    ├── routes/uploads.js
    │   ├── uploadStore.js
    │   ├── services/media.js
    │   └── services/videoValidation.js
    ├── routes/admin.js
    │   ├── admin/index.html
    │   ├── admin/compose.html
    │   ├── uploadStore.js
    │   ├── postStore.js
    │   ├── services/video.js -> services/media.js
    │   ├── services/media.js
    │   └── services/news.js -> services/preview.js
    ├── routes/feeds.js -> services/xml.js
    ├── routes/latest.js -> services/news.js
    ├── routes/fediverse.js -> services/news.js
    ├── routes/fuzzer-results.js -> fuzzerResultStore.js
    ├── routes/ghostyles.js -> ghostyleStore.js
    ├── routes/ghostyle-submissions.js
    │   ├── ghostyleSubmissionStore.js
    │   └── lib/ghostyle-format.mjs
    ├── routes/admin-ghostyles.js
    │   ├── admin/ghostyles.html
    │   ├── ghostyleSubmissionStore.js
    │   ├── services/ghostyleAnnouncement.js -> postStore.js
    │   └── lib/ghostyle-format.mjs
    ├── services/cleanup.js -> services/media.js
    ├── services/likes.js
    ├── services/preview.js
    ├── public/
    └── client-interface/.keep
```

`server.js` is the primary runtime entry point. It creates the Express app,
mounts Fedify on `/.well-known` and `/federation`, serves the lab UI from
`public/`, serves an optional built client from `client-interface/`, exposes the
control API, and starts background cleanup/digest work.

Use `npm run serve` (an alias of `npm start`) to serve the staged client and API
from one origin. `GSTMXX_CLIENT_INTERFACE_DIR` or the legacy
`LAB_CLIENT_INTERFACE_DIR` can point at an isolated staged client directory;
the frontend integration harness uses this to avoid modifying the checkout.

Requires Node >= 20.16. On Debian or Ubuntu, install the system packages for
video approval (`ffmpeg` and `ffprobe`) and the face check:

```sh
sudo apt install ffmpeg python3 python3-venv libegl1 libgles2 libgl1
```

As the service user, from the backend checkout, install the Python packages:

```sh
python3 -m venv face-check-venv
face-check-venv/bin/python -m pip install mediapipe opencv-python-headless numpy
```

From the backend checkout, install the Node dependencies and create the
configuration file for a new installation:

```sh
npm ci
cp env.example env
```

Set `GSTMXX_FACE_CHECK_PYTHON` in `env` to the absolute path of
`face-check-venv/bin/python`. Set `GSTMXX_FACE_LANDMARKER_MODEL` to the
`lab-js/vendor/face_landmarker.task` file in the deployed client. See the
[face-set installation guide](tutorials/face-sets.md) for configuration,
network isolation and the start-up check. Start the backend with `npm start`.

## manual-add-post.js

```text
npm run post
└── manual-add-post.js
    ├── postClient.js
    │   ├── fedibasic.env or --env-file
    │   ├── LAB_API_URL / PORT
    │   └── LAB_POST_TOKEN
    └── POST /api/posts
        └── server.js -> postStore.js -> data/posts/<uuid>.json
```

`manual-add-post.js` is the CLI entry point for creating a single text,
picture, or quote post through the control API. It can store drafts or publish
immediately with `--publish`.

Example:

```bash
npm run post -- --actor news --publish -- "hello from the CLI"
```

## manual-quote-picture.js

```text
npm run quote-picture
└── manual-quote-picture.js
    ├── postClient.js
    ├── POST /api/posts for the original image post
    ├── POST /api/posts for the quote post
    └── optional POST /api/posts/:id/announce for both posts
```

`manual-quote-picture.js` is the CLI entry point for testing the local quote
authorization flow. It creates an image post, creates a second post quoting it,
and can announce both after both records exist.

## Public and lab files

```text
browser
├── GET /
│   └── public/index.html
│       ├── /static/index.css -> public/index.css
│       └── /static/index.js -> public/index.js
├── GET /lab/
│   └── public/index.html
└── POST /api/announce/:handle
    └── /static/<handle>.json
        ├── public/video.json
        ├── public/ghostyles.json
        ├── public/news.json
        └── public/clipboard.json
```

`public/` is a diagnostic lab, not the production client. It checks health,
config, followers, WebFinger, actor JSON, post creation, and static-object
announce behavior. The four actor JSON files are still used as diagnostic
objects for `/api/announce/:handle`.

`client-interface/.keep` has no code content, but it preserves the optional
static-client directory that `server.js` mounts ahead of backend routes when a
client build is present.

## Local Fuzzer Public Research beta

| Endpoint | Behavior |
| --- | --- |
| `POST /api/fuzzer-results` | Accepts the consented `2026-11-v2` package and returns its public `submissionId`. |
| `GET /api/fuzzer-results?limit=20&before=<id>` | Returns dataset totals, public submission summaries, and a `nextBefore` cursor if another page exists. |
| `GET /api/fuzzer-results/:id` | Returns the structured public experiment, linked research, and maintainer notes. |

The public client uses `/research.html` and `/research-submission.html?id=<id>`.
The backend stores the public experiment parameters and aggregate measurements
in `data/fuzzer-results/`. It omits arbitrary labels, submitted prose,
Ghostyle files, video, frames, descriptors, logs, and per-pose data. Public
submissions have no owner credential. The backend refuses the older
`2026-11-v1` package, which carried Ghostyle source code. Records stored
with that package remain private and can still be deleted with their
original receipt on `DELETE /api/fuzzer-results/:id`. Deploy the backend and the two client pages
before releasing the updated Local Fuzzer interface.

Open **Fuzzer results** at `/api/admin/fuzzer-results/` to inspect public
submissions, selected trial scores and notes. The authenticated list adds
private links reported by contributors. Both pending and approved sets open in the
corresponding private review view. Removing
a set also removes its link. A submitted ID does not prove common authorship.
New results appear immediately. Use **Withdraw from public research** and
enter a private reason to hide a result, its notes and research links from
the public list, totals, detail endpoint and future exports. Existing copies
remain outside the server's control. Use **Withdrawn results only** and
**Restore to public research** to publish the same ID again. The private
history records both actions. Neither action changes face sets. Legacy
private results remain outside this view.

Maintainers record research use or add a public note from the backend host
with the same `LAB_DATA_DIR` as the service:

```sh
npm run annotate:fuzzer-result -- <submission-id> \
  --title 'Pose coverage study' --url 'https://example.org/research/pose-coverage' \
  --note 'Included in the analysis of pose coverage across runs.'
```

Use `--note` by itself for an observation that does not indicate study use.
A title and URL create a research link. The detail endpoint reflects each
annotation immediately. An empty list means no use has been recorded yet.

Operators can also export active records via
`npm run export:fuzzer-results -- --format ndjson|json|csv`. The offline
export includes legacy private records and is intended for operators.
Include `data/fuzzer-results/` and its `annotations/` directory in the
backend backup and retention policy.

## Face sets for the false-positive research

| Endpoint | Behavior |
| --- | --- |
| `GET /api/face-sets/consent` | Returns the consent text, its version, the limits and the link to the research page. |
| `POST /api/face-sets` | Accepts a manifest and 1 to 9 JPEG pictures of one face. Returns `faceSetId` and a `deleteToken`. |
| `GET /api/face-sets/:id` | Returns the state of a submission to its owner (`X-Delete-Token`). Never a picture. |
| `DELETE /api/face-sets/:id` | Removes the pictures, pending or accepted (`X-Delete-Token`). |
| `GET /api/research/:experiment/:version/...` | Serves the files of a research set, only if its `dataset.json` says `"synthetic": true`. |

A volunteer sends a face set from the Local Fuzzer for one purpose: the
research on false positives. The pictures stay in memory until MediaPipe has
counted the faces. A picture with no face, or with more than one, is not
saved. If the face check cannot run, the intake answers 503 and saves nothing.
The pictures are private: no public route and no nginx alias reaches
`storage/face-sets/`. A developer accepts or rejects each set on
`/api/admin/face-sets/`. Use **Approved** to inspect retained pictures and **Reopen review**
to return a set to **Pending**. The server deletes pending sets after 30 days
from submission or reopening. See [review and export effects](tutorials/face-sets.md#review).

The face check needs Python with MediaPipe, OpenCV, NumPy, the system
EGL/OpenGL libraries and the `face_landmarker.task` model. Read
`tutorials/face-sets.md` before you deploy. It has the install steps, the network isolation of MediaPipe, the review
rules, the export (`npm run export:face-sets -- --name v0.2`), the dataset
formats and the backup notes.

## Public Ghostyle list API

The read-only endpoints `GET /api/ghostyles`, `GET /api/ghostyles/:id`, and
`GET /api/ghostyles/:id/ghostyle.json` implement the site's Ghostyle API. The
list uses stable ID ordering and opaque cursors, and supports limits from 1 to
50. Responses include permissive CORS and a short public cache lifetime. A
per-IP rate limit is configurable with `GSTMXX_GHOSTYLES_RATE_WINDOW_MS` and
`GSTMXX_GHOSTYLES_RATE_MAX`.

A Ghostyle is one JSON file: shapes on the points of the MediaPipe face mesh.
The format is defined in the ghostmaxxing repository,
`lab-js/ghostyle-format.mjs`, and described in the guide "Write a Ghostyle".
The site parses and checks each file before it paints it. No code from this
server runs in the page.

Published Ghostyles live in `data/ghostyles/`, one file for each Ghostyle:

```text
data/ghostyles/
├── cheek-chevrons.json
└── fuzz-six-thin-lines-1090.json
```

The file name is the id followed by `.json`. A Ghostyle has no name and no
free text description. The list entries come from the files: `id`,
`generator` with its `tool`, `parent` and `method`, `author`, `created`, and
`measured` with its `escape_rate`, `threshold` and `tool`. For example:

```json
{
  "format": "ghostyle/1",
  "id": "cheek-chevrons",
  "mesh": "mediapipe-face-468",
  "author": "edne",
  "created": "2026-11-02",
  "generator": { "tool": "ghostyle-editor", "method": "brush" },
  "measured": { "escape_rate": 0.92, "threshold": 0.6, "tool": "ghostyle-fuzz 1.3.0" },
  "shapes": [
    {"points": [234, 93, [132, 4, -3], 50], "fill": "#00ff00"}
  ]
}
```

Each file must be UTF-8 and no larger than 256 KiB. The server checks the
fields of the list, the id and the size. It does not check the shapes: before
you publish a file, check it in a ghostmaxxing checkout with
`npm run validate:ghostyle -- <file>`. A file that does not agree with the
format stops the list with an error. The list is empty when the directory has
no `.json` file. Include the entire `data/ghostyles/` directory in backups.

### Ghostyles sent for a review

In Ghostyle Showroom a person can make a Ghostyle from another one (less paint,
other colours). In Ghostyle Editor a person can draw one, or change its colours
and its JSON text. The two tools send it with `POST /api/ghostyle-submissions`.
The body is the Ghostyle file: no picture, no face data and no identifier of the
person. A Ghostyle from the Editor can have an `author` that the person wrote.
The server checks it with `lib/ghostyle-format.mjs`, a copy of
`lab-js/ghostyle-format.mjs` of the ghostmaxxing repository, and keeps it in
`data/ghostyle-submissions/`. Nothing is public before a reviewer accepts it.

The id is the name of the file, and there is no database: the files are the
record. An id is thus unique in the published Ghostyles, in the review queue
and in the Ghostyles that the site includes (`ghostyles.json`, only if the site
files are installed). The server refuses an id that another Ghostyle has with
409 `id_in_use`, and the tool sends the Ghostyle again with another
number. The same file sent two times gives the same `submissionId`. The ids
that the tools make are described in the guide "Write a Ghostyle".

Review the Ghostyles at `/api/admin/ghostyles/`, with the moderation login.
The page draws each Ghostyle on the flat map of the face, if the site files
are installed (`/data/face_canonical_uv.json`). **Accept, publish and announce**
writes `data/ghostyles/<id>.json`, and the list serves it at once. **Reject**
removes the file. The server keeps at most 200 Ghostyles for a review. The per-IP
limit is `GSTMXX_GHOSTYLE_SUBMIT_RATE_WINDOW_MS` (default one hour) and
`GSTMXX_GHOSTYLE_SUBMIT_RATE_MAX` (default 10).

Open **Approved** to inspect the Ghostyles in the backend catalog, including
earlier approvals. **Reopen review** returns the JSON to **Pending** and
withdraws the catalog entry, its local announcement and its preview.
The server sends an ActivityPub Delete for the withdrawn announcement.
Existing copies may remain in caches or on other servers. Accept the
Ghostyle again to publish the same ID and send a new announcement.

An accepted Ghostyle becomes a post of `@ghostyles` (`services/ghostyleAnnouncement.js`):
its id, the tool that made it and a link that opens it in Ghostyle Showroom. The
server cannot paint a Ghostyle, so the review page sends the preview as a PNG
with the decision. The picture goes to `storage/approved/ghostyle-<id>.png`, and
the `ghostyles-pictures` filter re-shares the post. Without the site files there
is no preview, and the post has text only. The post does not have the measured
result: the browser of the person wrote it, and the server did not check it. A
problem of the delivery does not change the publication. The review page shows
the problem, and `POST /api/posts/<post id>/announce` sends the post again.

When the format changes in the ghostmaxxing repository, copy
`lab-js/ghostyle-format.mjs` to `lib/ghostyle-format.mjs` again. A test of the
ghostmaxxing repository compares the two files when the repositories are
side by side.

## Admin interfaces

```text
Basic Auth /api/admin
├── routes/admin.js
│   ├── GET /api/admin/ -> admin/index.html
│   ├── GET /api/admin/moderation.css -> admin/moderation.css
│   ├── GET /api/admin/pending -> uploadStore.js -> data/uploads/*.json
│   ├── GET /api/admin/approved -> uploadStore.js -> data/uploads/*.json
│   ├── POST /api/admin/reopen/:id -> withdraw the post and restore pending media
│   ├── GET /api/admin/media/:id -> storage/incoming/<file>
│   ├── POST /api/admin/approve/:id
│   │   ├── services/video.js -> services/media.js
│   │   ├── postStore.js -> data/posts/<uuid>.json
│   │   └── server.js announce/digest hooks
│   ├── POST /api/admin/reject/:id
│   └── GET/POST /api/admin/compose -> admin/compose.html
├── routes/admin-face-sets.js (mounted first, on /api/admin/face-sets)
│   ├── GET / -> admin/face-sets.html
│   ├── GET /pending, /approved, /summary -> faceSetStore.js -> data/face-sets/*.json
│   ├── GET /:id/frames/:file -> storage/face-sets/{incoming,approved}/<id>/
│   ├── POST /:id/approve -> storage/face-sets/approved/<id>/
│   ├── POST /:id/reopen -> storage/face-sets/incoming/<id>/
│   └── POST /:id/reject -> pictures removed
└── services/news.js -> services/preview.js
```

Media uploads, Ghostyles and private research face sets have separate review
queues. All three use the site styles and icons plus `admin/moderation.css`.
The media queue lets reviewers edit captions and Ghostyle IDs before approval.
Select **Approved** and **Withdraw for review** to return a published upload to
the pending queue. A reviewer can then edit and publish it again or reject it.
See [the moderation procedure](tutorials/operations.md) for storage and expiry. The
composer publishes staff-authored updates directly, optionally with an uploaded
image. Both are protected by `GSTMXX_ADMIN_USER` and `GSTMXX_ADMIN_PASS`.

## Upload and media lifecycle

```text
public upload
└── routes/uploads.js
    ├── multer -> storage/incoming/<uuid.ext>
    ├── services/videoValidation.js
    ├── uploadStore.js -> data/uploads/<uuid>.json
    └── delete endpoint

approval
└── routes/admin.js
    ├── services/video.js
    │   └── services/media.js
    ├── storage/approved/<media>
    ├── storage/thumbnails/<thumb>
    ├── postStore.js -> data/posts/<uuid>.json
    └── services/cleanup.js -> services/media.js
```

Uploads are accepted into a durable moderation ledger and an ephemeral incoming
media file. Approval normalizes media, removes incoming files, creates the post,
and federates it. Rejection and stale cleanup remove incoming media and update
the ledger.

### Video channels

Both channels use multipart `POST /api/uploads` with `kind=video`. The
backend stores the effective channel in the moderation record and uses it
when choosing the ActivityPub publisher.

| Channel | Client | Publisher | RSS |
| --- | --- | --- | --- |
| `makeup` | Makeup Lab | `@video` | `/feed/video.xml` |
| `ghostyles` | Ghostyle Editor, including brush-only recordings | `@ghostyles` | `/feed/ghostyles.xml` |

In the moderation UI, select **Makeup videos** or **Ghostyle videos**.
API clients can use `GET /api/admin/pending?channel=makeup` or
`?channel=ghostyles`. The channel is declared by the client. An optional
`ghostyle_id` identifies a design in the Ghostyles channel. The server returns
HTTP 400 for an unknown channel, a channel on clipboard media, or a makeup
upload with a design ID.

For older videos and clients that omit the channel, the backend resolves it
from `ghostyle_id`: present means Ghostyles, absent means makeup. Published
posts keep their original ActivityPub actor. An enabled `ghostyles-video`
filter boosts approved Ghostyles video posts.

See [Simulate the video channels](TESTING.md#simulate-the-video-channels).

## What a person sees before they follow

| Route | Reader | Content |
| --- | --- | --- |
| `GET /api/fediverse` | `fediverse.html` of the site | The content actors with their number of posts and their three most recent posts. |
| `/federation/actors/<handle>` | The server of the person | The profile. With no stored profile: a biography, a link to `fediverse.html#<handle>` and the icon of the site, if the site files are installed. |
| `/federation/actors/<handle>/outbox` | The server of the person | The number of posts, and the 20 most recent activities. |
| `/federation/actors/<handle>/featured` | The server of the person | The three most recent posts, the same as in `fediverse.html`. |

Mastodon does not copy the old posts of an account that nobody on the server
follows. It reads only the number of posts from `outbox`, and it copies the
posts of `featured`, which it shows as pinned. It reads them again when it
refreshes the profile. `npm run profile -- --publish` sends the profile to the
servers of the followers.

The two collections have no pages: the nginx cache key of `/federation/actors/`
does not have the query string.

## Feeds, previews, likes, and filters

```text
reader or fediverse request
├── routes/feeds.js
│   ├── postStore.js
│   └── services/xml.js
├── GET /latest
│   └── routes/latest.js -> services/news.js -> services/preview.js
├── GET /posts/:id as HTML
│   └── services/preview.js
├── inbox Like / Undo Like
│   ├── services/likes.js
│   └── postStore.js
└── digest scheduler / POST /api/digests/run
    ├── lib/digest.js
    ├── digestStore.js
    └── postStore.js
```

Feeds are generated from post records, previews render shareable HTML for the
same post URLs, likes update stored post counts, and filter actors use
`lib/digest.js` plus `digestStore.js` to track echo and digest state.
`/feed/all.xml` has the posts of the content actors only: a digest repeats a post
that the feed already has. The feed of an echo filter has the posts that the
filter repeats.

## Configuration and deployment

```text
operator
├── env.example
│   └── server.js / manual CLIs via process.env
├── package.json
│   ├── package-lock.json
│   ├── npm start -> server.js
│   ├── npm test -> test/*.test.js
│   ├── npm run test:coverage -> c8 -> test/*.test.js
│   ├── npm run post -> manual-add-post.js
│   ├── npm run quote-picture -> manual-quote-picture.js
│   └── npm run tunnel -> @fedify/cli
├── .github/workflows/ci.yml
│   ├── npm ci
│   ├── npm test
│   ├── npm run test:coverage
│   └── codecov/codecov-action
├── nginx/ghostmaxxing.vecna.eu.conf
│   ├── /videos /clipboard /thumbnails -> storage/
│   ├── /posts /federation/actors -> cached proxy to server.js
│   ├── /api /feed /.well-known /federation -> proxy to server.js
│   │   └── /api/docs and /api/openapi.json are covered here
│   └── / -> deployed static client
└── .gitignore
```

`env.example`, `package.json`, `package-lock.json`, `.gitignore`, the GitHub
Actions workflow, and the nginx site config are all deployment or repository
configuration. Keep the nginx media aliases synchronized with
`services/media.js`.

## Tests

```text
npm test
└── node --test
    ├── test/smoke.test.js -> server.js
    ├── test/uploads.lifecycle.test.js -> server.js
    ├── test/uploads.ratelimit.test.js -> server.js
    ├── test/publish.web.test.js -> server.js
    ├── test/filters.digest.test.js -> server.js
    ├── test/compose.test.js -> server.js
    ├── test/latest.test.js -> server.js
    ├── test/fediverse.test.js -> server.js
    ├── test/uploadStore.test.js -> uploadStore.js
    ├── test/postStore.test.js -> postStore.js
    ├── test/digest.test.js -> lib/digest.js
    ├── test/media.test.js -> services/media.js
    ├── test/videoValidation.test.js -> services/videoValidation.js
    ├── test/xml.test.js -> services/xml.js
    ├── test/preview.test.js -> services/preview.js
    ├── test/news.test.js -> services/news.js
    ├── test/face-sets.test.js -> lib/face-sets.js, faceSetStore.js, routes/face-sets.js,
    │       routes/admin-face-sets.js, routes/research-data.js, services/faceSetCleanup.js,
    │       services/faceSetExport.js (fake face check, no Python)
    ├── test/face-sets.facecheck.test.js -> server.js + services/faceCheck.js
    │       (real MediaPipe; skipped if Python, mediapipe or the model is missing)
    └── test/likes.test.js -> services/likes.js

npm run test:coverage
└── c8
    └── node --test -> test/*.test.js
```

The active test entry points are `npm test`, which runs Node's built-in test
runner, and `npm run test:coverage`, which wraps the same suite with `c8`.
`jest.config.js` and `jest.online.config.js` are not wired to `package.json` and
are listed in `to-deleted.sh`.

## Informational files

```text
repository docs and fixtures
├── README.md
├── tutorials/operations.md
│   └── operator reference for env, backups, interfaces
├── tutorials/openapi.json
│   └── served by server.js at /api/openapi.json and displayed at /api/docs
├── TESTING.md
│   └── historical testing guide; informative but stale against package.json
├── ASSESSMENT.md
│   └── historical July 2026 audit; useful context, not live truth
└── examples/
    ├── picture-post.json -> POST /api/posts payload shape
    └── quote-post.json -> POST /api/posts quote payload shape
```

These files are not runtime dependencies, except that `tutorials/openapi.json`
is served read-only by the API docs route. `tutorials/operations.md` is still
operator documentation. `TESTING.md` and `ASSESSMENT.md` have historical value,
but their claims should be checked against the current code before being used as
runbooks. The example payloads remain useful references for the manual control
API.
