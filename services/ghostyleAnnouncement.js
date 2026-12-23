"use strict";

/**
 * @module services/ghostyleAnnouncement
 *
 * The post of `@ghostyles` for a Ghostyle that a reviewer accepted: the id, the
 * tool that made it, a link that opens it in Ghostyle Showroom and, if the
 * review page sent one, a picture of the pattern on the flat map of the face.
 *
 * The post does not have the measured result of the file. The browser of the
 * person who sent the Ghostyle wrote it, and this server did not check it.
 */

const fs = require("node:fs");
const path = require("node:path");

/** Names of the tools, for the values of `generator.tool` that the site writes. */
const TOOL_NAMES = Object.freeze({
  "ghostyle-editor": "Ghostyle Editor",
  "ghostyle-showroom": "Ghostyle Showroom",
  "ghostyle-transfer": "Ghostyle Transfer",
  "ghostyle-fuzz": "Ghostyle Fuzzer"
});

/**
 * Text of the post.
 * @param {Object} ghostyle A checked Ghostyle.
 * @param {string} baseUrl Public origin.
 * @returns {string}
 */
function announcementText(ghostyle, baseUrl) {
  const { tool, parent } = ghostyle.generator;
  const link = new URL("/ghostyle-showroom.html", baseUrl);
  link.searchParams.set("ghostyle", ghostyle.id);
  const origin = [
    TOOL_NAMES[tool] && `Made with ${TOOL_NAMES[tool]}`,
    parent && `${TOOL_NAMES[tool] ? "from" : "Made from"} ${parent}`
  ].filter(Boolean).join(", ");
  return [
    `New Ghostyle: ${ghostyle.id}`,
    origin && `${origin}.`,
    `Try it on your face: ${link.href}`
  ].filter(Boolean).join("\n");
}

/**
 * @param {Object} ctx
 * @param {import("../postStore")} ctx.postStore
 * @param {string} ctx.postDir
 * @param {string} ctx.approvedDir Published media. nginx serves it as `/clipboard/`.
 * @param {import("./media")} ctx.media
 * @param {string} ctx.baseUrl
 * @param {(post: Object, traceId?: string) => Promise<Object>} ctx.announce Sends a post to the followers of its actor.
 * @param {(post: Object, traceId?: string) => Promise<Array>} ctx.afterPublish Sends it to the filter actors.
 * @returns {(ghostyle: Object, picture: ?Buffer, traceId?: string) => Promise<Object>}
 *   Publishes the post. The answer has the post and the delivery reports.
 */
function createGhostyleAnnouncer(ctx) {
  return async function announceGhostyle(ghostyle, picture, traceId) {
    let attachment = null;
    if (picture) {
      const file = `ghostyle-${ghostyle.id}.png`;
      fs.mkdirSync(ctx.approvedDir, { recursive: true });
      fs.writeFileSync(path.join(ctx.approvedDir, file), picture);
      attachment = {
        type: "Image",
        url: ctx.media.publicUrlForApproved(ctx.baseUrl, "clipboard", file),
        mediaType: "image/png",
        name: `The pattern of the Ghostyle ${ghostyle.id} on a flat map of the face`
      };
    }
    const post = ctx.postStore.create(ctx.postDir, announcementText(ghostyle, ctx.baseUrl), "ghostyles", {
      attachment,
      ghostyleId: ghostyle.id,
      traceId
    });
    const federation = await ctx.announce(post, traceId);
    const echoes = await ctx.afterPublish(post, traceId);
    return {
      post: { id: post.id, url: new URL(`/posts/${post.id}`, ctx.baseUrl).href },
      federation,
      echoes
    };
  };
}

module.exports = { announcementText, createGhostyleAnnouncer };
