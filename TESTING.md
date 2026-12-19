# Testing guide

The test suite is split into two local layers:

- Classic unit and integration tests in `test/*.test.js`.
- Full OpenAPI cycle test in `test/openapi.full-cycle.test.js` with helpers in
  `test/openapi-cycle/`.

This split keeps the default test and coverage runs focused on the classic suite
while allowing the long, stateful OpenAPI cycle to be invoked explicitly.

## Commands

```sh
npm test
npm run test:coverage
npm run test:full-cycle
```

### What each command runs

- `npm test`
  Runs only top-level test files under `test/` and excludes
  `test/openapi.full-cycle.test.js`.

- `npm run test:coverage`
  Runs the same test set as `npm test` through c8. The full-cycle suite is
  excluded from coverage by scope, because this command uses the same file list
  as the default test command.

- `npm run test:full-cycle`
  Runs only `test/openapi.full-cycle.test.js`.

## Simulate the video channels

From the backend repository, install dependencies with `npm ci`, then run:

```sh
npm run test:upload-channels
```

The tests start local servers with temporary storage and mock media
processing. They submit one `makeup` video and one `ghostyles` video without
a design ID, check the filtered moderation queues, approve both, and verify
the ActivityPub attribution. The lifecycle tests also exercise legacy
requests without a channel, invalid inputs, and owner deletion.

To simulate real media processing, start an isolated loopback backend from
this repository with ffmpeg and ffprobe on PATH:

```sh
simulation_dir=$(mktemp -d)
HOST=127.0.0.1 PORT=4040 GSTMXX_PUBLIC_URL=http://127.0.0.1:4040 \
LAB_DATA_DIR="$simulation_dir/data" GSTMXX_STORAGE_DIR="$simulation_dir/storage" \
GSTMXX_ADMIN_USER=simulation GSTMXX_ADMIN_PASS=local-test \
node server.js
```

In another terminal, follow the [multipart simulation instructions in the
frontend repository](https://github.com/vecna/ghostmaxxing/blob/main/scripts-dev/README.md#send-a-test-upload)
and submit both clips. Open `http://127.0.0.1:4040/api/admin/` with the local
credentials above. Under **Makeup videos** and **Ghostyle videos**, approve one
clip each. Check `/feed/video.xml` and `/feed/ghostyles.xml`: each should
contain only its corresponding new video. To check the original publisher,
request each published post URL with `Accept: application/activity+json` and
read `attributedTo`. These loopback checks exercise local ActivityPub objects
and feeds.

## Quick assessment (2026-08-06)

These checks were run after the split, without attempting any test fixes.

### npm test

- Result: failed.
- Summary: 105 tests, 104 pass, 1 fail.
- Failure: `test/profile.test.js` due to `EADDRINUSE` on `127.0.0.1:4071`.

### npm run test:coverage

- Result: failed.
- Summary: 105 tests, 104 pass, 1 fail.
- Failure: same `EADDRINUSE` issue in `test/profile.test.js`.
- Coverage still produced a report; totals from this run:
  statements 74.62%, branches 77.2%, functions 74.32%, lines 74.62%.

### npm run test:full-cycle

- Result: failed.
- Summary: 55 tests, 53 pass, 2 fail.
- Primary failing assertion:
  `test/openapi-cycle/step5-digest-check.js` in
  `GET /api/posts after digest` (`false !== true`).

## Notes

- Running default tests and full-cycle tests in parallel can increase chances of
  port collisions.
- If you want the full-cycle HTTP trace during investigation, leave
  `GSTMXX_CYCLE_TRACE` enabled (default behavior in this suite).

## Face sets for research

`test/face-sets.test.js` tests the intake, the review, the 30-day cleanup, the
export and the public route for synthetic research data with a fake face check.
It needs no Python.

`test/face-sets.facecheck.test.js` uses the real MediaPipe face check. Two of
its tests are skipped when Python, the `mediapipe` package or the
`face_landmarker.task` model is not on the machine (the model is looked for in
`../ghostmaxxing/lab-js/vendor/`, or set `GSTMXX_FACE_LANDMARKER_MODEL`). CI
does not install MediaPipe, so CI skips them: run them on a machine that has
it before a release.
