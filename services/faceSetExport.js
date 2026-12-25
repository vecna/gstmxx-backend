"use strict";

/**
 * @module services/faceSetExport
 *
 * Copies the accepted face sets to one folder for the false-positive
 * analysis, with a `dataset.json` in format 2 (`tutorials/face-sets.md`), and
 * removes a face set from those copies when its owner deletes it.
 *
 * An export is a private working copy in `storage/face-sets/exports/<name>/`.
 * It is never served and never committed. `dataset.json` keeps the face-set id
 * of each identity, so a later delete can find its pictures.
 */

const fs = require("node:fs");
const path = require("node:path");

const NAME = /^[a-z0-9][a-z0-9.-]{0,63}$/;

/**
 * True for a file or a folder that the analysis writes in an export with data
 * for each person: the face descriptors (`measurements.json`, and one
 * `measurements.<engine>.json` for each other recognition model), a row for
 * each identity (`results.json`, `results.<engine>.json`) and painted pictures
 * (`composites/`). When a person deletes a face set, these files are removed
 * whole: the analysis must run again.
 *
 * It is a rule and not a list of names, so the file of a new recognition model
 * is removed too. A `results*.public.json` has sums and rates only, and it
 * stays. A measurements file always has descriptors: it has no public form.
 *
 * @param {string} name - Name of an entry of the export folder.
 * @returns {boolean}
 */
function isDerivedPrivate(name) {
  if (name === "composites") return true;
  if (/^measurements.*\.json$/i.test(name)) return true;
  return /^results.*\.json$/i.test(name) && !/\.public\.json$/i.test(name);
}

/**
 * Write a new export. A folder with the same name is replaced.
 *
 * @param {Object} deps
 * @param {import("../faceSetStore")} deps.store
 * @param {string} deps.directory - Ledger folder.
 * @param {{approved:string, exports:string}} deps.dirs
 * @param {string} deps.name - Folder name of the export, for example `v0.2`.
 * @param {(string|number|Date)} [deps.now]
 * @returns {{folder:string, identities:number, frames:number}}
 */
function exportFaceSets(deps) {
  if (!NAME.test(String(deps.name || "")) || deps.name.includes("..")) throw new Error("the export name must use lower-case letters, digits, dots and hyphens");
  const folder = path.join(deps.dirs.exports, deps.name);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(path.join(folder, "faces"), { recursive: true, mode: 0o700 });
  const identities = [];
  let frames = 0;
  for (const record of deps.store.listByStatus(deps.directory, "approved")) {
    const source = path.join(deps.dirs.approved, record.id);
    const present = record.frames.filter((frame) => fs.existsSync(path.join(source, frame.file)));
    if (!present.some((frame) => frame.anchor)) continue;
    const id = String(identities.length + 1).padStart(3, "0");
    fs.mkdirSync(path.join(folder, "faces", id), { mode: 0o700 });
    for (const frame of present) {
      fs.copyFileSync(path.join(source, frame.file), path.join(folder, "faces", id, frame.file));
      fs.chmodSync(path.join(folder, "faces", id, frame.file), 0o600);
    }
    identities.push({
      id,
      faceSetId: record.id,
      linkedResultId: record.linkedResultId || null,
      source: record.source || "volunteer",
      label: record.label || null,
      frames: present.map((frame) => ({ file: `faces/${id}/${frame.file}`, yaw: frame.yaw, pitch: frame.pitch, roll: frame.roll, anchor: frame.anchor }))
    });
    frames += present.length;
  }
  const dataset = {
    version: deps.name,
    format: 2,
    synthetic: false,
    exportedAt: new Date(deps.now || Date.now()).toISOString(),
    source: "gstmxx-backend face sets",
    description: "Faces for the research on false positives: volunteers who gave consent (source volunteer) and actors in films (source film, with a label). Private: do not publish and do not commit. Each identity has one frontal picture (anchor) and up to eight other head poses, with the measured angles. Two face sets with the same actor in the label are one person: join them before an analysis.",
    identities
  };
  fs.writeFileSync(path.join(folder, "dataset.json"), `${JSON.stringify(dataset, null, 1)}\n`, { mode: 0o600 });
  return { folder, identities: identities.length, frames };
}

/**
 * Remove one face set from every export that has it: its pictures, its entry
 * in `dataset.json`, and the files that the analysis made from the export.
 *
 * @param {string} exportsDir
 * @param {string} faceSetId
 * @returns {number} The number of exports that were changed.
 */
function purgeFromExports(exportsDir, faceSetId) {
  let names = [];
  try {
    names = fs.readdirSync(exportsDir);
  } catch {
    return 0;
  }
  let changed = 0;
  for (const name of names) {
    const file = path.join(exportsDir, name, "dataset.json");
    let dataset;
    try {
      dataset = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const gone = (dataset.identities || []).filter((identity) => identity.faceSetId === faceSetId);
    if (!gone.length) continue;
    for (const identity of gone) {
      if (/^\d{3,}$/.test(String(identity.id))) fs.rmSync(path.join(exportsDir, name, "faces", identity.id), { recursive: true, force: true });
    }
    for (const entry of fs.readdirSync(path.join(exportsDir, name))) {
      if (isDerivedPrivate(entry)) fs.rmSync(path.join(exportsDir, name, entry), { recursive: true, force: true });
    }
    dataset.identities = dataset.identities.filter((identity) => identity.faceSetId !== faceSetId);
    dataset.removedAfterExport = (dataset.removedAfterExport || 0) + gone.length;
    fs.writeFileSync(file, `${JSON.stringify(dataset, null, 1)}\n`, { mode: 0o600 });
    changed += 1;
  }
  return changed;
}

module.exports = { exportFaceSets, purgeFromExports };
