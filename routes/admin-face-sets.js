"use strict";

/**
 * @module routes/admin-face-sets
 *
 * Review of the face sets given for research, behind the HTTP Basic Auth of
 * the moderation surface. Mounted on `/api/admin/face-sets`.
 *
 *  - `GET  /`                    the review page (served HTML)
 *  - `GET  /summary`             number of face sets in each state
 *  - `GET  /pending`             face sets that wait for a review, oldest first
 *  - `GET  /approved`            accepted sets
 *  - `GET  /:id/frames/:file`    one retained picture
 *  - `POST /:id/reopen`          return an approved set to review
 *  - `POST /:id/approve`         accept; body `{ "drop": ["frame-03.jpg"] }` removes pictures first
 *  - `POST /:id/reject`          remove the pictures and close the submission
 *
 * The reviewer checks two things that the server cannot: that each picture
 * shows the same person, and that it is a plain picture of a face.
 */

const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const { purgeFromExports } = require("../services/faceSetExport.js");
const rules = require("../lib/face-sets.js");
const { basicAuth } = require("./admin.js");
const { removeSetFiles } = require("./face-sets.js");

/**
 * @param {Object} ctx
 * @param {import("../faceSetStore")} ctx.store
 * @param {string} ctx.directory
 * @param {{incoming:string, approved:string, exports:string}} ctx.dirs
 * @param {string} ctx.htmlPath
 * @param {string} ctx.adminUser
 * @param {string} ctx.adminPass
 * @returns {import("express").Router}
 */
function createAdminFaceSetsRouter(ctx) {
  const router = express.Router();
  router.use(basicAuth(ctx.adminUser, ctx.adminPass));
  router.use((_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    res.set("Cross-Origin-Resource-Policy", "same-origin");
    next();
  });
  router.use(express.json({ limit: "16kb" }));

  router.get("/", (_req, res) => res.sendFile(ctx.htmlPath));

  router.get("/summary", (_req, res) => res.json({ ok: true, counts: ctx.store.counts(ctx.directory), pendingDays: rules.PENDING_DAYS }));

  function listSets(status, res) {
    const records = ctx.store.listByStatus(ctx.directory, status);
    if (status === "approved") records.sort((a, b) => String(b.moderatedAt).localeCompare(String(a.moderatedAt)));
    const items = records.map((record) => ({
      id: record.id,
      createdAt: record.createdAt,
      status,
      moderatedAt: record.moderatedAt,
      reopenedAt: record.reopenedAt,
      expiresAt: status === "pending"
        ? new Date(Date.parse(record.reopenedAt || record.createdAt) + rules.PENDING_DAYS * 86400000).toISOString()
        : null,
      source: record.source || "volunteer",
      label: record.label || null,
      appVersion: record.app && record.app.version,
      linkedResultId: record.linkedResultId,
      droppedFrames: record.droppedFrames,
      frames: record.frames.map((frame) => ({ ...frame, url: `/api/admin/face-sets/${record.id}/frames/${frame.file}` }))
    }));
    res.json({ ok: true, [status]: items });
  }

  router.get("/pending", (_req, res) => listSets("pending", res));
  router.get("/approved", (_req, res) => listSets("approved", res));

  router.get("/:id/frames/:file", (req, res) => {
    const record = ctx.store.read(ctx.directory, req.params.id);
    const frame = record && ["pending", "approved"].includes(record.status) && record.frames.find((item) => item.file === req.params.file);
    if (!frame) return res.status(404).json({ ok: false, message: "Picture not found." });
    res.setHeader("Cache-Control", "no-store");
    res.type("image/jpeg");
    return res.sendFile(path.join(record.status === "approved" ? ctx.dirs.approved : ctx.dirs.incoming, record.id, frame.file), (error) => {
      if (error && !res.headersSent) res.status(404).json({ ok: false, message: "Picture file not found." });
    });
  });

  router.post("/:id/reopen", (req, res) => {
    if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
      return res.status(415).json({ ok: false, message: "Send JSON from the admin page." });
    }
    const record = ctx.store.read(ctx.directory, req.params.id);
    if (record?.status !== "approved") return res.status(404).json({ ok: false, message: "Approved face set not found." });
    const from = path.join(ctx.dirs.approved, record.id);
    const to = path.join(ctx.dirs.incoming, record.id);
    let moved = false;
    try {
      fs.mkdirSync(ctx.dirs.incoming, { recursive: true, mode: 0o700 });
      fs.renameSync(from, to);
      moved = true;
      const exportsChanged = purgeFromExports(ctx.dirs.exports, record.id);
      const updated = ctx.store.reopen(ctx.directory, record.id);
      if (!updated) throw new Error("The set changed during review.");
      return res.json({ ok: true, faceSetId: updated.id, status: updated.status, exportsChanged });
    } catch (error) {
      if (moved) fs.renameSync(to, from);
      console.error("[face-sets] reopen failed:", error);
      return res.status(500).json({ ok: false, message: "Could not reopen the set. Check the files and exports." });
    }
  });

  router.post("/:id/approve", (req, res) => {
    const record = ctx.store.read(ctx.directory, req.params.id);
    if (!record || record.status !== "pending") return res.status(404).json({ ok: false, message: "Pending face set not found." });
    const drop = Array.isArray(req.body && req.body.drop) ? req.body.drop.filter((name) => typeof name === "string") : [];
    const unknown = drop.filter((name) => !record.frames.some((frame) => frame.file === name));
    if (unknown.length) return res.status(400).json({ ok: false, message: `Not a picture of this face set: ${unknown.join(", ")}` });
    const frames = record.frames.filter((frame) => !drop.includes(frame.file));
    if (!frames.some((frame) => frame.anchor)) {
      return res.status(400).json({ ok: false, message: "The frontal picture cannot be removed. Reject the face set." });
    }
    const from = path.join(ctx.dirs.incoming, record.id);
    const to = path.join(ctx.dirs.approved, record.id);
    try {
      for (const name of drop) fs.rmSync(path.join(from, name), { force: true });
      fs.mkdirSync(ctx.dirs.approved, { recursive: true, mode: 0o700 });
      fs.renameSync(from, to);
    } catch (error) {
      console.error("[face-sets] approve failed:", error);
      return res.status(500).json({ ok: false, message: "The pictures could not be moved. The face set is still pending." });
    }
    const updated = ctx.store.approve(ctx.directory, record.id, { frames });
    return res.json({ ok: true, faceSetId: updated.id, status: updated.status, frames: updated.frames.length, removed: drop.length });
  });

  router.post("/:id/reject", (req, res) => {
    const record = ctx.store.read(ctx.directory, req.params.id);
    if (!record || record.status !== "pending") return res.status(404).json({ ok: false, message: "Pending face set not found." });
    removeSetFiles(ctx.dirs.incoming, record.id);
    ctx.store.reject(ctx.directory, record.id);
    return res.json({ ok: true, faceSetId: record.id, status: "rejected" });
  });

  return router;
}

module.exports = { createAdminFaceSetsRouter };
