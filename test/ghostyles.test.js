"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const { createGhostylesRouter, CACHE_CONTROL } = require("../routes/ghostyles.js");

const SOURCE_PREFIX = "/**\n * ==Ghostyle==\n * ==/Ghostyle==\n */\nexport function paintUV() {}\n";

function fixture(t, catalog, modules = {}, rateLimit = { windowMs: 60_000, max: 100 }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ghostyles-api-"));
  fs.mkdirSync(path.join(directory, "modules"), { recursive: true });
  if (catalog !== undefined) {
    fs.writeFileSync(path.join(directory, "catalog.json"), JSON.stringify(catalog));
  }
  for (const [id, source] of Object.entries(modules)) {
    fs.writeFileSync(path.join(directory, "modules", `${id}.js`), source);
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

test("an empty catalog returns a cacheable cross-origin empty page", async (t) => {
  const url = await fixture(t);
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cache-control"), CACHE_CONTROL);
  assert.deepEqual(await response.json(), { items: [], next_cursor: null });
});

test("catalog pages are stable, bounded, and include verifiable module entries", async (t) => {
  const url = await fixture(t, [
    { id: "zeta", name: "Zeta" },
    { id: "alpha", name: "Alpha", author: "editor", measured: { escape_rate: 0.8 } },
    { id: "beta", version: "1.0" }
  ], {
    alpha: `${SOURCE_PREFIX}export const alpha = true;\n`,
    beta: `${SOURCE_PREFIX}export const beta = true;\n`,
    zeta: `${SOURCE_PREFIX}export const zeta = true;\n`
  });
  const first = await fetch(`${url}?limit=2`);
  assert.equal(first.status, 200);
  const firstPage = await first.json();
  assert.deepEqual(firstPage.items.map((entry) => entry.id), ["alpha", "beta"]);
  assert.equal(firstPage.items[0].url, "/api/ghostyles/alpha/module.js");
  assert.equal(firstPage.items[0].sha256.length, 64);
  assert.equal(firstPage.items[0].author, "editor");
  assert.equal(firstPage.next_cursor, Buffer.from(JSON.stringify({ after: "beta" })).toString("base64url"));

  const last = await fetch(`${url}?limit=2&cursor=${encodeURIComponent(firstPage.next_cursor)}`);
  assert.deepEqual(await last.json(), {
    items: [{
      id: "zeta",
      name: "Zeta",
      url: "/api/ghostyles/zeta/module.js",
      sha256: require("node:crypto").createHash("sha256").update(`${SOURCE_PREFIX}export const zeta = true;\n`).digest("hex")
    }],
    next_cursor: null
  });
});

test("entry and module routes return the documented CORS, cache, and error responses", async (t) => {
  const source = `${SOURCE_PREFIX}export const paintUV = () => {};\n`;
  const url = await fixture(t, [{ id: "cheek-chevrons", name: "Cheek chevrons" }], {
    "cheek-chevrons": source
  });

  const entryResponse = await fetch(`${url}/cheek-chevrons`);
  assert.equal(entryResponse.status, 200);
  assert.equal(entryResponse.headers.get("access-control-allow-origin"), "*");
  assert.equal(entryResponse.headers.get("cache-control"), CACHE_CONTROL);
  assert.equal((await entryResponse.json()).name, "Cheek chevrons");

  const moduleResponse = await fetch(`${url}/cheek-chevrons/module.js`);
  assert.equal(moduleResponse.status, 200);
  assert.match(moduleResponse.headers.get("content-type"), /text\/javascript/);
  assert.equal(moduleResponse.headers.get("access-control-allow-origin"), "*");
  assert.equal(moduleResponse.headers.get("cache-control"), CACHE_CONTROL);
  assert.equal(await moduleResponse.text(), source);

  const missing = await fetch(`${url}/not-published`);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await missing.json(), { error: "not_found" });
  const invalid = await fetch(`${url}/bad%20id`);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, "invalid_id");
});

test("invalid pagination and missing or oversized modules fail explicitly", async (t) => {
  const url = await fixture(t, [
    { id: "broken" },
    { id: "large" },
    { id: "missing" }
  ], {
    broken: "not a Ghostyle module",
    large: `${SOURCE_PREFIX}${"x".repeat(512 * 1024)}`
  });

  const invalidLimit = await fetch(`${url}?limit=51`);
  assert.equal(invalidLimit.status, 400);
  assert.equal((await invalidLimit.json()).error, "invalid_limit");
  const invalidCursor = await fetch(`${url}?cursor=not-a-cursor`);
  assert.equal(invalidCursor.status, 400);
  assert.equal((await invalidCursor.json()).error, "invalid_cursor");

  for (const id of ["broken", "large", "missing"]) {
    const response = await fetch(`${url}/${id}/module.js`);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal((await response.json()).error, "unavailable");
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
  const url = await fixture(t, [], {}, { windowMs: 60_000, max: 1 });
  assert.equal((await fetch(url)).status, 200);
  const limited = await fetch(url);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("access-control-allow-origin"), "*");
  assert.equal((await limited.json()).error, "rate_limited");
});
