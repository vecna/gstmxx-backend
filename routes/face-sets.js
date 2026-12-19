"use strict";

/**
 * @module routes/face-sets
 *
 * Intake of the face sets that volunteers give to the research on false
 * positives, and self-service for the owner.
 *
 *  - `GET    /api/face-sets/consent` the consent text, its version and the limits
 *  - `POST   /api/face-sets`         one manifest and up to 9 JPEG pictures
 *  - `GET    /api/face-sets/:id`     the state of a submission, for its owner
 *  - `DELETE /api/face-sets/:id`     remove the pictures, at any stage
 *
 * No route here returns a picture, and no route lists submissions. The
 * pictures stay in memory until the checks are done: a picture where
 * MediaPipe finds no face, or more than one, is dropped before the package is
 * saved. If the face check cannot run, the submission is refused.
 *
 * The Local Fuzzer server sends the package, not a browser page, so the
 * router sets no CORS headers.
 */

const express = require("express");
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const rules = require("../lib/face-sets.js");
const { purgeFromExports } = require("../services/faceSetExport.js");

/** Remove the folder of one face set from a parent folder. Returns true when something was removed. */
function removeSetFiles(parent, id) {
  if (!rules.UUID.test(String(id || ""))) return false;
  const folder = path.join(parent, String(id).toLowerCase());
  if (!fs.existsSync(folder)) return false;
  fs.rmSync(folder, { recursive: true, force: true });
  return true;
}

/**
 * @param {Object} ctx
 * @param {import("../faceSetStore")} ctx.store
 * @param {string} ctx.directory - Ledger folder.
 * @param {{incoming:string, approved:string, exports:string}} ctx.dirs - Picture folders.
 * @param {{check:(buffers:Buffer[])=>Promise<Array<{faces:number}>>}} ctx.faceCheck
 * @param {string} ctx.baseUrl - Public origin, for the link to the research page.
 * @param {{windowMs?:number, max?:number}} [ctx.rateLimit]
 * @returns {import("express").Router}
 */
function createFaceSetsRouter(ctx) {
  const router = express.Router();

  // Only the service user may read the folders that hold faces.
  for (const folder of [ctx.dirs.incoming, ctx.dirs.approved, ctx.dirs.exports]) {
    if (!folder) continue;
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      fs.chmodSync(folder, 0o700);
    } catch (error) {
      console.warn(`[face-sets] cannot make ${folder} private: ${error.message}`);
    }
  }

  const limiter = rateLimit({
    windowMs: (ctx.rateLimit && ctx.rateLimit.windowMs) || 24 * 60 * 60 * 1000,
    limit: (ctx.rateLimit && ctx.rateLimit.max) || 5,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { trustProxy: false },
    message: { ok: false, message: "Too many face sets from this address." }
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: rules.MAX_FRAME_BYTES, files: rules.MAX_FRAMES, fields: 4, fieldSize: 32 * 1024 }
  }).fields([{ name: "frames", maxCount: rules.MAX_FRAMES }]);

  router.get("/consent", (_req, res) => {
    res.json({
      ok: true,
      consentVersion: rules.CONSENT_VERSION,
      researchUrl: `${ctx.baseUrl}${rules.RESEARCH_PATH}`,
      text: rules.CONSENT_TEXT,
      limits: {
        maxFrames: rules.MAX_FRAMES,
        maxFrameBytes: rules.MAX_FRAME_BYTES,
        minSide: rules.MIN_SIDE,
        maxSide: rules.MAX_SIDE,
        pendingDays: rules.PENDING_DAYS
      }
    });
  });

  router.post("/", limiter, (req, res) => {
    upload(req, res, async (uploadError) => {
      if (uploadError) {
        const tooLarge = uploadError.code === "LIMIT_FILE_SIZE";
        return res.status(tooLarge ? 413 : 400).json({
          ok: false,
          message: tooLarge ? `A picture is larger than ${Math.round(rules.MAX_FRAME_BYTES / 1024)} KB.` : `Upload refused: ${uploadError.message}`
        });
      }
      try {
        let manifest;
        try {
          manifest = rules.normalizeManifest(JSON.parse(String((req.body && req.body.manifest) || "")));
        } catch (error) {
          return res.status(400).json({ ok: false, message: error instanceof SyntaxError ? "manifest is not valid JSON" : error.message });
        }
        const files = (req.files && req.files.frames) || [];
        const byName = new Map(files.map((file) => [file.originalname, file]));
        if (byName.size !== files.length || files.length !== manifest.frames.length || manifest.frames.some((frame) => !byName.has(frame.file))) {
          return res.status(400).json({ ok: false, message: "Each frame of the manifest needs one picture with the same file name." });
        }

        // 1. Each picture must be a JPEG in the size limits. Metadata is removed here.
        const pictures = [];
        for (const frame of manifest.frames) {
          let picture;
          try {
            picture = rules.inspectJpeg(byName.get(frame.file).buffer);
          } catch (error) {
            return res.status(400).json({ ok: false, message: `${frame.file}: ${error.message}.` });
          }
          const problem = rules.sizeProblem(picture);
          if (problem) return res.status(400).json({ ok: false, message: `${frame.file}: ${problem}.` });
          pictures.push({ frame, picture });
        }

        // 2. MediaPipe must find exactly one face in a picture, or the picture is dropped.
        let found;
        try {
          found = await ctx.faceCheck.check(pictures.map((item) => item.picture.clean));
        } catch (error) {
          console.error("[face-sets] face check unavailable:", error.message);
          return res.status(503).json({ ok: false, message: "The server cannot check the pictures now. Nothing was saved. Try again later." });
        }
        const kept = [];
        const dropped = [];
        pictures.forEach((item, index) => {
          const faces = found[index] ? found[index].faces : -1;
          if (faces === 1) kept.push(item);
          else dropped.push({ file: item.frame.file, reason: faces === 0 ? "no-face" : faces > 1 ? "more-than-one-face" : "unreadable" });
        });
        if (!kept.some((item) => item.frame.anchor)) {
          return res.status(422).json({ ok: false, dropped, message: "No face was found in the frontal picture. Nothing was saved." });
        }

        // 3. Only now the pictures go to the disk.
        const id = crypto.randomUUID();
        const folder = path.join(ctx.dirs.incoming, id);
        try {
          fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
          for (const item of kept) fs.writeFileSync(path.join(folder, item.frame.file), item.picture.clean, { mode: 0o600 });
          const record = ctx.store.create(ctx.directory, {
            ...manifest,
            frames: kept.map((item) => ({ ...item.frame, width: item.picture.width, height: item.picture.height, bytes: item.picture.clean.length }))
          }, { id, dropped: dropped.length });
          return res.status(201).json({
            ok: true,
            faceSetId: record.id,
            deleteToken: record.deleteToken,
            status: record.status,
            accepted: kept.length,
            dropped,
            pendingDays: rules.PENDING_DAYS,
            message: "Face set received. It waits for a review."
          });
        } catch (error) {
          removeSetFiles(ctx.dirs.incoming, id);
          throw error;
        }
      } catch (error) {
        console.error("[face-sets] intake error:", error);
        return res.status(500).json({ ok: false, message: "Internal error. Nothing was saved." });
      }
    });
  });

  router.get("/:id", (req, res) => {
    const record = ctx.store.read(ctx.directory, req.params.id);
    if (!record) return res.status(404).json({ ok: false, message: "Face set not found." });
    if (!ctx.store.verifyDeleteToken(record, req.get("X-Delete-Token"))) {
      return res.status(403).json({ ok: false, message: "Invalid delete token." });
    }
    return res.json({
      ok: true,
      faceSetId: record.id,
      status: record.status,
      frames: Array.isArray(record.frames) ? record.frames.length : 0,
      createdAt: record.createdAt,
      moderatedAt: record.moderatedAt,
      deletedAt: record.deletedAt
    });
  });

  router.delete("/:id", (req, res) => {
    const record = ctx.store.read(ctx.directory, req.params.id);
    if (!record) return res.status(404).json({ ok: false, message: "Face set not found." });
    if (!ctx.store.verifyDeleteToken(record, req.get("X-Delete-Token"))) {
      return res.status(403).json({ ok: false, message: "Invalid delete token." });
    }
    if (ctx.store.FINAL_STATES.includes(record.status)) {
      return res.status(410).json({ ok: false, message: "The pictures of this face set are already removed." });
    }
    // The files go first: a failure here must not leave a record that says "deleted".
    removeSetFiles(ctx.dirs.incoming, record.id);
    removeSetFiles(ctx.dirs.approved, record.id);
    if (ctx.dirs.exports) purgeFromExports(ctx.dirs.exports, record.id);
    ctx.store.markDeleted(ctx.directory, record.id);
    return res.json({ ok: true, message: "Face set deleted. The pictures are removed from the server." });
  });

  return router;
}

module.exports = { createFaceSetsRouter, removeSetFiles };
