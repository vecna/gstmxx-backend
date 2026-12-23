"use strict";

/**
 * Published Ghostyles. Each Ghostyle is one JSON file, `<id>.json`, in the
 * Ghostyle directory (`data/ghostyles/`). The file holds the shapes and the
 * data that the list shows: id, the tool that made it (with its parent and
 * method), author, creation date and measurements. The format is defined in
 * the ghostmaxxing repository, `lab-js/ghostyle-format.mjs`, and
 * `lib/ghostyle-format.mjs` is a copy of it. A Ghostyle sent from Ghostyle
 * Showroom or Ghostyle Editor gets here when a reviewer accepts it
 * (routes/admin-ghostyles.js).
 * This store checks the fields that the API serves and the size of the file.
 */

const fs = require("node:fs");
const path = require("node:path");

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const FORMAT = "ghostyle/1";
const MESH = "mediapipe-face-468";
const MAX_GHOSTYLE_BYTES = 256 * 1024;
const TEXT_LIMITS = Object.freeze({
  author: 200,
  tool: 40
});
/** Same pattern as `GENERATOR_NAME_PATTERN` in lib/ghostyle-format.mjs. */
const GENERATOR_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

function catalogError(message) {
  return new Error(`Invalid Ghostyle catalog: ${message}`);
}

function unavailable(message) {
  const error = new Error(message);
  error.code = "GHOSTYLE_UNAVAILABLE";
  return error;
}

function textField(value, name, maxLength, id) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw catalogError(`${id}: ${name} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value.trim();
}

function normalizeMeasured(value, id) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw catalogError(`${id}: measured must be an object`);
  }
  const measured = {};
  if (value.escape_rate !== undefined) {
    if (!Number.isFinite(value.escape_rate) || value.escape_rate < 0 || value.escape_rate > 1) {
      throw catalogError(`${id}: measured.escape_rate must be between 0 and 1`);
    }
    measured.escape_rate = value.escape_rate;
  }
  if (value.threshold !== undefined) {
    if (!Number.isFinite(value.threshold)) throw catalogError(`${id}: measured.threshold must be a number`);
    measured.threshold = value.threshold;
  }
  if (value.tool !== undefined) measured.tool = textField(value.tool, "measured.tool", TEXT_LIMITS.tool, id);
  return Object.keys(measured).length ? measured : undefined;
}

/** The tool that made the Ghostyle, and its parent and method if it has them. */
function normalizeGenerator(value, id) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.tool !== "string" || !GENERATOR_NAME_PATTERN.test(value.tool)) {
    throw catalogError(`${id}: generator must be an object with the tool that made the Ghostyle`);
  }
  const generator = { tool: value.tool };
  if (value.parent !== undefined) {
    if (typeof value.parent !== "string" || !ID_PATTERN.test(value.parent)) throw catalogError(`${id}: generator.parent must be a Ghostyle id`);
    generator.parent = value.parent;
  }
  if (value.method !== undefined) {
    if (typeof value.method !== "string" || !GENERATOR_NAME_PATTERN.test(value.method)) throw catalogError(`${id}: generator.method is not valid`);
    generator.method = value.method;
  }
  return generator;
}

/** Reads the text of one Ghostyle file, or null when there is no file. */
function readGhostyle(directory, id) {
  if (!ID_PATTERN.test(id)) return null;
  const file = path.join(directory, `${id}.json`);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile() || stat.size > MAX_GHOSTYLE_BYTES) {
    throw unavailable(`Published Ghostyle ${id} is unavailable or exceeds ${MAX_GHOSTYLE_BYTES} bytes`);
  }
  const bytes = fs.readFileSync(file);
  if (bytes.length > MAX_GHOSTYLE_BYTES) throw unavailable(`Published Ghostyle ${id} exceeds ${MAX_GHOSTYLE_BYTES} bytes`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw unavailable(`Published Ghostyle ${id} is not valid UTF-8`);
  }
}

/** Checks the fields that the API serves and returns the list record. */
function normalizeGhostyle(id, text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw catalogError(`${id}.json is not valid JSON`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw catalogError(`${id}.json must contain an object`);
  if (value.format !== FORMAT) throw catalogError(`${id}: format must be ${FORMAT}`);
  if (value.mesh !== MESH) throw catalogError(`${id}: mesh must be ${MESH}`);
  if (value.id !== id) throw catalogError(`${id}.json has the id ${JSON.stringify(value.id)}; the file name must be the id`);
  if (!Array.isArray(value.shapes) || !value.shapes.length) throw catalogError(`${id}: shapes must be a non-empty list`);
  const record = { id, generator: normalizeGenerator(value.generator, id) };
  const author = textField(value.author, "author", TEXT_LIMITS.author, id);
  if (author !== undefined) record.author = author;
  if (value.created !== undefined) {
    const timestamp = Date.parse(`${value.created}T00:00:00.000Z`);
    if (typeof value.created !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.created)
        || !Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value.created) {
      throw catalogError(`${id}: created must be a valid YYYY-MM-DD date`);
    }
    record.created = value.created;
  }
  const measured = normalizeMeasured(value.measured, id);
  if (measured !== undefined) record.measured = measured;
  return record;
}

/** Lists the published Ghostyles, sorted by id. */
function readCatalog(directory) {
  let names;
  try {
    names = fs.readdirSync(directory);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const id = name.slice(0, -".json".length);
      if (!ID_PATTERN.test(id)) throw catalogError(`${name}: the file name must be a Ghostyle id followed by .json`);
      return normalizeGhostyle(id, readGhostyle(directory, id));
    })
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/**
 * Tells if a public Ghostyle has this id: a published one, or one that the
 * site includes. The id is the file name and the key of the Ghostyle, thus it
 * is unique. The check does not see the review queue.
 * @param {string} id Ghostyle id.
 * @param {{directory: string, siteList?: string}} where Published Ghostyles, and the `ghostyles.json` of the installed site.
 * @returns {boolean} False when the id is free. The list of the site can be absent.
 */
function isIdInUse(id, { directory, siteList }) {
  if (fs.existsSync(path.join(directory, `${id}.json`))) return true;
  if (!siteList) return false;
  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(siteList, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") console.warn(`[ghostyles] cannot read ${siteList}: ${error.message}`);
    return false;
  }
  return Array.isArray(entries) && entries.some((entry) => entry?.id === id);
}

function publicEntry(record) {
  return { ...record, url: `/api/ghostyles/${record.id}/ghostyle.json` };
}

module.exports = {
  ID_PATTERN,
  FORMAT,
  MESH,
  MAX_GHOSTYLE_BYTES,
  readCatalog,
  readGhostyle,
  isIdInUse,
  publicEntry
};
