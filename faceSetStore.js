"use strict";

/**
 * @module faceSetStore
 *
 * Flat-file ledger of the face sets given for research: one JSON file per
 * submission in `data/face-sets/`. The pictures are not here: they are in
 * `storage/face-sets/incoming/<id>/` before the review and in
 * `storage/face-sets/approved/<id>/` after it.
 *
 * States: `pending` ↔ `approved` | `rejected` | `expired`, and any state →
 * `deleted` when the owner uses the delete token. When the pictures go, the
 * record keeps only its id, its state and its dates.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { UUID, PENDING_DAYS } = require("./lib/face-sets.js");

const FINAL_STATES = Object.freeze(["rejected", "expired", "deleted"]);

function recordPath(directory, id) {
  if (!UUID.test(String(id || ""))) return null;
  return path.join(directory, `${String(id).toLowerCase()}.json`);
}

function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const iso = (value) => (value ? new Date(value).toISOString() : new Date().toISOString());

/**
 * Record a new face set in the `pending` state.
 *
 * @param {string} directory
 * @param {Object} manifest - From `lib/face-sets.js` `normalizeManifest`, with the frames that were saved.
 * @param {{id?:string, deleteToken?:string, now?:(string|number|Date), dropped?:number}} [options]
 * @returns {Object} The record, with its delete token.
 */
function create(directory, manifest, options = {}) {
  const record = {
    id: options.id || crypto.randomUUID(),
    status: "pending",
    source: manifest.source || "volunteer",
    consentVersion: manifest.consentVersion,
    createdAt: iso(options.now),
    moderatedAt: null,
    deletedAt: null,
    deleteToken: options.deleteToken || crypto.randomBytes(32).toString("base64url"),
    app: manifest.app,
    method: manifest.method,
    linkedResultId: manifest.linkedResultId || null,
    label: manifest.label || null,
    frames: manifest.frames,
    droppedFrames: options.dropped || 0
  };
  writeAtomic(recordPath(directory, record.id), record);
  return record;
}

function read(directory, id) {
  const file = recordPath(directory, id);
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** All the records, oldest first. */
function list(directory) {
  let names = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => read(directory, name.slice(0, -5)))
    .filter(Boolean)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

const listByStatus = (directory, status) => list(directory).filter((record) => record.status === status);

function transition(directory, id, from, mutate) {
  const record = read(directory, id);
  if (!record || !from.includes(record.status)) return null;
  const next = mutate({ ...record });
  writeAtomic(recordPath(directory, record.id), next);
  return next;
}

/**
 * Accept a pending face set. `frames` is the list that stays after the review.
 */
function approve(directory, id, { frames, now } = {}) {
  return transition(directory, id, ["pending"], (record) => ({
    ...record,
    status: "approved",
    moderatedAt: iso(now),
    frames: frames || record.frames
  }));
}

/** Start a fresh review window without changing the original receipt. */
function reopen(directory, id, { now } = {}) {
  return transition(directory, id, ["approved"], record => ({
    ...record, status: "pending", reopenedAt: iso(now), moderatedAt: null
  }));
}

/** The record of a set whose pictures are gone: no pose, no link, no app details. */
function emptied(record, status, now) {
  return {
    id: record.id,
    status,
    consentVersion: record.consentVersion,
    createdAt: record.createdAt,
    moderatedAt: status === "rejected" ? iso(now) : record.moderatedAt,
    deletedAt: iso(now),
    deleteToken: record.deleteToken
  };
}

const reject = (directory, id, { now } = {}) => transition(directory, id, ["pending"], (record) => emptied(record, "rejected", now));
const expire = (directory, id, { now } = {}) => transition(directory, id, ["pending"], (record) => emptied(record, "expired", now));
const markDeleted = (directory, id, { now } = {}) => transition(directory, id, ["pending", "approved"], (record) => emptied(record, "deleted", now));

/** Pending sets that are older than the review window. */
function findStale(directory, { pendingDays = PENDING_DAYS, now } = {}) {
  const cutoff = (now ? new Date(now).getTime() : Date.now()) - pendingDays * 24 * 60 * 60 * 1000;
  return listByStatus(directory, "pending").filter((record) => {
    const at = Date.parse(record.reopenedAt || record.createdAt);
    return Number.isFinite(at) && at < cutoff;
  });
}

/** Constant-time check of the owner's delete token. */
function verifyDeleteToken(record, provided) {
  if (!record || !record.deleteToken || !provided) return false;
  const expected = crypto.createHash("sha256").update(String(record.deleteToken)).digest();
  const got = crypto.createHash("sha256").update(String(provided)).digest();
  return crypto.timingSafeEqual(expected, got);
}

/** Number of records in each state. */
function counts(directory) {
  const out = { pending: 0, approved: 0, rejected: 0, expired: 0, deleted: 0 };
  for (const record of list(directory)) if (record.status in out) out[record.status] += 1;
  return out;
}

module.exports = {
  FINAL_STATES,
  create,
  read,
  list,
  listByStatus,
  approve,
  reopen,
  reject,
  expire,
  markDeleted,
  findStale,
  verifyDeleteToken,
  counts
};
