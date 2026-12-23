"use strict";

/**
 * What this file tests
 * --------------------
 * The whole moderated-upload lifecycle over real HTTP against the real Express
 * app: intake → consent gate → pending queue → Basic-Auth moderation → approve
 * (which publishes a post with the right AP attachment) → owner delete.
 *
 * How it tests it
 * ---------------
 * Boots `createApp()` on an ephemeral port with a temp data/storage dir.
 * ffmpeg is mocked (`GSTMXX_MOCK_VIDEO_PROCESSING=1`, `GSTMXX_MOCK_FFPROBE`),
 * so no binaries are needed. ActivityPub is not driven here (no followers); we
 * assert the post is created and readable as an AP object, which is the part
 * this iteration is responsible for.
 *
 * What it does NOT cover
 * ----------------------
 * The federated `Create`/`Delete` push, the HTML/OG preview and the RSS feeds —
 * those are the next iteration.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 4058;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-data-"));
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-storage-"));

process.env.NODE_ENV = "test";
process.env.PORT = String(PORT);
process.env.HOST = "127.0.0.1";
process.env.LAB_BASE_URL = `http://127.0.0.1:${PORT}`;
process.env.LAB_DATA_DIR = dataDir;
process.env.GSTMXX_STORAGE_DIR = storageDir;
process.env.LAB_POST_TOKEN = "lifecycle-token";
process.env.GSTMXX_ADMIN_USER = "mod";
process.env.GSTMXX_ADMIN_PASS = "secret";
process.env.GSTMXX_MOCK_VIDEO_PROCESSING = "1";
process.env.GSTMXX_MOCK_FFPROBE = "video";

const { createApp } = require("../server.js");
const base = process.env.LAB_BASE_URL;
const adminHeader = "Basic " + Buffer.from("mod:secret").toString("base64");

let server;
const { before, after } = test;

before(async () => {
  server = createApp().listen(PORT, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(storageDir, { recursive: true, force: true });
});

/** POST a fake video upload; returns the parsed JSON body. */
async function uploadVideo(note, { channel, ghostyleId = "brush" } = {}) {
  const form = new FormData();
  form.set("video", new Blob([Buffer.from([0, 1, 2, 3])], { type: "video/mp4" }), "clip.mp4");
  form.set("kind", "video");
  form.set("consent_version", "consent-v1");
  if (channel !== undefined) form.set("channel", channel);
  if (ghostyleId) form.set("ghostyle_id", ghostyleId);
  if (note) form.set("user_note", note);
  const res = await fetch(`${base}/api/uploads`, { method: "POST", body: form });
  return { status: res.status, body: await res.json() };
}

test("intake requires consent", async () => {
  const form = new FormData();
  form.set("video", new Blob([Buffer.from([0, 1])], { type: "video/mp4" }), "c.mp4");
  form.set("kind", "video");
  const res = await fetch(`${base}/api/uploads`, { method: "POST", body: form });
  assert.equal(res.status, 400);
});

test("rejects invalid or conflicting video channel values", async () => {
  for (const options of [{ channel: "unknown" }, { channel: "" }, { channel: "makeup" }]) {
    const up = await uploadVideo("invalid channel", options);
    assert.equal(up.status, 400);
    assert.equal(up.body.ok, false);
  }
  const form = new FormData();
  form.set("video", new Blob(["png"], { type: "image/png" }), "clip.png");
  form.set("kind", "clipboard");
  form.set("channel", "ghostyles");
  form.set("consent_version", "consent-v1");
  const response = await fetch(`${base}/api/uploads`, { method: "POST", body: form });
  assert.equal(response.status, 400);
});

test("moderation is behind Basic Auth", async () => {
  assert.equal((await fetch(`${base}/api/admin/approved`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/reopen/id`, { method: "POST" })).status, 401);
  const noAuth = await fetch(`${base}/api/admin/pending`);
  assert.equal(noAuth.status, 401);
  const withAuth = await fetch(`${base}/api/admin/pending`, { headers: { Authorization: adminHeader } });
  assert.equal(withAuth.status, 200);
});

test("review text, withdraw a video, publish again and honor the original receipt", async () => {
  const { uploadId, deleteToken } = (await uploadVideo("Original")).body;
  const headers = { Authorization: adminHeader, "Content-Type": "application/json" };
  const act = (action, body) => fetch(`${base}/api/admin/${action}/${uploadId}`, {
    method: "POST", headers, body: JSON.stringify(body)
  });
  const list = async status => (await (await fetch(`${base}/api/admin/${status}`, { headers })).json())[status];
  const ledger = path.join(dataDir, "uploads", uploadId + ".json");
  const record = JSON.parse(fs.readFileSync(ledger, "utf8"));
  delete record.channel;
  record.createdAt = "2020-01-01T00:00:00.000Z";
  fs.writeFileSync(ledger, JSON.stringify(record));
  for (const invalid of [{ userNote: 1 }, { userNote: "a".repeat(501) }, { ghostyleId: "../test" }, { consentVersion: "changed" }]) {
    assert.equal((await act("approve", invalid)).status, 400);
  }
  const result = await act("approve", { userNote: " Reviewed caption ", ghostyleId: "" });
  assert.equal(result.status, 200);
  const { post, thumbnail, media } = await result.json();
  const approved = (await list("approved")).find(item => item.id === uploadId);
  assert.equal(approved.channel, "ghostyles");
  assert.equal(approved.userNote, "Reviewed caption");
  assert.equal(approved.ghostyleId, null);
  assert.equal(approved.postId, post.id);
  assert.equal(approved.mediaUrl, "/videos/" + media);
  assert.equal("deleteToken" in approved, false);
  const response = await fetch(post.url, { headers: { Accept: "application/activity+json" } });
  assert.equal(response.headers.get("cache-control"), "no-store");
  const note = await response.json();
  assert.match(note.content, /Reviewed caption/);
  assert.equal([].concat(note.attachment)[0].name, "Reviewed caption");
  assert.equal((await act("reopen", { postId: "stale" })).status, 409);
  assert.equal((await act("reopen", { postId: post.id })).status, 200);
  assert.equal((await act("reopen", { postId: post.id })).status, 404);
  for (const url of [post.url, base + approved.mediaUrl, base + "/thumbnails/" + thumbnail, base + "/api/posts/" + post.id]) {
    assert.equal((await fetch(url)).status, 404, url);
  }
  assert.equal((await list("approved")).some(item => item.id === uploadId), false);
  const pending = (await list("pending")).find(item => item.id === uploadId);
  assert.equal(pending.userNote, "Reviewed caption");
  assert.equal((await fetch(base + pending.mediaUrl, { headers })).status, 200);
  const stale = require("../uploadStore.js").findStale(path.dirname(ledger));
  assert.equal(stale.some(item => item.id === uploadId), false);
  const second = await (await act("approve", { ghostyleId: "new-id", userNote: "" })).json();
  assert.notEqual(second.post.id, post.id);
  assert.equal(second.actor, "ghostyles");
  assert.equal((await act("reopen", { postId: post.id })).status, 409);
  assert.equal((await fetch(base + approved.mediaUrl)).status, 200);
  assert.equal((await fetch(base + "/thumbnails/" + thumbnail)).status, 200);
  const deletion = await fetch(`${base}/api/uploads/${uploadId}`, {
    method: "DELETE", headers: { "X-Delete-Token": deleteToken }
  });
  assert.equal(deletion.status, 200);
  assert.equal((await fetch(second.post.url)).status, 404);
});

test("full lifecycle: upload → pending → approve → readable post → delete", async () => {
  // 1. Upload.
  const up = await uploadVideo("a ghostyle demo");
  assert.equal(up.status, 201);
  assert.ok(up.body.uploadId);
  assert.ok(up.body.deleteToken);
  const { uploadId, deleteToken } = up.body;

  // 2. It appears in the pending queue.
  const pending = await (await fetch(`${base}/api/admin/pending`, { headers: { Authorization: adminHeader } })).json();
  assert.equal(pending.pending.find((p) => p.id === uploadId)?.channel, "ghostyles");

  // 3. Approve it (ffmpeg mocked). A ghostyle-tagged upload publishes as `ghostyles`.
  const approveRes = await fetch(`${base}/api/admin/approve/${uploadId}`, {
    method: "POST",
    headers: { Authorization: adminHeader }
  });
  assert.equal(approveRes.status, 200);
  const approved = await approveRes.json();
  assert.equal(approved.actor, "ghostyles");
  const postId = approved.post.id;

  // 4. The post is readable as an ActivityPub object with a Video attachment.
  const obj = await (await fetch(`${base}/posts/${postId}`, {
    headers: { Accept: "application/activity+json" }
  })).json();
  assert.equal(obj.type, "Note");
  const attachments = Array.isArray(obj.attachment) ? obj.attachment : [obj.attachment].filter(Boolean);
  assert.ok(attachments.some((a) => a.type === "Video"), "expected a Video attachment");

  // 5. The approved media is served.
  const mediaRes = await fetch(`${base}/videos/${uploadId}.mp4`);
  assert.equal(mediaRes.status, 200);

  // 6. It is gone from the pending queue.
  const pending2 = await (await fetch(`${base}/api/admin/pending`, { headers: { Authorization: adminHeader } })).json();
  assert.equal(pending2.pending.some((p) => p.id === uploadId), false);

  // 7. Owner deletes it with the token; the post disappears from the read surface.
  const wrong = await fetch(`${base}/api/uploads/${uploadId}`, { method: "DELETE", headers: { "X-Delete-Token": "nope" } });
  assert.equal(wrong.status, 403);
  const del = await fetch(`${base}/api/uploads/${uploadId}`, { method: "DELETE", headers: { "X-Delete-Token": deleteToken } });
  assert.equal(del.status, 200);
  const gone = await fetch(`${base}/posts/${postId}`);
  assert.equal(gone.status, 404);
});

test("reject drops a pending upload", async () => {
  const up = await uploadVideo("to be rejected");
  const res = await fetch(`${base}/api/admin/reject/${up.body.uploadId}`, {
    method: "POST",
    headers: { Authorization: adminHeader }
  });
  assert.equal(res.status, 200);
  const pending = await (await fetch(`${base}/api/admin/pending`, { headers: { Authorization: adminHeader } })).json();
  assert.equal(pending.pending.some((p) => p.id === up.body.uploadId), false);
});
