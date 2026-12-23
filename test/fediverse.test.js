"use strict";

/**
 * What this file tests
 * --------------------
 * What a person sees before they follow an account: the preview of
 * `GET /api/fediverse` for `fediverse.html`, and the profile, the outbox and the
 * featured posts that the server of that person reads.
 *
 * How it tests it
 * ---------------
 * Boots the real app with an installed site that has only the icon. The posts
 * come from the post store, with fixed dates.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 4083;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-fediverse-data-"));
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-fediverse-storage-"));
const clientDir = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-fediverse-client-"));
const iconFile = path.join(clientDir, "images", "logo", "favicon-512.png");
fs.mkdirSync(path.dirname(iconFile), { recursive: true });
fs.writeFileSync(iconFile, "icon");

process.env.NODE_ENV = "test";
process.env.PORT = String(PORT);
process.env.HOST = "127.0.0.1";
process.env.LAB_BASE_URL = `http://127.0.0.1:${PORT}`;
process.env.LAB_DATA_DIR = dataDir;
process.env.GSTMXX_STORAGE_DIR = storageDir;
process.env.GSTMXX_CLIENT_INTERFACE_DIR = clientDir;
process.env.GSTMXX_FILTERS = "ghostyles-pictures,ghostyles-daily";

const { createApp } = require("../server.js");
const postStore = require("../postStore.js");
const { POST_DIR } = require("../paths.js");
const base = process.env.LAB_BASE_URL;

/** Create a post with a fixed date: the number of the day in August 2026. */
function addPost(actor, content, day, options) {
  const post = postStore.create(POST_DIR, content, actor, options);
  const createdAt = `2026-08-${String(day).padStart(2, "0")}T10:00:00.000Z`;
  const file = postStore.postPath(POST_DIR, post.id);
  fs.writeFileSync(file, JSON.stringify({ ...post, createdAt }));
  return { ...post, createdAt };
}

const picture = (name) => ({
  type: "Image", url: `${base}/clipboard/${name}.png`, mediaType: "image/png", name: `Pattern ${name}`
});

const posts = {};
let server;
test.before(async () => {
  for (const day of [1, 2, 3, 4]) {
    posts[day] = addPost("ghostyles", `New Ghostyle: g-${day}\nMade with Ghostyle Editor.`, day, {
      attachment: picture(`g-${day}`), ghostyleId: `g-${day}`
    });
  }
  posts.clip = addPost("ghostyles", "A clip", 5, {
    attachment: {
      type: "Video", url: `${base}/videos/c.mp4`, mediaType: "video/mp4", name: "A clip",
      thumbnailUrl: `${base}/thumbnails/c.jpg`
    }
  });
  posts.digest = addPost("ghostyles-daily", "5 ghostyles received in last day:", 6, {
    quoteUrl: `${base}/posts/${posts[4].id}`
  });
  posts.news = addPost("news", "x".repeat(300), 7, { title: "First release" });
  server = createApp().listen(PORT, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  for (const dir of [dataDir, storageDir, clientDir]) fs.rmSync(dir, { recursive: true, force: true });
});

async function activityJson(pathname) {
  const response = await fetch(new URL(pathname, base), { headers: { Accept: "application/activity+json" } });
  assert.equal(response.status, 200, pathname);
  return response.json();
}
const list = (value) => (value == null ? [] : [].concat(value));

test("the preview has the content actors and their three most recent posts", async () => {
  const response = await fetch(`${base}/api/fediverse`);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const { ok, accounts } = await response.json();
  assert.equal(ok, true);
  assert.deepEqual(accounts.map((account) => account.handle), ["video", "ghostyles", "news", "clipboard"]);

  const ghostyles = accounts[1];
  assert.equal(ghostyles.address, `@ghostyles@127.0.0.1:${PORT}`);
  assert.equal(ghostyles.actorUrl, `${base}/federation/actors/ghostyles`);
  assert.equal(ghostyles.posts, 5);
  assert.deepEqual(ghostyles.items.map((item) => item.title), ["A clip", "New Ghostyle: g-4", "New Ghostyle: g-3"]);
  assert.deepEqual(ghostyles.items[0].media, {
    type: "video", thumbnailUrl: `${base}/thumbnails/c.jpg`, alt: "A clip"
  });
  assert.deepEqual(ghostyles.items[1].media, {
    type: "image", thumbnailUrl: `${base}/clipboard/g-4.png`, alt: "Pattern g-4"
  });

  assert.equal(accounts[2].items[0].title, "First release");
  assert.equal(accounts[2].items[0].media, null);
  assert.deepEqual(accounts[3], {
    handle: "clipboard",
    address: `@clipboard@127.0.0.1:${PORT}`,
    actorUrl: `${base}/federation/actors/clipboard`,
    posts: 0,
    items: []
  });
});

test("the preview gives no field of the record that is not for the reader", async () => {
  const { accounts } = await (await fetch(`${base}/api/fediverse`)).json();
  for (const item of accounts.flatMap((account) => account.items)) {
    assert.deepEqual(Object.keys(item).sort(), ["createdAt", "id", "media", "title", "url"]);
  }
});

test("a profile with no stored values describes the account and links to its preview", async () => {
  const actor = await activityJson("/federation/actors/ghostyles");
  assert.match(actor.summary, /digital makeup pattern/);
  assert.equal(actor.url, `${base}/fediverse.html#ghostyles`);
  assert.equal(actor.icon.url, `${base}/images/logo/favicon-512.png`);
  assert.equal(actor.outbox, `${base}/federation/actors/ghostyles/outbox`);
  assert.equal(actor.featured, `${base}/federation/actors/ghostyles/featured`);
});

test("without the site files an account has no icon", async () => {
  fs.renameSync(iconFile, `${iconFile}.off`);
  try {
    assert.equal((await activityJson("/federation/actors/video")).icon, undefined);
  } finally {
    fs.renameSync(`${iconFile}.off`, iconFile);
  }
});

test("the outbox has the number of posts and a Create for each post", async () => {
  const outbox = await activityJson("/federation/actors/ghostyles/outbox");
  assert.equal(outbox.type, "OrderedCollection");
  assert.equal(outbox.totalItems, 5);
  const items = list(outbox.orderedItems);
  assert.deepEqual(items.map((item) => item.type), Array(5).fill("Create"));
  assert.equal(items[0].object.id, `${base}/posts/${posts.clip.id}`);
  assert.equal(items[0].id, `${base}/federation/activities/create-${posts.clip.id}`);

  const empty = await activityJson("/federation/actors/clipboard/outbox");
  assert.equal(empty.totalItems, 0);
});

test("the outbox of an echo filter has the boosts of its media only", async () => {
  const outbox = await activityJson("/federation/actors/ghostyles-pictures/outbox");
  assert.equal(outbox.totalItems, 4);
  const items = list(outbox.orderedItems);
  assert.deepEqual(items.map((item) => item.type), Array(4).fill("Announce"));
  assert.equal(items[0].object, `${base}/posts/${posts[4].id}`);
});

test("the featured posts are the posts of the preview, and none for an echo filter", async () => {
  const featured = await activityJson("/federation/actors/ghostyles/featured");
  assert.deepEqual(
    list(featured.orderedItems).map((item) => item.id),
    [posts.clip, posts[4], posts[3]].map((post) => `${base}/posts/${post.id}`)
  );
  const echo = await activityJson("/federation/actors/ghostyles-pictures/featured");
  assert.deepEqual(list(echo.orderedItems), []);
  const digest = await activityJson("/federation/actors/ghostyles-daily/featured");
  assert.equal(list(digest.orderedItems)[0].id, `${base}/posts/${posts.digest.id}`);
});

test("an unknown account has no outbox and no featured posts", async () => {
  for (const name of ["outbox", "featured"]) {
    const response = await fetch(`${base}/federation/actors/nobody/${name}`, {
      headers: { Accept: "application/activity+json" }
    });
    assert.equal(response.status, 404);
  }
});

test("the combined feed has no digest, and the digest keeps its own feed", async () => {
  const all = await (await fetch(`${base}/feed/all.xml`)).text();
  assert.match(all, /New Ghostyle: g-4/);
  assert.doesNotMatch(all, /received in last day/);
  assert.match(await (await fetch(`${base}/feed/ghostyles-daily.xml`)).text(), /received in last day/);
});

test("the feed of an echo filter has the posts that the filter repeats", async () => {
  const feed = await (await fetch(`${base}/feed/ghostyles-pictures.xml`)).text();
  assert.equal(feed.match(/<item>/g).length, 4);
  assert.doesNotMatch(feed, /A clip/);
});
