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
 *  - `GET  /:id/frames/:file`    one picture of a *pending* face set
 *  - `POST /:id/approve`         accept; body `{ "drop": ["frame-03.jpg"] }` removes pictures first
 *  - `POST /:id/reject`          remove the pictures and close the submission
 *
 * The reviewer checks two things that the server cannot: that each picture
 * shows the same person, and that it is a plain picture of a face. A picture
 * of an accepted face set has no preview route.
 */

const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const rules = require("../lib/face-sets.js");
const { basicAuth } = require("./admin.js");
const { removeSetFiles } = require("./face-sets.js");

/**
 * @param {Object} ctx
 * @param {import("../faceSetStore")} ctx.store
 * @param {string} ctx.directory
 * @param {{incoming:string, approved:string}} ctx.dirs
 * @param {string} ctx.htmlPath
 * @param {string} ctx.adminUser
 * @param {string} ctx.adminPass
 * @returns {import("express").Router}
 */
function createAdminFaceSetsRouter(ctx) {
  const router = express.Router();
  router.use(basicAuth(ctx.adminUser, ctx.adminPass));
  router.use(express.json({ limit: "16kb" }));

  router.get("/", (_req, res) => res.sendFile(ctx.htmlPath));

  router.get("/summary", (_req, res) => res.json({ ok: true, counts: ctx.store.counts(ctx.directory), pendingDays: rules.PENDING_DAYS }));

  router.get("/pending", (_req, res) => {
    const pending = ctx.store.listByStatus(ctx.directory, "pending").map((record) => ({
      id: record.id,
      createdAt: record.createdAt,
      expiresAt: new Date(Date.parse(record.createdAt) + rules.PENDING_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      source: record.source || "volunteer",
      label: record.label || null,
      appVersion: record.app && record.app.version,
      linkedResultId: record.linkedResultId,
      droppedFrames: record.droppedFrames,
      frames: record.frames.map((frame) => ({ ...frame, url: `/api/admin/face-sets/${record.id}/frames/${frame.file}` }))
    }));
    res.json({ ok: true, pending });
  });

  router.get("/:id/frames/:file", (req, res) => {
    const record = ctx.store.read(ctx.directory, req.params.id);
    const frame = record && record.status === "pending" && record.frames.find((item) => item.file === req.params.file);
    if (!frame) return res.status(404).json({ ok: false, message: "Pending picture not found." });
    res.setHeader("Cache-Control", "no-store");
    res.type("image/jpeg");
    return res.sendFile(path.join(ctx.dirs.incoming, record.id, frame.file), (error) => {
      if (error && !res.headersSent) res.status(404).json({ ok: false, message: "Picture file not found." });
    });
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
