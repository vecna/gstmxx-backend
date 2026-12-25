# Face sets for the false-positive research

A face set is a small group of pictures of one face: one frontal picture and up
to eight other head poses. A volunteer sends it from the Local Fuzzer, with
consent, for one purpose: the research on false positives
(`/research-false-positives.html`). The backend keeps the pictures private.

This page is for the person who operates the backend and reviews the face sets.

## What the backend promises

The consent text is in `lib/face-sets.js` (`CONSENT_TEXT`, version
`faces-2026-12-v1`). Each sentence is a promise that the code must keep:

| Promise | Where the code keeps it |
| --- | --- |
| A submission has 9 pictures at most. | `MAX_FRAMES` in `lib/face-sets.js`; multer refuses a tenth file. |
| The only use is the research on false positives. | No route publishes a picture. The export goes to a private folder. |
| No video, no name. | The manifest has an allow-list: file, yaw, pitch, roll, anchor. Each other field is ignored. EXIF, comments and bytes after the end of the JPEG are removed. |
| A picture with no face is deleted before the package is saved. | The pictures stay in memory until MediaPipe has counted the faces. Only pictures with exactly one face are written. |
| The pictures are not published. | `storage/face-sets/` has no public route and no nginx alias. |
| A developer reviews at no fixed time. No decision in 30 days: deleted. | `services/faceSetCleanup.js`, hourly. The 30 days are a constant, not a setting. |
| The owner can delete at any time. | `DELETE /api/face-sets/:id` with the delete token, for pending and for accepted sets. Exports are cleaned too. |

If you change the behaviour, change the consent text and its version. If you
change the consent text, old face sets keep the version that their owner saw.

## Life of a face set

```text
POST /api/face-sets  (manifest + 1-9 JPEG, in memory)
 ├── manifest rules            -> 400, nothing saved
 ├── JPEG and size rules       -> 400 / 413, nothing saved
 ├── MediaPipe face check
 │    ├── not available        -> 503, nothing saved
 │    ├── a picture with 0 or 2+ faces is dropped
 │    └── frontal picture dropped -> 422, nothing saved
 └── storage/face-sets/incoming/<id>/frame-NN.jpg + data/face-sets/<id>.json (pending)
      ├── accept (review page)  -> storage/face-sets/approved/<id>/   (approved)
      ├── reject (review page)  -> pictures removed                   (rejected)
      ├── 30 days, no decision  -> pictures removed                   (expired)
      └── owner delete          -> pictures removed, also from exports (deleted)
```

A record of a set whose pictures are gone keeps only: id, status, consent
version, dates, delete token. The pose angles and the link to a public result
are removed with the pictures.

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /api/face-sets/consent` | public | Consent text, version, limits, link to the research page. The Local Fuzzer shows this text. |
| `POST /api/face-sets` | public, 5 per address per day | Multipart: field `manifest` (JSON), 1 to 9 files `frames` named `frame-00.jpg` … Returns `faceSetId`, `deleteToken`, `accepted`, `dropped`. The Fuzzer sends a volunteer set, the browser extension sends a film set (see below). |
| `GET /api/face-sets/:id` | owner (`X-Delete-Token`) | State of the submission. Never a picture. |
| `DELETE /api/face-sets/:id` | owner (`X-Delete-Token`) | Removes the pictures. |
| `GET /api/admin/face-sets/` | Basic Auth | Review page. |
| `GET /api/admin/face-sets/pending`, `/approved`, `/summary` | Basic Auth | Queue and counts. |
| `GET /api/admin/face-sets/:id/frames/:file` | Basic Auth | One retained picture of a pending or approved set. |
| `POST /api/admin/face-sets/:id/reopen` | Basic Auth | Send an empty JSON object to move an approved set back to review. |
| `POST /api/admin/face-sets/:id/approve` | Basic Auth | Body `{ "drop": ["frame-03.jpg"] }` removes pictures first. The frontal picture cannot be dropped. |
| `POST /api/admin/face-sets/:id/reject` | Basic Auth | Removes the pictures. |
| `GET /api/research/:experiment/:version/…` | public | Files of a research set, only when its `dataset.json` says `"synthetic": true`. |

Manifest:

```json
{
  "schemaVersion": "1",
  "consentVersion": "faces-2026-12-v1",
  "consent": true,
  "app": { "version": "0.9.1" },
  "method": { "geometryVersion": 2, "atlas": { "sampleFps": 15, "bin": 10 } },
  "fuzzerResultId": null,
  "frames": [
    { "file": "frame-00.jpg", "yaw": 1.2, "pitch": -0.5, "roll": 0.3, "anchor": true },
    { "file": "frame-01.jpg", "yaw": -24.0, "pitch": 2.1, "roll": 1.0 }
  ]
}
```

Exactly one frame is the `anchor`: the frontal picture. `fuzzerResultId` is
optional: the public ID that `POST /api/fuzzer-results` returned to the same
person. With it, the research can connect a Ghostyle result with a face. The
backend stores it only in the private record. A picture is a JPEG, 160 to
1024 px on each side, 400 KB at most. A video with few poses is fine: one
picture is a valid face set.

## Face sets from a film

The Ghostmaxxing research browser extension (`ghostmaxxing/extension/`) uses
the same route. A person watches a film in the browser, selects up to 8
pictures of one actor and sends them. The manifest of these face sets is
different in three fields:

```json
{
  "schemaVersion": "1",
  "source": "film",
  "app": { "name": "ghostmaxxing-research-extension", "version": "0.1.0" },
  "label": { "actor": "Name of the actor", "title": "Title of the film" },
  "frames": [{ "file": "frame-00.jpg", "yaw": 1.2, "pitch": -3.4, "roll": 0.5, "anchor": true }]
}
```

- `source` is `"film"`. A manifest with no `source` is a volunteer set and
  needs the consent fields, as before.
- `label.actor` and `label.title` are necessary: 1 to 80 characters each.
  The server removes control characters and double spaces.
- There are no consent fields and no `fuzzerResultId`. The record has
  `consentVersion: null`.

All the other rules are the same: 9 pictures at most, the JPEG limits, the
face check before a picture is saved, the review, the 30 days, the delete
token. The label is deleted with the pictures.

The review page shows the title and the actor. The export puts `source` and
`label` in each identity of `dataset.json`. **Two face sets with the same
actor are one person.** Join them, or keep one, before an analysis: if they
stay two identities, the analysis counts a correct match as a false positive.
The analysis in `ghostmaxxing` does not join them yet.

The per-address limit of 5 face sets per day is low for a person who sends
many actors. Raise `GSTMXX_FACE_SETS_RATE_MAX` for the time of the experiment.

## The face check (MediaPipe for Python)

MediaPipe for JavaScript needs WebGL, so it cannot run in Node. The backend
starts `services/face_check.py` for each submission and sends the pictures on
standard input. The model is the same `face_landmarker.task` that the lab uses
in the browser.

### Installation on Debian or Ubuntu

Install the system packages. `libegl1`, `libgles2` and `libgl1` provide the
shared libraries that MediaPipe needs, including on a server with no desktop.

```sh
sudo apt install python3 python3-venv libegl1 libgles2 libgl1 ffmpeg
```

As the service user, from the backend checkout:

```sh
python3 -m venv face-check-venv
face-check-venv/bin/python -m pip install mediapipe opencv-python-headless numpy
```

Use the headless OpenCV package on the server. It provides the `cv2` module
that decodes the JPEG pictures. NumPy and MediaPipe are also imported directly
by the face check.

Add these settings to `env` (the file loaded by `npm run serve`). Adjust the
absolute paths to the actual backend checkout and deployed client directory.
For example, with the backend in `/home/gstmxx/gstmxx-backend` and the client
in `/var/www/ghostmaxxing`:

```ini
GSTMXX_CLIENT_INTERFACE_DIR=/var/www/ghostmaxxing
GSTMXX_FACE_CHECK_PYTHON=/home/gstmxx/gstmxx-backend/face-check-venv/bin/python
GSTMXX_FACE_LANDMARKER_MODEL=/var/www/ghostmaxxing/lab-js/vendor/face_landmarker.task
GSTMXX_FACE_CHECK_ISOLATE=unshare
```

Test `unshare -r -n true` as the service user before enabling that setting.
Without `GSTMXX_FACE_LANDMARKER_MODEL`, the backend looks for the model in the
client folder and in `../ghostmaxxing/lab-js/vendor/`.

Restart the backend and check its health endpoint:

```sh
curl -fsS http://127.0.0.1:4040/healthz
```

The start log should say `[face-sets] face check ready (MediaPipe <version>)`
and the health response should contain `"faceCheck": "ok"`. In every other
state the intake answers 503 and saves nothing.

If the log contains `No module named 'cv2'`, install `opencv-python-headless`
in the Python environment configured above. If it contains `libEGL.so.1:
cannot open shared object file`, install the system graphics libraries from
the first command and restart the backend.

### MediaPipe and the network

MediaPipe for Python 1.5.0 tried to send usage logs to
`play.googleapis.com` when it was tested for this feature. The library has no
documented switch to stop this. The pictures are not part of these logs as far
as the test could see, but the server must not talk to Google because a
volunteer sent a face. Three guards, from weak to strong:

1. Always on: the child process gets proxy variables that point to a closed
   local port, and a small environment.
2. `GSTMXX_FACE_CHECK_ISOLATE=unshare`: the child runs in a network namespace
   with no interface (`unshare -r -n`). Linux, needs unprivileged user
   namespaces. Test it with `unshare -r -n true`.
3. A firewall rule that blocks outgoing connections of the service user,
   except to the local nginx.

Check again after each MediaPipe upgrade.

## Review

Open `/api/admin/face-sets/`. For each pending face set:

- Accept if each picture shows the same person and is a plain picture of a
  face. Tick "remove this picture" for a picture of another person, then accept.
- Reject if the frontal picture is wrong, if the pictures are not a real face
  of one adult person, or if the set looks like a picture of a third person
  (a celebrity, a screen, a printed photo).

MediaPipe proves only that a picture has one face. It cannot tell whose face it
is, how old the person is, or if the sender is that person. The review is the
only control for these points, and it cannot be a full control. Do not copy a
picture out of the review page.

Choose **Approved** to inspect retained pictures, most recent approval first.
Select **Reopen review** and confirm to move a set back to **Pending**.
The server keeps the original receipt date, owner token and private result
link. Pictures removed during a previous review cannot be recovered.
The new review expires 30 days after reopening.

Reopening removes the set from server exports and clears private analysis
files for the affected exports. Public aggregate files and the linked Fuzzer
result stay unchanged. After accepting the set again, create a new export
and rerun the analysis if needed.

## Export for the analysis

```sh
npm run export:face-sets -- --name v0.2
```

This writes `storage/face-sets/exports/v0.2/` with the accepted face sets and
a `dataset.json`. Run it with the same `LAB_DATA_DIR` and `GSTMXX_STORAGE_DIR`
as the service. The folder is private.

Then, in the `ghostmaxxing` checkout (it needs the Chromium of Playwright):

```sh
node scripts-dev/false-positives.cjs measure --dataset <export folder>
node scripts-dev/false-positives.cjs analyse --dataset <export folder>
```

`measure` takes about 3 seconds for each picture with two Ghostyles on a
machine with no GPU. The analysis writes these files in the export folder:

| File | What it has | Who can see it |
| --- | --- | --- |
| `measurements.json` | The face descriptor of each picture, clean and with each Ghostyle. A descriptor is biometric data. | Private |
| `results.json` | All the statistics, with a row for each person and the points of the map. | Private |
| `results.public.json` | Sums, rates, summaries and histograms. No identity, no picture name, no descriptor. | Can be published |

An analysis with another recognition model writes the same three files with
the name of the model before the end: `measurements.<engine>.json`,
`results.<engine>.json` and `results.<engine>.public.json`. The same rules
apply to them.

The rules of the public file are in `ghostmaxxing`,
`scripts-dev/false-positives/stats.mjs` (`publicResults`, an allow-list):

- There is no public file below 10 identities: with so few persons a number
  can describe one person.
- A group of probes (one pose, one range of head turn) below 5 shows its size
  only.
- The points of the descriptor map are not in the file. `analyse --public-map`
  adds them: two numbers for each picture, the identities in a random order.
  Decide this before you publish. The consent text says "numbers only".
- No painted picture of a real person is saved (`--composites` is refused).
- `page --dataset` refuses a face set of real persons.

To publish the numbers, copy the public file to the site repository and
build the method page:

```sh
cp <export folder>/results.public.json ../ghostmaxxing/data/false-positives/results.public.json
cd ../ghostmaxxing && node scripts-dev/false-positives.cjs page
```

The page builder reads that file only, and it refuses a file that is not a
public results file. The page shows the numbers of the real persons beside the
generated faces, with no picture of a real person. The same page
(`/research-false-positives.html`) is what a volunteer reads before the
consent: `RESEARCH_PATH` in `lib/face-sets.js` links to it. If you change a
promise of the consent text, change that page too
(`ghostmaxxing/scripts-dev/false-positives/page.cjs`).

When an owner deletes a face set, the backend removes its pictures from each
export in `storage/face-sets/exports/`. It also deletes `composites/`, each
`measurements*.json` and each `results*.json` there, for all the recognition
models: run the analysis again. A `results*.public.json` stays, because it has
sums only. Do not give another name to a file with descriptors or with a row
for each person: the backend does not find it. A copy that you moved
to another machine is not cleaned: do the analysis in the export folder on
the server. If you must copy an export, delete the copy after the analysis and
export again before each run.

### Dataset formats

Format 1, synthetic, public (`storage/research/false-positives/v0.1/`): each
identity has the same named poses.

```json
{ "version": "0.1", "synthetic": true, "description": "…", "generator": { },
  "poses": [ { "key": "front", "yaw": 0, "pitch": 0 }, { "key": "left", "yaw": -25, "pitch": 0 } ],
  "identities": [ { "id": "001", "images": { "front": "faces/001/front.jpg", "left": "faces/001/left.jpg" } } ] }
```

The first pose is the frontal template. `measurements.json` and `results.json`
in the same folder are the output of `ghostmaxxing/scripts-dev/false-positives.cjs`.

Format 2, real faces, private (`storage/face-sets/exports/<name>/`): each
identity has its own measured angles, and 1 to 9 pictures.

```json
{ "version": "v0.2", "format": 2, "synthetic": false, "exportedAt": "…",
  "identities": [ { "id": "001", "faceSetId": "<uuid>", "linkedResultId": null,
    "frames": [ { "file": "faces/001/frame-00.jpg", "yaw": 1.2, "pitch": -0.5, "roll": 0.3, "anchor": true } ] } ] }
```

The analysis script in ghostmaxxing reads the two formats. For format 2 it
gives each picture the name of a pose from its angles (yaw: negative is left;
pitch: positive is up; below 8 degrees the head is not turned), and it also
groups the probes by the head turn from the frontal picture. An identity with
the frontal picture only is in the gallery and has no probe.

## Public research data

`storage/research/` is in `.gitignore`, like the rest of `storage/`. The
synthetic set v0.1 is committed with `git add -f`, because it has no real
person. The method page loads its pictures from
`/api/research/false-positives/v0.1/…`.

The route serves a folder only when its `dataset.json` says
`"synthetic": true`. Do not put pictures of real persons in
`storage/research/`, and never set that flag for them.

## Backups and how long the faces stay

- `data/face-sets/` is small. It can go in the normal backup.
- `storage/face-sets/incoming/`: do not back up. It is temporary.
- `storage/face-sets/approved/`: a backup keeps a face after its owner deleted
  it, until the backup expires. Leave the folder out, or keep its backups
  encrypted and short-lived, and say the backup time in the consent text.
- An accepted face set stays until its owner deletes it or a reviewer reopens it. The consent text
  gives no end date for the research. Decide one, and add it to the text.
