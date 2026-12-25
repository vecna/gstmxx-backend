"use strict";

/**
 * What this file tests
 * --------------------
 * The face sets that volunteers give to the research on false positives:
 * the manifest and JPEG rules (lib/face-sets.js), the ledger (faceSetStore.js),
 * the intake and self-service routes, the review routes, the 30-day cleanup,
 * the export for the analysis, and the public route for synthetic research data.
 *
 * How it tests it
 * ---------------
 * Small Express apps with temporary folders and a fake face check, so the
 * tests need no Python. The fake reads its answer from a plan that each test
 * sets. The pictures are synthetic faces from storage/research (no real person).
 *
 * What it does NOT cover
 * ----------------------
 * The real MediaPipe check: see face-sets.facecheck.test.js.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const rules = require("../lib/face-sets.js");
const store = require("../faceSetStore.js");
const { createFaceSetsRouter } = require("../routes/face-sets.js");
const { createAdminFaceSetsRouter } = require("../routes/admin-face-sets.js");
const { createResearchDataRouter } = require("../routes/research-data.js");
const { runFaceSetSweep } = require("../services/faceSetCleanup.js");
const { exportFaceSets } = require("../services/faceSetExport.js");

const FACES = path.join(__dirname, "..", "storage", "research", "false-positives", "v0.1", "faces", "001");
const POSES = ["front", "left", "right", "up", "down", "up-left", "up-right", "down-left", "down-right"];
const picture = (index) => fs.readFileSync(path.join(FACES, `${POSES[index]}.jpg`));
const adminHeader = "Basic " + Buffer.from("mod:secret").toString("base64");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-face-sets-"));
const directory = path.join(root, "data");
const dirs = { incoming: path.join(root, "incoming"), approved: path.join(root, "approved"), exports: path.join(root, "exports") };
const researchDir = path.join(root, "research");
for (const folder of [directory, ...Object.values(dirs), researchDir]) fs.mkdirSync(folder, { recursive: true });

/** What the fake face check answers: a function from the picture buffers to face counts, or an Error. */
let plan = (buffers) => buffers.map(() => 1);
let checked = 0;
const faceCheck = {
  async check(buffers) {
    checked += 1;
    const answer = plan(buffers);
    if (answer instanceof Error) throw answer;
    return answer.map((faces) => ({ faces }));
  }
};

let server;
let base;

test.before(async () => {
  const app = express();
  app.use("/api/face-sets", createFaceSetsRouter({ store, directory, dirs, faceCheck, baseUrl: "https://example.test", rateLimit: { max: 1000 } }));
  app.use("/api/research", createResearchDataRouter({ directory: researchDir }));
  app.use("/api/admin/face-sets", createAdminFaceSetsRouter({
    store, directory, dirs, htmlPath: path.join(__dirname, "..", "admin", "face-sets.html"), adminUser: "mod", adminPass: "secret"
  }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

function manifest(count = 3, extra = {}) {
  return {
    schemaVersion: "1",
    consentVersion: rules.CONSENT_VERSION,
    consent: true,
    app: { name: "x", version: "0.9.1" },
    method: { geometryVersion: 2, atlas: { sampleFps: 15, bin: 10 } },
    frames: Array.from({ length: count }, (_, i) => ({
      file: `frame-${String(i).padStart(2, "0")}.jpg`, yaw: i * 5 - 10, pitch: i, roll: 0, anchor: i === 0
    })),
    ...extra
  };
}

function send(body, buffers = body.frames.map((_, i) => picture(i))) {
  const form = new FormData();
  form.append("manifest", typeof body === "string" ? body : JSON.stringify(body));
  buffers.forEach((buffer, i) => {
    const name = typeof body === "string" ? `frame-${String(i).padStart(2, "0")}.jpg` : (body.frames[i] ? body.frames[i].file : `frame-9${i}.jpg`);
    form.append("frames", new Blob([buffer], { type: "image/jpeg" }), name);
  });
  return fetch(`${base}/api/face-sets`, { method: "POST", body: form });
}

const allFiles = () => fs.readdirSync(root, { recursive: true }).filter((name) => /\.(jpg|json)$/.test(String(name)));

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

test("the manifest keeps only the fields of the allow-list", () => {
  const out = rules.normalizeManifest(manifest(2, { name: "Ada", email: "a@b.c", frames: [
    { file: "frame-00.jpg", yaw: 0.4, pitch: -1, anchor: true, descriptor: [1, 2, 3], note: "me" },
    { file: "frame-01.jpg", yaw: 30, pitch: 5, roll: 2 }
  ] }));
  assert.deepEqual(Object.keys(out).sort(), ["app", "consentVersion", "frames", "label", "linkedResultId", "method", "schemaVersion", "source"]);
  assert.equal(out.source, rules.SOURCE_VOLUNTEER);
  assert.equal(out.label, null);
  assert.deepEqual(Object.keys(out.frames[0]).sort(), ["anchor", "file", "pitch", "roll", "yaw"]);
  assert.equal(out.app.name, rules.APP_NAME);
  assert.equal(out.linkedResultId, null);
});

test("the manifest is refused without consent, with a wrong version, with 10 frames or with no anchor", () => {
  assert.throws(() => rules.normalizeManifest(manifest(3, { consent: "yes" })), /consent/);
  assert.throws(() => rules.normalizeManifest(manifest(3, { consentVersion: "2026-11-v2" })), /consentVersion/);
  assert.throws(() => rules.normalizeManifest(manifest(10)), /1-9/);
  assert.throws(() => rules.normalizeManifest(manifest(0)), /1-9/);
  const twoAnchors = manifest(3);
  twoAnchors.frames[1].anchor = true;
  assert.throws(() => rules.normalizeManifest(twoAnchors), /anchor/);
  const noAnchor = manifest(3);
  noAnchor.frames[0].anchor = false;
  assert.throws(() => rules.normalizeManifest(noAnchor), /anchor/);
  const badName = manifest(2);
  badName.frames[1].file = "../frame-01.jpg";
  assert.throws(() => rules.normalizeManifest(badName), /file names/);
  assert.throws(() => rules.normalizeManifest(manifest(2, { fuzzerResultId: "not-an-id" })), /fuzzerResultId/);
  assert.equal(rules.MAX_FRAMES, 9);
});

test("the JPEG check removes EXIF, comments and bytes after the end of the picture", () => {
  const original = picture(0);
  const clean = rules.inspectJpeg(original);
  assert.equal(clean.width, 512);
  assert.equal(clean.height, 512);
  const exif = Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from("GPS 52.37 4.89 secret-place")]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 0xff]), exif]);
  const comment = Buffer.from("taken by Ada");
  const com = Buffer.concat([Buffer.from([0xff, 0xfe, 0, comment.length + 2]), comment]);
  const dirty = Buffer.concat([original.subarray(0, 2), app1, com, original.subarray(2), Buffer.from("TRAILING-DATA")]);
  const out = rules.inspectJpeg(dirty);
  assert.equal(out.removed, 2);
  assert.ok(out.clean.equals(clean.clean));
  assert.equal(out.clean.includes("secret-place"), false);
  assert.equal(out.clean.includes("Ada"), false);
  assert.equal(out.clean.includes("TRAILING"), false);
  assert.throws(() => rules.inspectJpeg(Buffer.from("GIF89a not a jpeg at all")), /JPEG/);
  assert.throws(() => rules.inspectJpeg(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])), /JPEG/);
});

test("the consent text states the only purpose, the 30 days and the face check", () => {
  const text = rules.CONSENT_TEXT.join(" ");
  assert.match(text, /only use of my pictures/);
  assert.match(text, /30 days/);
  assert.match(text, /no face/);
  assert.match(text, /does not publish/);
  assert.match(text, /up to 9 pictures/);
  assert.equal(rules.PENDING_DAYS, 30);
});

// ---------------------------------------------------------------------------
// Intake
// ---------------------------------------------------------------------------

test("GET /consent returns the text, the version, the limits and the link to the research", async () => {
  const body = await (await fetch(`${base}/api/face-sets/consent`)).json();
  assert.equal(body.consentVersion, rules.CONSENT_VERSION);
  assert.equal(body.researchUrl, "https://example.test/research-false-positives.html");
  assert.equal(body.limits.maxFrames, 9);
  assert.equal(body.limits.pendingDays, 30);
  assert.deepEqual(body.text, [...rules.CONSENT_TEXT]);
});

test("a good face set is saved as pending, and its record has no field outside the allow-list", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const linked = "0b0e3c0a-6f0e-4d2e-9d7c-0d6a1f2b3c4d";
  const response = await send(manifest(9, { fuzzerResultId: linked, name: "Ada" }));
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.accepted, 9);
  assert.deepEqual(body.dropped, []);
  assert.match(body.faceSetId, rules.UUID);
  assert.ok(body.deleteToken.length >= 32);
  const record = store.read(directory, body.faceSetId);
  assert.equal(record.status, "pending");
  assert.equal(record.linkedResultId, linked);
  assert.equal(record.frames.length, 9);
  assert.equal(JSON.stringify(record).includes("Ada"), false);
  assert.deepEqual(fs.readdirSync(path.join(dirs.incoming, body.faceSetId)).sort(), record.frames.map((frame) => frame.file).sort());
});

test("a picture with no face is dropped and is never written to the disk", async () => {
  const before = allFiles().length;
  plan = (buffers) => buffers.map((_, i) => (i === 1 ? 0 : i === 2 ? 2 : 1));
  const response = await send(manifest(4));
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.accepted, 2);
  assert.deepEqual(body.dropped, [{ file: "frame-01.jpg", reason: "no-face" }, { file: "frame-02.jpg", reason: "more-than-one-face" }]);
  const saved = fs.readdirSync(path.join(dirs.incoming, body.faceSetId)).sort();
  assert.deepEqual(saved, ["frame-00.jpg", "frame-03.jpg"]);
  const record = store.read(directory, body.faceSetId);
  assert.deepEqual(record.frames.map((frame) => frame.file), ["frame-00.jpg", "frame-03.jpg"]);
  assert.equal(record.droppedFrames, 2);
  assert.equal(allFiles().length, before + 3); // two pictures and one record
});

test("nothing is saved when the frontal picture has no face", async () => {
  const before = allFiles().length;
  plan = (buffers) => buffers.map((_, i) => (i === 0 ? 0 : 1));
  const response = await send(manifest(3));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).dropped[0].file, "frame-00.jpg");
  assert.equal(allFiles().length, before);
});

test("nothing is saved and the answer is 503 when the face check cannot run", async () => {
  const before = allFiles().length;
  plan = () => Object.assign(new Error("python3 not found"), { code: "FACE_CHECK_UNAVAILABLE" });
  const response = await send(manifest(3));
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.match(body.message, /Nothing was saved/);
  assert.equal(JSON.stringify(body).includes("python3"), false);
  assert.equal(allFiles().length, before);
});

test("bad packages are refused before the face check runs", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const before = allFiles().length;
  const seen = checked;
  assert.equal((await send("{not json", [picture(0)])).status, 400);
  assert.equal((await send(manifest(2, { consent: false }))).status, 400);
  assert.equal((await send(manifest(3), [picture(0), picture(1)])).status, 400); // a picture is missing
  assert.equal((await send(manifest(2), [picture(0), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")])).status, 400);
  assert.equal((await send(manifest(1), [Buffer.alloc(rules.MAX_FRAME_BYTES + 10, 1)])).status, 413);
  const ten = new FormData();
  ten.append("manifest", JSON.stringify(manifest(9)));
  for (let i = 0; i < 10; i += 1) ten.append("frames", new Blob([picture(0)]), `frame-${String(i).padStart(2, "0")}.jpg`);
  assert.equal((await fetch(`${base}/api/face-sets`, { method: "POST", body: ten })).status, 400);
  assert.equal(checked, seen);
  assert.equal(allFiles().length, before);
});

test("the metadata of a picture is removed before the picture is saved", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const original = picture(0);
  const exif = Buffer.from("Exif\0\0GPS-secret-place");
  const dirty = Buffer.concat([original.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif, original.subarray(2)]);
  const body = await (await send(manifest(1), [dirty])).json();
  const saved = fs.readFileSync(path.join(dirs.incoming, body.faceSetId, "frame-00.jpg"));
  assert.equal(saved.includes("secret-place"), false);
  assert.ok(saved.equals(rules.inspectJpeg(original).clean));
});

// ---------------------------------------------------------------------------
// Owner
// ---------------------------------------------------------------------------

test("the owner reads the state and deletes the pictures with the token; nobody else can", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const body = await (await send(manifest(3))).json();
  const url = `${base}/api/face-sets/${body.faceSetId}`;
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(url, { headers: { "X-Delete-Token": "wrong" } })).status, 403);
  assert.equal((await fetch(url, { method: "DELETE", headers: { "X-Delete-Token": "wrong" } })).status, 403);
  assert.equal((await fetch(`${base}/api/face-sets/not-an-id`, { headers: { "X-Delete-Token": body.deleteToken } })).status, 404);
  const state = await (await fetch(url, { headers: { "X-Delete-Token": body.deleteToken } })).json();
  assert.equal(state.status, "pending");
  assert.equal(state.frames, 3);
  assert.equal("deleteToken" in state, false);
  assert.equal((await fetch(url, { method: "DELETE", headers: { "X-Delete-Token": body.deleteToken } })).status, 200);
  assert.equal(fs.existsSync(path.join(dirs.incoming, body.faceSetId)), false);
  const record = store.read(directory, body.faceSetId);
  assert.equal(record.status, "deleted");
  assert.equal("frames" in record, false);
  assert.equal("linkedResultId" in record, false);
  assert.equal((await fetch(url, { method: "DELETE", headers: { "X-Delete-Token": body.deleteToken } })).status, 410);
});

test("no public route lists face sets or returns a picture", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const body = await (await send(manifest(2))).json();
  assert.equal((await fetch(`${base}/api/face-sets`)).status, 404);
  for (const suffix of ["/frames/frame-00.jpg", "/frame-00.jpg"]) {
    const response = await fetch(`${base}/api/face-sets/${body.faceSetId}${suffix}`, { headers: { "X-Delete-Token": body.deleteToken } });
    assert.equal(response.status, 404);
  }
  assert.equal((await fetch(`${base}/api/research/face-sets/incoming/${body.faceSetId}/frame-00.jpg`)).status, 404);
});

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

test("the review routes need the admin password", async () => {
  for (const route of ["", "summary", "pending", "approved"]) {
    assert.equal((await fetch(`${base}/api/admin/face-sets/${route}`)).status, 401);
  }
  assert.equal((await fetch(`${base}/api/admin/face-sets/pending`, { headers: { Authorization: "Basic " + Buffer.from("mod:wrong").toString("base64") } })).status, 401);
  const page = await fetch(`${base}/api/admin/face-sets/`, { headers: { Authorization: adminHeader } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Face sets for research/);
});

test("accept keeps private previews only for retained pictures", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const body = await (await send(manifest(4))).json();
  const admin = { headers: { Authorization: adminHeader, "Content-Type": "application/json" } };
  const pending = await (await fetch(`${base}/api/admin/face-sets/pending`, admin)).json();
  const item = pending.pending.find((entry) => entry.id === body.faceSetId);
  assert.equal(item.frames.length, 4);
  assert.equal("deleteToken" in item, false);
  const preview = await fetch(`${base}${item.frames[1].url}`, admin);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "image/jpeg");
  assert.equal(preview.headers.get("cache-control"), "no-store");
  assert.equal((await fetch(`${base}${item.frames[1].url}`)).status, 401);

  const post = (action, payload) => fetch(`${base}/api/admin/face-sets/${body.faceSetId}/${action}`, { ...admin, method: "POST", body: JSON.stringify(payload) });
  assert.equal((await post("approve", { drop: ["frame-00.jpg"] })).status, 400); // the frontal picture must stay
  assert.equal((await post("approve", { drop: ["frame-07.jpg"] })).status, 400); // not in this set
  assert.equal(store.read(directory, body.faceSetId).status, "pending");
  const approved = await (await post("approve", { drop: ["frame-02.jpg"] })).json();
  assert.equal(approved.frames, 3);
  assert.equal(fs.existsSync(path.join(dirs.incoming, body.faceSetId)), false);
  assert.deepEqual(fs.readdirSync(path.join(dirs.approved, body.faceSetId)).sort(), ["frame-00.jpg", "frame-01.jpg", "frame-03.jpg"]);
  assert.equal(store.read(directory, body.faceSetId).status, "approved");
  const accepted = await fetch(`${base}/api/admin/face-sets/approved`, admin);
  assert.match(accepted.headers.get("cache-control"), /no-store/);
  const saved = (await accepted.json()).approved.find(entry => entry.id === body.faceSetId);
  assert.equal(saved.frames.length, 3);
  assert.ok(saved.moderatedAt);
  assert.equal("deleteToken" in saved, false);
  assert.equal((await fetch(base + saved.frames[1].url)).status, 401);
  assert.equal((await fetch(base + saved.frames[1].url, admin)).status, 200);
  assert.equal((await fetch(base + item.frames[2].url, admin)).status, 404);
  assert.equal((await post("approve", {})).status, 404);

  // The owner can still delete an accepted face set, and it leaves an earlier export too.
  const exported = exportFaceSets({ store, directory, dirs, name: "test-export" });
  const dataset = () => JSON.parse(fs.readFileSync(path.join(exported.folder, "dataset.json"), "utf8"));
  const mine = dataset().identities.find((identity) => identity.faceSetId === body.faceSetId);
  assert.equal(mine.frames.length, 3);
  assert.equal(dataset().synthetic, false);
  assert.ok(fs.existsSync(path.join(exported.folder, mine.frames[0].file)));
  assert.equal((await fetch(`${base}/api/face-sets/${body.faceSetId}`, { method: "DELETE", headers: { "X-Delete-Token": body.deleteToken } })).status, 200);
  assert.equal(fs.existsSync(path.join(dirs.approved, body.faceSetId)), false);
  assert.equal(dataset().identities.some((identity) => identity.faceSetId === body.faceSetId), false);
  assert.equal(fs.existsSync(path.join(exported.folder, "faces", mine.id)), false);
});

test("reopen removes exported pictures, preserves links and allows another decision", async () => {
  plan = buffers => buffers.map(() => 1);
  const fuzzerResultId = "11111111-2222-4333-8444-555555555555";
  const { faceSetId: id, deleteToken } = await (await send(manifest(3, { fuzzerResultId }))).json();
  const url = `${base}/api/admin/face-sets/${id}/`;
  const post = (action, data = {}) => fetch(url + action, {
    method: "POST", headers: { Authorization: adminHeader, "Content-Type": "application/json" }, body: JSON.stringify(data)
  });
  assert.equal((await post("reopen")).status, 404);
  assert.equal((await post("approve", { drop: ["frame-02.jpg"] })).status, 200);
  const { folder } = exportFaceSets({ store, directory, dirs, name: "before-reopen" });
  const dataset = () => JSON.parse(fs.readFileSync(path.join(folder, "dataset.json"), "utf8"));
  const mine = dataset().identities.find(item => item.faceSetId === id);
  assert.equal((await fetch(url + "reopen", { method: "POST" })).status, 401);
  assert.equal((await (await post("reopen")).json()).status, "pending");
  assert.equal((await post("reopen")).status, 404);
  const pending = store.read(directory, id);
  assert.equal(pending.linkedResultId, fuzzerResultId);
  assert.equal(pending.deleteToken, deleteToken);
  assert.equal(pending.moderatedAt, null);
  assert.ok(pending.reopenedAt);
  assert.deepEqual(fs.readdirSync(path.join(dirs.incoming, id)).sort(), ["frame-00.jpg", "frame-01.jpg"]);
  assert.ok(!fs.existsSync(path.join(dirs.approved, id)));
  assert.ok(!dataset().identities.some(item => item.faceSetId === id));
  assert.ok(!fs.existsSync(path.join(folder, "faces", mine.id)));
  assert.equal((await post("approve", { drop: ["frame-01.jpg"] })).status, 200);
  assert.equal(store.read(directory, id).frames.length, 1);
  assert.equal((await post("reopen")).status, 200);
  assert.equal((await post("reject")).status, 200);
  assert.equal((await post("reopen")).status, 404);
  assert.equal((await fetch(url + "frames/frame-00.jpg", { headers: { Authorization: adminHeader } })).status, 404);
});

test("reopened sets have a new review window and retain their original date", () => {
  const record = store.create(directory, { frames: [] }, { now: "2020-01-01" });
  store.approve(directory, record.id, { now: "2020-01-02" });
  const reopened = store.reopen(directory, record.id, { now: "2021-01-01" });
  assert.equal(reopened.createdAt, record.createdAt);
  const stale = now => store.findStale(directory, { now }).some(item => item.id === record.id);
  assert.equal(stale("2021-01-30"), false);
  assert.equal(stale("2021-02-01"), true);
  store.expire(directory, record.id);
});

test("an owner delete also removes what the analysis made from the export", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const first = await (await send(manifest(2))).json();
  const second = await (await send(manifest(2))).json();
  for (const item of [first, second]) {
    await fetch(`${base}/api/admin/face-sets/${item.faceSetId}/approve`, { method: "POST", headers: { Authorization: adminHeader, "Content-Type": "application/json" }, body: "{}" });
  }
  const exported = exportFaceSets({ store, directory, dirs, name: "with-analysis" });
  const other = exportFaceSets({ store, directory, dirs, name: "older-export" });
  const inExport = (name) => path.join(exported.folder, name);
  // What ghostmaxxing/scripts-dev/false-positives.cjs writes in the folder of a face set.
  fs.writeFileSync(inExport("measurements.json"), JSON.stringify({ images: [{ identity: "001", clean: { descriptor: [0.1, 0.2] } }] }));
  fs.writeFileSync(inExport("results.json"), JSON.stringify({ perIdentity: [{ id: "001" }] }));
  fs.writeFileSync(inExport("results.public.json"), JSON.stringify({ public: true, counts: { identities: 2 } }));
  fs.mkdirSync(path.join(inExport("composites"), "some-ghostyle", "001"), { recursive: true });
  fs.writeFileSync(path.join(inExport("composites"), "some-ghostyle", "001", "frame-00.jpg"), picture(0));
  fs.writeFileSync(path.join(other.folder, "measurements.json"), "{}");
  // The same files from the other recognition models. A model that this test does not know is removed too.
  const engines = ["yunet-sface", "scrfd-arcface", "a-later-model"];
  for (const engine of engines) {
    fs.writeFileSync(inExport(`measurements.${engine}.json`), JSON.stringify({ images: [{ identity: "001", clean: { descriptor: [0.6, 0.8] } }] }));
    fs.writeFileSync(inExport(`results.${engine}.json`), JSON.stringify({ perIdentity: [{ id: "001" }] }));
    fs.writeFileSync(inExport(`results.${engine}.public.json`), JSON.stringify({ public: true, counts: { identities: 2 } }));
  }

  const removed = await fetch(`${base}/api/face-sets/${first.faceSetId}`, { method: "DELETE", headers: { "X-Delete-Token": first.deleteToken } });
  assert.equal(removed.status, 200);
  for (const name of ["measurements.json", "results.json", "composites"]) assert.equal(fs.existsSync(inExport(name)), false, name);
  assert.equal(fs.existsSync(path.join(other.folder, "measurements.json")), false);
  assert.equal(fs.existsSync(inExport("results.public.json")), true); // sums only
  for (const engine of engines) {
    assert.equal(fs.existsSync(inExport(`measurements.${engine}.json`)), false, engine);
    assert.equal(fs.existsSync(inExport(`results.${engine}.json`)), false, engine);
    assert.equal(fs.existsSync(inExport(`results.${engine}.public.json`)), true, engine);
  }
  // What stays: the face set, and the files with sums only.
  assert.deepEqual(fs.readdirSync(exported.folder).sort(), ["dataset.json", "faces", "results.public.json", ...engines.map((engine) => `results.${engine}.public.json`)].sort());
  const left = JSON.parse(fs.readFileSync(inExport("dataset.json"), "utf8"));
  assert.equal(left.identities.some((identity) => identity.faceSetId === first.faceSetId), false);
  assert.equal(left.identities.some((identity) => identity.faceSetId === second.faceSetId), true);
  assert.equal(left.removedAfterExport, 1);
  await fetch(`${base}/api/face-sets/${second.faceSetId}`, { method: "DELETE", headers: { "X-Delete-Token": second.deleteToken } });
});

test("reject removes the pictures and keeps only a small record", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const body = await (await send(manifest(2))).json();
  const response = await fetch(`${base}/api/admin/face-sets/${body.faceSetId}/reject`, { method: "POST", headers: { Authorization: adminHeader } });
  assert.equal(response.status, 200);
  assert.equal(fs.existsSync(path.join(dirs.incoming, body.faceSetId)), false);
  assert.deepEqual(Object.keys(store.read(directory, body.faceSetId)).sort(), ["consentVersion", "createdAt", "deleteToken", "deletedAt", "id", "moderatedAt", "status"]);
  const state = await (await fetch(`${base}/api/face-sets/${body.faceSetId}`, { headers: { "X-Delete-Token": body.deleteToken } })).json();
  assert.equal(state.status, "rejected");
});

// ---------------------------------------------------------------------------
// 30 days
// ---------------------------------------------------------------------------

test("a face set with no review is deleted after 30 days, and not before", async () => {
  plan = (buffers) => buffers.map(() => 1);
  const body = await (await send(manifest(2))).json();
  const created = Date.parse(store.read(directory, body.faceSetId).createdAt);
  const day = 24 * 60 * 60 * 1000;
  runFaceSetSweep({ store, directory, dirs, now: created + 29 * day });
  assert.equal(store.read(directory, body.faceSetId).status, "pending");
  assert.ok(fs.existsSync(path.join(dirs.incoming, body.faceSetId)));
  const approvedBefore = store.counts(directory).approved;
  const result = runFaceSetSweep({ store, directory, dirs, now: created + 30 * day + 1000 });
  assert.ok(result.expired >= 1);
  assert.equal(store.read(directory, body.faceSetId).status, "expired");
  assert.equal(fs.existsSync(path.join(dirs.incoming, body.faceSetId)), false);
  assert.equal(store.counts(directory).pending, 0);
  assert.equal(store.counts(directory).approved, approvedBefore); // accepted sets do not expire
});

// ---------------------------------------------------------------------------
// Public research data
// ---------------------------------------------------------------------------

test("research data is public only when the set says it is synthetic", async () => {
  const make = (name, dataset) => {
    const folder = path.join(researchDir, "false-positives", name);
    fs.mkdirSync(path.join(folder, "faces", "001"), { recursive: true });
    if (dataset !== undefined) fs.writeFileSync(path.join(folder, "dataset.json"), dataset);
    fs.writeFileSync(path.join(folder, "faces", "001", "front.jpg"), picture(0));
    fs.writeFileSync(path.join(folder, ".secret"), "x");
  };
  make("v0.1", JSON.stringify({ synthetic: true }));
  make("v0.2", JSON.stringify({ synthetic: false }));
  make("v0.3", JSON.stringify({ synthetic: "true" }));
  make("v0.4", undefined);
  make("v0.5", "{broken");
  const get = (file) => fetch(`${base}/api/research/false-positives/${file}`);
  const ok = await get("v0.1/faces/001/front.jpg");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/jpeg");
  assert.equal((await get("v0.1/dataset.json")).status, 200);
  for (const name of ["v0.2", "v0.3", "v0.4", "v0.5", "v9"]) {
    assert.equal((await get(`${name}/faces/001/front.jpg`)).status, 404, name);
    assert.equal((await get(`${name}/dataset.json`)).status, 404, name);
  }
  assert.equal((await get("v0.1/.secret")).status, 404);
  assert.equal((await get("v0.1/faces/")).status, 404);
  assert.equal((await get("v0.1/%2e%2e/v0.2/dataset.json")).status, 404);
  assert.equal((await get("v0.1/..%2fv0.2/dataset.json")).status, 404);
  assert.equal((await fetch(`${base}/api/research/..%2fincoming/x/dataset.json`)).status, 404);
  // A set that stops being synthetic stops being public.
  fs.writeFileSync(path.join(researchDir, "false-positives", "v0.1", "dataset.json"), JSON.stringify({ synthetic: false, changed: true }));
  assert.equal((await get("v0.1/faces/001/front.jpg")).status, 404);
});

// ---------------------------------------------------------------------------
// Face sets from a film (the Ghostmaxxing research browser extension)
// ---------------------------------------------------------------------------

/** The manifest that the extension sends: no consent fields, a label. */
function filmManifest(count = 3, extra = {}) {
  const { consentVersion, consent, method, ...rest } = manifest(count);
  return { ...rest, source: "film", app: { name: "x", version: "0.1.0" }, label: { actor: "Ada  Lovelace\n", title: " The Engine " }, ...extra };
}

test("a face set from a film needs a label and no consent text", () => {
  const out = rules.normalizeManifest(filmManifest(2, { fuzzerResultId: "0b0e3c0a-6f0e-4d2e-9d7c-0d6a1f2b3c4d", note: "x" }));
  assert.equal(out.source, rules.SOURCE_FILM);
  assert.equal(out.consentVersion, null);
  assert.equal(out.app.name, rules.EXTENSION_APP_NAME);
  assert.equal(out.app.version, "0.1.0");
  assert.deepEqual(out.label, { actor: "Ada Lovelace", title: "The Engine" });
  assert.equal(out.linkedResultId, null);
  assert.equal("note" in out, false);

  assert.throws(() => rules.normalizeManifest(filmManifest(1, { label: { actor: "Ada" } })), /label\.title is necessary/);
  assert.throws(() => rules.normalizeManifest(filmManifest(1, { label: { actor: " \t ", title: "T" } })), /label\.actor is necessary/);
  assert.throws(() => rules.normalizeManifest(filmManifest(1, { label: { actor: "a".repeat(rules.LABEL_MAX + 1), title: "T" } })), /80 characters at most/);
  assert.throws(() => rules.normalizeManifest(filmManifest(1, { label: "Ada" })), /label\.actor is necessary/);
  assert.throws(() => rules.normalizeManifest(manifest(1, { source: "television" })), /Unsupported source/);
  // A volunteer set still needs the consent, with or without the source field.
  assert.throws(() => rules.normalizeManifest(manifest(1, { source: "volunteer", consent: false })), /Explicit consent/);
  assert.throws(() => rules.normalizeManifest({ ...filmManifest(1), source: undefined }), /consentVersion/);
});

test("a film face set goes through the same checks, and the reviewer and the export see its label", async () => {
  plan = (buffers) => buffers.map((_, index) => (index === 1 ? 2 : 1));
  const response = await send(filmManifest(3));
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.accepted, 2);
  assert.deepEqual(body.dropped, [{ file: "frame-01.jpg", reason: "more-than-one-face" }]);
  const record = store.read(directory, body.faceSetId);
  assert.equal(record.source, "film");
  assert.equal(record.consentVersion, null);
  assert.deepEqual(record.label, { actor: "Ada Lovelace", title: "The Engine" });

  const admin = { headers: { Authorization: adminHeader } };
  const pending = await (await fetch(`${base}/api/admin/face-sets/pending`, admin)).json();
  const item = pending.pending.find((entry) => entry.id === body.faceSetId);
  assert.equal(item.source, "film");
  assert.deepEqual(item.label, { actor: "Ada Lovelace", title: "The Engine" });

  // No route for the owner gives the label back.
  const own = await (await fetch(`${base}/api/face-sets/${body.faceSetId}`, { headers: { "X-Delete-Token": body.deleteToken } })).json();
  assert.equal(JSON.stringify(own).includes("Lovelace"), false);

  const approved = await fetch(`${base}/api/admin/face-sets/${body.faceSetId}/approve`, { method: "POST", headers: { ...admin.headers, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(approved.status, 200);
  const exported = exportFaceSets({ store, directory, dirs, name: "film-export" });
  const dataset = JSON.parse(fs.readFileSync(path.join(exported.folder, "dataset.json"), "utf8"));
  const identity = dataset.identities.find((entry) => entry.faceSetId === body.faceSetId);
  assert.equal(identity.source, "film");
  assert.deepEqual(identity.label, { actor: "Ada Lovelace", title: "The Engine" });
  assert.ok(dataset.identities.filter((entry) => entry.faceSetId !== body.faceSetId).every((entry) => entry.source === "volunteer" && entry.label === null));

  // The owner deletes: the label goes with the pictures.
  const gone = await fetch(`${base}/api/face-sets/${body.faceSetId}`, { method: "DELETE", headers: { "X-Delete-Token": body.deleteToken } });
  assert.equal(gone.status, 200);
  assert.equal(JSON.stringify(store.read(directory, body.faceSetId)).includes("Lovelace"), false);
  assert.equal(fs.readFileSync(path.join(exported.folder, "dataset.json"), "utf8").includes("Lovelace"), false);
  plan = (buffers) => buffers.map(() => 1);
});
