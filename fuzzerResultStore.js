"use strict";

/**
 * Flat-file store for deliberately shared Local Fuzzer beta results.
 * Records contain only the allowlisted statistical payload accepted by
 * routes/fuzzer-results.js; videos, frames and biometric descriptors never
 * enter this directory.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { UUID } = require("./lib/fuzzer-research.js");

function ensureDir(directory) {
  fs.mkdirSync(directory, { recursive: true });
}

function recordPath(directory, id) {
  if (!UUID.test(String(id || ""))) return null;
  return path.join(directory, `${id}.json`);
}

function writeAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function create(directory, payload, options = {}) {
  const record = {
    id: options.id || crypto.randomUUID(),
    ...(options.public ? { visibility: "public" } : { deleteToken: options.deleteToken || crypto.randomBytes(32).toString("base64url") }),
    status: "active",
    createdAt: options.now || new Date().toISOString(),
    deletedAt: null,
    payload
  };
  writeAtomic(recordPath(directory, record.id), record);
  return record;
}

function read(directory, id) {
  const file = recordPath(directory, id);
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function list(directory, options = {}) {
  ensureDir(directory);
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^[0-9a-f-]{36}\.json$/i.test(entry.name))
    .map((entry) => read(directory, path.basename(entry.name, ".json")))
    .filter((record) => record && (options.includeDeleted || record.status === "active" || (options.includeWithdrawn && record.status === "withdrawn")))
    .filter((record) => !options.publicOnly || isPublic(record))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
}

function isPublic(record) {
  return record?.visibility === "public" && record.status === "active";
}

/** Only public research submissions can be withdrawn or restored. */
function isResearch(record) {
  return record?.visibility === "public" && ["active", "withdrawn"].includes(record.status);
}

/** Save the decision and its private history together without changing the payload. */
function moderate(directory, record, action, reason) {
  if (!isResearch(record)) return null;
  const withdraw = action === "withdraw";
  if (action !== "restore" && !withdraw) return null;
  if (withdraw !== isPublic(record)) return null;
  if (withdraw && (typeof reason !== "string" || !reason.trim() || reason.length > 1000)) return null;
  const entry = { action, at: new Date().toISOString(), ...(withdraw ? { reason: reason.trim() } : {}) };
  const next = {
    ...record,
    status: withdraw ? "withdrawn" : "active",
    moderation: [...(record.moderation || []), entry]
  };
  writeAtomic(recordPath(directory, record.id), next);
  return next;
}

function annotations(directory, id) {
  if (!UUID.test(id)) return [];
  const folder = path.join(directory, "annotations", id);
  try {
    return fs.readdirSync(folder)
      .filter((name) => name.endsWith(".json") && UUID.test(path.basename(name, ".json")))
      .map((name) => JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function annotate(directory, id, { note, title, url }) {
  if (!isPublic(read(directory, id))) throw new Error("Public submission not found.");
  note = note?.trim();
  title = title?.trim();
  if (!note && !title && !url) throw new Error("Provide a note or a research title and URL.");
  if ((note?.length ?? 0) > 2000 || (title?.length ?? 0) > 200) throw new Error("Annotation is too long.");
  let research = null;
  if (title || url) {
    const parsed = URL.canParse(url || "") ? new URL(url) : null;
    if (!title || !parsed || !["http:", "https:"].includes(parsed.protocol)
        || parsed.username || parsed.password || parsed.href.length > 2048) {
      throw new Error("Provide a research title and a public HTTP(S) URL.");
    }
    research = { title, url: parsed.href };
  }
  const entry = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), note: note || null, research };
  writeAtomic(path.join(directory, "annotations", id, `${entry.id}.json`), entry);
  return entry;
}

function safeEqual(left, right) {
  if (!left || !right) return false;
  const a = crypto.createHash("sha256").update(String(left)).digest();
  const b = crypto.createHash("sha256").update(String(right)).digest();
  return crypto.timingSafeEqual(a, b);
}

function verifyDeleteToken(record, token) {
  return Boolean(record && safeEqual(record.deleteToken, token));
}

function markDeleted(directory, id, options = {}) {
  const record = read(directory, id);
  if (!record || record.status === "deleted" || isResearch(record)) return null;
  record.status = "deleted";
  record.deletedAt = options.now || new Date().toISOString();
  record.payload = null;
  writeAtomic(recordPath(directory, id), record);
  return record;
}

module.exports = { create, read, list, isPublic, isResearch, moderate, annotations, annotate, verifyDeleteToken, markDeleted, recordPath };
