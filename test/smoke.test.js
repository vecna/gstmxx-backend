const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { after, before } = test;

const testDataDirectory = "/tmp/ghostmaxxing-fedify-browser-lab-test";
fs.rmSync(testDataDirectory, { recursive: true, force: true });
process.env.GSTMXX_ADMIN_USER = "moderator";
process.env.GSTMXX_ADMIN_PASS = "test-only";
process.env.PORT = "4049";
process.env.HOST = "127.0.0.1";
process.env.LAB_BASE_URL = "http://127.0.0.1:4049";
process.env.LAB_DATA_DIR = testDataDirectory;
process.env.LAB_POST_TOKEN = "smoke-test-token";

const { createApp } = require("../server.js");
let server;
const baseUrl = process.env.LAB_BASE_URL;

before(async () => {
  server = createApp().listen(4049, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(testDataDirectory, { recursive: true, force: true });
});

test("health endpoint works", async () => {
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual((await health.json()).actors, [
    "video",
    "ghostyles",
    "news",
    "clipboard"
  ]);
});

test("Ghostyle list API is mounted as a public cross-origin endpoint", async () => {
  const response = await fetch(`${baseUrl}/api/ghostyles`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await response.json(), { items: [], next_cursor: null });
});

test("API docs serve Swagger UI and the OpenAPI document", async () => {
  const specResponse = await fetch(`${baseUrl}/api/openapi.json`);
  assert.equal(specResponse.status, 200);
  assert.match(specResponse.headers.get("content-type"), /application\/json/);
  const spec = await specResponse.json();
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.paths["/api/docs"]);
  assert.ok(spec.paths["/api/ghostyles"]);

  const docsResponse = await fetch(`${baseUrl}/api/docs`);
  assert.equal(docsResponse.status, 200);
  assert.match(docsResponse.headers.get("content-type"), /text\/html/);
  const docs = await docsResponse.text();
  assert.match(docs, /SwaggerUIBundle/);
  assert.match(docs, /\/api\/openapi\.json/);
});

test("the legacy fuzzer package is refused, and a stored legacy record is still deleted with its receipt", async () => {
  const submission = {
    schemaVersion: "1",
    consentVersion: "2026-11-v1",
    app: { version: "1.1.0" },
    runtime: { platform: "linux", arch: "arm64", node: "v24", backend: "swiftshader" },
    subjectCode: "T",
    feedback: "The privacy boundary is clear.",
    preset: "quick",
    durationSeconds: 10,
    atlas: { imprints: 4, yaw: [-10, 10], pitch: [-5, 5], unrecognisedBins: 0 },
    attempts: { total: 2, complete: 2, pruned: 0 },
    recipes: [{
      recipeId: "test-deadbeef", cellName: "test", definition: { name: "test", count: 1 },
      trials: 2, complete: 2, pruned: 0,
      aggregate: { escapeRate: 0.5, lostRate: 0.25, descriptorEscape: 0.25 }, coverage: 0.1
    }],
    selectedGhostyles: [{ recipeId: "test-deadbeef", seed: 1, source: "/** ==Ghostyle== */ export function paintUV() {}" }]
  };
  const refused = await fetch(`${baseUrl}/api/fuzzer-results`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(submission)
  });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).message, /consentVersion/);

  // A private record stored before the legacy package was refused.
  const resultStore = require("../fuzzerResultStore.js");
  const receipt = resultStore.create(`${testDataDirectory}/fuzzer-results`, submission, { public: false });
  assert.ok(receipt.deleteToken);
  assert.equal((await fetch(`${baseUrl}/api/fuzzer-results/${receipt.id}`)).status, 404);

  const wrong = await fetch(`${baseUrl}/api/fuzzer-results/${receipt.id}`, {
    method: "DELETE", headers: { "X-Delete-Token": "wrong" }
  });
  assert.equal(wrong.status, 403);
  const deleted = await fetch(`${baseUrl}/api/fuzzer-results/${receipt.id}`, {
    method: "DELETE", headers: { "X-Delete-Token": receipt.deleteToken }
  });
  assert.equal(deleted.status, 200);
});

test("public fuzzer receipts support anonymous browsing, aggregation and research annotations", async () => {
  const { execFileSync } = require("node:child_process");
  const packageData = {
    schemaVersion: "1",
    consentVersion: "2026-11-v2",
    app: { version: "1.3.0" },
    runtime: { platform: "linux", arch: "arm64", node: "v24.0.0", backend: "swiftshader" },
    subjectCode: "withheld",
    feedback: "withheld private note",
    method: { matchThreshold: 0.6, atlas: { bin: 15, source: "/private/source.mp4" } },
    preset: "quick",
    atlas: { imprints: 4, yaw: [-10, 10], skinLab: [1, 2, 3] },
    attempts: { total: 2, complete: 1, pruned: 1 },
    recipes: [{
      recipeId: "person-name-deadbeef-g2",
      cellName: "withheld custom name",
      definition: { name: "withheld another name", shape: "line", count: 3, palette: { contrast: "luminance", origin: "withheld" } },
      aggregate: { lostRate: 0.2, descriptorEscape: null }
    }],
    selectedGhostyles: [{ recipeId: "person-name-deadbeef-g2", seed: 2, palette: ["#005500", "withheld"], source: "withheld source" }]
  };

  async function submit() {
    const response = await fetch(`${baseUrl}/api/fuzzer-results`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(packageData)
    });
    assert.equal(response.status, 201);
    const { ok, submissionId, ...rest } = await response.json();
    assert.equal(ok, true);
    assert.deepEqual(rest, {});
    return submissionId;
  }

  const first = await submit();
  const second = await submit();
  const adminUrl = baseUrl + "/api/admin/fuzzer-results/";
  const admin = { headers: { Authorization: "Basic " + Buffer.from("moderator:test-only").toString("base64") } };
  for (const suffix of ["", "list"]) {
    assert.equal((await fetch(adminUrl + suffix)).status, 401);
    assert.equal((await fetch(adminUrl + suffix, admin)).status, 200);
  }
  const sets = require("../faceSetStore.js");
  const directory = require("../paths.js").FACE_SETS_DIR;
  const set = sets.create(directory, { linkedResultId: first, frames: [{ file: "private.jpg" }] });
  const list = async () => {
    const response = await fetch(adminUrl + "list?id=" + first, admin);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const { items } = await response.json();
    assert.equal(items.length, 1);
    assert.equal(items[0].submissionId, first);
    assert.equal(items[0].selectedCount, 1);
    return items[0].faceSets;
  };
  assert.deepEqual(await list(), [{ id: set.id, status: "pending", pictures: 1 }]);
  sets.approve(directory, set.id);
  assert.deepEqual(await list(), [{ id: set.id, status: "approved", pictures: 1 }]);
  const other = await (await fetch(adminUrl + "list?id=" + second, admin)).json();
  assert.deepEqual(other.items[0].faceSets, []);
  assert.equal((await fetch(adminUrl + "list?id=invalid", admin)).status, 400);
  assert.equal((await fetch(adminUrl + "list?id=" + set.id, admin)).status, 404);
  const detailUrl = `${baseUrl}/api/fuzzer-results/${first}`;
  const response = await fetch(detailUrl);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const detail = await response.json();
  assert.equal(detail.result.recipes[0].recipeId, "deadbeef-g2");
  assert.equal(detail.result.recipes[0].aggregate.descriptorEscape, null);
  assert.equal(detail.result.method.atlas.bin, 15);
  assert.deepEqual(detail.result.selectedGhostyles[0].palette, ["#005500"]);
  assert.doesNotMatch(JSON.stringify(detail), /withheld|person-name|deleteToken|private\/source|skinLab/);
  assert.ok(!JSON.stringify(detail).includes(set.id));
  assert.equal(detail.researchCount, 0);
  assert.deepEqual(detail.annotations, []);
  assert.equal((await fetch(detailUrl, { method: "DELETE" })).status, 404);

  for (const args of [
    ["--note", "Initial inspection complete."],
    ["--title", "Study A", "--url", "https://example.org/study-a"]
  ]) {
    execFileSync(process.execPath, [require.resolve("../annotate-fuzzer-result.js"), first, ...args], { env: process.env });
  }

  const annotated = await (await fetch(detailUrl)).json();
  assert.equal(annotated.researchCount, 1);
  assert.equal(annotated.annotationCount, 2);
  assert.equal(annotated.annotations.find((entry) => entry.research).research.title, "Study A");

  const overviewUrl = `${baseUrl}/api/fuzzer-results?limit=1`;
  const page = await (await fetch(overviewUrl)).json();
  assert.deepEqual(page.total, { submissions: 2, recipes: 2, trials: 4, complete: 2, pruned: 2, linkedSubmissions: 1 });
  assert.equal(page.items.length, 1);
  assert.equal(page.nextBefore, page.items[0].submissionId);
  const next = await (await fetch(`${overviewUrl}&before=${page.nextBefore}`)).json();
  assert.deepEqual(new Set([...page.items, ...next.items].map((entry) => entry.submissionId)), new Set([first, second]));
  assert.equal(next.nextBefore, null);

  const endpoint = adminUrl + first;
  const post = (action, reason, headers = admin.headers) => fetch(endpoint + "/" + action, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ reason })
  });
  const exported = () => JSON.parse(execFileSync(process.execPath,
    [require.resolve("../export-fuzzer-results.js"), "--format", "json"], { encoding: "utf8" }));
  const reason = "Internal quality review";
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await post("withdraw", reason, {})).status, 401);
  for (const invalid of [" ", null, 2, "a".repeat(1001)]) {
    assert.equal((await post("withdraw", invalid)).status, 400);
  }
  assert.equal((await post("restore")).status, 409);
  assert.equal((await post("withdraw", reason)).status, 200);
  assert.equal((await post("withdraw", reason)).status, 409);
  assert.equal((await fetch(detailUrl)).status, 404);
  assert.equal((await fetch(detailUrl, { method: "DELETE" })).status, 404);
  const reduced = await (await fetch(overviewUrl)).json();
  assert.equal(reduced.total.submissions, 1);
  assert.equal(reduced.total.trials, 2);
  assert.equal(reduced.items[0].submissionId, second);
  assert.equal(exported().some(row => row.submissionId === first), false);
  const hidden = await (await fetch(adminUrl + "list?withdrawn=1", admin)).json();
  assert.equal(hidden.count, 1);
  assert.equal(hidden.items[0].moderation[0].reason, reason);
  assert.equal(hidden.items[0].faceSets[0].id, set.id);
  const privateView = await (await fetch(endpoint, admin)).json();
  assert.deepEqual(privateView.result, annotated.result);
  assert.deepEqual(privateView.annotations, annotated.annotations);
  assert.equal((await post("restore")).status, 200);
  assert.deepEqual(await (await fetch(detailUrl)).json(), annotated);
  assert.deepEqual((await (await fetch(overviewUrl)).json()).total, page.total);
  const restored = exported().find(row => row.submissionId === first);
  assert.ok(restored);
  assert.ok(!JSON.stringify(restored).includes(reason));
  const history = await (await fetch(adminUrl + "list?id=" + first, admin)).json();
  assert.deepEqual(history.items[0].moderation.map(entry => entry.action), ["withdraw", "restore"]);
  sets.markDeleted(directory, set.id);
  assert.deepEqual(await list(), []);
  assert.equal((await fetch(`${baseUrl}/api/fuzzer-results?limit=0`)).status, 400);
});

test("WebFinger and actor JSON work over real HTTP", async () => {
  const webfinger = await fetch(
    `${baseUrl}/.well-known/webfinger?resource=${encodeURIComponent("acct:video@127.0.0.1:4049")}`,
    { headers: { Accept: "application/jrd+json" } }
  );
  assert.equal(webfinger.status, 200);
  assert.ok(Array.isArray((await webfinger.json()).links));

  const actor = await fetch(`${baseUrl}/federation/actors/video`, {
    headers: { Accept: "application/activity+json" }
  });
  assert.equal(actor.status, 200);
  const body = await actor.json();
  assert.equal(body.preferredUsername, "video");
  assert.ok(body.publicKey);
});

test("browser announce endpoint constructs a Create", async () => {
  const response = await fetch(`${baseUrl}/api/announce/news`, {
    method: "POST"
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    actor: "news",
    object: `${baseUrl}/static/news.json`,
    followers: 0
  });
});

test("creates, persists, lists, and serves string posts", async () => {
  const content = "Line one\nLine two\nLiteral markup: <b>not executed here</b>";
  const created = await fetch(`${baseUrl}/api/posts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.LAB_POST_TOKEN}`
    },
    body: JSON.stringify({ content, actor: "news", publish: false })
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.ok, true);
  assert.equal(createdBody.post.content, content);
  assert.equal(createdBody.post.actor, "news");
  assert.equal(createdBody.published, false);

  const storedPath = `${testDataDirectory}/posts/${createdBody.post.id}.json`;
  assert.equal(fs.existsSync(storedPath), true);
  const stored = JSON.parse(fs.readFileSync(storedPath, "utf8"));
  assert.equal(stored.content, content);
  assert.equal(stored.actor, "news");

  const listed = await fetch(`${baseUrl}/api/posts`);
  assert.equal(listed.status, 200);
  const listedBody = await listed.json();
  assert.equal(listedBody.ok, true);
  assert.ok(Array.isArray(listedBody.posts));
  assert.ok(listedBody.posts.some((post) => post.id === createdBody.post.id));

  const object = await fetch(createdBody.post.url, {
    headers: { Accept: "application/activity+json" }
  });
  assert.equal(object.status, 200);
  assert.match(object.headers.get("content-type"), /application\/activity\+json/);
  const objectBody = await object.json();
  assert.equal(objectBody.type, "Note");
  assert.equal(
    objectBody.content,
    "<p>Line one<br>Line two<br>Literal markup: &lt;b&gt;not executed here&lt;/b&gt;</p>"
  );
  assert.equal(objectBody.attributedTo, `${baseUrl}/federation/actors/news`);
});

test("serves an image post and a pre-authorized cross-actor quote", async () => {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.LAB_POST_TOKEN}`
  };
  const originalResponse = await fetch(`${baseUrl}/api/posts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      actor: "clipboard",
      content: "Original picture",
      publish: false,
      attachment: {
        type: "Image",
        url: "https://example.com/test-picture.jpg",
        mediaType: "image/jpeg",
        name: "A picture used by the federation smoke test"
      }
    })
  });
  assert.equal(originalResponse.status, 201);
  const original = (await originalResponse.json()).post;

  const originalObjectResponse = await fetch(original.url, {
    headers: { Accept: "application/activity+json" }
  });
  assert.equal(originalObjectResponse.status, 200);
  const originalObject = await originalObjectResponse.json();
  assert.equal(originalObject.attachment.type, "Image");
  assert.equal(
    originalObject.attachment.url,
    "https://example.com/test-picture.jpg"
  );
  assert.equal(
    originalObject.attachment.name,
    "A picture used by the federation smoke test"
  );

  const quoteResponse = await fetch(`${baseUrl}/api/posts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      actor: "news",
      content: "Quoting from a different local actor",
      publish: false,
      quoteUrl: original.url
    })
  });
  assert.equal(quoteResponse.status, 201);
  const quote = (await quoteResponse.json()).post;
  assert.ok(quote.quoteAuthorizationUrl);

  const quoteObjectResponse = await fetch(quote.url, {
    headers: { Accept: "application/activity+json" }
  });
  assert.equal(quoteObjectResponse.status, 200);
  const quoteObject = await quoteObjectResponse.json();
  assert.equal(quoteObject.quote, original.url);
  assert.equal(quoteObject.quoteUrl, original.url);
  assert.equal(quoteObject.quoteAuthorization, quote.quoteAuthorizationUrl);
  assert.match(quoteObject.content, /class="quote-inline"/);

  const authorizationResponse = await fetch(quote.quoteAuthorizationUrl, {
    headers: { Accept: "application/activity+json" }
  });
  assert.equal(authorizationResponse.status, 200);
  const authorization = await authorizationResponse.json();
  assert.equal(authorization.type, "QuoteAuthorization");
  assert.equal(authorization.interactingObject, quote.url);
  assert.equal(authorization.interactionTarget, original.url);
  assert.equal(
    authorization.attributedTo,
    `${baseUrl}/federation/actors/clipboard`
  );
});
