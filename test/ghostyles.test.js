"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const { createGhostylesRouter, CACHE_CONTROL } = require("../routes/ghostyles.js");

/** A Ghostyle file with one triangle. */
function ghostyle(id, extra = {}) {
  return {
    format: "ghostyle/1",
    id,
    mesh: "mediapipe-face-468",
    generator: { tool: "ghostyle-editor" },
    ...extra,
    shapes: [{ points: [2, 8, 10], fill: "#00ff00" }]
  };
}

function fixture(t, files = {}, rateLimit = { windowMs: 60_000, max: 100 }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ghostyles-api-"));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(directory, name), typeof content === "string" ? content : JSON.stringify(content));
  }
  const app = express();
  app.use("/api/ghostyles", createGhostylesRouter({
    directory,
    rateLimit
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return new Promise((resolve) => {
    server.once("listening", () => {
      resolve(`http://127.0.0.1:${server.address().port}/api/ghostyles`);
    });
  });
}

test("an empty directory returns a cacheable cross-origin empty page", async (t) => {
  const url = await fixture(t);
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cache-control"), CACHE_CONTROL);
  assert.deepEqual(await response.json(), { items: [], next_cursor: null });
});

test("list pages are stable and bounded, and read their entries from the Ghostyle files", async (t) => {
  const url = await fixture(t, {
    "zeta.json": ghostyle("zeta"),
    "alpha.json": ghostyle("alpha", {
      author: "editor",
      created: "2026-12-01",
      generator: { tool: "ghostyle-fuzz", seed: 1 },
      measured: { escape_rate: 0.8, threshold: 0.6, tool: "ghostyle-fuzz 1.3.0", lost_rate: 0.5 }
    }),
    "beta.json": ghostyle("beta"),
    "notes.txt": "not a Ghostyle"
  });
  const first = await fetch(`${url}?limit=2`);
  assert.equal(first.status, 200);
  const firstPage = await first.json();
  assert.deepEqual(firstPage.items.map((entry) => entry.id), ["alpha", "beta"]);
  assert.deepEqual(firstPage.items[0], {
    id: "alpha",
    generator: { tool: "ghostyle-fuzz" },
    author: "editor",
    created: "2026-12-01",
    measured: { escape_rate: 0.8, threshold: 0.6, tool: "ghostyle-fuzz 1.3.0" },
    url: "/api/ghostyles/alpha/ghostyle.json"
  });
  assert.equal(firstPage.next_cursor, Buffer.from(JSON.stringify({ after: "beta" })).toString("base64url"));

  const last = await fetch(`${url}?limit=2&cursor=${encodeURIComponent(firstPage.next_cursor)}`);
  assert.deepEqual(await last.json(), {
    items: [{ id: "zeta", generator: { tool: "ghostyle-editor" }, url: "/api/ghostyles/zeta/ghostyle.json" }],
    next_cursor: null
  });
});

test("entry and file routes return the documented CORS, cache, and error responses", async (t) => {
  const text = `${JSON.stringify(ghostyle("cheek-chevrons"), null, 2)}\n`;
  const url = await fixture(t, { "cheek-chevrons.json": text });

  const entryResponse = await fetch(`${url}/cheek-chevrons`);
  assert.equal(entryResponse.status, 200);
  assert.equal(entryResponse.headers.get("access-control-allow-origin"), "*");
  assert.equal(entryResponse.headers.get("cache-control"), CACHE_CONTROL);
  assert.equal((await entryResponse.json()).url, "/api/ghostyles/cheek-chevrons/ghostyle.json");

  const fileResponse = await fetch(`${url}/cheek-chevrons/ghostyle.json`);
  assert.equal(fileResponse.status, 200);
  assert.match(fileResponse.headers.get("content-type"), /application\/json/);
  assert.equal(fileResponse.headers.get("access-control-allow-origin"), "*");
  assert.equal(fileResponse.headers.get("cache-control"), CACHE_CONTROL);
  assert.equal(await fileResponse.text(), text);

  assert.equal((await fetch(`${url}/cheek-chevrons/module.js`)).status, 404);
  assert.equal((await fetch(`${url}/not-published/ghostyle.json`)).status, 404);
  const missing = await fetch(`${url}/not-published`);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await missing.json(), { error: "not_found" });
  const invalid = await fetch(`${url}/bad%20id`);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, "invalid_id");
});

test("invalid pagination fails explicitly", async (t) => {
  const url = await fixture(t);
  const invalidLimit = await fetch(`${url}?limit=51`);
  assert.equal(invalidLimit.status, 400);
  assert.equal((await invalidLimit.json()).error, "invalid_limit");
  const invalidCursor = await fetch(`${url}?cursor=not-a-cursor`);
  assert.equal(invalidCursor.status, 400);
  assert.equal((await invalidCursor.json()).error, "invalid_cursor");
});

test("an oversized Ghostyle file makes the list unavailable", async (t) => {
  const large = JSON.stringify(ghostyle("large", { author: "x".repeat(256 * 1024) }));
  const url = await fixture(t, { "large.json": large });
  for (const route of [url, `${url}/large`, `${url}/large/ghostyle.json`]) {
    const response = await fetch(route);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal((await response.json()).error, "unavailable");
  }
});

test("a Ghostyle file that does not agree with the format is a server error", async (t) => {
  const cases = {
    "not JSON": { "broken.json": "not a Ghostyle" },
    "another id": { "alpha.json": ghostyle("beta") },
    "a file name that is not an id": { "Bad_Name.json": ghostyle("bad-name") },
    "another format": { "old.json": { ...ghostyle("old"), format: "ghostyle/0" } },
    "no shapes": { "empty.json": { ...ghostyle("empty"), shapes: [] } },
    "no generator": { "quiet.json": { ...ghostyle("quiet"), generator: undefined } },
    "a generator without its tool": { "anon.json": ghostyle("anon", { generator: { parent: "alpha" } }) },
    "a parent that is not an id": { "child.json": ghostyle("child", { generator: { tool: "ghostyle-showroom", parent: "Not An Id" } }) },
    "an escape rate above 1": { "proud.json": ghostyle("proud", { measured: { escape_rate: 2 } }) }
  };
  const original = console.error;
  console.error = () => {};
  t.after(() => { console.error = original; });
  for (const [label, files] of Object.entries(cases)) {
    const url = await fixture(t, files);
    const response = await fetch(url);
    assert.equal(response.status, 500, label);
    assert.equal((await response.json()).error, "server_error", label);
  }
});

test("OPTIONS is answered with cross-origin headers", async (t) => {
  const url = await fixture(t);
  const response = await fetch(`${url}/anything`, { method: "OPTIONS" });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(response.headers.get("access-control-allow-methods"), /GET/);
});

test("the public read rate limit includes Retry-After and CORS headers", async (t) => {
  const url = await fixture(t, {}, { windowMs: 60_000, max: 1 });
  assert.equal((await fetch(url)).status, 200);
  const limited = await fetch(url);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("access-control-allow-origin"), "*");
  assert.equal((await limited.json()).error, "rate_limited");
});
