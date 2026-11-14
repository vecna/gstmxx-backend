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

function ensureDir(directory) {
  fs.mkdirSync(directory, { recursive: true });
}

function recordPath(directory, id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ""))) return null;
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
    deleteToken: options.deleteToken || crypto.randomBytes(32).toString("base64url"),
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
    .filter((record) => record && (options.includeDeleted || record.status === "active"))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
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
  if (!record || record.status === "deleted") return null;
  record.status = "deleted";
  record.deletedAt = options.now || new Date().toISOString();
  record.payload = null;
  writeAtomic(recordPath(directory, id), record);
  return record;
}

module.exports = { create, read, list, verifyDeleteToken, markDeleted, recordPath };
