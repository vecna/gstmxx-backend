"use strict";

/**
 * @module routes/ghostyle-submissions
 *
 * Public intake of Ghostyles from Ghostyle Showroom:
 *
 *  - `POST /api/ghostyle-submissions`  the body is one Ghostyle JSON object.
 *
 * The server checks the Ghostyle with `lib/ghostyle-format.mjs`, the same
 * check that the site uses, and keeps it for a review. Nothing is public
 * before a reviewer accepts it (routes/admin-ghostyles.js). The request has
 * no cookie, no picture and no face data: a Ghostyle is shapes and colours on
 * the points of the face mesh.
 */

const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const rateLimit = require("express-rate-limit");
const submissions = require("../ghostyleSubmissionStore.js");

/** Errors of an invalid Ghostyle that the response lists. */
const SHOWN_ERRORS = 10;

let formatModule = null;
/** Loads the format module once. It is an ES module, so it needs import(). */
function loadFormat() {
  formatModule ??= import("../lib/ghostyle-format.mjs");
  return formatModule;
}

function cors(req, res, next) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Max-Age", "600");
  if (req.method === "OPTIONS") return res.status(204).end();
  return next();
}

/**
 * @param {Object} ctx
 * @param {string} ctx.directory Submission directory.
 * @param {string} ctx.ghostylesDirectory Published Ghostyles, to refuse an id that is already in use.
 * @param {{windowMs?: number, max?: number}} [ctx.rateLimit]
 * @returns {import("express").Router}
 */
function createGhostyleSubmissionsRouter(ctx) {
  const router = express.Router();
  const windowMs = ctx.rateLimit?.windowMs || 60 * 60 * 1000;
  const limiter = rateLimit({
    windowMs,
    limit: ctx.rateLimit?.max || 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { trustProxy: false },
    handler: (_req, res) => {
      res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
      res.status(429).json({ ok: false, error: "rate_limited", message: "Too many Ghostyles sent. Try again later." });
    }
  });

  router.use(cors);
  // A Ghostyle file can have 256 KiB. The parser accepts a little more, and
  // the format check refuses a Ghostyle above the limit of the format.
  router.use(express.json({ limit: "300kb", type: ["application/json"] }));

  router.post("/", limiter, async (req, res, next) => {
    try {
      const format = await loadFormat();
      const ghostyle = req.body;
      const check = format.validateGhostyle(ghostyle);
      if (!check.ok) {
        return res.status(400).json({
          ok: false,
          error: "invalid_ghostyle",
          message: "The Ghostyle does not have the format ghostyle/1.",
          errors: check.errors.slice(0, SHOWN_ERRORS)
        });
      }
      const text = format.stringifyGhostyle(ghostyle);
      if (Buffer.byteLength(text, "utf8") > format.LIMITS.bytes) {
        return res.status(400).json({ ok: false, error: "too_large", message: `A Ghostyle file has at most ${format.LIMITS.bytes} bytes.` });
      }
      if (fs.existsSync(path.join(ctx.ghostylesDirectory, `${ghostyle.id}.json`))) {
        return res.status(409).json({ ok: false, error: "id_in_use", message: "A published Ghostyle has this id. Give the Ghostyle a new id." });
      }
      const record = submissions.create(ctx.directory, { ghostyleId: ghostyle.id, text });
      if (!record) {
        return res.status(503).json({ ok: false, error: "queue_full", message: "Too many Ghostyles wait for a review. Try again later." });
      }
      return res.status(202).json({ ok: true, submissionId: record.submissionId, status: "pending" });
    } catch (error) {
      return next(error);
    }
  });

  // Errors of the JSON parser: a body that is not JSON, or too large.
  router.use((error, _req, res, next) => {
    if (error?.type === "entity.too.large") {
      return res.status(413).json({ ok: false, error: "too_large", message: "A Ghostyle file has at most 262144 bytes." });
    }
    if (error?.type === "entity.parse.failed") {
      return res.status(400).json({ ok: false, error: "invalid_json", message: "The body is not valid JSON." });
    }
    return next(error);
  });

  return router;
}

module.exports = { createGhostyleSubmissionsRouter, loadFormat };
