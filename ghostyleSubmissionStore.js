"use strict";

/**
 * Ghostyles sent from Ghostyle Showroom and Ghostyle Editor that wait for a
 * review.
 *
 * Each submission is one file, `<submissionId>.json`, in the submission
 * directory (`data/ghostyle-submissions/`). The file holds the Ghostyle text,
 * already checked with `lib/ghostyle-format.mjs` and written in the canonical
 * layout of that module, and the time of arrival. A submission has no data
 * about the person who sent it.
 *
 * A reviewer accepts a submission: its text becomes `data/ghostyles/<id>.json`,
 * the list API serves it and `@ghostyles` announces it. Or the reviewer rejects
 * it: the file is removed.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

/** Pattern of a submission id: 24 lower case hexadecimal characters. */
const SUBMISSION_ID_PATTERN = /^[a-f0-9]{24}$/;
/** Submissions kept at the same time. A new one is refused above this number. */
const MAX_PENDING = 200;

function fileOf(directory, submissionId) {
  return path.join(directory, `${submissionId}.json`);
}

/** Lists the pending submissions, oldest first. A file that cannot be read is skipped. */
function list(directory) {
  let names;
  try {
    names = fs.readdirSync(directory);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names
    .filter((name) => name.endsWith(".json") && SUBMISSION_ID_PATTERN.test(name.slice(0, -5)))
    .map((name) => read(directory, name.slice(0, -5)))
    .filter(Boolean)
    .sort((left, right) => left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0);
}

/** Finds the pending submission of a Ghostyle id, or null when there is none. */
function findByGhostyleId(directory, ghostyleId) {
  return list(directory).find((record) => record.ghostyleId === ghostyleId) || null;
}

/** Reads one submission, or null when there is none. */
function read(directory, submissionId) {
  if (!SUBMISSION_ID_PATTERN.test(submissionId || "")) return null;
  try {
    const record = JSON.parse(fs.readFileSync(fileOf(directory, submissionId), "utf8"));
    if (record?.submissionId !== submissionId || typeof record.text !== "string") return null;
    return record;
  } catch {
    return null;
  }
}

/**
 * Stores a checked Ghostyle.
 * @param {string} directory Submission directory.
 * @param {{ghostyleId: string, text: string}} submission Id and canonical text of the Ghostyle.
 * @param {Date} [now] Time of arrival.
 * @returns {?object} The record, or null when the queue is full.
 */
function create(directory, { ghostyleId, text }, now = new Date()) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (list(directory).length >= MAX_PENDING) return null;
  const record = {
    submissionId: crypto.randomBytes(12).toString("hex"),
    createdAt: now.toISOString(),
    ghostyleId,
    text
  };
  fs.writeFileSync(fileOf(directory, record.submissionId), JSON.stringify(record), { mode: 0o600, flag: "wx" });
  return record;
}

/** Removes a submission. Returns false when there was none. */
function remove(directory, submissionId) {
  if (!SUBMISSION_ID_PATTERN.test(submissionId || "")) return false;
  try {
    fs.unlinkSync(fileOf(directory, submissionId));
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

module.exports = { SUBMISSION_ID_PATTERN, MAX_PENDING, list, findByGhostyleId, read, create, remove };
