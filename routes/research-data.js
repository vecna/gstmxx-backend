"use strict";

/**
 * @module routes/research-data
 *
 * Public files of the research data sets that have no real person.
 *
 *  - `GET /api/research/:experiment/:version/<file>`
 *
 * The files are in `storage/research/<experiment>/<version>/`. A set is served
 * only if its `dataset.json` says `"synthetic": true`. Every other folder
 * answers 404, also when the file exists. The pictures of real persons are
 * not in this tree at all: they are in `storage/face-sets/`.
 *
 * The method page of the false-positive research loads its pictures from here.
 */

const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

const NAME = /^[a-z0-9][a-z0-9.-]{0,63}$/;

/**
 * @param {Object} ctx
 * @param {string} ctx.directory - `storage/research`.
 * @returns {import("express").Router}
 */
function createResearchDataRouter(ctx) {
  const router = express.Router();
  const cache = new Map(); // folder -> { mtimeMs, synthetic }

  function isSynthetic(folder) {
    const file = path.join(folder, "dataset.json");
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return false;
    }
    const known = cache.get(folder);
    if (known && known.mtimeMs === stat.mtimeMs) return known.synthetic;
    let synthetic = false;
    try {
      synthetic = JSON.parse(fs.readFileSync(file, "utf8")).synthetic === true;
    } catch {
      synthetic = false;
    }
    cache.set(folder, { mtimeMs: stat.mtimeMs, synthetic });
    return synthetic;
  }

  router.use("/:experiment/:version", (req, res) => {
    const { experiment, version } = req.params;
    if (!NAME.test(experiment) || !NAME.test(version) || experiment.includes("..") || version.includes("..")) {
      return res.status(404).json({ ok: false, message: "Not found." });
    }
    const folder = path.join(ctx.directory, experiment, version);
    if (!isSynthetic(folder)) return res.status(404).json({ ok: false, message: "Not found." });
    // Each refusal of the static handler (no file, a dot file, a path that
    // tries to leave the folder) gets the same answer.
    return express.static(folder, { index: false, dotfiles: "ignore", redirect: false, fallthrough: false, maxAge: "1d" })(req, res, () => {
      res.status(404).json({ ok: false, message: "Not found." });
    });
  });

  return router;
}

module.exports = { createResearchDataRouter };
