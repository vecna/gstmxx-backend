"use strict";

const express = require("express");
const rateLimit = require("express-rate-limit");
const store = require("../ghostyleStore.js");

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 50;
const MAX_CURSOR_LENGTH = 256;
const CACHE_CONTROL = "public, max-age=300";

function badRequest(code, message) {
  const error = new Error(message);
  error.status = 400;
  error.code = code;
  return error;
}

function parseLimit(value) {
  if (value === undefined) return DEFAULT_LIMIT;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw badRequest("invalid_limit", "Use a limit from 1 to 50.");
  }
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit > MAX_LIMIT) {
    throw badRequest("invalid_limit", "Use a limit from 1 to 50.");
  }
  return limit;
}

function encodeCursor(after) {
  return Buffer.from(JSON.stringify({ after }), "utf8").toString("base64url");
}

function decodeCursor(value) {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw badRequest("invalid_cursor", "The cursor is not recognised. Start again without it.");
  }
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw badRequest("invalid_cursor", "The cursor is not recognised. Start again without it.");
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)
      || Object.keys(decoded).length !== 1 || typeof decoded.after !== "string"
      || !store.ID_PATTERN.test(decoded.after) || encodeCursor(decoded.after) !== value) {
    throw badRequest("invalid_cursor", "The cursor is not recognised. Start again without it.");
  }
  return decoded.after;
}

function cors(_req, res, next) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  next();
}

function sendEntry(res, entry) {
  return res
    .set("Cache-Control", CACHE_CONTROL)
    .json(entry);
}

function createGhostylesRouter(ctx) {
  const router = express.Router();
  const windowMs = ctx.rateLimit?.windowMs || 15 * 60 * 1000;
  const max = ctx.rateLimit?.max || 120;
  const limiter = rateLimit({
    windowMs,
    limit: max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { trustProxy: false },
    handler: (_req, res) => {
      res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
      res.status(429).json({ error: "rate_limited", message: "Rate limit reached." });
    }
  });

  router.use(cors);
  router.options("*", (_req, res) => res.sendStatus(204));

  router.get("/", limiter, (req, res, next) => {
    try {
      const limit = parseLimit(req.query.limit);
      const after = decodeCursor(req.query.cursor);
      const candidates = store.readCatalog(ctx.directory)
        .filter((entry) => !after || entry.id > after);
      const page = candidates.slice(0, limit + 1);
      const hasMore = page.length > limit;
      const items = page.slice(0, limit)
        .map((entry) => store.publicEntry(ctx.directory, entry));
      return res
        .set("Cache-Control", CACHE_CONTROL)
        .json({
          items,
          next_cursor: hasMore ? encodeCursor(items.at(-1).id) : null
        });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/:id/module.js", limiter, (req, res, next) => {
    try {
      const { id } = req.params;
      if (!store.ID_PATTERN.test(id)) {
        return res.status(404).json({ error: "not_found" });
      }
      const entry = store.readCatalog(ctx.directory).find((item) => item.id === id);
      if (!entry) return res.status(404).json({ error: "not_found" });
      const source = store.readModule(ctx.directory, id);
      if (source === null) {
        const error = new Error(`Published Ghostyle module ${id} is missing`);
        error.code = "GHOSTYLE_UNAVAILABLE";
        return next(error);
      }
      return res
        .set("Cache-Control", CACHE_CONTROL)
        .type("text/javascript")
        .send(source);
    } catch (error) {
      return next(error);
    }
  });

  router.get("/:id", limiter, (req, res, next) => {
    try {
      const { id } = req.params;
      if (!store.ID_PATTERN.test(id)) {
        return res.status(400).json({ error: "invalid_id", message: "Use a valid Ghostyle ID." });
      }
      const entry = store.readCatalog(ctx.directory).find((item) => item.id === id);
      if (!entry) return res.status(404).json({ error: "not_found" });
      return sendEntry(res, store.publicEntry(ctx.directory, entry));
    } catch (error) {
      return next(error);
    }
  });

  router.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    if (error.status === 400) {
      return res.status(400).json({ error: error.code, message: error.message });
    }
    if (error.code === "GHOSTYLE_UNAVAILABLE") {
      return res.status(503).json({ error: "unavailable", message: "Published Ghostyle content is temporarily unavailable." });
    }
    console.error("[ghostyles-api]", error);
    return res.status(500).json({ error: "server_error", message: "Unexpected server error." });
  });

  return router;
}

module.exports = {
  createGhostylesRouter,
  parseLimit,
  encodeCursor,
  decodeCursor,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  CACHE_CONTROL
};
