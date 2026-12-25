"use strict";

/** Public, explicit intake for privacy-scrubbed Local Fuzzer beta results. */

const express = require("express");
const rateLimit = require("express-rate-limit");
const research = require("../lib/fuzzer-research.js");

const MAX_RECIPES = 50;
const MAX_GHOSTYLES = 30;
// The only accepted package. The legacy 2026-11-v1 package carried Ghostyle
// source code and is refused; its stored records stay private and deletable.
const CONSENT_VERSION = research.PUBLIC_CONSENT_VERSION;

const finite = (value) => Number.isFinite(value) ? value : null;
const integer = (value) => Number.isSafeInteger(value) ? value : null;
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";

function scoreSet(value) {
  const input = value && typeof value === "object" ? value : {};
  return {
    escapeRate: finite(input.escapeRate),
    lostRate: finite(input.lostRate),
    descriptorEscape: finite(input.descriptorEscape),
    descriptorEscapeDetected: finite(input.descriptorEscapeDetected),
    worstCase: finite(input.worstCase),
    medianMargin: finite(input.medianMargin),
    allLost: Boolean(input.allLost)
  };
}

function jsonValue(value, depth = 0) {
  if (depth > 8) throw new Error("recipe is nested too deeply");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("recipe contains a non-finite number");
    return value;
  }
  if (typeof value === "string") return value.slice(0, 1000);
  if (Array.isArray(value)) {
    if (value.length > 200) throw new Error("recipe array is too large");
    return value.map((item) => jsonValue(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length > 100) throw new Error("recipe object is too large");
    return Object.fromEntries(entries.map(([key, item]) => [text(key, 80), jsonValue(item, depth + 1)]));
  }
  throw new Error("recipe contains an unsupported value");
}

function normalizeRecipe(value) {
  const input = value && typeof value === "object" ? value : {};
  return {
    recipeId: text(input.recipeId, 160),
    cellName: text(input.cellName, 120),
    definition: jsonValue(input.definition || {}),
    trials: integer(input.trials),
    complete: integer(input.complete),
    pruned: integer(input.pruned),
    secondsPerTrial: finite(input.secondsPerTrial),
    aggregate: scoreSet(input.aggregate),
    coverage: finite(input.coverage),
    best: input.best && typeof input.best === "object" ? {
      seed: integer(input.best.seed),
      scores: scoreSet(input.best.scores),
      coverage: finite(input.best.coverage)
    } : null
  };
}

function normalizeGhostyle(value) {
  const input = value && typeof value === "object" ? value : {};
  return {
    recipeId: text(input.recipeId, 160),
    seed: integer(input.seed),
    scores: scoreSet(input.scores),
    coverage: finite(input.coverage),
    palette: Array.isArray(input.palette) ? input.palette.slice(0, 32).map((colour) => text(colour, 32)) : []
  };
}

function normalizeSubmission(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("JSON object required");
  if (body.schemaVersion !== "1") throw new Error("schemaVersion must be 1");
  if (body.consentVersion !== CONSENT_VERSION) throw new Error("Unsupported consentVersion");
  const recipes = Array.isArray(body.recipes) ? body.recipes : [];
  const ghostyles = Array.isArray(body.selectedGhostyles) ? body.selectedGhostyles : [];
  if (!recipes.length || recipes.length > MAX_RECIPES) throw new Error(`recipes must contain 1-${MAX_RECIPES} entries`);
  if (ghostyles.length > MAX_GHOSTYLES) throw new Error(`selectedGhostyles may contain at most ${MAX_GHOSTYLES} entries`);
  const atlas = body.atlas && typeof body.atlas === "object" ? body.atlas : {};
  const attempts = body.attempts && typeof body.attempts === "object" ? body.attempts : {};
  const runtime = body.runtime && typeof body.runtime === "object" ? body.runtime : {};
  const normalized = {
    schemaVersion: "1",
    consentVersion: body.consentVersion,
    app: {
      name: "ghostmaxxing-localfuzzer",
      version: text(body.app && body.app.version, 40)
    },
    runtime: {
      platform: text(runtime.platform, 40),
      arch: text(runtime.arch, 40),
      node: text(runtime.node, 40),
      backend: text(runtime.backend, 60)
    },
    subjectCode: text(body.subjectCode, 32),
    feedback: text(body.feedback, 4000),
    preset: text(body.preset, 40),
    durationSeconds: finite(body.durationSeconds),
    atlas: {
      imprints: integer(atlas.imprints),
      yaw: Array.isArray(atlas.yaw) ? atlas.yaw.slice(0, 2).map(finite) : [],
      pitch: Array.isArray(atlas.pitch) ? atlas.pitch.slice(0, 2).map(finite) : [],
      unrecognisedBins: integer(atlas.unrecognisedBins),
      sharpnessMedian: finite(atlas.sharpnessMedian),
      cleanScoreMean: finite(atlas.cleanScoreMean),
      noiseFloor: atlas.noiseFloor && typeof atlas.noiseFloor === "object" ? {
        median: finite(atlas.noiseFloor.median),
        p90: finite(atlas.noiseFloor.p90)
      } : null
    },
    attempts: {
      total: count(attempts.total),
      complete: count(attempts.complete),
      pruned: count(attempts.pruned)
    },
    recipes: recipes.map(normalizeRecipe),
    selectedGhostyles: ghostyles.map(normalizeGhostyle)
  };
  return research.publicPayload(normalized, body);
}

function cors(req, res, next) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Delete-Token");
  res.setHeader("Access-Control-Max-Age", "600");
  if (req.method === "OPTIONS") return res.status(204).end();
  return next();
}

function createFuzzerResultsRouter(ctx) {
  const router = express.Router();
  router.use(cors);
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(express.json({ limit: "2mb", type: ["application/json", "application/*+json"] }));
  const limiter = rateLimit({
    windowMs: (ctx.rateLimit && ctx.rateLimit.windowMs) || 24 * 60 * 60 * 1000,
    limit: (ctx.rateLimit && ctx.rateLimit.max) || 40,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { trustProxy: false },
    message: { ok: false, message: "Too many fuzzer result submissions from this address." }
  });

  router.get("/", (req, res) => {
    const { before, limit: rawLimit = "20" } = req.query;
    if (typeof rawLimit !== "string" || !/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 50
        || (before !== undefined && (typeof before !== "string" || !research.UUID.test(before)))) {
      return res.status(400).json({ ok: false, message: "Use a limit from 1 to 50 and a valid submission cursor." });
    }
    const records = ctx.store.list(ctx.directory, { publicOnly: true }).reverse();
    const data = research.overview(records, (id) => ctx.store.annotations(ctx.directory, id), { before, limit: Number(rawLimit) });
    if (!data) return res.status(400).json({ ok: false, message: "Unknown submission cursor." });
    return res.json({ ok: true, ...data });
  });

  router.get("/:id", (req, res) => {
    const record = ctx.store.read(ctx.directory, req.params.id);
    if (!ctx.store.isPublic(record)) return res.status(404).json({ ok: false, message: "Public submission not found." });
    const annotations = ctx.store.annotations(ctx.directory, record.id);
    return res.json({ ok: true, ...research.submissionSummary(record, annotations), result: record.payload, annotations });
  });

  router.post("/", limiter, (req, res) => {
    try {
      const payload = normalizeSubmission(req.body);
      const record = ctx.store.create(ctx.directory, payload, { public: true });
      return res.status(201).json({ ok: true, submissionId: record.id });
    } catch (error) {
      return res.status(400).json({ ok: false, message: error.message });
    }
  });

  router.delete("/:id", (req, res) => {
    const record = ctx.store.read(ctx.directory, req.params.id);
    if (!record || ctx.store.isResearch(record)) return res.status(404).json({ ok: false, message: "Submission not found." });
    if (record.status === "deleted") return res.status(410).json({ ok: false, message: "Submission already deleted." });
    if (!ctx.store.verifyDeleteToken(record, req.get("X-Delete-Token"))) {
      return res.status(403).json({ ok: false, message: "Invalid delete token." });
    }
    ctx.store.markDeleted(ctx.directory, record.id);
    return res.json({ ok: true, message: "Submission deleted." });
  });

  return router;
}

module.exports = {
  createFuzzerResultsRouter,
  normalizeSubmission,
  CONSENT_VERSION,
  MAX_RECIPES,
  MAX_GHOSTYLES
};
