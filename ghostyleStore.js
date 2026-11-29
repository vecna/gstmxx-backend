"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_MODULE_BYTES = 512 * 1024;
const TEXT_LIMITS = Object.freeze({
  name: 80,
  author: 80,
  version: 24,
  licence: 40,
  description: 400,
  tool: 40
});

function catalogError(message) {
  return new Error(`Invalid Ghostyle catalog: ${message}`);
}

function textField(value, name, maxLength) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw catalogError(`${name} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value.trim();
}

function normalizeMeasured(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw catalogError("measured must be an object");
  }
  const measured = {};
  if (value.escape_rate !== undefined) {
    if (!Number.isFinite(value.escape_rate) || value.escape_rate < 0 || value.escape_rate > 1) {
      throw catalogError("measured.escape_rate must be between 0 and 1");
    }
    measured.escape_rate = value.escape_rate;
  }
  if (value.threshold !== undefined) {
    if (!Number.isFinite(value.threshold)) throw catalogError("measured.threshold must be a number");
    measured.threshold = value.threshold;
  }
  if (value.tool !== undefined) measured.tool = textField(value.tool, "measured.tool", TEXT_LIMITS.tool);
  return measured;
}

function normalizeRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw catalogError("each entry must be an object");
  }
  if (typeof value.id !== "string" || !ID_PATTERN.test(value.id)) {
    throw catalogError("id must match ^[a-z0-9][a-z0-9-]{0,63}$");
  }
  const record = { id: value.id };
  for (const field of ["name", "author", "version", "licence", "description"]) {
    const text = textField(value[field], field, TEXT_LIMITS[field]);
    if (text !== undefined) record[field] = text;
  }
  if (value.release_date !== undefined) {
    const date = textField(value.release_date, "release_date", 10);
    const timestamp = Date.parse(`${date}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
        || !Number.isFinite(timestamp)
        || new Date(timestamp).toISOString().slice(0, 10) !== date) {
      throw catalogError("release_date must be a valid YYYY-MM-DD date");
    }
    record.release_date = date;
  }
  const measured = normalizeMeasured(value.measured);
  if (measured !== undefined) record.measured = measured;
  return record;
}

function readCatalog(directory) {
  let contents;
  try {
    contents = fs.readFileSync(path.join(directory, "catalog.json"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const data = JSON.parse(contents);
  if (!Array.isArray(data)) throw catalogError("catalog.json must contain an array");

  const seen = new Set();
  return data.map((item) => {
    const record = normalizeRecord(item);
    if (seen.has(record.id)) throw catalogError(`duplicate id ${record.id}`);
    seen.add(record.id);
    return record;
  }).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function readModule(directory, id) {
  if (!ID_PATTERN.test(id)) return null;
  const modulePath = path.join(directory, "modules", `${id}.js`);
  let stat;
  try {
    stat = fs.statSync(modulePath);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile() || stat.size > MAX_MODULE_BYTES) {
    const error = new Error(`Published Ghostyle module ${id} is unavailable or exceeds ${MAX_MODULE_BYTES} bytes`);
    error.code = "GHOSTYLE_UNAVAILABLE";
    throw error;
  }
  const sourceBytes = fs.readFileSync(modulePath);
  if (sourceBytes.length > MAX_MODULE_BYTES) {
    const error = new Error(`Published Ghostyle module ${id} exceeds ${MAX_MODULE_BYTES} bytes`);
    error.code = "GHOSTYLE_UNAVAILABLE";
    throw error;
  }
  let source;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
  } catch {
    const error = new Error(`Published Ghostyle module ${id} is not valid UTF-8`);
    error.code = "GHOSTYLE_UNAVAILABLE";
    throw error;
  }
  const headerStart = source.indexOf("==Ghostyle==");
  if (headerStart < 0 || source.indexOf("==/Ghostyle==", headerStart) < 0) {
    const error = new Error(`Published Ghostyle module ${id} is missing its Ghostyle header`);
    error.code = "GHOSTYLE_UNAVAILABLE";
    throw error;
  }
  return source;
}

function publicEntry(directory, record) {
  const source = readModule(directory, record.id);
  if (source === null) {
    const error = new Error(`Published Ghostyle module ${record.id} is missing`);
    error.code = "GHOSTYLE_UNAVAILABLE";
    throw error;
  }
  return {
    ...record,
    url: `/api/ghostyles/${record.id}/module.js`,
    sha256: crypto.createHash("sha256").update(source, "utf8").digest("hex")
  };
}

module.exports = {
  ID_PATTERN,
  MAX_MODULE_BYTES,
  readCatalog,
  readModule,
  publicEntry
};
