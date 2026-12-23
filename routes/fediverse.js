"use strict";

/**
 * @module routes/fediverse
 *
 * `GET /api/fediverse`: the content actors with their most recent posts, for
 * the preview in `fediverse.html`. One request gives all the accounts. The
 * filter actors (echo and digest) are not in the list: they repeat these posts.
 */

const express = require("express");
const { titleOf } = require("../services/news.js");

/**
 * Posts that a preview shows for each account. The `featured` collection of an
 * actor has the same number, so a Fediverse server shows the same posts.
 * @type {number}
 */
const PREVIEW_SIZE = 3;

/** Longest title that the preview shows. @type {number} */
const TITLE_MAX = 120;

/**
 * The part of an attachment that the preview draws: one still picture.
 *
 * @param {?Object} attachment
 * @returns {?{type:("image"|"video"), thumbnailUrl:?string, alt:string}}
 *   A video with no poster has a null `thumbnailUrl`.
 */
function previewMedia(attachment) {
  const mediaType = String((attachment && attachment.mediaType) || "");
  const alt = (attachment && attachment.name) || "";
  if (mediaType.startsWith("video/")) {
    return { type: "video", thumbnailUrl: attachment.thumbnailUrl || null, alt };
  }
  if (mediaType.startsWith("image/")) {
    return { type: "image", thumbnailUrl: attachment.url, alt };
  }
  return null;
}

/**
 * @param {Object} post A post record.
 * @param {string} baseUrl Public origin.
 * @returns {{id:string, url:string, createdAt:string, title:string, media:?Object}}
 */
function previewItem(post, baseUrl) {
  const title = titleOf(post);
  return {
    id: post.id,
    url: new URL(`/posts/${post.id}`, baseUrl).href,
    createdAt: post.createdAt,
    title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title,
    media: previewMedia(post.attachment)
  };
}

/**
 * @param {Object} ctx
 * @param {import("../postStore")} ctx.postStore
 * @param {string} ctx.postDir
 * @param {string} ctx.baseUrl
 * @param {ReadonlyArray<string>} ctx.actors Handles of the content actors.
 * @returns {import("express").Router}
 */
function createFediverseRouter(ctx) {
  const router = express.Router();

  // Public, read-only data, as in routes/gallery.js: the site can run on a
  // different origin (local preview, mirror).
  router.use((_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    next();
  });

  router.get("/", (req, res) => {
    const all = ctx.postStore.list(ctx.postDir, req.flow && req.flow.id);
    const host = new URL(ctx.baseUrl).host;
    res.setHeader("Cache-Control", "public, max-age=60");
    res.json({
      ok: true,
      accounts: ctx.actors.map((handle) => {
        const posts = all.filter((post) => post.actor === handle);
        return {
          handle,
          address: `@${handle}@${host}`,
          actorUrl: new URL(`/federation/actors/${handle}`, ctx.baseUrl).href,
          posts: posts.length,
          items: posts.slice(0, PREVIEW_SIZE).map((post) => previewItem(post, ctx.baseUrl))
        };
      })
    });
  });

  return router;
}

module.exports = { PREVIEW_SIZE, createFediverseRouter, previewItem, previewMedia };
