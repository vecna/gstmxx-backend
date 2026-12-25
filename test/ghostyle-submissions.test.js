"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const { createGhostyleSubmissionsRouter } = require("../routes/ghostyle-submissions.js");
const { createAdminGhostylesRouter } = require("../routes/admin-ghostyles.js");
const { createGhostylesRouter } = require("../routes/ghostyles.js");
const submissions = require("../ghostyleSubmissionStore.js");
const postStore = require("../postStore.js");
const media = require("../services/media.js");
const { announcementText, createGhostyleAnnouncer } = require("../services/ghostyleAnnouncement.js");

const AUTH = { Authorization: `Basic ${Buffer.from("admin:secret").toString("base64")}` };

/** A Ghostyle as Ghostyle Showroom sends it. */
function ghostyle(id = "showroom-a1b2c3d4", extra = {}) {
  return {
    format: "ghostyle/1",
    id,
    mesh: "mediapipe-face-468",
    created: "2026-12-21",
    generator: { tool: "ghostyle-showroom", parent: "fuzz-six-thin-lines-1058", method: "less-paint", tests: 40 },
    measured: { tool: "ghostyle-showroom", escape_rate: 1, threshold: 0.6 },
    ...extra,
    shapes: [{ points: [2, 8, [10, 3.5, -2]], fill: "#00ff00" }]
  };
}

const BASE_URL = "https://ghostmaxxing.example";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);

function fixture(t, { rate = { windowMs: 60_000, max: 100 }, site = null, emitDelete = async () => ({ failures: [] }), announce = async () => ({ ok: true, followers: 2, delivered: 2, failures: [] }) } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ghostyle-submissions-"));
  const directory = path.join(root, "submissions");
  const ghostylesDirectory = path.join(root, "ghostyles");
  fs.mkdirSync(ghostylesDirectory);
  const postDir = path.join(root, "posts");
  const approvedDir = path.join(root, "approved");
  const siteList = path.join(root, "ghostyles.json");
  if (site) fs.writeFileSync(siteList, site);
  const app = express();
  app.use("/api/ghostyle-submissions", createGhostyleSubmissionsRouter({ directory, ghostylesDirectory, siteList, rateLimit: rate }));
  app.use("/api/ghostyles", createGhostylesRouter({ directory: ghostylesDirectory, rateLimit: { windowMs: 60_000, max: 100 } }));
  app.use("/api/admin/ghostyles", createAdminGhostylesRouter({
    directory,
    ghostylesDirectory,
    siteList,
    htmlPath: path.join(__dirname, "..", "admin", "ghostyles.html"),
    postStore, postDir, approvedDir, incomingDir: path.join(root, "incoming"), emitDelete,
    announceGhostyle: createGhostyleAnnouncer({
      postStore, postDir, approvedDir, media, baseUrl: BASE_URL, announce, afterPublish: async (post) => [{ handle: "ghostyles-pictures", postId: post.id }]
    }),
    adminUser: "admin",
    adminPass: "secret"
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return new Promise((resolve) => {
    server.once("listening", () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({ base, directory, ghostylesDirectory, postDir, approvedDir });
    });
  });
}

function send(base, body, headers = { "Content-Type": "application/json" }) {
  return fetch(`${base}/api/ghostyle-submissions`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

test("a valid Ghostyle waits for a review and is not public yet", async (t) => {
  const { base, directory } = await fixture(t);
  const response = await send(base, ghostyle());
  assert.equal(response.status, 202);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const result = await response.json();
  assert.equal(result.ok, true);
  assert.equal(result.status, "pending");
  assert.match(result.submissionId, submissions.SUBMISSION_ID_PATTERN);

  const stored = submissions.read(directory, result.submissionId);
  assert.equal(stored.ghostyleId, "showroom-a1b2c3d4");
  assert.deepEqual(JSON.parse(stored.text), ghostyle());
  assert.match(stored.text, /^\{\n {2}"format": "ghostyle\/1",/);
  assert.deepEqual(Object.keys(stored).sort(), ["createdAt", "ghostyleId", "submissionId", "text"]);

  const list = await (await fetch(`${base}/api/ghostyles`)).json();
  assert.deepEqual(list.items, []);
});

test("a Ghostyle with an eraser from Ghostyle Editor waits for a reviewer", async (t) => {
  const { base, directory } = await fixture(t);
  const erased = ghostyle("brush-early-koala-77");
  erased.shapes.push({ points: [101, 187], stroke: "#000000", lineWidth: 4, globalCompositeOperation: "destination-out" });
  const response = await send(base, erased);
  assert.equal(response.status, 202);
  const { submissionId } = await response.json();
  assert.deepEqual(JSON.parse(submissions.read(directory, submissionId).text), erased);
});

test("an invalid Ghostyle is refused with the problems of the format", async (t) => {
  const { base, directory } = await fixture(t);
  const response = await send(base, { ...ghostyle(), description: "A name", shapes: [{ points: [1, 2], fill: "redd" }] });
  assert.equal(response.status, 400);
  const result = await response.json();
  assert.equal(result.error, "invalid_ghostyle");
  assert.deepEqual(result.errors, [
    'unknown key "description"',
    "shapes[0].points: must be a list of at least 3 points",
    'shapes[0].fill: "redd" is not a supported CSS colour'
  ]);
  const notJson = await send(base, "{ \"format\": ");
  assert.equal(notJson.status, 400);
  assert.equal((await notJson.json()).error, "invalid_json");
  const large = await send(base, ghostyle("big-one", { author: "x".repeat(300 * 1024) }));
  assert.equal(large.status, 413);
  assert.deepEqual(submissions.list(directory), []);
});

test("an id that a published Ghostyle has is refused", async (t) => {
  const { base, ghostylesDirectory } = await fixture(t);
  fs.writeFileSync(path.join(ghostylesDirectory, "showroom-a1b2c3d4.json"), JSON.stringify(ghostyle()));
  const response = await send(base, ghostyle());
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "id_in_use");
});

test("an id that a waiting Ghostyle has is refused, and the same file again gives the same receipt", async (t) => {
  const { base, directory } = await fixture(t);
  const id = "showroom-quiet-falcon-42";
  const other = { ...ghostyle(id), shapes: [{ points: [1, 2, 3], fill: "#ff0000" }] };
  const [first, second] = await Promise.all([send(base, ghostyle(id)), send(base, other)]);
  assert.deepEqual([first.status, second.status].sort(), [202, 409]);
  const [accepted, refused, file] = first.status === 202 ? [first, second, ghostyle(id)] : [second, first, other];
  assert.equal((await refused.json()).error, "id_in_use");
  const { submissionId } = await accepted.json();
  const again = await send(base, file);
  assert.equal(again.status, 202);
  assert.deepEqual(await again.json(), { ok: true, submissionId, status: "pending" });
  assert.equal(submissions.list(directory).length, 1);
  // Another number is free. A rejected id is free again.
  assert.equal((await send(base, ghostyle("showroom-quiet-falcon-43"))).status, 202);
  submissions.remove(directory, submissionId);
  assert.equal((await send(base, other)).status, 202);
});

test("an id of the site is refused at the intake and at the review", async (t) => {
  const { base, directory, ghostylesDirectory } = await fixture(t, { site: JSON.stringify([{ id: "panda", url: "ghostyles/panda.json" }]) });
  assert.equal((await (await send(base, ghostyle("panda"))).json()).error, "id_in_use");
  assert.equal((await send(base, ghostyle("panda-two"))).status, 202);
  const old = submissions.create(directory, { ghostyleId: "panda", text: JSON.stringify(ghostyle("panda")) });
  const approved = await fetch(`${base}/api/admin/ghostyles/${old.submissionId}/approve`, { method: "POST", headers: AUTH });
  assert.equal(approved.status, 409);
  assert.deepEqual(fs.readdirSync(ghostylesDirectory), []);
});

test("a list of the site that cannot be read does not stop the intake", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { base } = await fixture(t, { site: "{ not JSON" });
  assert.equal((await send(base, ghostyle())).status, 202);
});

test("the intake answers the preflight, and limits the number of requests and of waiting Ghostyles", async (t) => {
  const { base, directory } = await fixture(t, { rate: { windowMs: 60_000, max: 2 } });
  const preflight = await fetch(`${base}/api/ghostyle-submissions`, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
  assert.match(preflight.headers.get("access-control-allow-headers"), /Content-Type/);

  for (let index = 0; index < submissions.MAX_PENDING; index += 1) {
    submissions.create(directory, { ghostyleId: `queued-${index}`, text: "{}" });
  }
  const full = await send(base, ghostyle());
  assert.equal(full.status, 503);
  assert.equal((await full.json()).error, "queue_full");
  await send(base, ghostyle());
  const limited = await send(base, ghostyle());
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, "rate_limited");
});

test("a reviewer sees the Ghostyle, accepts it, and the list serves it", async (t) => {
  const { base, directory } = await fixture(t);
  const { submissionId } = await (await send(base, ghostyle())).json();

  assert.equal((await fetch(`${base}/api/admin/ghostyles/pending`)).status, 401);
  const page = await fetch(`${base}/api/admin/ghostyles/`, { headers: AUTH });
  assert.match(await page.text(), /Ghostyles sent for a review/);
  const format = await fetch(`${base}/api/admin/ghostyles/format.mjs`, { headers: AUTH });
  assert.match(format.headers.get("content-type"), /javascript/);
  assert.match(await format.text(), /export function validateGhostyle/);

  const pending = await (await fetch(`${base}/api/admin/ghostyles/pending`, { headers: AUTH })).json();
  assert.equal(pending.pending.length, 1);
  assert.deepEqual(pending.pending[0], {
    submissionId,
    createdAt: pending.pending[0].createdAt,
    ghostyleId: "showroom-a1b2c3d4",
    generator: ghostyle().generator,
    author: null,
    measured: ghostyle().measured,
    shapes: 1,
    bytes: Buffer.byteLength(submissions.read(directory, submissionId).text)
  });
  const one = await (await fetch(`${base}/api/admin/ghostyles/${submissionId}`, { headers: AUTH })).json();
  assert.deepEqual(JSON.parse(one.text), ghostyle());

  const approved = await fetch(`${base}/api/admin/ghostyles/${submissionId}/approve`, { method: "POST", headers: AUTH });
  const result = await approved.json();
  assert.equal(result.ok, true);
  assert.equal(result.id, "showroom-a1b2c3d4");
  assert.equal(result.url, "/api/ghostyles/showroom-a1b2c3d4/ghostyle.json");
  assert.deepEqual(submissions.list(directory), []);
  const list = await (await fetch(`${base}/api/ghostyles`)).json();
  assert.deepEqual(list.items, [{
    id: "showroom-a1b2c3d4",
    generator: { tool: "ghostyle-showroom", parent: "fuzz-six-thin-lines-1058", method: "less-paint" },
    created: "2026-12-21",
    measured: { escape_rate: 1, threshold: 0.6, tool: "ghostyle-showroom" },
    url: "/api/ghostyles/showroom-a1b2c3d4/ghostyle.json"
  }]);
  const file = await (await fetch(`${base}/api/ghostyles/showroom-a1b2c3d4/ghostyle.json`)).json();
  assert.deepEqual(file, ghostyle());
});

test("a reviewer rejects a Ghostyle, and cannot publish a second Ghostyle with the same id", async (t) => {
  const { base, directory } = await fixture(t);
  const first = (await (await send(base, ghostyle())).json()).submissionId;
  // Two files with one id in the queue: the intake refuses this now, an older queue can have them.
  const queued = () => submissions.create(directory, { ghostyleId: ghostyle().id, text: JSON.stringify(ghostyle()) }).submissionId;
  const second = queued();
  const rejected = await fetch(`${base}/api/admin/ghostyles/${second}/reject`, { method: "POST", headers: AUTH });
  assert.deepEqual(await rejected.json(), { ok: true });
  assert.equal((await fetch(`${base}/api/admin/ghostyles/${second}/reject`, { method: "POST", headers: AUTH })).status, 404);

  const third = queued();
  assert.equal((await fetch(`${base}/api/admin/ghostyles/${first}/approve`, { method: "POST", headers: AUTH })).status, 200);
  const conflict = await fetch(`${base}/api/admin/ghostyles/${third}/approve`, { method: "POST", headers: AUTH });
  assert.equal(conflict.status, 409);
  assert.equal(submissions.list(directory).length, 1);
  assert.equal((await fetch(`${base}/api/admin/ghostyles/not-an-id`, { headers: AUTH })).status, 404);
});

function approve(base, submissionId, picture, type = "image/png") {
  return fetch(`${base}/api/admin/ghostyles/${submissionId}/approve`, {
    method: "POST",
    headers: picture ? { ...AUTH, "Content-Type": type } : AUTH,
    body: picture
  });
}

test("an accepted Ghostyle becomes a post of @ghostyles with the picture of the review page", async (t) => {
  const announced = [];
  const { base, postDir, approvedDir } = await fixture(t, {
    announce: async (post) => { announced.push(post); return { ok: true, followers: 2, delivered: 2, failures: [] }; }
  });
  const made = { ...ghostyle("brush-crisp-cabin-23"), generator: { tool: "ghostyle-editor", method: "brush", parent: "panda" } };
  const { submissionId } = await (await send(base, made)).json();
  assert.deepEqual(postStore.list(postDir), [], "nothing is announced before the review");

  const result = await (await approve(base, submissionId, PNG)).json();
  const [post] = postStore.list(postDir);
  assert.equal(post.actor, "ghostyles");
  assert.equal(post.ghostyleId, "brush-crisp-cabin-23");
  assert.equal(post.media, "pictures");
  assert.equal(post.content, [
    "New Ghostyle: brush-crisp-cabin-23",
    "Made with Ghostyle Editor, from panda.",
    "Try it on your face: https://ghostmaxxing.example/ghostyle-showroom.html?ghostyle=brush-crisp-cabin-23"
  ].join("\n"));
  assert.deepEqual(post.attachment, {
    type: "Image",
    url: "https://ghostmaxxing.example/clipboard/ghostyle-brush-crisp-cabin-23.png",
    mediaType: "image/png",
    name: "The pattern of the Ghostyle brush-crisp-cabin-23 on a flat map of the face"
  });
  assert.deepEqual(fs.readFileSync(path.join(approvedDir, "ghostyle-brush-crisp-cabin-23.png")), PNG);
  assert.deepEqual(announced.map((item) => item.id), [post.id]);
  assert.deepEqual(result.post, { id: post.id, url: `https://ghostmaxxing.example/posts/${post.id}` });
  assert.equal(result.federation.delivered, 2);
  assert.deepEqual(result.echoes, [{ handle: "ghostyles-pictures", postId: post.id }]);
});

test("an accepted Ghostyle without a picture has a post with text only", async (t) => {
  const { base, postDir } = await fixture(t);
  const { submissionId } = await (await send(base, ghostyle())).json();
  assert.equal((await approve(base, submissionId)).status, 200);
  const [post] = postStore.list(postDir);
  assert.equal(post.attachment, undefined);
  assert.match(post.content, /^New Ghostyle: showroom-a1b2c3d4\nMade with Ghostyle Showroom, from fuzz-six-thin-lines-1058\.\n/);
  assert.doesNotMatch(post.content, /escape|threshold|100/);
});

test("a picture that is not a PNG stops the decision, and a failed announcement does not", async (t) => {
  t.mock.method(console, "error", () => {});
  const { base, directory, ghostylesDirectory } = await fixture(t, { announce: async () => { throw new Error("no network"); } });
  const { submissionId } = await (await send(base, ghostyle())).json();
  const refused = await approve(base, submissionId, Buffer.from("<svg/>"));
  assert.equal(refused.status, 400);
  assert.equal(submissions.list(directory).length, 1);
  assert.deepEqual(fs.readdirSync(ghostylesDirectory), []);

  const accepted = await approve(base, submissionId, PNG);
  assert.equal(accepted.status, 200);
  const result = await accepted.json();
  assert.equal(result.ok, true);
  assert.equal(result.federation.ok, false);
  assert.match(result.federation.error, /no network/);
  assert.deepEqual(fs.readdirSync(ghostylesDirectory), ["showroom-a1b2c3d4.json"]);
});

test("approved Ghostyles can return to review and be published under the same ID", async (t) => {
  const deleted = [];
  const { base, postDir, approvedDir, ghostylesDirectory } = await fixture(t, {
    emitDelete: async post => { deleted.push(post.id); return { failures: [] }; }
  });
  const api = base + "/api/admin/ghostyles";
  const id = "brush-reopen-test";
  const { submissionId } = await (await send(base, ghostyle(id))).json();
  const original = await (await approve(base, submissionId, PNG)).json();
  const publicFile = base + `/api/ghostyles/${id}/ghostyle.json`;
  const source = await (await fetch(publicFile)).text();
  const action = api + `/approved/${id}/reopen`;
  const request = { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: "{}" };
  assert.equal((await fetch(api + "/approved")).status, 401);
  assert.equal((await fetch(api + "/approved/" + id)).status, 401);
  assert.equal((await fetch(action, { method: "POST" })).status, 401);
  const approved = await (await fetch(api + "/approved", { headers: AUTH })).json();
  assert.equal(approved.approved[0].ghostyleId, id);
  const mediaPost = postStore.create(postDir, "Video", "ghostyles", { ghostyleId: id, sourceUploadId: "media-upload" });
  const reopened = await (await fetch(action, request)).json();
  assert.ok(reopened.ok);
  assert.equal((await fetch(action, request)).status, 404);
  assert.equal((await fetch(publicFile)).status, 404);
  assert.equal(fs.existsSync(path.join(approvedDir, `ghostyle-${id}.png`)), false);
  assert.deepEqual(deleted, [original.post.id]);
  assert.deepEqual(postStore.list(postDir).map(post => post.id), [mediaPost.id]);
  const pending = await (await fetch(api + "/" + reopened.submissionId, { headers: AUTH })).json();
  assert.equal(pending.text, source);
  assert.equal((await approve(base, reopened.submissionId)).status, 200);
  assert.equal(await (await fetch(publicFile)).text(), source);

  const legacy = ghostyle("legacy-approved");
  fs.writeFileSync(path.join(ghostylesDirectory, legacy.id + ".json"), JSON.stringify(legacy));
  const historical = await fetch(api + "/approved/" + legacy.id + "/reopen", request);
  assert.equal(historical.status, 200);
  assert.deepEqual((await historical.json()).federation, []);
});

test("the text of the announcement names the known tools only", () => {
  const text = (generator) => announcementText({ id: "x-1", generator }, BASE_URL).split("\n");
  assert.equal(text({ tool: "ghostyle-transfer" })[1], "Made with Ghostyle Transfer.");
  assert.equal(text({ tool: "buy-now", parent: "panda" })[1], "Made from panda.");
  assert.deepEqual(text({ tool: "hand" }).length, 2);
});
