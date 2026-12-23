"use strict";

/**
 * @module services/preview
 *
 * Renders the human-facing HTML page for a post — the same URL that serves the
 * ActivityPub object, content-negotiated. The page carries Open Graph and
 * Twitter Card metadata so that when the post is shared (including the
 * fediverse Note whose `url` points here) a rich preview appears. The image is
 * the attachment for a picture, or the stored poster thumbnail for a video.
 *
 * Uses the shared site stylesheet. The browser checks the uncached post API
 * so a cached HTML page can show a removal notice after deletion.
 */

const { autolink } = require("../lib/autolink.js");

/**
 * Escape a value for HTML text/attribute contexts.
 * @param {*} value
 * @returns {string}
 */
function escapeHtml(value) {
  if (value == null) return "";
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Truncate to a sensible meta-description length on a word boundary.
 * @param {string} text
 * @param {number} [max=200]
 * @returns {string}
 */
function truncate(text, max = 200) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, s.lastIndexOf(" ", max) > 0 ? s.lastIndexOf(" ", max) : max)}…`;
}

/**
 * The image URL to use for `og:image`: the attachment itself for a picture, or
 * the poster thumbnail for a video (stored as `attachment.thumbnailUrl`).
 * @param {Object} post
 * @returns {?string}
 */
function ogImageFor(post) {
  const a = post.attachment;
  if (!a) return null;
  if (String(a.mediaType).startsWith("image/")) return a.url;
  return a.thumbnailUrl || null;
}

const POST_PAGE_STYLE = `
      main { width: min(760px, calc(100% - 32px)); margin: 0 auto; padding: 48px 0; }
      h1, h2 { color: var(--gm-ink); font-family: var(--serif); line-height: 1.15; }
      h1 { font-size: clamp(2rem, 5vw, 3rem); }
      .kicker { font: 700 .8rem/1.5 var(--mono); }
      img, video { display: block; width: 100%; margin: 16px 0; }
      p { white-space: pre-wrap; overflow-wrap: anywhere; }
      a { text-decoration: underline; text-underline-offset: 3px; }
      .social { margin-top: 24px; padding-top: 18px; border-top: 2px solid var(--gm-ink); }
      .actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }
      button, .button { border: 2px solid var(--gm-ink); border-radius: 999px; padding: 10px 22px; background: var(--gm-pink); color: var(--gm-ink); font: inherit; font-weight: 700; cursor: pointer; text-decoration: none; }
      [hidden] { display: none !important; }
`;

/** Render the removal notice for both cached and fresh post pages. */
function removalNotice(hidden = false) {
  return `<section id="removed-post"${hidden ? " hidden" : ""}>
        <h1>This post is no longer available.</h1>
        <p><strong>Contributors can delete their shared videos and pictures at any time.</strong> Read our <a href="/data-protection.html">data protection policy</a> for details.</p>
        <div class="actions"><a class="button" href="/gallery.html">Shared gallery</a><a class="button" href="/">Home</a></div>
      </section>`;
}

/** Return a styled HTML page when the backend no longer has the post. */
function renderRemovedPostPage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Post unavailable · Ghostmaxxing</title><link rel="stylesheet" href="/styles/styles.css"><style>${POST_PAGE_STYLE}</style></head>
<body><main>${removalNotice()}</main></body></html>`;
}

/**
 * Render the full HTML page for a post.
 *
 * @param {Object} post - A post record.
 * @param {Object} options
 * @param {string} options.baseUrl - Public origin.
 * @returns {string} A complete HTML document.
 */
function renderPostPage(post, options) {
  const baseUrl = options.baseUrl;
  const url = new URL(`/posts/${post.id}`, baseUrl).href;
  const actorLabel = `Ghostmaxxing: ${post.actor}`;
  const headline = post.title || actorLabel;
  const description = post.subtitle ? truncate(post.subtitle, 200) : truncate(post.content);
  const ogImage = ogImageFor(post);
  const isVideo = post.attachment && String(post.attachment.mediaType).startsWith("video/");
  const likes = Number.isInteger(post.likes) ? post.likes : 0;
  const galleryActor = options.galleryActor || "@ghostyles-pictures@ghostmaxxing.vecna.eu";
  const galleryFollowers = Number.isInteger(options.galleryFollowers) ? options.galleryFollowers : 0;

  const mediaBlock = !post.attachment
    ? ""
    : isVideo
      ? `<video controls playsinline preload="metadata"${ogImage ? ` poster="${escapeHtml(ogImage)}"` : ""} src="${escapeHtml(post.attachment.url)}"></video>`
      : `<img alt="${escapeHtml(post.attachment.name)}" src="${escapeHtml(post.attachment.url)}">`;

  const meta = [
    `<meta property="og:title" content="${escapeHtml(headline)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:type" content="article">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    ogImage ? `<meta property="og:image" content="${escapeHtml(ogImage)}">` : "",
    isVideo ? `<meta property="og:video" content="${escapeHtml(post.attachment.url)}">` : "",
    isVideo ? `<meta property="og:video:type" content="${escapeHtml(post.attachment.mediaType)}">` : "",
    `<meta name="twitter:card" content="${ogImage ? "summary_large_image" : "summary"}">`
  ].filter(Boolean).join("\n    ");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(headline)}</title>
    ${meta}
    <link rel="stylesheet" href="/styles/styles.css">
    <style>${POST_PAGE_STYLE}</style>
  </head>
  <body>
    <main>
      ${removalNotice(true)}
      <article id="available-post" data-post-id="${escapeHtml(post.id)}">
      <div class="kicker">@${escapeHtml(post.actor)} · ${escapeHtml(post.createdAt)}</div>
      ${post.title ? `<h1>${escapeHtml(post.title)}</h1>` : ""}
      ${post.subtitle ? `<p class="deck">${escapeHtml(post.subtitle)}</p>` : ""}
      ${mediaBlock}
      <p>${autolink(post.content, escapeHtml)}</p>
      <section class="social" aria-labelledby="social-title">
        <h2 id="social-title">Share this result</h2>
        <p class="social__counts">${likes} ${likes === 1 ? "like" : "likes"} known to this server</p>
        <div class="actions">
          <button type="button" id="share-post">Share</button>
          <button type="button" id="copy-post">Copy link</button>
          <a class="button" href="${escapeHtml(new URL("/gallery.html", baseUrl).href)}">Shared gallery</a>
        </div>
        <p>This page is also the post’s ActivityPub address. Fediverse servers can fetch the same URL as a federated Note.</p>
        <p class="fediverse-note">Follow the complete picture gallery as <strong>${escapeHtml(galleryActor)}</strong>${galleryFollowers ? ` · ${galleryFollowers} ${galleryFollowers === 1 ? "follower" : "followers"}` : ""}. Search for that handle in your Fediverse client.</p>
      </section>
      </article>
    </main>
    <script>
      (() => {
        const article = document.getElementById("available-post");
        const removed = document.getElementById("removed-post");
        const showRemoved = () => {
          article.querySelector("video")?.pause();
          article.remove();
          removed.hidden = false;
          document.title = "Post unavailable · Ghostmaxxing";
        };
        // A cached page must check the live record. A network error alone does
        // not prove that the contributor removed the post.
        const checkUnavailable = url => fetch(url, { method: "HEAD", cache: "no-store" })
          .then(response => { if (response.status === 404 || response.status === 410) showRemoved(); })
          .catch(() => {});
        const checkPost = () => checkUnavailable("/api/posts/" + encodeURIComponent(article.dataset.postId));
        checkPost();
        const media = article.querySelector("video, img");
        if (media) media.addEventListener("error", () => {
          checkPost();
          if (new URL(media.src).origin === location.origin) checkUnavailable(media.src);
        });
        const url = location.href;
        const description = document.querySelector('meta[property="og:description"]')?.content || '';
        const copy = () => navigator.clipboard && navigator.clipboard.writeText(url);
        document.getElementById("copy-post").addEventListener("click", copy);
        document.getElementById("share-post").addEventListener("click", () => {
          if (navigator.share) navigator.share({ title: document.title, text: description, url }).catch(() => {});
          else copy();
        });
      })();
    </script>
  </body>
</html>
`;
}

module.exports = { renderPostPage, renderRemovedPostPage, ogImageFor, escapeHtml, truncate };
