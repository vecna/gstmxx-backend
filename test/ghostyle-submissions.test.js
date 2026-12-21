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

function fixture(t, { rate = { windowMs: 60_000, max: 100 } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ghostyle-submissions-"));
  const directory = path.join(root, "submissions");
  const ghostylesDirectory = path.join(root, "ghostyles");
  fs.mkdirSync(ghostylesDirectory);
  const app = express();
  app.use("/api/ghostyle-submissions", createGhostyleSubmissionsRouter({ directory, ghostylesDirectory, rateLimit: rate }));
  app.use("/api/ghostyles", createGhostylesRouter({ directory: ghostylesDirectory, rateLimit: { windowMs: 60_000, max: 100 } }));
  app.use("/api/admin/ghostyles", createAdminGhostylesRouter({
    directory,
    ghostylesDirectory,
    htmlPath: path.join(__dirname, "..", "admin", "ghostyles.html"),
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
      resolve({ base, directory, ghostylesDirectory });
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
  assert.match(await page.text(), /Ghostyles from Ghostyle Showroom/);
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
    measured: ghostyle().measured,
    shapes: 1,
    bytes: Buffer.byteLength(submissions.read(directory, submissionId).text)
  });
  const one = await (await fetch(`${base}/api/admin/ghostyles/${submissionId}`, { headers: AUTH })).json();
  assert.deepEqual(JSON.parse(one.text), ghostyle());

  const approved = await fetch(`${base}/api/admin/ghostyles/${submissionId}/approve`, { method: "POST", headers: AUTH });
  assert.deepEqual(await approved.json(), { ok: true, id: "showroom-a1b2c3d4", url: "/api/ghostyles/showroom-a1b2c3d4/ghostyle.json" });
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
  const second = (await (await send(base, ghostyle())).json()).submissionId;
  const rejected = await fetch(`${base}/api/admin/ghostyles/${second}/reject`, { method: "POST", headers: AUTH });
  assert.deepEqual(await rejected.json(), { ok: true });
  assert.equal((await fetch(`${base}/api/admin/ghostyles/${second}/reject`, { method: "POST", headers: AUTH })).status, 404);

  const third = (await (await send(base, ghostyle())).json()).submissionId;
  assert.equal((await fetch(`${base}/api/admin/ghostyles/${first}/approve`, { method: "POST", headers: AUTH })).status, 200);
  const conflict = await fetch(`${base}/api/admin/ghostyles/${third}/approve`, { method: "POST", headers: AUTH });
  assert.equal(conflict.status, 409);
  assert.equal(submissions.list(directory).length, 1);
  assert.equal((await fetch(`${base}/api/admin/ghostyles/not-an-id`, { headers: AUTH })).status, 404);
});
