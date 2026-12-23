"use strict";

/**
 * @module routes/admin-ghostyles
 *
 * Review of the Ghostyles sent from Ghostyle Showroom and Ghostyle Editor, behind the same HTTP
 * Basic Auth as the rest of the moderation surface. Mounted on
 * `/api/admin/ghostyles`.
 *
 *  - `GET  /`                        the review page (served HTML)
 *  - `GET  /format.mjs`              the format module, for the preview on the page
 *  - `GET  /pending`                 submissions that wait for a review, oldest first
 *  - `GET  /:submissionId`           one submission with the text of its Ghostyle
 *  - `POST /:submissionId/approve`   publish: write `data/ghostyles/<id>.json`, then announce it as
 *                                    `@ghostyles`. The body can be a PNG picture of the pattern
 *  - `POST /:submissionId/reject`    remove the submission
 *
 * The reviewer checks what the server cannot: that the shapes do not draw a
 * symbol, a word or an insult on the face.
 */

const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { basicAuth } = require("./admin.js");
const ghostyles = require("../ghostyleStore.js");
const submissions = require("../ghostyleSubmissionStore.js");
const { loadFormat } = require("./ghostyle-submissions.js");

const FORMAT_FILE = path.join(__dirname, "..", "lib", "ghostyle-format.mjs");

const ID_IN_USE = "A published Ghostyle, or a Ghostyle of the site, has this id. Reject this submission.";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The data of a submission that the list shows. */
function summary(record) {
  let ghostyle = null;
  try {
    ghostyle = JSON.parse(record.text);
  } catch {
    // The text was checked on arrival; a damaged file shows without details.
  }
  return {
    submissionId: record.submissionId,
    createdAt: record.createdAt,
    ghostyleId: record.ghostyleId,
    generator: ghostyle?.generator ?? null,
    author: ghostyle?.author ?? null,
    measured: ghostyle?.measured ?? null,
    shapes: Array.isArray(ghostyle?.shapes) ? ghostyle.shapes.length : 0,
    bytes: Buffer.byteLength(record.text, "utf8")
  };
}

/**
 * @param {Object} ctx
 * @param {string} ctx.directory Submission directory.
 * @param {string} ctx.ghostylesDirectory Published Ghostyles.
 * @param {string} [ctx.siteList] `ghostyles.json` of the installed site, to refuse the id of a Ghostyle of the site.
 * @param {string} ctx.htmlPath Review page.
 * @param {(ghostyle: Object, picture: ?Buffer, traceId?: string) => Promise<Object>} ctx.announceGhostyle
 *   Publishes the post of an accepted Ghostyle (services/ghostyleAnnouncement.js).
 * @param {string} ctx.adminUser
 * @param {string} ctx.adminPass
 * @returns {import("express").Router}
 */
function createAdminGhostylesRouter(ctx) {
  const router = express.Router();
  router.use(basicAuth(ctx.adminUser, ctx.adminPass));
  router.use(express.json({ limit: "16kb" }));

  router.get("/", (_req, res) => res.sendFile(ctx.htmlPath));
  router.get("/format.mjs", (_req, res) => res.type("text/javascript").sendFile(FORMAT_FILE));
  router.get("/pending", (_req, res) => {
    res.json({ ok: true, pending: submissions.list(ctx.directory).map(summary) });
  });

  router.get("/:submissionId", (req, res) => {
    const record = submissions.read(ctx.directory, req.params.submissionId);
    if (!record) return res.status(404).json({ ok: false, message: "Submission not found." });
    return res.json({ ok: true, ...summary(record), text: record.text });
  });

  // The server cannot paint a Ghostyle. The review page sends the picture that the reviewer sees.
  router.post("/:submissionId/approve", express.raw({ type: "image/png", limit: "2mb" }), async (req, res, next) => {
    try {
      const picture = Buffer.isBuffer(req.body) && req.body.length ? req.body : null;
      if (picture && !picture.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return res.status(400).json({ ok: false, message: "The picture is not a PNG file. Nothing changed." });
      }
      const record = submissions.read(ctx.directory, req.params.submissionId);
      if (!record) return res.status(404).json({ ok: false, message: "Submission not found." });
      const format = await loadFormat();
      let ghostyle;
      try {
        ghostyle = format.parseGhostyle(record.text);
      } catch (error) {
        return res.status(422).json({ ok: false, message: `The Ghostyle is not valid: ${error.message}` });
      }
      if (ghostyles.isIdInUse(ghostyle.id, { directory: ctx.ghostylesDirectory, siteList: ctx.siteList })) {
        return res.status(409).json({ ok: false, message: ID_IN_USE });
      }
      fs.mkdirSync(ctx.ghostylesDirectory, { recursive: true });
      const target = path.join(ctx.ghostylesDirectory, `${ghostyle.id}.json`);
      try {
        // `wx` does not write on an existing file: the last guard for a unique id.
        fs.writeFileSync(target, record.text, { flag: "wx" });
      } catch (error) {
        if (error.code === "EEXIST") {
          return res.status(409).json({ ok: false, message: ID_IN_USE });
        }
        throw error;
      }
      submissions.remove(ctx.directory, record.submissionId);
      // The Ghostyle is public now. A problem of the announcement does not change that.
      let announcement;
      try {
        announcement = await ctx.announceGhostyle(ghostyle, picture, req.flow && req.flow.id);
      } catch (error) {
        console.error("[ghostyles] announcement failed:", error);
        announcement = { post: null, federation: { ok: false, error: error.message }, echoes: [] };
      }
      return res.json({ ok: true, id: ghostyle.id, url: `/api/ghostyles/${ghostyle.id}/ghostyle.json`, ...announcement });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/:submissionId/reject", (req, res) => {
    if (!submissions.remove(ctx.directory, req.params.submissionId)) {
      return res.status(404).json({ ok: false, message: "Submission not found." });
    }
    return res.json({ ok: true });
  });

  return router;
}

module.exports = { createAdminGhostylesRouter };
