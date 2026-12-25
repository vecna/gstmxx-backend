"use strict";

/**
 * @module routes/admin
 *
 * The moderation surface, behind HTTP Basic Auth:
 *
 *  - `GET  /api/admin/`            the moderation page (served HTML)
 *  - `GET  /api/admin/pending`    pending uploads, oldest first, optional `?kind=`
 *  - `GET  /api/admin/approved`   published uploads, newest submissions first
 *  - `GET  /api/admin/media/:id`  authenticated preview of pending media
 *  - `POST /api/admin/reopen/:id` withdraw a post and return the upload for review
 *  - `POST /api/admin/approve/:id` run ffmpeg, publish the post, mark approved
 *  - `POST /api/admin/reject/:id`  drop the raw file, mark rejected
 *
 * Approving **publishes into the store**: it creates the post record (so the
 * post is immediately readable as an ActivityPub object and appears in the post
 * list). Pushing a `Create` to followers, the web/OG preview page, and the RSS
 * feeds all read that record and are wired in the federation iteration.
 */

const express = require("express");
const results = require("../fuzzerResultStore.js");
const faceSets = require("../faceSetStore.js");
const research = require("../lib/fuzzer-research.js");
const multer = require("multer");
const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { ID_PATTERN } = require("../ghostyleStore.js");

/** Move files together with a synchronous ledger update. Undo moves if it fails. */
function moveAndCommit(moves, commit) {
  const moved = [];
  try {
    for (const [from, to] of moves) {
      if (fs.existsSync(to)) throw new Error("The destination file already exists.");
      fs.renameSync(from, to);
      moved.push([from, to]);
    }
    const result = commit();
    if (!result) throw new Error("The record changed during review.");
    return result;
  } catch (error) {
    for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
    throw error;
  }
}

/** Move the published files out of the web root before reopening the ledger. */
function withdraw(ctx, record, post, traceId) {
  const moves = ctx.media.uploadFilePaths(record, ctx.dirs)
    .filter((file, index) => index === 0 || fs.existsSync(file))
    .map(file => [file, path.join(ctx.dirs.incoming, path.basename(file))]);
  let retired;
  if (post) {
    const file = ctx.postStore.postPath(ctx.postDir, post.id);
    retired = file + ".withdrawn";
    moves.push([file, retired]);
  }
  moveAndCommit(moves, () => ctx.uploadStore.reopen(ctx.uploadsDir, record.id, traceId));
  if (retired) {
    try {
      ctx.media.removeIfExists(retired);
    } catch (error) {
      console.error("[admin] retired post cleanup failed:", error);
    }
  }
}

/** Reuse the normalized files on a second approval, without encoding the video again. */
async function prepareMedia(ctx, record, staging) {
  if (record.reopenedAt) {
    const thumbnail = record.thumbnailFilename;
    return {
      mediaName: record.filename,
      thumbnailName: thumbnail && fs.existsSync(path.join(ctx.dirs.incoming, thumbnail)) ? thumbnail : null
    };
  }
  const dirs = { incoming: ctx.dirs.incoming, approved: staging, thumbnails: staging };
  return record.kind === "clipboard"
    ? ctx.video.processApprovedClipboard(record.filename, record.id, dirs)
    : ctx.video.processApprovedVideo(record.filename, record.id, dirs);
}

/**
 * Sniff whether a file starts with PNG or JPEG magic bytes.
 * @param {string} filePath
 * @returns {?("image/png"|"image/jpeg")} The detected type, or null.
 */
function sniffImage(filePath) {
  try {
    const fd = fs.openSync(filePath, "r");
    const head = Buffer.alloc(8);
    fs.readSync(fd, head, 0, 8, 0);
    fs.closeSync(fd);
    if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
    return null;
  } catch {
    return null;
  }
}

/**
 * Constant-time HTTP Basic Auth middleware factory.
 * @param {string} user
 * @param {string} pass
 * @returns {import("express").RequestHandler}
 */
function basicAuth(user, pass) {
  const challenge = () => 'Basic realm="Ghostmaxxing Moderation"';
  return (req, res, next) => {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Basic ")) {
      res.setHeader("WWW-Authenticate", challenge());
      return res.status(401).send("Authentication required.");
    }
    let decoded = "";
    try {
      decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
    } catch {
      res.setHeader("WWW-Authenticate", challenge());
      return res.status(401).send("Invalid credentials.");
    }
    const sep = decoded.indexOf(":");
    const okUser = sep >= 0 && safeEqual(decoded.slice(0, sep), user);
    const okPass = sep >= 0 && safeEqual(decoded.slice(sep + 1), pass);
    if (okUser && okPass) return next();
    res.setHeader("WWW-Authenticate", challenge());
    return res.status(401).send("Invalid credentials.");
  };
}

/**
 * Constant-time string comparison (hash-then-compare to avoid length leaks).
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function safeEqual(a, b) {
  const da = crypto.createHash("sha256").update(String(a)).digest();
  const db = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(da, db);
}

/**
 * Build the moderation router.
 *
 * @param {Object} ctx
 * @param {import("../uploadStore")} ctx.uploadStore
 * @param {string} ctx.uploadsDir
 * @param {import("../postStore")} ctx.postStore
 * @param {string} ctx.postDir
 * @param {{incoming:string, approved:string, thumbnails:string}} ctx.dirs
 * @param {import("../services/video")} ctx.video
 * @param {import("../services/media")} ctx.media
 * @param {string} ctx.baseUrl
 * @param {(record:Object)=>string} ctx.actorForUpload
 * @param {(post:Object, traceId?:string)=>Promise<{followers:number}>} ctx.announce
 * @param {(post:Object, traceId?:string)=>Promise<Object>} ctx.emitDelete
 * @param {(post:Object, traceId?:string)=>Promise<Array>} [ctx.afterPublish]
 * @param {string} ctx.fuzzerResultsDir
 * @param {string} ctx.faceSetsDir
 * @param {string} ctx.adminHtmlPath
 * @param {string} ctx.composeHtmlPath - Path to the composer page HTML.
 * @param {ReadonlyArray<string>} ctx.actors - Actors the composer may publish as.
 * @param {()=>void} [ctx.onNewsChange] - Called after a news post is published.
 * @param {string} ctx.adminUser
 * @param {string} ctx.adminPass
 * @returns {import("express").Router}
 */
function createAdminRouter(ctx) {
  const router = express.Router();
  const busy = new Set();
  router.use(basicAuth(ctx.adminUser, ctx.adminPass));
  router.use((_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });

  router.get("/", (_req, res) => res.sendFile(ctx.adminHtmlPath));

  router.get("/moderation.css", (_req, res) =>
    res.sendFile(path.join(path.dirname(ctx.adminHtmlPath), "moderation.css")));

  router.get("/fuzzer-results/", (_req, res) =>
    res.sendFile(path.join(path.dirname(ctx.adminHtmlPath), "fuzzer-results.html")));

  router.get("/fuzzer-results/list", (req, res) => {
    const { id, before } = req.query;
    if ((id !== undefined && before !== undefined) ||
        [id, before].some(value => value !== undefined && (typeof value !== "string" || !research.UUID.test(value)))) {
      return res.status(400).json({ ok: false, message: "Use one submission ID or cursor." });
    }
    const records = id
      ? [results.read(ctx.fuzzerResultsDir, id.toLowerCase())].filter(results.isResearch)
      : results.list(ctx.fuzzerResultsDir, { includeWithdrawn: true }).filter(results.isResearch)
        .filter(record => req.query.withdrawn !== "1" || record.status === "withdrawn").reverse();
    if (id && !records.length) return res.status(404).json({ ok: false, message: "Research submission not found." });
    const start = before ? records.findIndex(r => r.id === before.toLowerCase()) + 1 : 0;
    if (before && !start) return res.status(400).json({ ok: false, message: "Unknown submission cursor." });

    // Keep the private association out of the public research API and exports.
    const items = records.slice(start, start + 20).map(record => ({
      ...research.submissionSummary(record, results.annotations(ctx.fuzzerResultsDir, record.id)),
      status: record.status,
      moderation: record.moderation || [],
      selectedCount: record.payload.selectedGhostyles.length,
      faceSets: []
    }));
    const page = new Map(items.map(row => [row.submissionId, row]));
    for (const set of faceSets.list(ctx.faceSetsDir)) {
      if (set.status !== "pending" && set.status !== "approved") continue;
      page.get(set.linkedResultId)?.faceSets.push({ id: set.id, status: set.status, pictures: set.frames.length });
    }
    const nextBefore = start + items.length < records.length ? items.at(-1).submissionId : null;
    return res.json({ ok: true, items, nextBefore, count: records.length });
  });

  router.get("/fuzzer-results/:id", (req, res) => {
    const record = results.read(ctx.fuzzerResultsDir, req.params.id);
    if (!results.isResearch(record)) return res.status(404).json({ ok: false, message: "Research submission not found." });
    res.json({ ok: true, result: record.payload, annotations: results.annotations(ctx.fuzzerResultsDir, record.id) });
  });

  router.post(["/fuzzer-results/:id/withdraw", "/fuzzer-results/:id/restore"], (req, res) => {
    if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
      return res.status(415).json({ ok: false, message: "Send JSON from the admin page." });
    }
    const record = results.read(ctx.fuzzerResultsDir, req.params.id);
    if (!results.isResearch(record)) return res.status(404).json({ ok: false, message: "Research submission not found." });
    const action = req.path.split("/").filter(Boolean).at(-1);
    const reason = req.body?.reason;
    if (action === "withdraw" && (typeof reason !== "string" || !reason.trim() || reason.length > 1000)) {
      return res.status(400).json({ ok: false, message: "Give a reason of 1 to 1000 characters." });
    }
    const next = results.moderate(ctx.fuzzerResultsDir, record, action, reason);
    if (!next) return res.status(409).json({ ok: false, message: "The result has changed. Refresh the page." });
    return res.json({ ok: true, status: next.status, moderation: next.moderation });
  });

  function listUploads(req, res, status) {
    const kind = ["video", "clipboard"].includes(req.query.kind) ? req.query.kind : undefined;
    const channel = req.query.channel;
    if (channel !== undefined && !ctx.uploadStore.VIDEO_CHANNELS.includes(channel)) {
      return res.status(400).json({ ok: false, message: "channel must be makeup or ghostyles." });
    }
    const uploads = ctx.uploadStore
      .listByStatus(ctx.uploadsDir, status, { kind, channel }, req.flow?.id)
      .map((r) => ({
        id: r.id,
        kind: r.kind,
        channel: ctx.uploadStore.videoChannel(r),
        consentVersion: r.consentVersion,
        ghostyleId: r.ghostyleId,
        appVersion: r.appVersion,
        userNote: r.userNote,
        createdAt: r.createdAt,
        ...(status === "approved" ? {
          postId: r.postId ?? null,
          moderatedAt: r.moderatedAt ?? null,
          thumbnailUrl: r.thumbnailFilename ? "/thumbnails/" + encodeURIComponent(r.thumbnailFilename) : null,
          mediaUrl: ctx.media.publicPathForApproved(r.kind, r.filename)
        } : { mediaUrl: `/api/admin/media/${r.id}` })
      }));
    res.json({ ok: true, [status]: uploads });
  }

  router.get("/pending", (req, res) => listUploads(req, res, "pending"));
  router.get("/approved", (req, res) => listUploads(req, res, "approved"));

  router.get("/media/:id", (req, res) => {
    const record = ctx.uploadStore.read(ctx.uploadsDir, req.params.id, req.flow && req.flow.id);
    if (!record || record.status !== "pending") {
      return res.status(404).json({ ok: false, message: "Pending upload not found." });
    }
    const mediaPath = path.join(ctx.dirs.incoming, record.filename);
    if (record.kind === "clipboard") res.type("image/png");
    return res.sendFile(mediaPath, (err) => {
      if (err && !res.headersSent) res.status(404).json({ ok: false, message: "Pending media file not found." });
    });
  });

  router.post(["/approve/:id", "/reopen/:id", "/reject/:id"], (req, res, next) => {
    if (busy.has(req.params.id)) return res.status(409).json({ ok: false, message: "Review in progress." });
    next();
  });

  router.post("/reopen/:id", async (req, res) => {
    const { id } = req.params;
    const traceId = req.flow?.id;
    busy.add(id);
    try {
      const record = ctx.uploadStore.read(ctx.uploadsDir, id, traceId);
      if (record?.status !== "approved") {
        return res.status(404).json({ ok: false, message: "Approved upload not found." });
      }
      if (!req.is("application/json") || req.body?.postId !== (record.postId ?? null)) {
        return res.status(409).json({ ok: false, message: "Refresh to review the current post." });
      }
      const post = record.postId && ctx.postStore.read(ctx.postDir, record.postId, traceId);
      if (post?.sourceUploadId && post.sourceUploadId !== id) {
        return res.status(409).json({ ok: false, message: "The linked post belongs to another upload." });
      }
      withdraw(ctx, record, post, traceId);
      let federation = { skipped: true };
      if (post) {
        try {
          federation = await ctx.emitDelete(post, traceId);
        } catch (error) {
          federation = { error: error.message };
        }
      }
      return res.json({ ok: true, message: "Returned to pending.", federation });
    } catch (error) {
      console.error("[admin] reopen error:", error);
      return res.status(500).json({ ok: false, message: "Could not withdraw the upload. Refresh to check its state." });
    } finally {
      busy.delete(id);
    }
  });

  router.post("/approve/:id", async (req, res) => {
    const { id } = req.params;
    let staging;
    busy.add(id);
    try {
      const record = ctx.uploadStore.read(ctx.uploadsDir, id, req.flow && req.flow.id);
      if (!record || record.status !== "pending") {
        return res.status(404).json({ ok: false, message: "Pending upload not found." });
      }

      const edits = req.body || {};
      if (Array.isArray(edits) || Object.keys(edits).some(key => !["userNote", "ghostyleId"].includes(key))) {
        return res.status(400).json({ ok: false, message: "Only the note and Ghostyle ID can be edited." });
      }
      if (edits.userNote !== undefined) {
        if (typeof edits.userNote !== "string" || edits.userNote.length > 500) {
          return res.status(400).json({ ok: false, message: "Use up to 500 characters for the note." });
        }
        record.userNote = edits.userNote.trim() || null;
      }
      record.channel = ctx.uploadStore.videoChannel(record);
      if (edits.ghostyleId !== undefined) {
        if (typeof edits.ghostyleId !== "string" || record.channel === "makeup"
            || (edits.ghostyleId && !ID_PATTERN.test(edits.ghostyleId))) {
          return res.status(400).json({ ok: false, message: "Invalid Ghostyle ID for this upload." });
        }
        record.ghostyleId = edits.ghostyleId || null;
      }

      // Keep conversion private until the owner can no longer cancel a pending upload.
      if (!record.reopenedAt) staging = fs.mkdtempSync(path.join(ctx.dirs.incoming, "review-"));
      const processed = await prepareMedia(ctx, record, staging);
      if (ctx.uploadStore.read(ctx.uploadsDir, id)?.status !== "pending") {
        return res.status(409).json({ ok: false, message: "This upload is no longer pending." });
      }

      const actor = ctx.actorForUpload(record);
      const mediaClass = record.kind === "clipboard" ? "pictures" : "videos";
      const publicUrl = ctx.media.publicUrlForApproved(ctx.baseUrl, record.kind, processed.mediaName);
      const attachment = {
        type: record.kind === "clipboard" ? "Image" : "Video",
        url: publicUrl,
        mediaType: ctx.media.mediaTypeForKind(record.kind),
        name: record.userNote || `${record.kind} ${id}`
      };
      // Poster for the OG preview of a video (ignored by the AP serializer).
      if (record.kind !== "clipboard" && processed.thumbnailName) {
        attachment.thumbnailUrl = ctx.media.thumbnailUrl(ctx.baseUrl, processed.thumbnailName);
      }
      const content = record.userNote
        || (record.ghostyleId ? `Ghostyle ${record.ghostyleId}` : `New ${record.kind}`);

      const source = staging || ctx.dirs.incoming;
      const moves = [[path.join(source, processed.mediaName), path.join(ctx.dirs.approved, processed.mediaName)]];
      if (processed.thumbnailName) {
        moves.push([path.join(source, processed.thumbnailName), path.join(ctx.dirs.thumbnails, processed.thumbnailName)]);
      }
      const traceId = req.flow?.id;
      let post;
      const approved = moveAndCommit(moves, () => {
        post = ctx.postStore.create(ctx.postDir, content, actor, {
          attachment, media: mediaClass, sourceUploadId: record.id,
          ghostyleId: record.ghostyleId || null, traceId
        });
        try {
          const updated = ctx.uploadStore.approve(ctx.uploadsDir, id, {
            filename: processed.mediaName, thumbnailFilename: processed.thumbnailName,
            postId: post.id, userNote: record.userNote, ghostyleId: record.ghostyleId
          }, traceId);
          if (!updated) throw new Error("The upload is no longer pending.");
          return updated;
        } catch (error) {
          ctx.postStore.remove(ctx.postDir, post.id, traceId);
          throw error;
        }
      });
      if (staging) {
        try {
          ctx.media.removeIncoming(record.filename, ctx.dirs.incoming);
        } catch (error) {
          console.error("[admin] raw media cleanup failed:", error);
        }
      }

      // Publish outward: push a Create to the actor's followers. A failure here
      // does not undo the approval — the post is already in the store and live
      // on the web; the delivery result is reported for visibility.
      let federation;
      try {
        federation = await ctx.announce(post, req.flow && req.flow.id);
      } catch (error) {
        federation = { error: error.message };
      }

      // Fan out to matching echo filter actors (e.g. ghostyles-pictures).
      // Non-fatal: a filter delivery failure must not fail the approval.
      let echoes = [];
      if (typeof ctx.afterPublish === "function") {
        try {
          echoes = await ctx.afterPublish(post, req.flow && req.flow.id);
        } catch (error) {
          echoes = [{ error: error.message }];
        }
      }

      return res.json({
        ok: true,
        message: "Approved, published, and federated.",
        kind: record.kind,
        actor,
        post: { id: post.id, url: new URL(`/posts/${post.id}`, ctx.baseUrl).href },
        media: processed.mediaName,
        thumbnail: processed.thumbnailName,
        publicUrl,
        moderatedAt: approved && approved.moderatedAt,
        federation,
        echoes
      });
    } catch (error) {
      console.error("[admin] approve error:", error);
      return res.status(500).json({ ok: false, message: `Approval failed: ${error.message}` });
    } finally {
      busy.delete(id);
      if (staging) {
        fs.rm(staging, { recursive: true, force: true }, error => {
          if (error) console.error("[admin] conversion cleanup failed:", error);
        });
      }
    }
  });

  router.post("/reject/:id", (req, res) => {
    const { id } = req.params;
    try {
      const record = ctx.uploadStore.read(ctx.uploadsDir, id, req.flow && req.flow.id);
      if (!record || record.status !== "pending") {
        return res.status(404).json({ ok: false, message: "Pending upload not found." });
      }
      ctx.uploadStore.reject(ctx.uploadsDir, id, {}, req.flow && req.flow.id);
      ctx.media.removeUploadFiles(record, ctx.dirs);
      return res.json({ ok: true, message: "Upload rejected and the raw file deleted." });
    } catch (error) {
      console.error("[admin] reject error:", error);
      return res.status(500).json({ ok: false, message: error.message });
    }
  });

  // --- News composer (staff authoring, direct publish, no moderation) ------
  const composeUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, ctx.dirs.approved),
      filename: (_req, file, cb) =>
        cb(null, `${crypto.randomBytes(16).toString("hex")}${path.extname(file.originalname).toLowerCase() || ".img"}`)
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) =>
      ["image/png", "image/jpeg"].includes(file.mimetype)
        ? cb(null, true)
        : cb(new Error("Composer images must be PNG or JPEG."))
  });

  router.get("/compose", (_req, res) => res.sendFile(ctx.composeHtmlPath));

  router.post("/compose", composeUpload.single("image"), async (req, res) => {
    try {
      const title = (req.body.title || "").trim();
      const subtitle = (req.body.subtitle || "").trim();
      const content = (req.body.content || "").trim();
      const actor = req.body.actor || "news";
      const altText = (req.body.altText || "").trim();

      if (!Array.isArray(ctx.actors) || !ctx.actors.includes(actor)) {
        if (req.file) ctx.media.removeIfExists(req.file.path);
        return res.status(400).json({ ok: false, message: `actor must be one of: ${(ctx.actors || []).join(", ")}.` });
      }
      // A title is mandatory: it drives the /latest TOC, the reading list and
      // the dedicated page, and nudges authors toward considered updates.
      if (!title) {
        if (req.file) ctx.media.removeIfExists(req.file.path);
        return res.status(400).json({ ok: false, message: "A title is required." });
      }
      if (!content && !req.file) {
        return res.status(400).json({ ok: false, message: "Provide text, an image, or both." });
      }

      let attachment = null;
      let mediaClass = null;
      if (req.file) {
        const sniffed = sniffImage(req.file.path);
        if (!sniffed) {
          ctx.media.removeIfExists(req.file.path);
          return res.status(400).json({ ok: false, message: "The uploaded file is not a valid PNG or JPEG." });
        }
        // News media is trusted (staff) → written straight to approved storage.
        attachment = {
          type: "Image",
          url: ctx.media.publicUrlForApproved(ctx.baseUrl, "clipboard", req.file.filename),
          mediaType: sniffed,
          name: altText || title
        };
        mediaClass = "pictures";
      }

      const post = ctx.postStore.create(ctx.postDir, content || title, actor, {
        title,
        subtitle: subtitle || undefined,
        attachment,
        media: mediaClass,
        traceId: req.flow && req.flow.id
      });

      let federation;
      try {
        federation = await ctx.announce(post, req.flow && req.flow.id);
      } catch (error) {
        federation = { error: error.message };
      }
      let echoes = [];
      if (typeof ctx.afterPublish === "function") {
        echoes = await ctx.afterPublish(post, req.flow && req.flow.id).catch(() => []);
      }
      // Refresh the /latest aggregator immediately for news changes.
      if (actor === "news" && typeof ctx.onNewsChange === "function") ctx.onNewsChange();

      return res.status(201).json({
        ok: true,
        message: "Published.",
        actor,
        post: { id: post.id, url: new URL(`/posts/${post.id}`, ctx.baseUrl).href },
        federation,
        echoes
      });
    } catch (error) {
      if (req.file) ctx.media.removeIfExists(req.file.path);
      console.error("[admin] compose error:", error);
      return res.status(500).json({ ok: false, message: error.message });
    }
  });

  return router;
}

module.exports = { createAdminRouter, basicAuth, safeEqual, moveAndCommit };
