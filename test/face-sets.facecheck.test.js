"use strict";

/**
 * What this file tests
 * --------------------
 * The intake of face sets with the real MediaPipe face check, on the real
 * Express app: a picture with a face is saved, a picture with no face is not,
 * and the routes are mounted where the documentation says.
 *
 * How it tests it
 * ---------------
 * Boots `createApp()` with temporary data and storage folders. The face
 * pictures are synthetic (storage/research). The picture with no face is a
 * grey JPEG that Python makes.
 *
 * What it does NOT cover
 * ----------------------
 * The tests that need MediaPipe are skipped when Python, the `mediapipe`
 * package or the face_landmarker.task model is not on the machine. The rules
 * of the intake are tested without Python in face-sets.test.js.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const PORT = 4077;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-data-"));
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-storage-"));
// Read the synthetic pictures before GSTMXX_STORAGE_DIR points to the temporary folder.
const FACES = path.join(__dirname, "..", "storage", "research", "false-positives", "v0.1", "faces", "001");
const front = fs.readFileSync(path.join(FACES, "front.jpg"));
const left = fs.readFileSync(path.join(FACES, "left.jpg"));

process.env.NODE_ENV = "test";
process.env.PORT = String(PORT);
process.env.HOST = "127.0.0.1";
process.env.LAB_BASE_URL = `http://127.0.0.1:${PORT}`;
process.env.LAB_DATA_DIR = dataDir;
process.env.GSTMXX_STORAGE_DIR = storageDir;
process.env.LAB_POST_TOKEN = "face-sets-token";
process.env.GSTMXX_ADMIN_USER = "mod";
process.env.GSTMXX_ADMIN_PASS = "secret";

const { createApp } = require("../server.js");
const { createFaceCheck } = require("../services/faceCheck.js");
const rules = require("../lib/face-sets.js");
const base = process.env.LAB_BASE_URL;
const adminHeader = "Basic " + Buffer.from("mod:secret").toString("base64");

const probe = createFaceCheck({
  python: process.env.GSTMXX_FACE_CHECK_PYTHON || "python3",
  model: process.env.GSTMXX_FACE_LANDMARKER_MODEL || undefined,
  modelCandidates: [path.join(__dirname, "..", "..", "ghostmaxxing", "lab-js", "vendor", "face_landmarker.task")]
});

let server;
let skip = false;

test.before(async () => {
  const ready = await probe.selfTest();
  if (!ready.ok) skip = `MediaPipe face check not available: ${ready.message}`;
  server = createApp().listen(PORT, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(storageDir, { recursive: true, force: true });
});

function greyJpeg() {
  return execFileSync(process.env.GSTMXX_FACE_CHECK_PYTHON || "python3", ["-c",
    "import sys,cv2,numpy;sys.stdout.buffer.write(cv2.imencode('.jpg',numpy.full((256,256,3),128,numpy.uint8))[1].tobytes())"]);
}

function send(buffers) {
  const form = new FormData();
  form.append("manifest", JSON.stringify({
    schemaVersion: "1",
    consentVersion: rules.CONSENT_VERSION,
    consent: true,
    frames: buffers.map((_, i) => ({ file: `frame-0${i}.jpg`, yaw: i * 20, pitch: 0, anchor: i === 0 }))
  }));
  buffers.forEach((buffer, i) => form.append("frames", new Blob([buffer], { type: "image/jpeg" }), `frame-0${i}.jpg`));
  return fetch(`${base}/api/face-sets`, { method: "POST", body: form });
}

const savedPictures = () => fs.readdirSync(storageDir, { recursive: true }).filter((name) => String(name).endsWith(".jpg"));

test("the real app mounts the consent, review and research routes", async () => {
  const consent = await fetch(`${base}/api/face-sets/consent`);
  assert.equal(consent.status, 200);
  assert.equal((await consent.json()).researchUrl, `${base}/research-false-positives.html`);
  assert.equal((await fetch(`${base}/api/admin/face-sets/pending`)).status, 401);
  const pending = await fetch(`${base}/api/admin/face-sets/pending`, { headers: { Authorization: adminHeader } });
  assert.equal(pending.status, 200);
  assert.deepEqual((await pending.json()).pending, []);
  assert.equal((await fetch(`${base}/api/admin/pending`, { headers: { Authorization: adminHeader } })).status, 200);
  assert.equal((await fetch(`${base}/api/research/false-positives/v0.1/dataset.json`)).status, 404); // empty temporary storage
  const health = await (await fetch(`${base}/healthz`)).json();
  assert.ok(["unknown", "ok", "unavailable"].includes(health.faceCheck));
});

test("MediaPipe: a face is saved, a picture with no face is not", async (t) => {
  if (skip) return t.skip(skip);
  const response = await send([front, greyJpeg(), left]);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.accepted, 2);
  assert.deepEqual(body.dropped, [{ file: "frame-01.jpg", reason: "no-face" }]);
  assert.deepEqual(savedPictures().map((name) => path.basename(String(name))).sort(), ["frame-00.jpg", "frame-02.jpg"]);
  const removed = await fetch(`${base}/api/face-sets/${body.faceSetId}`, { method: "DELETE", headers: { "X-Delete-Token": body.deleteToken } });
  assert.equal(removed.status, 200);
  assert.deepEqual(savedPictures(), []);
});

test("MediaPipe: a package with no face in the frontal picture saves nothing", async (t) => {
  if (skip) return t.skip(skip);
  const records = () => fs.readdirSync(path.join(dataDir, "face-sets")).length;
  const before = records(); // the deleted set of the test above keeps a small record
  const response = await send([greyJpeg(), front]);
  assert.equal(response.status, 422);
  assert.deepEqual(savedPictures(), []);
  assert.equal(records(), before);
});
